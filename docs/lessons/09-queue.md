# 階段 9 · 佇列與非同步通知（RabbitMQ + Worker）

> 這份講義已併入本階段的架構、實驗、面試題與技術決策，從頭讀到尾即可。內文程式碼摘自 `stage-09`，「…」代表省略的部分。程式檔連結開啟的是 `main` 最終版，只在想看完整檔案時才需要點。

讀完 [階段 8](08-scaling.md) 後，API 已能水平擴展，但如果下單流程同步等待第三方通知服務（寄信、推播、SMS，耗時 100–500 ms 以上），整個 `POST /api/orders` 的回應時間與可用性都會被非關鍵副作用綁死。本階段導入 **RabbitMQ** 與背景 **Notification Worker**，透過 **Durable Queue**、**Publisher Confirms**、**Manual Consumer ACK** 與 **Idempotent Deduplication** 拆開下單與通知，並以刻意在 ACK 前中斷 worker 的隔離實驗驗證重送與去重。

| 術語 | 在此階段的用途 |
| --- | --- |
| Message Queue（RabbitMQ） | 在下單 API（Producer）與通知 Worker（Consumer）之間緩衝工作，解耦延遲與故障。 |
| Publisher Confirm | `ConfirmChannel` 等待 broker 確認已接收持久化訊息才算發布成功，避免無聲掉訊。 |
| Manual Acknowledgement (`noAck: false`) | Worker 完成通知與寫入後才呼叫 `channel.ack(msg)`；若中途崩潰，broker 自動重新派送（`redelivered: true`）。 |
| At-Least-Once Delivery | 佇列保證訊息至少送達一次，不保證恰好一次；因此 Consumer 必須具備冪等去重能力。 |
| Idempotent Consumer（去重） | 利用 `notifications(event_id PRIMARY KEY)` 搭配 `INSERT ... ON CONFLICT DO NOTHING`，重送時跳過重複副作用。 |
| Prefetch (`prefetch(1)`) | 限制每個 worker 同時僅領取 1 筆未確認訊息，避免慢 worker 囤積大量訊息（fair dispatch）。 |

## 需求與架構

- **功能需求**：建立 `notifications` 去重表（`event_id PRIMARY KEY`）；`POST /api/orders` 成交後發布 `order-created` 事件至 RabbitMQ durable queue `order.notifications`；獨立背景 worker（`src/worker.ts`）以 `prefetch(1)` 與手動 `ack` 消費並寫入通知記錄。
- **非功能需求**：本機 RabbitMQ 隔離於 `127.0.0.1:5679`（`rabbitmq:4-alpine`），HTTP 入口 `127.0.0.1:3009`；將下單 API p95 延遲與 120 ms 通知 I/O 解耦；worker 在 ACK 前崩潰時保證訊息重送且去重後僅產生 1 次業務副作用。

```mermaid
flowchart LR
    Client[HTTP Client] --> API["POST /api/orders (:3009)"]
    API -->|1. ACID 交易扣庫存+建單| PG[(PostgreSQL)]
    API -->|2. ConfirmChannel Publish| RMQ[["RabbitMQ 4\norder.notifications (durable)"]]
    API -->|3. 立即回 201| Client
    RMQ -->|4. prefetch=1, noAck=false| Worker["Notification Worker (src/worker.ts)"]
    Worker -->|5. INSERT ON CONFLICT DO NOTHING| PG
    Worker -->|6. 模擬寄信後 manual ACK| RMQ
```

## 技術原理與程式碼

### 1. 為何不能把 `sendEmail()` 放在 `POST /api/orders` 同步路徑？

- 使用者只在意「訂單成立與庫存保留」；寄信慢 120 ms 或寄信服務短暫異常不應該讓結帳卡住或失敗。
- 改為發布持久化事件 `{ eventId: "order-created:<orderId>", orderId, userId, createdAt }` 到 RabbitMQ durable queue 後立刻回 `201`，背景 worker 依自身速率消化。

**[`src/api.ts`](../../src/api.ts)**：訂單寫入後呼叫 `notificationPublisher.publishOrderCreated`，並回 `201`。

