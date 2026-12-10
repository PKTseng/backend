# 階段 10 · 分散式一致性（Idempotency、Transactional Outbox 與 Saga 補償）

> 這份講義已併入本階段的架構、實驗、面試題與技術決策，從頭讀到尾即可。內文程式碼摘自 `stage-10`，「…」代表省略的部分。程式檔連結開啟的是 `main` 最終版，只在想看完整檔案時才需要點。

讀完 [階段 9](09-queue.md) 後，我們發現單純「先 Commit PostgreSQL，再 Publish 到 RabbitMQ」屬於 **Dual Write（雙重寫入）**：只要進程剛好在兩者之間崩潰，訂單已成立但事件永久遺失；此外，網路逾時重送 `POST /api/orders` 會重複建單扣庫存。本階段沿用 PostgreSQL 與 RabbitMQ，導入 **HTTP `Idempotency-Key`**、**Transactional Outbox Pattern** 與 **Saga Compensation（付款失敗補償退庫存）**，在沒有兩階段提交（2PC）的情況下實現可驗證的最終一致性。

| 術語 | 在此階段的用途 |
| --- | --- |
| Dual Write Problem | 跨越兩個獨立系統（PG + RabbitMQ）各自寫入，沒有共同交易原子性，中間崩潰會導致狀態永久不一致。 |
| `Idempotency-Key` | Client 帶上唯一鍵重試 `POST /api/orders`，伺服器在同一交易內查寫 `idempotency_keys`，重送直接回傳原訂單不重複扣庫存。 |
| Transactional Outbox | 在同一個 PostgreSQL ACID 交易內同時鎖定／更新業務表並寫入 `outbox_events`，由背景 Relay 輪詢發布至 RabbitMQ。 |
| `FOR UPDATE SKIP LOCKED` | 允許多個 Relay 實例併發抓取尚未發布的 outbox 列而不互相阻塞或重複搶同一列。 |
| Eventual Consistency Window | 從 `POST /api/orders/:id/pay` 寫入 outbox 到 Consumer 完成付款結算之間的時間差。 |
| Saga Compensation | 付款失敗時無法對已提交的下單交易執行 SQL `ROLLBACK`，改由反向補償交易把訂單改為 `cancelled` 並把庫存加回。 |

## 需求與架構

- **功能需求**：`POST /api/orders` 支援 `Idempotency-Key` 標頭（回放附 `X-Idempotent-Replay: true`）；新增 `POST /api/orders/:id/pay` 寫入 `outbox_events` 並回傳 `202 Accepted`；實作 Outbox Relay（`FOR UPDATE SKIP LOCKED`）與冪等 Payment Consumer（支援成功結算 `paid` 與失敗 Saga 補償 `cancelled` + 歸還庫存）。
- **非功能需求**：本機 HTTP 入口 `127.0.0.1:3010`；在 DB Commit 與 Broker Publish 之間或 Relay 更新狀態前發生崩潰時，零事件遺失、零重複扣款、零庫存洩漏。

## 請求流程

```mermaid
sequenceDiagram
    participant C as Client
    participant API as Express API
    participant PG as PostgreSQL (orders + outbox_events + payments)
    participant Relay as Outbox Relay
    participant RMQ as RabbitMQ (order.payments)
    participant Pay as Payment Consumer

    C->>API: POST /api/orders/:id/pay
    API->>PG: BEGIN; Lock order; INSERT outbox_events; COMMIT
    API-->>C: 202 Accepted (payment_pending)
    Note over API,Relay: 即使 API 此刻崩潰，outbox_events 已安全持久化
    Relay->>PG: SELECT ... WHERE published_at IS NULL FOR UPDATE SKIP LOCKED
    Relay->>RMQ: ConfirmChannel Publish (event_id)
    Relay->>PG: UPDATE outbox_events SET published_at = now()
    RMQ->>Pay: Deliver payment.requested (noAck=false)
    Pay->>PG: BEGIN; INSERT payments ON CONFLICT DO NOTHING;<br/>成功→orders=paid / 失敗→orders=cancelled+還庫存; COMMIT
    Pay->>RMQ: manual ACK
```

## 技術原理與程式碼

### 1. 為何 Transactional Outbox 徹底消滅 Dual Write？

- `POST /api/orders/:id/pay` 在單一 PostgreSQL 交易中驗證訂單為 `pending`，並以 `ON CONFLICT (event_id) DO NOTHING` 寫入 `outbox_events`。交易成功則事件必落盤，交易失敗則兩邊都不留痕跡。
- 即使 API 進程在回傳 `202` 前崩潰，重啟後的 Relay 仍會從 `outbox_events WHERE published_at IS NULL` 撈出事件並發布至 RabbitMQ。
- 若 Relay 在送進 RabbitMQ 後、更新 `published_at` 前崩潰，下次重啟會再送一次（At-Least-Once）；下游 Consumer 透過 `payments.event_id PRIMARY KEY` 去重，確保只結算或補償一次。

