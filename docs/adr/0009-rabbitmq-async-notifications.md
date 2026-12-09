# ADR 0009：導入 RabbitMQ 4 與 `amqplib` 解耦下單與非同步通知

- **狀態**：已採用（階段 9）
- **新依賴理由**：導入 `amqplib`（及 `@types/amqplib`，0 已知漏洞）作為標準 AMQP 0-9-1 客戶端，支援 ConfirmChannel、durable queue、prefetch 與 manual ACK；以隔離 `rabbitmq:4-alpine` 容器綁定 `127.0.0.1:5679` 運行。
- **替代方案**：Redis Streams / BullMQ（少一個元件但工作佇列確認與隔離語義不同）；PostgreSQL 輪詢佇列（增加主 DB 負擔）。
- **風險與緩解**：RabbitMQ 重送會造成重複投遞，透過 PostgreSQL `notifications.event_id PRIMARY KEY` 去重；Dual Write 視窗將於階段 10 以 Transactional Outbox 徹底解決。