```ts
  const authUser = getAuthUser(res);
  const result = await createSingleItemOrder(database, {
    userId: authUser.id,
    productId: input.productId,
    quantity: input.quantity,
  });

  // …

  if (productCache) {
    await productCache.invalidate(input.productId);
  }
  if (syncNotificationHandler) {
    await syncNotificationHandler(result.order.id, authUser.id);
  } else if (notificationPublisher) {
    await notificationPublisher.publishOrderCreated({
      eventId: `order-created:${result.order.id}`,
      orderId: result.order.id,
      userId: authUser.id,
      createdAt: new Date().toISOString(),
    });
  }
  res.location(`/api/orders/${result.order.id}`).status(201).json(result.order);
});
```

**[`src/queue.ts`](../../src/queue.ts)**：ConfirmChannel 發布，等 broker 確認收到才算成功。

```ts
const connection: ChannelModel = await amqp.connect(url);
const channel: ConfirmChannel = await connection.createConfirmChannel();
await channel.assertQueue(queue, { durable: true });

return {
  async publishOrderCreated(event: OrderCreatedEvent) {
    const payload = Buffer.from(JSON.stringify(event), "utf8");
    await new Promise<void>((resolve, reject) => {
      channel.sendToQueue(
        queue,
        payload,
        { persistent: true, contentType: "application/json", messageId: event.eventId },
        (error) => {
          if (error) reject(error);
          else resolve();
        },
      );
    });
  },
```

### 2. 為何「手動 ACK + 去重表」缺一不可？

- 若用 `autoAck: true`：worker 收到訊息還沒處理就崩潰 → 通知**永久遺失**（At-Most-Once）。
- 若用 `noAck: false` 卻沒去重：worker 寄出通知後、呼叫 `ack()` 前崩潰 → RabbitMQ 重送 → 使用者收到**兩封重複通知**。
- 本階段透過 `event_id PRIMARY KEY` 去重再執行通知副作用，確保即便發生重送（`deliveries = 2`, `redelivered = true`），實際通知副作用也只執行 **1 次**。

**[`sql/migrations/004_notifications.sql`](../../sql/migrations/004_notifications.sql)**：以 `event_id PRIMARY KEY` 實作消費者去重的資料表。

```sql
CREATE TABLE notifications (
    event_id text PRIMARY KEY,
    order_id integer NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel text NOT NULL DEFAULT 'email',
    status text NOT NULL DEFAULT 'sent',
    sent_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX notifications_order_id_idx ON notifications (order_id);
```

**[`src/queue.ts`](../../src/queue.ts)**：`prefetch(1)`、`ON CONFLICT DO NOTHING` 去重與手動 `ack`。

```ts
const connection: ChannelModel = await amqp.connect(url);
const channel = await connection.createChannel();
await channel.assertQueue(queue, { durable: true });
await channel.prefetch(1);

// …

const handleMessage = async (msg: ConsumeMessage | null) => {
  if (!msg || closed) return;
  stats.deliveries++;
  if (msg.fields.redelivered) stats.redeliveries++;

  const event = JSON.parse(msg.content.toString("utf8")) as OrderCreatedEvent;

  try {
    // Idempotent deduplication via PRIMARY KEY (event_id)
    const { rowCount } = await database.query(
      `INSERT INTO notifications (event_id, order_id, user_id, channel, status)
       VALUES ($1, $2, $3, 'email', 'sent')
       ON CONFLICT (event_id) DO NOTHING`,
      [event.eventId, event.orderId, event.userId],
    );

    const deduplicated = rowCount === 0;
    if (deduplicated) {
      stats.deduplicated++;
    } else {
      if (simulatedDelayMs > 0) {
        await new Promise((r) => setTimeout(r, simulatedDelayMs));
      }
      stats.providerCalls++;
      stats.processedNew++;
    }

    options.onDelivery?.(event, { redelivered: msg.fields.redelivered, deduplicated });

    if (options.crashBeforeAckPredicate?.(event, stats.deliveries)) {
      // Simulate abrupt worker crash before ACK: close connection so broker requeues immediately.
      closed = true;
      await connection.close().catch(() => {});
      return;
    }

    if (!closed) {
      channel.ack(msg);
    }
  } catch {
    if (!closed) {
      channel.nack(msg, false, true);
    }
  }
};

const started = await channel.consume(queue, (msg) => void handleMessage(msg), { noAck: false });
consumerTag = started.consumerTag;
```

**[`src/worker.ts`](../../src/worker.ts)**：獨立通知 worker 程序入口與優雅停止。

