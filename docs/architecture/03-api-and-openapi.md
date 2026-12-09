# 階段 3 · API 架構與 Request Lifecycle

## 功能與非功能需求

| 操作 | 契約 |
| --- | --- |
| `GET /api/products?limit&afterId` | `200` 回傳依商品 ID 遞增排列的 `{items, nextAfterId}`。缺少庫存資料時 `available` 為 `0`。 |
| `GET /api/orders/:id` | `200` 回傳 `{id, userId, status, items}`，查無 ID 時回 `404`。 |
| `POST /api/orders` | 以 `{userId, productId, quantity}` 建立一筆 `pending` 訂單和一筆明細。成功回 `201`、相對 `Location` 與訂單 JSON。查無 user 或 product 時回 `404`。 |
| `GET /openapi.json` | `200` 回傳機器可讀的 OpenAPI 3.1 契約。 |

本機 listener 使用 `127.0.0.1:3003`。沿用 `/health`、`/echo`、`X-Request-Id` 和 `{error}` 格式。無效輸入、超過 body 上限、媒體類型不符和意外錯誤分別回 `400`、`413`、`415`、`500`。寫入使用參數化 SQL，讀取每頁有上限，建立訂單保留當下商品單價。此階段使用範例帳號讀寫，身分和所有權檢查在階段 4，庫存預留在階段 5。

```mermaid
flowchart LR
    Client[本機 HTTP client] --> App[Express 與 Request ID]
    App --> Router[API route 與輸入驗證]
    Router --> Queries[參數化 SQL]
    Queries --> Pool[pg pool]
    Pool --> DB[(本機 PostgreSQL)]
    App --> Contract[OpenAPI JSON]
    Router --> Errors[錯誤處理]
```

## 建立訂單流程

1. Express 產生 request ID。JSON middleware 檢查 media type、body 大小和語法。
2. 路由驗證三個欄位與數值上限，再呼叫 `createSingleItemOrder`。
3. PostgreSQL 在同一 statement 找出 user 和 product，執行兩個 `INSERT`，並以 `RETURNING` 串接訂單 ID。任何 `INSERT` 失敗會使整個 statement 失敗。
4. 路由在建立成功後組出 `Location` 和回應；缺少 reference 時回 `404`。意外錯誤由共用 middleware 回 `500`。

實際程式入口為 [server](../../src/server.ts)、[app](../../src/app.ts)、[routes](../../src/api.ts) 與 [SQL](../../src/catalog.ts)。呼叫 `createApp(database)` 可注入真實 query client。整合測試注入在自己 PostgreSQL transaction 內的 client，讓 fixture、HTTP 讀寫與 rollback 使用同一個 session。 [node-postgres Transactions](https://node-postgres.com/features/transactions) · [HTTP 201](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.3.2)
