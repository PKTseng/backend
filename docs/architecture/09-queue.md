# 階段 9 · 佇列與非同步通知架構

## 功能與非功能需求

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

關鍵檔案：[`src/queue.ts`](../../src/queue.ts)、[`src/worker.ts`](../../src/worker.ts)、[`sql/migrations/004_notifications.sql`](../../sql/migrations/004_notifications.sql)、[`scripts/stage-09-rabbit.ps1`](../../scripts/stage-09-rabbit.ps1)。