```ts
const database = openDatabase();
const simulatedDelayMs = Number(process.env.NOTIFICATION_DELAY_MS ?? 50);

const worker = await startNotificationWorker(database, {
  simulatedDelayMs,
  onDelivery(event, info) {
    console.log(
      `[worker] event=${event.eventId} order=${event.orderId} redelivered=${info.redelivered} deduplicated=${info.deduplicated}`,
    );
  },
});

console.log(`Notification worker started (PID ${process.pid}, delay=${simulatedDelayMs}ms)`);

async function shutdown(signal: string) {
  console.log(`Worker received ${signal}, stopping...`);
  await worker.stop();
  await database.end();
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
```

### 3. 本階段刻意保留的限制（引出階段 10）

- `POST /api/orders` 目前是「先 commit PostgreSQL 交易，再 publish 到 RabbitMQ」（Dual Write）。如果程序剛好在這兩步之間崩潰，訂單已建立但訊息永遠沒送出——這就是階段 10 要用 **Transactional Outbox** 解決的分散式一致性問題！

## 動手做實驗

使用 [階段 checkout](../stage-operations.md) 選擇 `stage-09`。本階段於 WSL2 Alpine 啟動隔離的 RabbitMQ 4.4.1（`127.0.0.1:5679`，資料位於 `/tmp/stage-09-rmq`），HTTP 入口隔離於 `127.0.0.1:3009`，背景 worker 由 `npm.cmd run worker:stage-09` 獨立啟動。

### 先預測

先預測：
1. 模擬寄信延遲為 120 ms，連續下單 12 筆時，同步通知與 RabbitMQ 非同步排隊的 `POST /api/orders` p95 延遲各約多少？
2. Worker 在寫入 `notifications` 表後、呼叫 `channel.ack(msg)` 前強制中斷，重啟第二個 worker 後會看到幾次 delivery、幾次實際通知副作用與幾筆資料表紀錄？

### 啟動與驗證

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-db.ps1 start
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-09-rabbit.ps1 start
npm.cmd run db:migrate
npm.cmd run test:stage-09
npm.cmd run experiment:stage-09
```

### 停止與重置

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-09-rabbit.ps1 stop
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-09-rabbit.ps1 reset
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-db.ps1 stop
```

### 實測結果

2026-12-09，Windows x64、Node.js `v26.13.0`、PostgreSQL `17.12`、RabbitMQ `4.4.1`（WSL2 Alpine `127.0.0.1:5679`）。每組連續建立 12 筆訂單，模擬通知耗時 120 ms。

| 比較項目 | 基準（同步通知） | 階段 9（RabbitMQ Confirm + 背景 Worker） | 變化 |
| --- | ---: | ---: | --- |
| 下單 API `p50` 延遲 | 137.89 ms | **5.55 ms** | **24.8× 更快** |
| 下單 API `p95` 延遲 | 141.74 ms | **9.97 ms** | **14.2× 更低** |
| 12 筆背景消化總耗時 | 全部阻塞於 HTTP | 1,404 ms（非同步完成，12 筆全數送達） | 延遲自關鍵路徑移除 |

**Worker 於 ACK 前崩潰 → 重送與去重實測**：

| 觀察指標 | 實測值 |
| --- | --- |
| 跨兩代 Worker 總投遞次數 (`deliveries`) | **2** |
| 第二代 Worker 收到 `msg.fields.redelivered` | **true** |
| 第二代 Worker 觸發去重 (`ON CONFLICT DO NOTHING`) | **true** |
| 實際通知供應商呼叫次數 (`providerCalls`) | **1** |
| `notifications` 資料表最終筆數 | **1** |

自動化測試：`test:stage-09`（2/2）全數通過。限制：本階段下單仍採「DB commit 後直接呼叫 RabbitMQ publish」的 Dual Write 模式；若進程在 commit 後、publish 前崩潰，事件將遺失（階段 10 專題解決）。

## 替代方案與取捨

| 方案 | 優點 | 缺點與風險 | 適用時機 |
| --- | --- | --- | --- |
| **本階段：RabbitMQ（AMQP）** | 成熟的工作佇列語義（ACK/NACK、prefetch、DLQ、routing key），單筆任務獨立確認。 | 不像 Kafka 內建長期有序 log 重播。 | 背景任務佇列、非同步通知、需精細重試與死信佇列（DLQ）的工作流。 |
| Apache Kafka / Redpanda | 極高吞吐量、分區有序、多 consumer group 可重複回放歷史事件。 | 維運重、無法對單一失敗訊息做非阻塞獨立 NACK（同 partition 易 head-of-line blocking）。 | 事件串流、審計日誌、分析管線與大量下游訂閱者。 |
| Redis Streams / BullMQ | 重用既有 Redis，減少一個基礎設施元件。 | 持久化與複製保證較專用 broker 弱（記憶體壓力與 failover 掉訊風險）。 | 已有 Redis、團隊規模小且可接受較輕量任務佇列時。 |
| PostgreSQL `SKIP LOCKED` Queue | 零新元件，且任務與業務資料天然同一 ACID 交易。 | 高吞吐輪詢會消耗主 DB IOPS 與 VACUUM 負擔。 | 中低吞吐量（每秒數百筆以下）或作為階段 10 Outbox 緩衝層。 |

