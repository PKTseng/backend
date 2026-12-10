# 階段 4 · 身分與存取控制

> 這份講義已併入本階段的架構、實驗、面試題與技術決策，從頭讀到尾即可。內文程式碼摘自 `stage-04`，「…」代表省略的部分。程式檔連結開啟的是 `main` 最終版，只在想看完整檔案時才需要點。

讀完 [階段 3](03-api-and-openapi.md) 後，你已能用 OpenAPI 定義商品與訂單契約，但當時的 API 完全信任 client 傳入的 `userId`，且任何人都能讀取任意訂單。本階段導入 **Authentication（身分驗證）** 與 **Authorization（權限控管）**，用 Node.js 內建 `node:crypto` 與 PostgreSQL 建立密碼儲存、不透明 session token 與訂單所有權邊界。

| 術語 | 在此階段的用途 |
| --- | --- |
| Authentication (AuthN) | 確認「你是誰」，透過 email/password 登入或驗證 Bearer token。 |
| Authorization (AuthZ) | 確認「你能做什麼」，檢查 `order.userId === authUser.id`。 |
| IDOR / BOLA | Insecure Direct Object Reference / Broken Object Level Authorization：只靠路徑 ID 取資料卻未驗所有權。 |
| Password Hashing (`scrypt`) | 具記憶體消耗（memory-hard）的 KDF，搭配每筆隨機 16-byte salt 防止彩虹表與 GPU 暴力破解。 |
| Constant-time Comparison | 使用 `crypto.timingSafeEqual` 比對雜湊，避免提早返回洩漏位元組差異。 |
| Opaque Session Token | 高熵隨機字串（256-bit），DB 只存其 SHA-256 雜湊，登出時直接刪除即可立即撤銷。 |

## 需求與架構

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

## 技術原理與程式碼

### 1. 密碼雜湊

- 使用 Node.js 內建 `crypto.scrypt`（`N=16384, r=8, p=1`，輸出 64 bytes），格式 `scrypt$<saltHex>$<keyHex>`，不需額外 native addon 依賴。
- 登入找不到使用者或無密碼雜湊時仍執行一次 dummy `scrypt`，降低透過回應時間列舉帳號（user enumeration）的風險。

**[`src/auth.ts`](../../src/auth.ts)**：`scrypt` 雜湊、常數時間比對，以及找不到帳號時仍執行的 dummy 計算。

```ts
const SCRYPT_KEY_LENGTH = 64;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 } as const;
const DUMMY_SALT = Buffer.alloc(16, 0x5a);

// …

function scryptAsync(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, SCRYPT_KEY_LENGTH, SCRYPT_OPTIONS, (error, derivedKey) => {
      if (error) reject(error);
      else resolve(derivedKey);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = await scryptAsync(password, salt);
  return `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;
}

export async function verifyPassword(password: string, storedHash: string | null): Promise<boolean> {
  if (!storedHash) {
    await scryptAsync(password, DUMMY_SALT);
    return false;
  }
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    await scryptAsync(password, DUMMY_SALT);
    return false;
  }
  const salt = Buffer.from(parts[1], "hex");
  const expected = Buffer.from(parts[2], "hex");
  if (salt.length !== 16 || expected.length !== SCRYPT_KEY_LENGTH) {
    await scryptAsync(password, DUMMY_SALT);
    return false;
  }
  const actual = await scryptAsync(password, salt);
  return timingSafeEqual(actual, expected);
}
```

### 2. Server-side Opaque Session

- 登入成功後產生 32 bytes `base64url` token，僅將 `SHA-256(token)` 與 `expires_at` 寫入 PostgreSQL `sessions` 表。即使資料庫備份外洩，攻擊者也無法直接拿 `token_hash` 冒充已登入使用者。
- 登出（`POST /api/auth/logout`）刪除該筆 session，立即失效；後續階段擴展為多個無狀態 Node.js 實例時，所有實例共享同一個 PostgreSQL，天然支援跨實例驗證。

**[`sql/migrations/002_auth.sql`](../../sql/migrations/002_auth.sql)**：密碼雜湊欄位與 `sessions` 表結構。

```sql
ALTER TABLE users
    ADD COLUMN password_hash text;

