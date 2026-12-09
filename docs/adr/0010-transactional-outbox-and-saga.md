# ADR 0010：以 PostgreSQL Transactional Outbox、`Idempotency-Key` 與 Saga 補償實現最終一致性

- **狀態**：已採用（階段 10）
- **決策**：在既有 PostgreSQL 增設 `idempotency_keys`、`outbox_events`（含未發布 partial index）與 `payments` 三張表；沿用 RabbitMQ 作為傳輸佇列，零新增第三方依賴。
- **理由**：以單一 PostgreSQL ACID 交易消除 Dual Write 故障視窗，透過 `FOR UPDATE SKIP LOCKED` 支援多 Relay 水平擴展，並用補償交易確保付款失敗時庫存精準歸還。
- **取捨**：從下單付款到最終結算存在可量測之最終一致性視窗；高吞吐場景下需定期歸檔或分區裁剪 `outbox_events`。