### 技術決策紀錄（ADR 0009）

- **狀態**：已採用（階段 9）
- **新依賴理由**：導入 `amqplib`（及 `@types/amqplib`，0 已知漏洞）作為標準 AMQP 0-9-1 客戶端，支援 ConfirmChannel、durable queue、prefetch 與 manual ACK；以隔離 `rabbitmq:4-alpine` 容器綁定 `127.0.0.1:5679` 運行。
- **替代方案**：Redis Streams / BullMQ（少一個元件但工作佇列確認與隔離語義不同）；PostgreSQL 輪詢佇列（增加主 DB 負擔）。
- **風險與緩解**：RabbitMQ 重送會造成重複投遞，透過 PostgreSQL `notifications.event_id PRIMARY KEY` 去重；Dual Write 視窗將於階段 10 以 Transactional Outbox 徹底解決。

## 面試題

1. 某筆格式損毀或永遠失敗的毒丸訊息（Poison Pill）不斷被 `nack(msg, false, true)` 放回原佇列，會對系統造成什麼影響？你如何用 Dead Letter Exchange（DLX / DLQ）與重試次數上限處理？
2. 我們的去重寫法是先 `INSERT INTO notifications ... ON CONFLICT DO NOTHING`，成功才呼叫外部寄信 API。如果呼叫外部寄信 API 時發生 504 Timeout（實際上寄信商可能已寄出，也可能沒寄出），你會怎麼處理「漏寄」與「重寄」的取捨？
3. 為什麼需要同時開啟 **Durable Queue**、**Persistent Message (`deliveryMode: 2`)** 與 **Publisher Confirms** 才能降低 broker 重啟掉訊？只開其中一項有什麼漏洞？
4. 若下單尖峰每秒產生 2,000 筆事件，而寄信供應商限流每秒只能消化 100 筆（Backpressure），RabbitMQ 佇列會發生什麼事？系統應該監控哪些指標並採取什麼應對？
5. 說明本階段「DB Commit 後直接呼叫 `publishOrderCreated`」為何無法保證強一致，以及哪兩種失敗時序會導致「有單無訊」或「有訊無單」。

## 學習檢核

- [ ] 比較同步通知（120 ms 延遲）與 RabbitMQ 排隊下 `POST /api/orders` 的 p50 與 p95 延遲差距。
- [ ] 說出 worker 在「寫入去重表前崩潰」與「寫入去重表後、`ack()` 前崩潰」兩種情境下，訊息與通知表各自會呈現什麼狀態。
- [ ] 解釋 `prefetch(1)` 在多 worker 消費耗時不均任務時的作用。
- [ ] 指出 `src/api.ts` 中「DB commit 與 `publishOrderCreated` 分離」留下的故障窗口（Dual Write）。

## 原始檔案

想自己改程式或看完整內容時再開，建議在 `stage-09` 的 worktree 檢視。

- [`sql/migrations/004_notifications.sql`](../../sql/migrations/004_notifications.sql)：`notifications`、`notifications_order_id_idx`
- [`src/queue.ts`](../../src/queue.ts)：`createRabbitPublisher`、`startNotificationWorker`
- [`src/worker.ts`](../../src/worker.ts)：`startNotificationWorker`、`shutdown`
- [`src/api.ts`](../../src/api.ts)：`POST /orders`

關鍵檔案：[`src/queue.ts`](../../src/queue.ts)、[`src/worker.ts`](../../src/worker.ts)、[`sql/migrations/004_notifications.sql`](../../sql/migrations/004_notifications.sql)、[`scripts/stage-09-rabbit.ps1`](../../scripts/stage-09-rabbit.ps1)。

**參考來源**：[RabbitMQ Consumer Acknowledgements and Publisher Confirms](https://www.rabbitmq.com/docs/confirms) · [RabbitMQ Work Queues](https://www.rabbitmq.com/tutorials/tutorial-two-javascript)
