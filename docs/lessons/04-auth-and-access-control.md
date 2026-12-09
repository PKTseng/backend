# 階段 4 · 身分與存取控制

## 本階段搭配檔案

完整閱讀順序見 [學習指南](../learning-guide.md)。

**搭配文件**
- 架構：[04-auth-and-access-control.md](../architecture/04-auth-and-access-control.md)
- 實驗：[04-auth-and-access-control.md](../experiments/04-auth-and-access-control.md)
- 面試題：[04-auth-and-access-control.md](../interview/04-auth-and-access-control.md)
- ADR：[0004-scrypt-and-opaque-sessions.md](../adr/0004-scrypt-and-opaque-sessions.md)

**對照程式碼**（建議於 `stage-04` 檢視）
- [`sql/migrations/002_auth.sql`](../../sql/migrations/002_auth.sql)：`users.password_hash`、`sessions`、`sessions_user_id_idx`
- [`src/auth.ts`](../../src/auth.ts)：`hashPassword`、`verifyPassword`、`hashSessionToken`、`createSession`、`findSessionUser`、`requireAuth`、`createAuthRouter`
- [`src/api.ts`](../../src/api.ts)：`createApiRouter`、`GET /orders`、`GET /orders/:id`、`POST /orders`

---

讀完 [階段 3](03-api-and-openapi.md) 後，你已能用 OpenAPI 定義商品與訂單契約，但當時的 API 完全信任 client 傳入的 `userId`，且任何人都能讀取任意訂單。本階段導入 **Authentication（身分驗證）** 與 **Authorization（權限控管）**，用 Node.js 內建 `node:crypto` 與 PostgreSQL 建立密碼儲存、不透明 session token 與訂單所有權邊界。

| 術語 | 在此階段的用途 |
| --- | --- |
| Authentication (AuthN) | 確認「你是誰」，透過 email/password 登入或驗證 Bearer token。 |
| Authorization (AuthZ) | 確認「你能做什麼」，檢查 `order.userId === authUser.id`。 |
| IDOR / BOLA | Insecure Direct Object Reference / Broken Object Level Authorization：只靠路徑 ID 取資料卻未驗所有權。 |
| Password Hashing (`scrypt`) | 具記憶體消耗（memory-hard）的 KDF，搭配每筆隨機 16-byte salt 防止彩虹表與 GPU 暴力破解。 |
| Constant-time Comparison | 使用 `crypto.timingSafeEqual` 比對雜湊，避免提早返回洩漏位元組差異。 |
| Opaque Session Token | 高熵隨機字串（256-bit），DB 只存其 SHA-256 雜湊，登出時直接刪除即可立即撤銷。 |

## 技術原理與選擇理由

1. **密碼雜湊（[`src/auth.ts`](../../src/auth.ts)）**：
   - 使用 Node.js 內建 `crypto.scrypt`（`N=16384, r=8, p=1`，輸出 64 bytes），格式 `scrypt$<saltHex>$<keyHex>`，不需額外 native addon 依賴。
   - 登入找不到使用者或無密碼雜湊時仍執行一次 dummy `scrypt`，降低透過回應時間列舉帳號（user enumeration）的風險。
2. **Server-side Opaque Session（[`sql/migrations/002_auth.sql`](../../sql/migrations/002_auth.sql)）**：
   - 登入成功後產生 32 bytes `base64url` token，僅將 `SHA-256(token)` 與 `expires_at` 寫入 PostgreSQL `sessions` 表。即使資料庫備份外洩，攻擊者也無法直接拿 `token_hash` 冒充已登入使用者。
   - 登出（`POST /api/auth/logout`）刪除該筆 session，立即失效；後續階段擴展為多個無狀態 Node.js 實例時，所有實例共享同一個 PostgreSQL，天然支援跨實例驗證。
3. **資源所有權檢查（[`src/api.ts`](../../src/api.ts)）**：
   - `POST /api/orders` 不再接受 request body 裡的 `userId`（多餘欄位回 `400`），改由驗證後的 `res.locals.authUser.id` 決定下單者，根治帳號冒充。
   - `GET /api/orders/:id` 未帶或無效 token 回 `401`（附 `WWW-Authenticate`）；查無資料回 `404`；存在但屬於他人回 `403 forbidden`。
   - `GET /api/orders` 強制加上 `WHERE o.user_id = $1`，確保列表查詢僅回傳本人資料。

## 替代方案與 Architecture Trade-offs

| 方案 | 優點 | 缺點與風險 | 適用時機 |
| --- | --- | --- | --- |
| **本階段：PostgreSQL Opaque Session** | 登出／強制踢人即時生效、無需管理 JWT 金鑰輪替、跨實例一致、零新依賴。 | 每次受保護請求需多查一次 DB。 | 單體與中小規模服務，重視即時撤銷與簡單正確性。 |
| Stateless JWT（HMAC / EdDSA） | 驗證不需查 DB，適合跨微服務傳遞短效宣告。 | 過期前無法輕易撤銷（要撤銷又得引入黑名單／狀態）；payload 易被誤用塞機敏資訊。 | 高讀取流量、極短 TTL（如 5 分鐘）搭配 Refresh Token 輪替。 |
| Redis Session Store | 保留即時撤銷，同時把 session 查詢從 RDBMS 移至記憶體降低延遲。 | 多一個基礎設施元件與快取可用性考量。 | 階段 7 導入 Redis 後可將 session 查詢快取或搬移。 |
| `Argon2id` / `bcrypt` | `Argon2id` 為 OWASP 首選抗側信道與 ASIC 算法。 | Node.js 標準庫尚未內建，需引入第三方或 native 模組。 | 有嚴格合規需求且建置管線支援 native binding 時。 |

## 學習檢核

- [ ] 檢查 `users.password_hash` 與 `sessions.token_hash`，說明為何兩者皆不存明文，但採用的雜湊演算法不同（`scrypt` vs `SHA-256`）。
- [ ] 用未登入、`bob` 與 `ada` 分別呼叫 `GET /api/orders/1`，對照 `401`、`403`、`200` 發生在程式碼的哪一行。
- [ ] 登出後重送同一個 Bearer token 呼叫 `GET /api/auth/me`，驗證即時撤銷。
- [ ] 嘗試在 `POST /api/orders` 傳入 `{"userId":1,"productId":1,"quantity":1}`，說明為何必須拒絕 `userId` 欄位而非單純忽略。

依 [階段 4 實驗](../experiments/04-auth-and-access-control.md) 實作驗證後，挑戰 [階段 4 面試題](../interview/04-auth-and-access-control.md)。

**參考來源**：[Node.js `crypto.scrypt`](https://nodejs.org/api/crypto.html#cryptoscryptpassword-salt-keylen-options-callback) · [OWASP Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) · [RFC 9110 Status 401/403](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.2)
