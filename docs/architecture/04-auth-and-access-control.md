# 階段 4 · 身分與存取控制架構

## 功能與非功能需求

| 操作 | 權限 | 契約 |
| --- | --- | --- |
| `POST /api/auth/register` | 公開 | 以 `{email, password}` 建立帳號（密碼 8–128 字元，`scrypt` 雜湊）。成功 `201`，重複 email `409`。 |
| `POST /api/auth/login` | 公開 | 驗證帳密並核發 1 小時有效之 Bearer token。失敗一律回 `401 invalid_credentials`。 |
| `GET /api/auth/me` | 需登入 | 回傳目前 Bearer token 對應之 `{id, email}`。 |
| `POST /api/auth/logout` | 需登入 | 刪除目前 session，回 `204`。 |
| `GET /api/products` | 公開 | 商品目錄與庫存維持公開瀏覽。 |
| `GET /api/orders` | 需登入 | 僅列出登入者本人的訂單（keyset pagination）。 |
| `GET /api/orders/:id` | 需登入 + 擁有者 | 本人回 `200`，他人訂單回 `403 forbidden`，不存在回 `404`。 |
| `POST /api/orders` | 需登入 | 僅接受 `{productId, quantity}`，下單者強制取自 session。 |

非功能需求：本機 listener 隔離於 `127.0.0.1:3004`；密碼雜湊具備 per-user random salt；session token 具備 256-bit 熵值且僅於資料庫存放 SHA-256 雜湊；未授權存取回傳 `WWW-Authenticate: Bearer` 標頭；沿用參數化 SQL 防止 SQL Injection。

```mermaid
flowchart LR
    Client[本機 HTTP client] --> App[Express + X-Request-Id]
    App --> AuthRoutes["/api/auth/* (scrypt + sessions)"]
    App --> PublicRoutes["GET /api/products"]
    App --> AuthMW[requireAuth Middleware]
    AuthMW -->|401 unauthorized| Client
    AuthMW -->|查 SHA-256 token_hash| DB[(PostgreSQL: users, sessions, orders)]
    AuthMW --> OrderRoutes["/api/orders* (Ownership Check)"]
    OrderRoutes -->|他人訂單 403| Client
    OrderRoutes -->|本人資料 200/201| DB
```

## Request Lifecycle（以 `GET /api/orders/:id` 為例）

1. Client 送出 `Authorization: Bearer <token>`。
2. `requireAuth` 解析 Bearer 格式，對 token 計算 `SHA-256`，以參數化查詢對照 `sessions JOIN users WHERE token_hash = $1 AND expires_at > now()`。
3. 查無有效 session 或已過期／已登出，立即回 `401` 並附 `WWW-Authenticate` 標頭，不進入業務路由。
4. 驗證通過後將 `{ id, email }` 寫入 `res.locals.authUser`，進入訂單路由。
5. 路由先驗證路徑 `id` 為合法正整數（`400`），查詢訂單（無則 `404`），最後比對 `order.userId === authUser.id`；不符即回 `403 forbidden`。

關鍵檔案：[`src/auth.ts`](../../src/auth.ts)、[`src/api.ts`](../../src/api.ts)、[`src/catalog.ts`](../../src/catalog.ts)、[`src/openapi.ts`](../../src/openapi.ts)、[`sql/migrations/002_auth.sql`](../../sql/migrations/002_auth.sql)。