**[`sql/migrations/005_outbox_and_payments.sql`](../../sql/migrations/005_outbox_and_payments.sql)**：冪等鍵表、未發布 partial index 與付款去重表。

```sql
CREATE TABLE idempotency_keys (
    user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    idempotency_key text NOT NULL,
    order_id integer NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    response_body jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, idempotency_key)
);

CREATE TABLE outbox_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    event_id text NOT NULL UNIQUE,
    aggregate_id integer NOT NULL,
    event_type text NOT NULL,
    payload jsonb NOT NULL,
    published_at timestamptz,
    attempts integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX outbox_events_unpublished_idx ON outbox_events (id) WHERE published_at IS NULL;

CREATE TABLE payments (
    event_id text PRIMARY KEY,
    order_id integer NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
    amount_cents integer NOT NULL CHECK (amount_cents >= 0),
    status text NOT NULL CHECK (status IN ('succeeded', 'failed')),
    processed_at timestamptz NOT NULL DEFAULT now()
);
```

**[`src/outbox.ts`](../../src/outbox.ts)**：付款請求與 Outbox 事件寫在同一個交易。

```ts
export async function requestOrderPayment(
  database: Database,
  orderId: number,
  userId: number,
  simulateFailure = false,
): Promise<RequestPaymentResult> {
  return withTransaction(database, async (tx) => {
    const { rows: locked } = await tx.query<{ id: number; userId: number; status: string }>(
      `SELECT id, user_id AS "userId", status FROM orders WHERE id = $1 FOR UPDATE`,
      [orderId],
    );
    const order = locked[0];
    if (!order) return { outcome: "not_found" };
    if (order.userId !== userId) return { outcome: "forbidden" };
    if (order.status !== "pending") return { outcome: "not_payable" };

    const { rows: [totals] } = await tx.query<{ amountCents: number }>(
      `SELECT COALESCE(sum(quantity * unit_price_cents), 0)::int AS "amountCents"
       FROM order_items WHERE order_id = $1`,
      [orderId],
    );

    const eventId = `payment-requested:${orderId}`;
    const payload: PaymentRequestedPayload = {
      eventId,
      orderId,
      userId,
      amountCents: totals.amountCents,
      simulateFailure,
    };

    await tx.query(
      `INSERT INTO outbox_events (event_id, aggregate_id, event_type, payload)
       VALUES ($1, $2, 'payment.requested', $3::jsonb)
       ON CONFLICT (event_id) DO NOTHING`,
      [eventId, orderId, JSON.stringify(payload)],
    );

    return { outcome: "accepted", orderId, eventId, amountCents: totals.amountCents };
  });
}
```

**[`src/outbox.ts`](../../src/outbox.ts)**：Relay 以 `FOR UPDATE SKIP LOCKED` 撈出未發布事件，送出後才標記 `published_at`。

```ts
try {
  await withTransaction(database, async (tx) => {
    const { rows } = await tx.query<{ id: string; eventId: string; payload: PaymentRequestedPayload }>(
      `SELECT id, event_id AS "eventId", payload
       FROM outbox_events
       WHERE published_at IS NULL
       ORDER BY id
       LIMIT $1
       FOR UPDATE SKIP LOCKED`,
      [batchSize],
    );

    for (const row of rows) {
      const buffer = Buffer.from(JSON.stringify(row.payload), "utf8");
      await new Promise<void>((resolve, reject) => {
        channel.sendToQueue(
          queue,
          buffer,
          { persistent: true, contentType: "application/json", messageId: row.eventId },
          (err) => (err ? reject(err) : resolve()),
        );
      });
      relayed++;

      if (options?.crashBeforeMarkPublished) {
        crashedBeforeMark = true;
        throw new Error("SIMULATED_RELAY_CRASH_AFTER_PUBLISH");
      }

      await tx.query(
        `UPDATE outbox_events SET published_at = now(), attempts = attempts + 1 WHERE id = $1`,
        [row.id],
      );
    }
  });
```

**[`src/api.ts`](../../src/api.ts)**：`202 Accepted` 非同步付款端點。

