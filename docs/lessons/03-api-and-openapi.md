# 階段 3 · API 與 OpenAPI

> 這份講義已併入本階段的架構、實驗、面試題與技術決策，從頭讀到尾即可。內文程式碼摘自 `stage-03`，「…」代表省略的部分。程式檔連結開啟的是 `main` 最終版，只在想看完整檔案時才需要點。

讀完 [階段 2](02-postgresql.md) 後，先確認你能用 SQL 查出商品、庫存、訂單與明細，也能說明外鍵和參數化查詢的用途。本階段把這些查詢接進 Express，並用可取得的 OpenAPI 3.1 文件描述 HTTP 契約。

| 術語 | 在此階段的用途 |
| --- | --- |
| API 契約 | 客戶端可依賴的 method、URL、欄位、狀態碼及錯誤格式。 |
| Keyset pagination | 用上一頁最後的 `id` 作 cursor，查詢 `id > afterId`。 |
| 價格快照 | 建立訂單時將商品單價複製到明細，之後商品改價仍可讀到成交時的單價。 |
| 原子性 | 訂單和明細一起寫入成功，寫入失敗時兩筆資料一起回滾。 |

## 需求與架構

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

## 技術原理與程式碼

### 1. 路由層：先驗證再查詢

[路由層](../../src/api.ts) 驗證 URL 參數和 JSON body。`limit` 預設 20、至多 100，`afterId` 預設 0。訂單建立只接受三個正整數欄位 `userId`、`productId`、`quantity`，並把數值範圍限制在 PostgreSQL `integer` 內。JSON 最大 16 KiB。Express 5 會把 async handler 的 rejected Promise 交給錯誤 middleware。 [Express 錯誤處理](https://expressjs.com/en/guide/error-handling/)

**[`src/api.ts`](../../src/api.ts)**：參數與 JSON body 的驗證函式。

```ts
function parseInteger(value: unknown, minimum: number, maximum: number) {
  if (typeof value !== "string" || !/^[0-9]+$/.test(value)) return undefined;
  const number = Number(value);
  return number >= minimum && number <= maximum ? number : undefined;
}

function isPositiveSqlInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= MAX_SQL_INTEGER;
}

function isCreateOrder(value: unknown): value is CreateOrder {
  if (typeof value !== "object" || value === null || Object.keys(value).length !== 3) return false;
  const order = value as Partial<Record<keyof CreateOrder, unknown>>;
  return isPositiveSqlInteger(order.userId) && isPositiveSqlInteger(order.productId) && isPositiveSqlInteger(order.quantity);
}
```

**[`src/api.ts`](../../src/api.ts)**：三個路由的錯誤狀態碼與 `201 Location` 回應。

```ts
router.get("/products", async (req, res) => {
  const limit = parseInteger(req.query.limit ?? String(DEFAULT_PRODUCT_LIMIT), 1, MAX_PRODUCT_LIMIT);
  const afterId = parseInteger(req.query.afterId ?? "0", 0, MAX_SQL_INTEGER);
  if (limit === undefined || afterId === undefined) {
    res.status(400).json({ error: "invalid_request" });
    return;
  }
  res.json(await listProducts(database, afterId, limit));
});

router.get("/orders/:id", async (req, res) => {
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
  res.json(order);
});

router.post("/orders", requireJson, parseJsonBody, async (req, res) => {
  const input: unknown = req.body;
  if (!isCreateOrder(input)) {
    res.status(400).json({ error: "invalid_request" });
    return;
  }
  const order = await createSingleItemOrder(database, input);
  if (!order) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  res.location(`/api/orders/${order.id}`).status(201).json(order);
});
```

### 2. 資料查詢層：Keyset 分頁與單句寫入

[資料查詢層](../../src/catalog.ts) 使用 `id > $1 ORDER BY id LIMIT $2`。多讀一列能辨認下一頁是否存在，回給客戶端的資料仍最多 `limit` 筆。寫入使用同一個 SQL statement，第一個 `INSERT` 透過 `RETURNING` 把訂單 ID 傳給明細的 `INSERT`。輸入值透過 `$1`、`$2`、`$3` 傳入。 [PostgreSQL WITH Queries](https://www.postgresql.org/docs/17/queries-with.html#QUERIES-WITH-MODIFYING) · [node-postgres 參數化查詢](https://node-postgres.com/features/queries#parameterized-query)

**[`src/catalog.ts`](../../src/catalog.ts)**：Keyset 分頁 SQL（多讀一列判尾頁）、訂單聚合查詢與單句 CTE 寫入。

```ts
export async function listProducts(database: CatalogDatabase, afterId: number, limit: number) {
  const { rows } = await database.query<Product>(`
    SELECT p.id, p.sku, p.name, p.price_cents AS "priceCents",
           COALESCE(i.available, 0) AS available
    FROM products p
    LEFT JOIN inventory i ON i.product_id = p.id
    WHERE p.id > $1
    ORDER BY p.id
    LIMIT $2
  `, [afterId, limit + 1]);
  const items = rows.slice(0, limit);
  const nextAfterId = rows.length > limit ? items[items.length - 1].id : null;
  return { items, nextAfterId };
}

export async function getOrder(database: CatalogDatabase, id: number) {
  const { rows } = await database.query<Order>(`
    SELECT o.id, o.user_id AS "userId", o.status,
           COALESCE(
             json_agg(json_build_object(
               'productId', i.product_id, 'quantity', i.quantity, 'unitPriceCents', i.unit_price_cents
             ) ORDER BY i.product_id) FILTER (WHERE i.product_id IS NOT NULL), '[]'::json
           ) AS items
    FROM orders o
    LEFT JOIN order_items i ON i.order_id = o.id
    WHERE o.id = $1
    GROUP BY o.id
  `, [id]);
  return rows[0];
}

export async function createSingleItemOrder(database: CatalogDatabase, input: CreateOrder) {
  const { rows } = await database.query<Order>(`
    WITH candidate AS (
      SELECT u.id AS user_id, p.id AS product_id, p.price_cents
      FROM users u CROSS JOIN products p
      WHERE u.id = $1 AND p.id = $2
    ), inserted_order AS (
      INSERT INTO orders (user_id)
      SELECT user_id FROM candidate
      RETURNING id, user_id, status
    ), inserted_item AS (
      INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents)
      SELECT o.id, c.product_id, $3, c.price_cents
      FROM inserted_order o CROSS JOIN candidate c
      RETURNING order_id, product_id, quantity, unit_price_cents
    )
    SELECT o.id, o.user_id AS "userId", o.status,
           json_build_array(json_build_object(
             'productId', i.product_id, 'quantity', i.quantity, 'unitPriceCents', i.unit_price_cents
           )) AS items
    FROM inserted_order o JOIN inserted_item i ON i.order_id = o.id
  `, [input.userId, input.productId, input.quantity]);
  return rows[0];
}
```

### 3. OpenAPI 契約

[OpenAPI 文件](../../src/openapi.ts) 透過 `GET /openapi.json` 提供。`paths` 描述操作，`components.schemas` 集中定義商品分頁、訂單、明細和建立訂單 body。新增或修改欄位時，整合測試會把實際回傳的狀態碼和 JSON 結構對照文件。 [OpenAPI 3.1.1](https://spec.openapis.org/oas/v3.1.1.html)

**[`src/openapi.ts`](../../src/openapi.ts)**：OpenAPI 3.1 路徑與狀態碼定義，分頁界限與路由層共用同一組常數。

```ts
export const DEFAULT_PRODUCT_LIMIT = 20;
export const MAX_PRODUCT_LIMIT = 100;
export const MAX_SQL_INTEGER = 2_147_483_647;

// …

export const openApi = {
  openapi: "3.1.1",
  info: { title: "System Design Lab API", version: "0.3.0" },
  paths: {
    "/api/products": {
      get: {
        operationId: "listProducts",
        summary: "List products ordered by ID",
        parameters: [
          {
            name: "limit",
            in: "query",
            schema: { type: "integer", minimum: 1, maximum: MAX_PRODUCT_LIMIT, default: DEFAULT_PRODUCT_LIMIT },
          },
          {
            name: "afterId",
            in: "query",
            description: "Return products with IDs larger than this cursor",
            schema: { ...nonnegativeInteger, default: 0 },
          },
        ],
        responses: { 200: jsonResponse("A page of products", schemaRef("ProductPage")), 400: invalidRequest, 500: internalError },
      },
    },
    "/api/orders/{id}": {
      get: {
        operationId: "getOrder",
        summary: "Retrieve an order by ID",
        parameters: [{ name: "id", in: "path", required: true, schema: positiveInteger }],
        responses: {
          200: jsonResponse("The requested order", schemaRef("Order")),
          400: invalidRequest,
          404: errorResponse("Order does not exist", "not_found"),
          500: internalError,
        },
      },
    },
```

## 請求流程（建立訂單）

1. Express 產生 request ID。JSON middleware 檢查 media type、body 大小和語法。
2. 路由驗證三個欄位與數值上限，再呼叫 `createSingleItemOrder`。
3. PostgreSQL 在同一 statement 找出 user 和 product，執行兩個 `INSERT`，並以 `RETURNING` 串接訂單 ID。任何 `INSERT` 失敗會使整個 statement 失敗。
4. 路由在建立成功後組出 `Location` 和回應；缺少 reference 時回 `404`。意外錯誤由共用 middleware 回 `500`。

實際程式入口為 [server](../../src/server.ts)、[app](../../src/app.ts)、[routes](../../src/api.ts) 與 [SQL](../../src/catalog.ts)。呼叫 `createApp(database)` 可注入真實 query client。整合測試注入在自己 PostgreSQL transaction 內的 client，讓 fixture、HTTP 讀寫與 rollback 使用同一個 session。 [node-postgres Transactions](https://node-postgres.com/features/transactions) · [HTTP 201](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.3.2)

## 動手做實驗

使用 [階段 checkout](../stage-operations.md) 選擇 `stage-03`，在自己的 checkout 啟動工作區內的 PostgreSQL。Stage 03 正式 HTTP 使用 `127.0.0.1:3003`，測試取得臨時 HTTP port 並建立隨機命名的 `stage_03_*` schema。依賴仍使用本 checkout 的 `.lab/stage-02` 與 `127.0.0.1:55432`。切換 checkout 前先停止上一個 PostgreSQL，讓資料目錄各自獨立。

### 先預測

先預測有效 POST、缺少欄位 POST 和讀取 OpenAPI 的狀態碼，再執行比較器。每次會載入兩筆商品、一筆庫存以及一組訂單與明細，依序發送五個 HTTP 請求，最後讀取訂單、明細及庫存數。完成後關 listener 並 rollback，重跑會取得全新 fixture。另有整合測試在測試 schema 加入拒絕數量 `3` 的約束，觀察明細出錯後訂單表頭仍維持一筆。

### 啟動與驗證

```powershell
npm.cmd ci
./scripts/stage-02-install.ps1
./scripts/stage-02-db.ps1 start
npm.cmd run db:migrate
npm.cmd test
npm.cmd run test:stage-02
npm.cmd run test:stage-03
npm.cmd run experiment:stage-03
```

手動操作時，在剛完成 migration 且為空的實驗 DB 載入 seed 一次，再啟動服務。`/health` 和 `/openapi.json` 可在空 schema 中檢查，seed 供產品及訂單練習使用。

```powershell
./scripts/stage-02-db.ps1 psql -f sql/stage-02-seed.sql
npm.cmd start
```

另開終端取得商品、讀取訂單並新增訂單，觀察 `201` 回應裡的 `Location`。

```powershell
curl.exe -i 'http://127.0.0.1:3003/api/products?limit=1'
curl.exe -i http://127.0.0.1:3003/api/orders/1
'{"userId":1,"productId":1,"quantity":2}' | curl.exe -i http://127.0.0.1:3003/api/orders -H 'Content-Type: application/json' --data-binary '@-'
'{"quantity":0}' | curl.exe -i http://127.0.0.1:3003/api/orders -H 'Content-Type: application/json' --data-binary '@-'
curl.exe -i http://127.0.0.1:3003/openapi.json
```

### 停止與重置

歷史基準可在 `stage-02` checkout 啟動 HTTP 後，把相同五個請求改打 `127.0.0.1:3000`。要重置手動測試資料，先按 `Ctrl+C` 停止 HTTP，執行以下指令。`reset` 會重建本 checkout 的 `system_design_lab` 並刪除手動練習資料。只要結束本輪實驗時，執行 `stop` 即可保留資料。

```powershell
./scripts/stage-02-db.ps1 reset
npm.cmd run db:migrate
./scripts/stage-02-db.ps1 stop
```

### 實測結果

2026-12-09，Windows x64、Node.js 26.13.0、PostgreSQL 17.12。實作前後用同一比較器、初始資料和 loopback 請求。每列是一個請求樣本。

| HTTP 請求 | 階段 2 基準 | 階段 3 |
| --- | ---: | ---: |
| `GET /api/products?limit=1` | 404 | 200 |
| `GET /api/orders/1` | 404 | 200 |
| `POST /api/orders` 有效 JSON | 404 | 201 |
| `POST /api/orders` 缺少欄位 | 404 | 400 |
| `GET /openapi.json` | 404 | 200 |

基準結束時訂單／明細各 1 筆，階段 3 各 2 筆。兩輪中 `MUG-01` 庫存都是 10。`npm test` 的 10 項、`test:stage-02` 的 3 項及 `test:stage-03` 的 7 項測試全數通過。透過正常程式入口另驗證 `3003` 的 `/health` 和 `/api/products?limit=1` 回 `200`，當時預設 schema 尚無 seed，商品清單為空。樣本用於驗證狀態碼、回應契約、寫入及回滾，未量測流量或延遲。

## 替代方案與取捨

- `OFFSET` 容易實作頁碼跳轉。以 ID 為 cursor 可直接延續上一頁，但無法直接跳第 N 頁，且各頁可能看見不同時間提交的資料。
- 單一 SQL statement 將寫入原子性留給 PostgreSQL，兩筆寫入共用同一個 statement。跨多個 statement 的 transaction 能承載更複雜的業務流程，也需要管理連線、鎖與 rollback。
- 本階段用手寫驗證和 OpenAPI。共用分頁界限並用測試檢查樣本可控制契約漂移。功能擴張時可評估以 schema 產生驗證器和 OpenAPI 所增加的建置與相依成本。

## 面試題

1. 一個有效 `POST /api/orders` 回 `201`。前端如何利用 response body 和 `Location` 取得對應訂單？請說明 `400`、`404` 和 `415` 分別在哪個階段產生。
2. 客戶端連續讀兩頁時，另一個 client 插入新商品。用 ID 做 keyset pagination 可以避免哪些重複？在什麼條件下仍會看到與第一頁不同的資料時間點？
3. 假設訂單表頭寫入成功、明細違反約束，分兩次獨立送 SQL 與用單一 statement 各會留下什麼資料？你會怎麼驗證？
4. API 提供 OpenAPI 文件後，前端仍回報契約不一致。你會先比對哪些 HTTP 證據？測試如何鎖定問題？
5. 商品改價後，舊訂單與新訂單的單價各由哪個欄位決定？如何用一個測試驗證兩者並存？

## 學習檢核

- [ ] 用 `limit=1` 分別請求兩頁，解釋最後一頁為何回傳 `nextAfterId: null`。
- [ ] 從 `201` 的 `Location` 讀回訂單，指出單價和 `quantity` 分別來自哪裡。
- [ ] 在 `/openapi.json` 找到 `POST /api/orders` 的 `400` 與 `415`，各送一個請求重現。
- [ ] 解釋為何明細寫入失敗後，查不到新增的訂單表頭。

## 原始檔案

想自己改程式或看完整內容時再開，建議在 `stage-03` 的 worktree 檢視。

- [`src/openapi.ts`](../../src/openapi.ts)：`openApi`、`DEFAULT_PRODUCT_LIMIT`、`MAX_PRODUCT_LIMIT`、`MAX_SQL_INTEGER`
- [`src/api.ts`](../../src/api.ts)：`createApiRouter`、`GET /products`、`GET /orders/:id`、`POST /orders`
- [`src/catalog.ts`](../../src/catalog.ts)：`listProducts`、`getOrder`、`createSingleItemOrder`
