# 階段 10 · 分散式一致性架構

## 功能與非功能需求

- **功能需求**：`POST /api/orders` 支援 `Idempotency-Key` 標頭（回放附 `X-Idempotent-Replay: true`）；新增 `POST /api/orders/:id/pay` 寫入 `outbox_events` 並回傳 `202 Accepted`；實作 Outbox Relay（`FOR UPDATE SKIP LOCKED`）與冪等 Payment Consumer（支援成功結算 `paid` 與失敗 Saga 補償 `cancelled` + 歸還庫存）。
- **非功能需求**：本機 HTTP 入口 `127.0.0.1:3010`；在 DB Commit 與 Broker Publish 之間或 Relay 更新狀態前發生崩潰時，零事件遺失、零重複扣款、零庫存洩漏。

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

關鍵檔案：[`src/outbox.ts`](../../src/outbox.ts)、[`src/catalog.ts`](../../src/catalog.ts)、[`sql/migrations/005_outbox_and_payments.sql`](../../sql/migrations/005_outbox_and_payments.sql)。