```ts
router.post("/orders/:id/pay", authenticate, async (req, res) => {
  const id = parseInteger(req.params.id, 1, MAX_SQL_INTEGER);
  if (id === undefined) {
    res.status(400).json({ error: "invalid_request" });
    return;
  }
  const simulateFailure = req.query.simulateFailure === "true";
  const authUser = getAuthUser(res);
  const result = await requestOrderPayment(database, id, authUser.id, simulateFailure);
  if (result.outcome === "not_found") {
    res.status(404).json({ error: "not_found" });
    return;
  }
  if (result.outcome === "forbidden") {
    res.status(403).json({ error: "forbidden" });
    return;
  }
  if (result.outcome === "not_payable") {
    res.status(409).json({ error: "order_not_payable" });
    return;
  }
  res.status(202).json({
    orderId: result.orderId,
    eventId: result.eventId,
    amountCents: result.amountCents,
    status: "payment_pending",
  });
});
```

### 2. 付款失敗的 Saga 補償交易

- 當模擬付款回報失敗（`simulateFailure=true`），Consumer 在單一 PostgreSQL 交易內同時記錄 `payments(status='failed')`、將 `orders.status` 轉為 `'cancelled'`，並將 `order_items` 預扣的數量全數補回 `inventory.available`。

**[`src/outbox.ts`](../../src/outbox.ts)**：去重結算，以及付款失敗時取消訂單並退庫存的補償。

```ts
const handleMessage = async (msg: ConsumeMessage | null) => {
  if (!msg || closed) return;
  stats.deliveries++;
  const payload = JSON.parse(msg.content.toString("utf8")) as PaymentRequestedPayload;

  try {
    const outcome = await withTransaction(database, async (tx) => {
      const paymentStatus = payload.simulateFailure ? "failed" : "succeeded";
      const { rowCount } = await tx.query(
        `INSERT INTO payments (event_id, order_id, amount_cents, status)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (event_id) DO NOTHING`,
        [payload.eventId, payload.orderId, payload.amountCents, paymentStatus],
      );
      if (rowCount === 0) {
        return "deduplicated" as const;
      }

      const { rows: [order] } = await tx.query<{ status: string }>(
        `SELECT status FROM orders WHERE id = $1 FOR UPDATE`,
        [payload.orderId],
      );
      if (!order || order.status !== "pending") {
        return "deduplicated" as const;
      }

      if (payload.simulateFailure) {
        // Saga Compensation: mark order cancelled and restore reserved inventory.
        await tx.query(`UPDATE orders SET status = 'cancelled' WHERE id = $1`, [payload.orderId]);
        const { rows: items } = await tx.query<{ productId: number; quantity: number }>(
          `SELECT product_id AS "productId", quantity FROM order_items WHERE order_id = $1 ORDER BY product_id`,
          [payload.orderId],
        );
        for (const item of items) {
          await tx.query(
            `UPDATE inventory SET available = available + $2 WHERE product_id = $1`,
            [item.productId, item.quantity],
          );
        }
        return "compensated" as const;
      }

      await tx.query(`UPDATE orders SET status = 'paid' WHERE id = $1`, [payload.orderId]);
      return "succeeded" as const;
    });

    if (outcome === "deduplicated") stats.deduplicated++;
    else if (outcome === "compensated") stats.compensated++;
    else stats.succeeded++;

    options?.onProcessed?.(payload, outcome);
    if (!closed) channel.ack(msg);
  } catch {
    if (!closed) channel.nack(msg, false, true);
  }
};
```

### 3. HTTP 層 `Idempotency-Key` 防護

- 在 `createSingleItemOrder` 交易一開始以 `pg_advisory_xact_lock(hashtext(key), userId)` 序列化同一使用者同一鍵的併發重試，查到已存在記錄直接回傳原 `response_body` 並標記 `X-Idempotent-Replay: true`。

**[`src/catalog.ts`](../../src/catalog.ts)**：同一交易內以 `pg_advisory_xact_lock` 與 `idempotency_keys` 阻擋重試重複建單，省略的中段與階段 5 相同。

```ts
export async function createSingleItemOrder(
  database: CatalogDatabase,
  input: CreateOrder,
): Promise<CreateOrderResult> {
  return withTransaction(database, async (tx) => {
    if (input.idempotencyKey) {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext($1), $2)", [input.idempotencyKey, input.userId]);
      const { rows: existing } = await tx.query<{ responseBody: Order }>(
        `SELECT response_body AS "responseBody"
         FROM idempotency_keys
         WHERE user_id = $1 AND idempotency_key = $2`,
        [input.userId, input.idempotencyKey],
      );
      if (existing[0]) {
        return { outcome: "created", order: existing[0].responseBody, replayed: true };
      }
    }

    // …

    const order: Order = {
      id: createdOrder.id,
      userId: createdOrder.userId,
      status: createdOrder.status,
      items: insertedItems,
    };

    if (input.idempotencyKey) {
      await tx.query(
        `INSERT INTO idempotency_keys (user_id, idempotency_key, order_id, response_body)
         VALUES ($1, $2, $3, $4::jsonb)`,
        [input.userId, input.idempotencyKey, order.id, JSON.stringify(order)],
      );
    }

    return { outcome: "created", order, replayed: false };
  });
}
```

