# 階段 10 · 分散式一致性（Idempotency、Transactional Outbox 與 Saga 補償）

## 本階段搭配檔案

完整閱讀順序見 [學習指南](../learning-guide.md)。

**搭配文件**
- 架構：[10-outbox.md](../architecture/10-outbox.md)
- 實驗：[10-outbox.md](../experiments/10-outbox.md)
- 面試題：[10-outbox.md](../interview/10-outbox.md)
- ADR：[0010-transactional-outbox-and-saga.md](../adr/0010-transactional-outbox-and-saga.md)

**對照程式碼**（建議於 `stage-10` 檢視）
- [`sql/migrations/005_outbox_and_payments.sql`](../../sql/migrations/005_outbox_and_payments.sql)：`idempotency_keys`、`outbox_events`、`outbox_events_unpublished_idx`、`payments`
- [`src/catalog.ts`](../../src/catalog.ts)：`createSingleItemOrder`
- [`src/outbox.ts`](../../src/outbox.ts)：`requestOrderPayment`、`relayOutboxBatch`、`startPaymentConsumer`
- [`src/api.ts`](../../src/api.ts)：`POST /orders`、`POST /orders/:id/pay`

---

讀完 [階段 9](09-queue.md) 後，我們發現單純「先 Commit PostgreSQL，再 Publish 到 RabbitMQ」屬於 **Dual Write（雙重寫入）**：只要進程剛好在兩者之間崩潰，訂單已成立但事件永久遺失；此外，網路逾時重送 `POST /api/orders` 會重複建單扣庫存。本階段沿用 PostgreSQL 與 RabbitMQ，導入 **HTTP `Idempotency-Key`**、**Transactional Outbox Pattern** 與 **Saga Compensation（付款失敗補償退庫存）**，在沒有兩階段提交（2PC）的情況下實現可驗證的最終一致性。

| 術語 | 在此階段的用途 |
| --- | --- |
| Dual Write Problem | 跨越兩個獨立系統（PG + RabbitMQ）各自寫入，沒有共同交易原子性，中間崩潰會導致狀態永久不一致。 |
| `Idempotency-Key` | Client 帶上唯一鍵重試 `POST /api/orders`，伺服器在同一交易內查寫 `idempotency_keys`，重送直接回傳原訂單不重複扣庫存。 |
| Transactional Outbox | 在同一個 PostgreSQL ACID 交易內同時鎖定／更新業務表並寫入 `outbox_events`，由背景 Relay 輪詢發布至 RabbitMQ。 |
| `FOR UPDATE SKIP LOCKED` | 允許多個 Relay 實例併發抓取尚未發布的 outbox 列而不互相阻塞或重複搶同一列。 |
| Eventual Consistency Window | 從 `POST /api/orders/:id/pay` 寫入 outbox 到 Consumer 完成付款結算之間的時間差。 |
| Saga Compensation | 付款失敗時無法對已提交的下單交易執行 SQL `ROLLBACK`，改由反向補償交易把訂單改為 `cancelled` 並把庫存加回。 |

## 技術原理與選擇理由

1. **為何 Transactional Outbox 徹底消滅 Dual Write？**（[`src/outbox.ts`](../../src/outbox.ts)、[`sql/migrations/005_outbox_and_payments.sql`](../../sql/migrations/005_outbox_and_payments.sql)）
   - `POST /api/orders/:id/pay` 在單一 PostgreSQL 交易中驗證訂單為 `pending`，並以 `ON CONFLICT (event_id) DO NOTHING` 寫入 `outbox_events`。交易成功則事件必落盤，交易失敗則兩邊都不留痕跡。
   - 即使 API 進程在回傳 `202` 前崩潰，重啟後的 Relay 仍會從 `outbox_events WHERE published_at IS NULL` 撈出事件並發布至 RabbitMQ。
   - 若 Relay 在送進 RabbitMQ 後、更新 `published_at` 前崩潰，下次重啟會再送一次（At-Least-Once）；下游 Consumer 透過 `payments.event_id PRIMARY KEY` 去重，確保只結算或補償一次。
2. **付款失敗的 Saga 補償交易**：
   - 當模擬付款回報失敗（`simulateFailure=true`），Consumer 在單一 PostgreSQL 交易內同時記錄 `payments(status='failed')`、將 `orders.status` 轉為 `'cancelled'`，並將 `order_items` 預扣的數量全數補回 `inventory.available`。
3. **HTTP 層 `Idempotency-Key` 防護**：
   - 在 `createSingleItemOrder` 交易一開始以 `pg_advisory_xact_lock(hashtext(key), userId)` 序列化同一使用者同一鍵的併發重試，查到已存在記錄直接回傳原 `response_body` 並標記 `X-Idempotent-Replay: true`。

## 替代方案與 Architecture Trade-offs

| 方案 | 優點 | 缺點與風險 | 適用時機 |
| --- | --- | --- | --- |
| **本階段：Polling Transactional Outbox + Idempotent Consumer** | 僅依賴既有 PostgreSQL + RabbitMQ，無需額外 CDC 基礎設施，容錯語義清晰。 | 輪詢有輕微延遲（毫秒～秒級）與額外 DB 查詢；Outbox 表需定期清理歸檔。 | 大多數需要可靠事件發布與最終一致性的後端系統。 |
| CDC Outbox（Debezium 讀 PostgreSQL WAL） | 近即時、不輪詢主表、降低主庫讀取壓力。 | 需維運 Debezium / Kafka Connect 與 replication slot（slot 堆積恐撐爆 WAL 磁碟）。 | 高吞吐、對事件延遲敏感且已有 CDC 團隊支援時。 |
| 2PC / XA Distributed Transaction | 提供跨系統強一致性（All-or-Nothing）。 | 協調者單點、鎖持有時間長、RabbitMQ 與外部金流 API 不支援 XA。 | 極少數傳統同構資料庫跨庫交易。 |
| Orchestrated Saga（Temporal / Step Functions） | 複雜多步驟流程視覺化、內建計時器與狀態追蹤。 | 引入重型工作流引擎與學習成本。 | 跨 5 個以上微服務的長時程業務流程（如機票＋飯店＋租車）。 |

## 學習檢核

- [ ] 解釋為何在 Relay「發布成功後、`UPDATE outbox_events SET published_at = now()` 前」崩潰，仍不會造成重複扣款或重複補庫存。
- [ ] 對比階段 5 的「SQL `ROLLBACK`」與本階段的「Saga 補償交易」，說明何時無法再用 SQL `ROLLBACK`。
- [ ] 送出 3 次帶相同 `Idempotency-Key` 的 `POST /api/orders`，確認只產生 1 筆訂單、庫存只扣 1 次。

依 [階段 10 實驗](../experiments/10-outbox.md) 實測驗證，並回答 [階段 10 面試題](../interview/10-outbox.md)。

**參考來源**：[AWS Transactional Outbox Pattern](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html) · [Stripe Idempotent Requests](https://docs.stripe.com/api/idempotent_requests)