CREATE TABLE sessions (
    token_hash text PRIMARY KEY,
    user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX sessions_user_id_idx ON sessions (user_id);
```

**[`src/auth.ts`](../../src/auth.ts)**：產生 token、只把雜湊寫進資料庫，以及用雜湊反查使用者。

```ts
export function hashSessionToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

// …

export async function createSession(
  database: CatalogDatabase,
  userId: number,
  ttlSeconds = SESSION_TTL_SECONDS,
): Promise<{ token: string; expiresAt: string }> {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = hashSessionToken(token);
  const { rows } = await database.query<{ expiresAt: Date }>(
    `INSERT INTO sessions (token_hash, user_id, expires_at)
     VALUES ($1, $2, now() + make_interval(secs => $3))
     RETURNING expires_at AS "expiresAt"`,
    [tokenHash, userId, ttlSeconds],
  );
  return { token, expiresAt: rows[0].expiresAt.toISOString() };
}

export async function findSessionUser(
  database: CatalogDatabase,
  rawToken: string,
): Promise<(AuthUser & { tokenHash: string }) | undefined> {
  const tokenHash = hashSessionToken(rawToken);
  const { rows } = await database.query<AuthUser & { tokenHash: string }>(
    `SELECT u.id, u.email, s.token_hash AS "tokenHash"
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [tokenHash],
  );
  return rows[0];
}
```

**[`src/auth.ts`](../../src/auth.ts)**：Bearer token 驗證 middleware，通過後把使用者放進 `res.locals`。

```ts
export function requireAuth(database: CatalogDatabase): RequestHandler {
  return async (req, res, next) => {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      res.setHeader("WWW-Authenticate", 'Bearer realm="system-design-lab"');
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    const session = await findSessionUser(database, token);
    if (!session) {
      res.setHeader("WWW-Authenticate", 'Bearer realm="system-design-lab", error="invalid_token"');
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    const locals = res.locals as AuthLocals;
    locals.authUser = { id: session.id, email: session.email };
    locals.sessionTokenHash = session.tokenHash;
    next();
  };
}
```

**[`src/auth.ts`](../../src/auth.ts)**：登入、`/me` 與登出路由。

```ts
router.post("/login", requireJson, parseJsonBody, async (req, res) => {
  const creds = parseCredentials(req.body);
  if (!creds) {
    res.status(400).json({ error: "invalid_request" });
    return;
  }
  const { rows } = await database.query<{ id: number; email: string; passwordHash: string | null }>(
    `SELECT id, email, password_hash AS "passwordHash"
     FROM users
     WHERE lower(email) = $1`,
    [creds.email],
  );
  const user = rows[0];
  const verified = await verifyPassword(creds.password, user?.passwordHash ?? null);
  if (!user || !verified) {
    res.status(401).json({ error: "invalid_credentials" });
    return;
  }
  const session = await createSession(database, user.id);
  res.json({
    token: session.token,
    expiresAt: session.expiresAt,
    user: { id: user.id, email: user.email },
  });
});

router.get("/me", requireAuth(database), (_req, res) => {
  res.json(getAuthUser(res));
});

router.post("/logout", requireAuth(database), async (_req, res) => {
  const locals = res.locals as AuthLocals;
  if (locals.sessionTokenHash) {
    await database.query("DELETE FROM sessions WHERE token_hash = $1", [locals.sessionTokenHash]);
  }
  res.status(204).end();
});
```

### 3. 資源所有權檢查

- `POST /api/orders` 不再接受 request body 裡的 `userId`（多餘欄位回 `400`），改由驗證後的 `res.locals.authUser.id` 決定下單者，根治帳號冒充。
- `GET /api/orders/:id` 未帶或無效 token 回 `401`（附 `WWW-Authenticate`）；查無資料回 `404`；存在但屬於他人回 `403 forbidden`。
- `GET /api/orders` 強制加上 `WHERE o.user_id = $1`，確保列表查詢僅回傳本人資料。

**[`src/api.ts`](../../src/api.ts)**：套用 `requireAuth`、從 session 取得下單者 `userId` 與 `403` 所有權比對。

```ts
function isAuthenticatedCreateOrder(value: unknown): value is AuthenticatedCreateOrder {
  if (typeof value !== "object" || value === null || Object.keys(value).length !== 2) return false;
  const order = value as Partial<Record<keyof AuthenticatedCreateOrder, unknown>>;
  return isPositiveSqlInteger(order.productId) && isPositiveSqlInteger(order.quantity);
}

  // …

  router.get("/orders", authenticate, async (req, res) => {
    const limit = parseInteger(req.query.limit ?? String(DEFAULT_PRODUCT_LIMIT), 1, MAX_PRODUCT_LIMIT);
    const afterId = parseInteger(req.query.afterId ?? "0", 0, MAX_SQL_INTEGER);
    if (limit === undefined || afterId === undefined) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    const authUser = getAuthUser(res);
    res.json(await listUserOrders(database, authUser.id, afterId, limit));
  });

  router.get("/orders/:id", authenticate, async (req, res) => {
    const id = parseInteger(req.params.id, 1, MAX_SQL_INTEGER);
    if (id === undefined) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    const order = await getOrder(database, id);
    if (!order) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    const authUser = getAuthUser(res);
    if (order.userId !== authUser.id) {
      res.status(403).json({ error: "forbidden" });
      return;
    }
    res.json(order);
  });

  router.post("/orders", authenticate, requireJson, parseJsonBody, async (req, res) => {
    const input: unknown = req.body;
    if (!isAuthenticatedCreateOrder(input)) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    const authUser = getAuthUser(res);
    const order = await createSingleItemOrder(database, {
      userId: authUser.id,
      productId: input.productId,
      quantity: input.quantity,
    });
    if (!order) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.location(`/api/orders/${order.id}`).status(201).json(order);
  });
```

## 請求流程（以 `GET /api/orders/:id` 為例）

1. Client 送出 `Authorization: Bearer <token>`。
2. `requireAuth` 解析 Bearer 格式，對 token 計算 `SHA-256`，以參數化查詢對照 `sessions JOIN users WHERE token_hash = $1 AND expires_at > now()`。
3. 查無有效 session 或已過期／已登出，立即回 `401` 並附 `WWW-Authenticate` 標頭，不進入業務路由。
4. 驗證通過後將 `{ id, email }` 寫入 `res.locals.authUser`，進入訂單路由。
5. 路由先驗證路徑 `id` 為合法正整數（`400`），查詢訂單（無則 `404`），最後比對 `order.userId === authUser.id`；不符即回 `403 forbidden`。

## 動手做實驗

使用 [階段 checkout](../stage-operations.md) 選擇 `stage-04`。正式 HTTP 入口隔離在 `127.0.0.1:3004`，測試與實驗建立隨機 `stage_04_*` schema 並於結束時 `ROLLBACK`，不影響手動練習資料。

### 先預測

先預測：對同一份含 `ada@example.test`（訂單 1）與 `bob@example.test` 的隔離資料，匿名讀訂單 1、匿名冒充 `userId: 1` 下單、以及 `bob` 讀訂單 1，在基準版與階段 4 各會回傳什麼狀態碼？執行 `npm.cmd run experiment:stage-04` 核對前後差異。

### 啟動與驗證

```powershell
npm.cmd ci
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-install.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-db.ps1 start
npm.cmd run db:migrate
npm.cmd test
npm.cmd run test:stage-02
npm.cmd run test:stage-04
npm.cmd run experiment:stage-04
```

手動操作時，啟動服務並練習註冊、登入、受保護讀寫與登出：

```powershell
npm.cmd start
```

另開終端操作 `127.0.0.1:3004`：

```powershell
'{"email":"lab1@example.test","password":"LabPassword1!"}' | curl.exe -i http://127.0.0.1:3004/api/auth/register -H 'Content-Type: application/json' --data-binary '@-'
$login = '{"email":"lab1@example.test","password":"LabPassword1!"}' | curl.exe -s http://127.0.0.1:3004/api/auth/login -H 'Content-Type: application/json' --data-binary '@-' | ConvertFrom-Json
curl.exe -i http://127.0.0.1:3004/api/auth/me -H "Authorization: Bearer $($login.token)"
curl.exe -i -X POST http://127.0.0.1:3004/api/auth/logout -H "Authorization: Bearer $($login.token)"
curl.exe -i http://127.0.0.1:3004/api/auth/me -H "Authorization: Bearer $($login.token)"
```

### 停止與重置

停止與重置方式：在 HTTP 終端按 `Ctrl+C`，必要時重設本 checkout 資料庫：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-db.ps1 reset
npm.cmd run db:migrate
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-db.ps1 stop
```

### 實測結果

2026-12-09，Windows x64、Node.js `v26.13.0`、PostgreSQL `17.12`。前後使用相同隔離資料（`ada` 擁有訂單 1、`bob` 無訂單）與相同請求樣本（每類 1 筆）。

| 情境 | 基準（無認證／無所有權檢查） | 階段 4（`scrypt` + Opaque Session + 所有權檢查） |
| --- | ---: | ---: |
| 匿名 `GET /api/orders/1` | 200（資料外洩） | 401 (`unauthorized`) |
| 匿名 `POST /api/orders` 冒充 `userId: 1` | 201（寫入偽造訂單，總訂單數變 2） | 401 (`unauthorized`) |
| `bob` 讀取 `ada` 的 `GET /api/orders/1` | 200（IDOR 越權讀取） | 403 (`forbidden`) |
| `ada` 讀取自己的 `GET /api/orders/1` | — | 200 |
| `bob` 以本人身分 `POST /api/orders` | — | 201（`userId: 2`） |
| `bob` 登出後重送同 token 呼叫 `/api/auth/me` | — | 204 → 401（立即撤銷） |

自動化測試結果：`npm test`（10/10）、`test:stage-02`（3/3）、`test:stage-04`（6/6）全數通過。限制：樣本驗證功能與邊界行為，未量測高併發登入下 `scrypt` 的 CPU 吞吐量上限；本機 HTTP 未啟用 TLS（正式環境必須以 HTTPS 傳輸 Bearer token）。

## 替代方案與取捨

| 方案 | 優點 | 缺點與風險 | 適用時機 |
| --- | --- | --- | --- |
| **本階段：PostgreSQL Opaque Session** | 登出／強制踢人即時生效、無需管理 JWT 金鑰輪替、跨實例一致、零新依賴。 | 每次受保護請求需多查一次 DB。 | 單體與中小規模服務，重視即時撤銷與簡單正確性。 |
| Stateless JWT（HMAC / EdDSA） | 驗證不需查 DB，適合跨微服務傳遞短效宣告。 | 過期前無法輕易撤銷（要撤銷又得引入黑名單／狀態）；payload 易被誤用塞機敏資訊。 | 高讀取流量、極短 TTL（如 5 分鐘）搭配 Refresh Token 輪替。 |
| Redis Session Store | 保留即時撤銷，同時把 session 查詢從 RDBMS 移至記憶體降低延遲。 | 多一個基礎設施元件與快取可用性考量。 | 階段 7 導入 Redis 後可將 session 查詢快取或搬移。 |
| `Argon2id` / `bcrypt` | `Argon2id` 為 OWASP 首選抗側信道與 ASIC 算法。 | Node.js 標準庫尚未內建，需引入第三方或 native 模組。 | 有嚴格合規需求且建置管線支援 native binding 時。 |

### 技術決策紀錄（ADR 0004）

- **狀態**：已採用（階段 4）
- **決策**：使用 Node.js 內建 `crypto.scrypt` + `timingSafeEqual` 儲存與驗證密碼；使用 256-bit 隨機 opaque bearer token 並在 PostgreSQL `sessions` 表儲存其 `SHA-256` 雜湊。
- **理由**：不增加第三方依賴與原生編譯風險；支援登出立即撤銷；資料庫外洩時無法直接還原有效 session token；多實例水平擴展（階段 8）無需改變 session 模型。
- **取捨**：每次受保護請求增加一次主鍵索引查詢；後續可在階段 7 以 Redis 快取 session 或於高讀取場景切換短效 JWT + Refresh Token。

## 面試題

1. 密碼使用 `scrypt` 雜湊，為何 session token 在資料庫卻只用 `SHA-256` 雜湊而不用 `scrypt`？兩者的威脅模型與熵值（entropy）差異為何？
2. `GET /api/orders/:id` 對不存在的訂單回 `404`、對他人的訂單回 `403`。這兩種回應組合在安全上是否會洩漏「某個訂單 ID 存在」？實務上何時該把他人資源也偽裝成 `404`？
3. 比較 Server-side Opaque Session（存 DB/Redis）與 Stateless JWT 在「員工離職立即強制登出」、「橫向擴展多台 API server」與「尖峰讀取延遲」三個維度的取捨。
4. 若將 session token 改放瀏覽器 Cookie（取代 `Authorization: Bearer`），你需要搭配哪些 Cookie 屬性（`HttpOnly`、`Secure`、`SameSite`）？又會引入哪一種本階段 Bearer token 較不易遇到的攻擊（提示：CSRF）？
5. 在 `POST /api/auth/login` 裡，若某個 email 不存在就直接秒回 `401`，不跑 `scrypt`，攻擊者能觀察到什麼現象？

## 學習檢核

- [ ] 檢查 `users.password_hash` 與 `sessions.token_hash`，說明為何兩者皆不存明文，但採用的雜湊演算法不同（`scrypt` vs `SHA-256`）。
- [ ] 用未登入、`bob` 與 `ada` 分別呼叫 `GET /api/orders/1`，對照 `401`、`403`、`200` 發生在程式碼的哪一行。
- [ ] 登出後重送同一個 Bearer token 呼叫 `GET /api/auth/me`，驗證即時撤銷。
- [ ] 嘗試在 `POST /api/orders` 傳入 `{"userId":1,"productId":1,"quantity":1}`，說明為何必須拒絕 `userId` 欄位而非單純忽略。

## 原始檔案

想自己改程式或看完整內容時再開，建議在 `stage-04` 的 worktree 檢視。

- [`sql/migrations/002_auth.sql`](../../sql/migrations/002_auth.sql)：`users.password_hash`、`sessions`、`sessions_user_id_idx`
- [`src/auth.ts`](../../src/auth.ts)：`hashPassword`、`verifyPassword`、`hashSessionToken`、`createSession`、`findSessionUser`、`requireAuth`、`createAuthRouter`
- [`src/api.ts`](../../src/api.ts)：`createApiRouter`、`GET /orders`、`GET /orders/:id`、`POST /orders`

關鍵檔案：[`src/auth.ts`](../../src/auth.ts)、[`src/api.ts`](../../src/api.ts)、[`src/catalog.ts`](../../src/catalog.ts)、[`src/openapi.ts`](../../src/openapi.ts)、[`sql/migrations/002_auth.sql`](../../sql/migrations/002_auth.sql)。

**參考來源**：[Node.js `crypto.scrypt`](https://nodejs.org/api/crypto.html#cryptoscryptpassword-salt-keylen-options-callback) · [OWASP Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) · [RFC 9110 Status 401/403](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.2)