**[`src/api.ts`](../../src/api.ts)**：讀取 `Idempotency-Key`，回放時附上 `X-Idempotent-Replay`。

```ts
const rawKey = req.headers["idempotency-key"];
let idempotencyKey: string | undefined;
if (rawKey !== undefined) {
  if (typeof rawKey !== "string" || rawKey.trim().length < 1 || rawKey.trim().length > 128) {
    res.status(400).json({ error: "invalid_request" });
    return;
  }
  idempotencyKey = rawKey.trim();
}

const authUser = getAuthUser(res);
const result = await createSingleItemOrder(database, {
  userId: authUser.id,
  productId: input.productId,
  quantity: input.quantity,
  idempotencyKey,
});

// …

if (result.replayed) {
  res.setHeader("X-Idempotent-Replay", "true");
  res.location(`/api/orders/${result.order.id}`).status(201).json(result.order);
  return;
}
```

## 動手做實驗

使用 [階段 checkout](../stage-operations.md) 選擇 `stage-10`。沿用本機隔離的 PostgreSQL 17.12（`127.0.0.1:55432`）與 WSL2 Alpine RabbitMQ 4.4.1（`127.0.0.1:5679`），HTTP 入口隔離於 `127.0.0.1:3010`。

### 先預測

先預測：
1. 連續發送 3 次帶相同 `Idempotency-Key` 的 `POST /api/orders`（每次買 3 件，初始庫存 20），最終會建立幾筆訂單、剩餘多少庫存？
2. 若在 DB Commit 與送訊息之間崩潰，直接發布（Dual Write）與 Transactional Outbox 的訂單最終狀態分別是什麼？
3. 模擬付款失敗時，庫存會不會自動從預扣狀態歸還？

### 啟動與驗證

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-db.ps1 start
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-09-rabbit.ps1 start
npm.cmd run db:migrate
npm.cmd run test:stage-10
npm.cmd run experiment:stage-10
```

### 停止與重置

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-09-rabbit.ps1 reset
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-db.ps1 stop
```

### 實測結果

2026-12-09，Windows x64、Node.js `v26.13.0`、PostgreSQL `17.12`、RabbitMQ `4.4.1`（WSL2 Alpine `127.0.0.1:5679`）。

| 實驗情境 | 基準（Dual Write / 無冪等） | 階段 10（`Idempotency-Key` + Transactional Outbox + Saga） |
| --- | --- | --- |
| 3 次重送相同 `POST /api/orders`（qty 3，庫存 20） | 無冪等保護會重複建單與扣庫存 | 全回 `201` 同訂單 ID（第 2–3 次 `X-Idempotent-Replay: true`），庫存精準扣一次剩 **17** |
| DB Commit 後、Publish 前崩潰 | 訂單永遠卡在 `pending`，`payments = 0`（**事件遺失**） | `outbox_events` 保留 1 筆未發布列；Relay 補送後訂單結算 `paid`、`payments = 1`，最終一致視窗 **309 ms** |
| Relay 發布後、更新 `published_at` 前崩潰 | — | 重送 2 次投遞，Consumer `deduplicated = 1`，僅結算 1 次 |
| 模擬付款失敗（Order 5，預扣 4 件） | — | 庫存 `13 → 9 → 13` 精準補償復原，`order.status = cancelled`、`payment.status = failed` |

自動化測試：`test:stage-10`（3/3）全數通過。限制：本實驗之付款處理器為本機模擬，真實第三方金流若發生網路逾時無回應，仍需搭配對帳作業（reconciliation）與查詢交易狀態 API 才能確定最終扣款結果。

## 替代方案與取捨

