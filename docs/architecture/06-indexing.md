# 階段 6 · 效能與索引架構

## 功能與非功能需求

- **功能需求**：`GET /api/orders` 支援選填查詢參數 `status`（`pending` | `paid` | `cancelled`），無效值回 `400 invalid_request`，並透過 `003_indexes.sql` 建立複合索引 `(user_id, id)` 與 `(user_id, status, id)`。
- **非功能需求**：本機服務入口 `127.0.0.1:3006`；於 50,000 筆訂單基準下消除 `orders` 全表掃描，顯著降低 `GET /api/orders?status=pending&limit=20` 的 p95 延遲並提升吞吐量，維持 `0%` 錯誤率；同時量化寫入延遲與索引儲存成本。

```mermaid
flowchart LR
    K6["k6 Load Generator (10 VUs, 5s)"] --> API["Express GET /api/orders?status=pending&limit=20"]
    API --> CTE["CTE page_orders (LIMIT 21)"]
    CTE -->|索引前: Seq Scan + Sort| Table[(orders 50k rows)]
    CTE -->|索引後: Index Only / Index Scan| Idx["B-Tree (user_id, status, id)"]
    Idx --> Join["LEFT JOIN order_items (PK order_id, product_id)"]
    Join --> API
```

關鍵檔案：[`sql/migrations/003_indexes.sql`](../../sql/migrations/003_indexes.sql)、[`src/catalog.ts`](../../src/catalog.ts)、[`experiments/stage-06-indexing.mjs`](../../experiments/stage-06-indexing.mjs)、[`experiments/stage-06-k6.js`](../../experiments/stage-06-k6.js)。
