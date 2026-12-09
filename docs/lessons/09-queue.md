# 階段 9 · 佇列與非同步通知（RabbitMQ + Worker）

## 本階段搭配檔案

完整閱讀順序見 [學習指南](../learning-guide.md)。

**搭配文件**
- 架構：[09-queue.md](../architecture/09-queue.md)
- 實驗：[09-queue.md](../experiments/09-queue.md)
- 面試題：[09-queue.md](../interview/09-queue.md)
- ADR：[0009-rabbitmq-async-notifications.md](../adr/0009-rabbitmq-async-notifications.md)

**對照程式碼**（建議於 `stage-09` 檢視）
- [`sql/migrations/004_notifications.sql`](../../sql/migrations/004_notifications.sql)：`notifications`、`notifications_order_id_idx`
- [`src/queue.ts`](../../src/queue.ts)：`createRabbitPublisher`、`startNotificationWorker`
- [`src/worker.ts`](../../src/worker.ts)：`startNotificationWorker`、`shutdown`
- [`src/api.ts`](../../src/api.ts)：`POST /orders`

---

讀完 [階段 8](08-scaling.md) 後，API 已能水平擴展，但如果下單流程同步等待第三方通知服務（寄信、推播、SMS，耗時 100–500 ms 以上），整個 `POST /api/orders` 的回應時間與可用性都會被非關鍵副作用綁死。本階段導入 **RabbitMQ** 與背景 **Notification Worker**，透過 **Durable Queue**、**Publisher Confirms**、**Manual Consumer ACK** 與 **Idempotent Deduplication** 拆開下單與通知，並以刻意在 ACK 前中斷 worker 的隔離實驗驗證重送與去重。

| 術語 | 在此階段的用途 |
| --- | --- |
| Message Queue（RabbitMQ） | 在下單 API（Producer）與通知 Worker（Consumer）之間緩衝工作，解耦延遲與故障。 |
| Publisher Confirm | `ConfirmChannel` 等待 broker 確認已接收持久化訊息才算發布成功，避免無聲掉訊。 |
| Manual Acknowledgement (`noAck: false`) | Worker 完成通知與寫入後才呼叫 `channel.ack(msg)`；若中途崩潰，broker 自動重新派送（`redelivered: true`）。 |
| At-Least-Once Delivery | 佇列保證訊息至少送達一次，不保證恰好一次；因此 Consumer 必須具備冪等去重能力。 |
| Idempotent Consumer（去重） | 利用 `notifications(event_id PRIMARY KEY)` 搭配 `INSERT ... ON CONFLICT DO NOTHING`，重送時跳過重複副作用。 |
| Prefetch (`prefetch(1)`) | 限制每個 worker 同時僅領取 1 筆未確認訊息，避免慢 worker 囤積大量訊息（fair dispatch）。 |

## 技術原理與選擇理由

1. **為何不能把 `sendEmail()` 放在 `POST /api/orders` 同步路徑？**
   - 使用者只在意「訂單成立與庫存保留」；寄信慢 120 ms 或寄信服務短暫異常不應該讓結帳卡住或失敗。
   - 改為發布持久化事件 `{ eventId: "order-created:<orderId>", orderId, userId, createdAt }` 到 RabbitMQ durable queue 後立刻回 `201`，背景 worker 依自身速率消化。
2. **為何「手動 ACK + 去重表」缺一不可？**（[`src/queue.ts`](../../src/queue.ts)、[`sql/migrations/004_notifications.sql`](../../sql/migrations/004_notifications.sql)）
   - 若用 `autoAck: true`：worker 收到訊息還沒處理就崩潰 → 通知**永久遺失**（At-Most-Once）。
   - 若用 `noAck: false` 卻沒去重：worker 寄出通知後、呼叫 `ack()` 前崩潰 → RabbitMQ 重送 → 使用者收到**兩封重複通知**。
   - 本階段透過 `event_id PRIMARY KEY` 去重再執行通知副作用，確保即便發生重送（`deliveries = 2`, `redelivered = true`），實際通知副作用也只執行 **1 次**。
3. **本階段刻意保留的限制（引出階段 10）**：
   - `POST /api/orders` 目前是「先 commit PostgreSQL 交易，再 publish 到 RabbitMQ」（Dual Write）。如果程序剛好在這兩步之間崩潰，訂單已建立但訊息永遠沒送出——這就是階段 10 要用 **Transactional Outbox** 解決的分散式一致性問題！

## 替代方案與 Architecture Trade-offs

| 方案 | 優點 | 缺點與風險 | 適用時機 |
| --- | --- | --- | --- |
| **本階段：RabbitMQ（AMQP）** | 成熟的工作佇列語義（ACK/NACK、prefetch、DLQ、routing key），單筆任務獨立確認。 | 不像 Kafka 內建長期有序 log 重播。 | 背景任務佇列、非同步通知、需精細重試與死信佇列（DLQ）的工作流。 |
| Apache Kafka / Redpanda | 極高吞吐量、分區有序、多 consumer group 可重複回放歷史事件。 | 維運重、無法對單一失敗訊息做非阻塞獨立 NACK（同 partition 易 head-of-line blocking）。 | 事件串流、審計日誌、分析管線與大量下游訂閱者。 |
| Redis Streams / BullMQ | 重用既有 Redis，減少一個基礎設施元件。 | 持久化與複製保證較專用 broker 弱（記憶體壓力與 failover 掉訊風險）。 | 已有 Redis、團隊規模小且可接受較輕量任務佇列時。 |
| PostgreSQL `SKIP LOCKED` Queue | 零新元件，且任務與業務資料天然同一 ACID 交易。 | 高吞吐輪詢會消耗主 DB IOPS 與 VACUUM 負擔。 | 中低吞吐量（每秒數百筆以下）或作為階段 10 Outbox 緩衝層。 |

## 學習檢核

- [ ] 比較同步通知（120 ms 延遲）與 RabbitMQ 排隊下 `POST /api/orders` 的 p50 與 p95 延遲差距。
- [ ] 說出 worker 在「寫入去重表前崩潰」與「寫入去重表後、`ack()` 前崩潰」兩種情境下，訊息與通知表各自會呈現什麼狀態。
- [ ] 解釋 `prefetch(1)` 在多 worker 消費耗時不均任務時的作用。
- [ ] 指出 `src/api.ts` 中「DB commit 與 `publishOrderCreated` 分離」留下的故障窗口（Dual Write）。

依 [階段 9 實驗](../experiments/09-queue.md) 操作觀察，再挑戰 [階段 9 面試題](../interview/09-queue.md)。

**參考來源**：[RabbitMQ Consumer Acknowledgements and Publisher Confirms](https://www.rabbitmq.com/docs/confirms) · [RabbitMQ Work Queues](https://www.rabbitmq.com/tutorials/tutorial-two-javascript)