| 方案 | 優點 | 缺點與風險 | 適用時機 |
| --- | --- | --- | --- |
| **本階段：Polling Transactional Outbox + Idempotent Consumer** | 僅依賴既有 PostgreSQL + RabbitMQ，無需額外 CDC 基礎設施，容錯語義清晰。 | 輪詢有輕微延遲（毫秒～秒級）與額外 DB 查詢；Outbox 表需定期清理歸檔。 | 大多數需要可靠事件發布與最終一致性的後端系統。 |
| CDC Outbox（Debezium 讀 PostgreSQL WAL） | 近即時、不輪詢主表、降低主庫讀取壓力。 | 需維運 Debezium / Kafka Connect 與 replication slot（slot 堆積恐撐爆 WAL 磁碟）。 | 高吞吐、對事件延遲敏感且已有 CDC 團隊支援時。 |
| 2PC / XA Distributed Transaction | 提供跨系統強一致性（All-or-Nothing）。 | 協調者單點、鎖持有時間長、RabbitMQ 與外部金流 API 不支援 XA。 | 極少數傳統同構資料庫跨庫交易。 |
| Orchestrated Saga（Temporal / Step Functions） | 複雜多步驟流程視覺化、內建計時器與狀態追蹤。 | 引入重型工作流引擎與學習成本。 | 跨 5 個以上微服務的長時程業務流程（如機票＋飯店＋租車）。 |

### 技術決策紀錄（ADR 0010）

- **狀態**：已採用（階段 10）
- **決策**：在既有 PostgreSQL 增設 `idempotency_keys`、`outbox_events`（含未發布 partial index）與 `payments` 三張表；沿用 RabbitMQ 作為傳輸佇列，零新增第三方依賴。
- **理由**：以單一 PostgreSQL ACID 交易消除 Dual Write 故障視窗，透過 `FOR UPDATE SKIP LOCKED` 支援多 Relay 水平擴展，並用補償交易確保付款失敗時庫存精準歸還。
- **取捨**：從下單付款到最終結算存在可量測之最終一致性視窗；高吞吐場景下需定期歸檔或分區裁剪 `outbox_events`。

## 面試題

1. 客戶端用同一個 `Idempotency-Key` 第一次送 `{productId: 1, quantity: 2}`，第二次卻誤改參數送 `{productId: 1, quantity: 5}`。進階實作中，伺服器應該直接回傳第一次結果，還是比對 request payload fingerprint 回 `422/409`？為什麼？
2. `outbox_events` 表每天累積 500 萬筆已發布事件，不清理會發生什麼事？你會用 `DELETE`、Partial Index 還是按日分區（`DROP TABLE` partition）維護它？
3. 在我們的 Saga 補償裡，如果使用者在付款事件還在佇列排隊的同時按下「取消訂單」，可能出現 `cancelOrder` 與 `paymentConsumer` 同時搶改同一筆訂單的競爭。我們的 SQL 如何靠 `SELECT ... FOR UPDATE` 與 `status === 'pending'` 檢查守住最終狀態？若是金流已扣款成功才收到取消，該怎麼處理？
4. 若外部第三方金流支援自己的 `Idempotency-Key`，為何我們還要在自己資料庫維持 `payments.event_id PRIMARY KEY`？
5. 比較 Transactional Outbox（Polling）與 Debezium CDC 在「延遲」、「主資料庫負載」、「事件順序保證」與「運維風險」四個面向的取捨。

## 學習檢核

- [ ] 解釋為何在 Relay「發布成功後、`UPDATE outbox_events SET published_at = now()` 前」崩潰，仍不會造成重複扣款或重複補庫存。
- [ ] 對比階段 5 的「SQL `ROLLBACK`」與本階段的「Saga 補償交易」，說明何時無法再用 SQL `ROLLBACK`。
- [ ] 送出 3 次帶相同 `Idempotency-Key` 的 `POST /api/orders`，確認只產生 1 筆訂單、庫存只扣 1 次。

## 原始檔案

想自己改程式或看完整內容時再開，建議在 `stage-10` 的 worktree 檢視。

- [`sql/migrations/005_outbox_and_payments.sql`](../../sql/migrations/005_outbox_and_payments.sql)：`idempotency_keys`、`outbox_events`、`outbox_events_unpublished_idx`、`payments`
- [`src/catalog.ts`](../../src/catalog.ts)：`createSingleItemOrder`
- [`src/outbox.ts`](../../src/outbox.ts)：`requestOrderPayment`、`relayOutboxBatch`、`startPaymentConsumer`
- [`src/api.ts`](../../src/api.ts)：`POST /orders`、`POST /orders/:id/pay`

關鍵檔案：[`src/outbox.ts`](../../src/outbox.ts)、[`src/catalog.ts`](../../src/catalog.ts)、[`sql/migrations/005_outbox_and_payments.sql`](../../sql/migrations/005_outbox_and_payments.sql)。

**參考來源**：[AWS Transactional Outbox Pattern](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html) · [Stripe Idempotent Requests](https://docs.stripe.com/api/idempotent_requests)
