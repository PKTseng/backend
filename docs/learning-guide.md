# System Design Lab 學習指南

用同一個電商訂單系統練習如何辨識問題、量測結果與解釋技術取捨。先查 [進度](progress.md) 確認已發布版本，再依 [階段操作](stage-operations.md) 啟動自己的本機環境。[路線圖](roadmap.md) 列出階段實作範圍與驗收條件。

每個階段依「預測 → 操作 → 觀察 → 解釋」練習。先用一句話預測結果，追一次程式碼路徑，再執行階段文件的命令。記下環境、輸入、輸出、一次對照結果與限制，最後用自己的觀察回答理解檢核與面試題。

已發布階段附有實際命令、程式路徑及結果。規劃中的現象可當作預測，實驗觀察請記錄自己執行時的輸出。

## 如何使用這份指南

### `docs/` 各資料夾與檔案用途

| 路徑 | 用途 | 建議閱讀時機 |
| --- | --- | --- |
| `docs/lessons/` | 主教材：前置知識、核心術語、技術原理、替代方案與取捨。 | 每階段必讀，第一步深入教材。 |
| `docs/architecture/` | 功能與非功能需求、系統架構圖與 Request Lifecycle。 | 讀完主教材與程式碼後，把流程連成全景。 |
| `docs/experiments/` | 本機啟動、停止、重置、驗證指令、觀察點與實測數據。 | 理解概念後動手執行，對照預測與輸出。 |
| `docs/interview/` | System Design 面試題（附情境追問）。 | 實驗完成後，用來口頭檢驗是否真懂。 |
| `docs/adr/` | Architecture Decision Record：技術選型理由、替代方案與風險。 | 選讀；想理解「為何選 A 不選 B」時看。 |
| [`docs/glossary.md`](glossary.md) | 中英文技術詞彙表。 | 隨時查閱，遇到陌生英文術語就翻。 |
| [`docs/roadmap.md`](roadmap.md) / [`docs/evolution.md`](evolution.md) | 12 階段完整課綱與跨階段架構／效能比較總覽。 | 建議學到中段（約階段 4–6）再回頭看全景。 |
| [`docs/progress.md`](progress.md) | 各階段實作驗收狀態與個人學習檢核勾選表。 | 每完成一階段動手練習後記錄進度。 |
| [`docs/stage-operations.md`](stage-operations.md) | 各階段環境隔離、版本切換、啟動、停止與重置手冊。 | 準備在獨立環境動手跑實驗時查閱。 |

### 每階段固定閱讀順序

1. **`learning-guide.md` 該階段段落**：先看學習目標與「閱讀清單」，知道這關只要看哪些檔案。
2. **`docs/lessons/XX-*.md`**：讀主教材，不懂的術語對照 [`docs/glossary.md`](glossary.md)。
3. **對照該階段程式碼**：只讀清單上列出的檔案與函式／路由。
4. **`docs/architecture/XX-*.md`**：看架構圖與 Request Lifecycle，確認請求流向。
5. **`docs/experiments/XX-*.md`**：實際啟動環境、跑測試與前後對照實驗。
6. **`docs/interview/XX-*.md`**：用自己的話回答面試題作自我檢查（無獨立面試題之階段改答 `learning-guide` 內的題目）。
7. **`docs/adr/00XX-*.md`（選讀）**：補充技術選型背景與架構取捨。

### 為什麼要用 Git Tag 看該階段程式碼？

`main` 分支包含全部 12 階段疊加後的最終程式；如果你剛開始學第 1 階段卻直接看 `main`，會同時看到資料庫、登入、Redis、RabbitMQ、監控等後續檔案而眼花撩亂。建議用 `git worktree` 為目前學習的階段開一個乾淨資料夾（例如階段 1）：

```powershell
git worktree add ..\system-design-lab-stage-01 stage-01
```

> **注意**：本指南與 `docs/lessons/` 中指向 `src/`、`sql/`、`experiments/`、`ops/` 等程式檔的連結，點開的都是 `main` 的最終版，內容已包含後續所有階段。要看某階段當時的程式，請在該階段的 worktree 資料夾（例如 `..\system-design-lab-stage-01`）開啟相同路徑的檔案。

想快速看相鄰兩階段新增或修改了哪些檔案，可用：

```powershell
git diff stage-01 stage-02 --stat
```

> 進階離線 bundle 切換與隔離重置做法見 [階段操作](stage-operations.md)。

## 01 · HTTP 與 Node.js

- **學什麼與為什麼**：認識 loopback、TCP socket、HTTP、Express middleware 與 Event Loop。這些概念讓你從 client 的結果定位故障發生在哪一層。
- **看程式碼**：從 [`src/server.ts`](../src/server.ts) 的 `listen` 追到 [`src/app.ts`](../src/app.ts) 的 Request ID、路由、JSON parser 與錯誤處理，再讀 [Event Loop 實驗入口](../experiments/event-loop.mjs)。
- **操作與觀察**：啟動服務後，用 `curl.exe -i http://127.0.0.1:3000/health` 看 status、headers 與 body。執行 `npm.cmd test` 和 `npm.cmd run experiment:event-loop`，比較兩種等待方式對 `/health` p95 的影響。參考 [教學](lessons/01-http-node-express.md)、[架構](architecture/01-http-server.md) 和 [實驗](experiments/01-http-and-event-loop.md)。
- **理解檢核**：用 curl 輸出區分連線失敗、404 與無效 JSON，並以實測解釋同步阻塞對同一程序的影響。
- **面試題**：為什麼 `async` handler 裡的同步計算仍能拖慢健康檢查？你會考慮哪種隔離方式？見 [完整題組](interview/01-http-node.md)。

### 閱讀清單

> 程式碼連結開啟的是 `main` 最終版，請在 `stage-01` 的 worktree 開啟相同路徑閱讀。

| 順序 | 檔案路徑（相對 repo 根目錄） | 看什麼 |
| --- | --- | --- |
| 1 | [`docs/lessons/01-http-node-express.md`](lessons/01-http-node-express.md) | 主教材：loopback、TCP socket、HTTP 訊息、Middleware 與 Event Loop。 |
| 2 | [`src/server.ts`](../src/server.ts) → `server.listen` | 如何把 Express app 交給 `createServer` 並綁定 `127.0.0.1:3000`。 |
| 3 | [`src/app.ts`](../src/app.ts) → `createApp`、`GET /health`、`POST /echo`、`handleError` | 請求由上往下的 Middleware、JSON 驗證、404 fallback 與四參數錯誤處理。 |
| 4 | [`experiments/event-loop.mjs`](../experiments/event-loop.mjs) → `runPair`、`measure`、`percentile` | 如何並發送出慢請求與 `/health` 並計算 p50/p95。 |
| 5 | [`docs/architecture/01-http-server.md`](architecture/01-http-server.md) | 需求、架構圖與 Request Lifecycle。 |
| 6 | [`docs/experiments/01-http-and-event-loop.md`](experiments/01-http-and-event-loop.md) | 動手用 curl 診斷錯誤與執行 Event Loop 實驗。 |
| 7 | [`docs/interview/01-http-node.md`](interview/01-http-node.md) | 自我檢查：HTTP、Middleware 與 Event Loop 面試題。 |
| 8 | [`docs/adr/0001-http-server-foundation.md`](adr/0001-http-server-foundation.md) | 選讀：為何選 Node.js + Express + TypeScript 單體起步。 |

## 02 · SQL 與資料模型

- **學什麼與為什麼**：用 migration、key、constraint、JOIN 和參數化查詢表示使用者、商品、庫存、訂單與明細。資料庫需在不同寫入路徑下守住資料 invariant。
- **看程式碼**：讀 [DDL](../sql/migrations/001_initial.sql)、[pg 連線池](../src/db.ts) 及 [實驗查詢](../experiments/stage-02-db.mjs)。找出約束、參數綁定與 savepoint。
- **操作與觀察**：依 [操作與實測](experiments/02-postgresql.md) 啟動 PostgreSQL，執行 `npm.cmd run db:migrate`、`npm.cmd run test:stage-02` 和 `npm.cmd run experiment:stage-02`，對照三個 SQLSTATE 與錯誤資料筆數。見 [架構](architecture/02-postgresql.md) 與 [教學](lessons/02-postgresql.md)。
- **理解檢核**：畫出一筆訂單與多筆明細的關聯，說明一條 constraint 阻止的資料錯誤，從 JOIN 輸出核對。
- **面試題**：哪些規則適合留在資料庫，哪些規則需要應用服務參與？若寫入量變大，這個決策有何代價？
- **原始資料**：[PostgreSQL Constraints](https://www.postgresql.org/docs/current/ddl-constraints.html)、[node-postgres Queries](https://node-postgres.com/features/queries)。

### 閱讀清單

> 程式碼連結開啟的是 `main` 最終版，請在 `stage-02` 的 worktree 開啟相同路徑閱讀。

| 順序 | 檔案路徑（相對 repo 根目錄） | 看什麼 |
| --- | --- | --- |
| 1 | [`docs/lessons/02-postgresql.md`](lessons/02-postgresql.md) | 主教材：Primary/Foreign/Unique/Check 約束、JOIN 與參數化查詢。 |
| 2 | [`sql/migrations/001_initial.sql`](../sql/migrations/001_initial.sql) → `users`、`products`、`inventory`、`orders`、`order_items` | 五張核心資料表、外鍵關聯與 `CHECK` 規則。 |
| 3 | [`src/db.ts`](../src/db.ts) → `localDatabaseUrl`、`openDatabase` | `pg.Pool` 連線池設定與本機資料庫位址。 |
| 4 | [`experiments/stage-02-db.mjs`](../experiments/stage-02-db.mjs) → `withLabSchema`、`tryWrite`、`measureConstraints` | 臨時 schema 隔離、`SAVEPOINT` 測試非法寫入與 SQLSTATE 收集。 |
| 5 | [`docs/architecture/02-postgresql.md`](architecture/02-postgresql.md) | 資料模型 ER 關聯與 SQL 查詢路徑。 |
| 6 | [`docs/experiments/02-postgresql.md`](experiments/02-postgresql.md) | 啟動本機 PostgreSQL、跑 migration 與有無約束對照實驗。 |
| 7 | 本階段無獨立文件（`docs/interview/` 無 02 檔案） | 改以本段落上方的面試題自我檢查。 |
| 8 | [`docs/adr/0002-postgresql-relational-storage.md`](adr/0002-postgresql-relational-storage.md) | 選讀：為何選 PostgreSQL 與原生 SQL（`pg`）而非一開始就上 ORM。 |

## 03 · API 與應用架構

- **學什麼與為什麼**：用 OpenAPI 表達商品、庫存與訂單契約，設計輸入驗證、錯誤回應、分頁及各層責任。穩定契約有助 client 判斷可重試或須修正輸入。
- **看程式碼**：把 [OpenAPI](../src/openapi.ts) 的 operation 和 schema 對到 [路由](../src/api.ts) 及 [SQL](../src/catalog.ts)，追正常回應和錯誤回應各一次。
- **操作與觀察**：啟動專用 PostgreSQL 並套用 migration，以 `npm.cmd run test:stage-03` 和 `npm.cmd run experiment:stage-03` 檢查分頁、訂單和契約。記錄 HTTP status、欄位及資料庫的訂單筆數。
- **理解檢核**：指出 request 哪一層拒絕無效頁碼或訂單欄位，預測超出資料範圍的分頁回應。
- **面試題**：Offset pagination 與 cursor pagination 各適用於什麼資料更新型態？排序欄位相同時會發生什麼？
- **原始資料**：[OpenAPI Specification](https://spec.openapis.org/oas/v3.1.1.html)。

### 閱讀清單

> 程式碼連結開啟的是 `main` 最終版，請在 `stage-03` 的 worktree 開啟相同路徑閱讀。

| 順序 | 檔案路徑（相對 repo 根目錄） | 看什麼 |
| --- | --- | --- |
| 1 | [`docs/lessons/03-api-and-openapi.md`](lessons/03-api-and-openapi.md) | 主教材：API 契約、Keyset pagination、價格快照與單一 SQL 原子性。 |
| 2 | [`src/openapi.ts`](../src/openapi.ts) → `openApi`、`DEFAULT_PRODUCT_LIMIT`、`MAX_PRODUCT_LIMIT`、`MAX_SQL_INTEGER` | OpenAPI 3.1 路徑、狀態碼與 JSON schema 契約定義。 |
| 3 | [`src/api.ts`](../src/api.ts) → `createApiRouter`、`GET /products`、`GET /orders/:id`、`POST /orders` | 參數與 JSON body 驗證、錯誤狀態碼與 `201 Location` 回應（請於 `stage-03` 檢視）。 |
| 4 | [`src/catalog.ts`](../src/catalog.ts) → `listProducts`、`getOrder`、`createSingleItemOrder` | Keyset 分頁 SQL（多讀一列判尾頁）、訂單聚合查詢與單句 CTE 寫入。 |
| 5 | [`docs/architecture/03-api-and-openapi.md`](architecture/03-api-and-openapi.md) | API 契約規格、架構圖與建立訂單 Request Lifecycle。 |
| 6 | [`docs/experiments/03-api-and-openapi.md`](experiments/03-api-and-openapi.md) | 動手驗證分頁、下單、無效輸入與 `/openapi.json`。 |
| 7 | [`docs/interview/03-api-and-openapi.md`](interview/03-api-and-openapi.md) | 自我檢查：REST 契約、Keyset 分頁與單句原子性面試題。 |
| 8 | 本階段無獨立文件（`docs/adr/` 無 0003 檔案） | 選讀改看主教材內的「取捨」小節。 |

## 04 · 身分與存取控制

- **學什麼與為什麼**：理解 authentication、authorization、password hashing（`scrypt`）、opaque session token 及資源所有權。知道請求者身分後，服務還需要判斷可讀寫的資料。
- **看程式碼**：讀 [認證模組](../src/auth.ts)、[受保護路由](../src/api.ts) 與 [session migration](../sql/migrations/002_auth.sql)，追一次登入、`requireAuth` 與訂單 `userId` 比對。
- **操作與觀察**：套用 migration 後執行 `npm.cmd run test:stage-04` 與 `npm.cmd run experiment:stage-04`。對照基準與階段 4 的 `401`、`403`、`200`、登出撤銷及資料庫訂單數。參考 [教學](lessons/04-auth-and-access-control.md)、[架構](architecture/04-auth-and-access-control.md) 與 [實驗](experiments/04-auth-and-access-control.md)。
- **理解檢核**：寫出匿名、登入者本人和另一使用者的預期回應，解釋為何密碼用 `scrypt` 而 session token 用 `SHA-256`。
- **面試題**：伺服器端 session 與 bearer JWT 在撤銷、跨實例驗證及遭竊後影響上各有什麼代價？見 [完整題組](interview/04-auth-and-access-control.md)。
- **原始資料**：[Node.js Crypto](https://nodejs.org/api/crypto.html#cryptoscryptpassword-salt-keylen-options-callback)、[RFC 9110 HTTP Semantics](https://www.rfc-editor.org/rfc/rfc9110.html)。

### 閱讀清單

> 程式碼連結開啟的是 `main` 最終版，請在 `stage-04` 的 worktree 開啟相同路徑閱讀。

| 順序 | 檔案路徑（相對 repo 根目錄） | 看什麼 |
| --- | --- | --- |
| 1 | [`docs/lessons/04-auth-and-access-control.md`](lessons/04-auth-and-access-control.md) | 主教材：AuthN vs AuthZ、`scrypt`、Opaque Session 與 IDOR 防護。 |
| 2 | [`sql/migrations/002_auth.sql`](../sql/migrations/002_auth.sql) → `users.password_hash`、`sessions`、`sessions_user_id_idx` | 密碼雜湊欄位與 `sessions` 表結構。 |
| 3 | [`src/auth.ts`](../src/auth.ts) → `hashPassword`、`verifyPassword`、`hashSessionToken`、`createSession`、`findSessionUser`、`requireAuth`、`createAuthRouter` | 註冊／登入／登出／`/me` 路由、常數時間比對與 Bearer token 驗證 middleware。 |
| 4 | [`src/api.ts`](../src/api.ts) → `createApiRouter`、`GET /orders`、`GET /orders/:id`、`POST /orders` | 套用 `requireAuth`、從 session 取得下單者 `userId` 與 `403` 所有權比對。 |
| 5 | [`docs/architecture/04-auth-and-access-control.md`](architecture/04-auth-and-access-control.md) | 權限契約表與 `GET /api/orders/:id` Request Lifecycle。 |
| 6 | [`docs/experiments/04-auth-and-access-control.md`](experiments/04-auth-and-access-control.md) | 執行無保護基準 vs 階段 4 的 401/403/登出撤銷實測。 |
| 7 | [`docs/interview/04-auth-and-access-control.md`](interview/04-auth-and-access-control.md) | 自我檢查：Session vs JWT、密碼與 token 雜湊模型面試題。 |
| 8 | [`docs/adr/0004-scrypt-and-opaque-sessions.md`](adr/0004-scrypt-and-opaque-sessions.md) | 選讀：為何選 `scrypt` 與 PostgreSQL Opaque Session。 |

## 05 · 併發與資料一致性

- **學什麼與為什麼**：認識 atomic update、transaction、isolation、lock（`FOR UPDATE`）、rollback 與 `40001` 重試，避免並行下單超賣或重複取消補庫存。
- **看程式碼**：讀 [`src/db.ts`](../src/db.ts) 的 `withTransaction` 與 [`src/catalog.ts`](../src/catalog.ts) 的 `createSingleItemOrder`／`cancelOrder`，確認單一 `PoolClient` 交易邊界與條件式 `UPDATE`。
- **操作與觀察**：執行 `npm.cmd run test:stage-05` 與 `npm.cmd run experiment:stage-05`，對照基準（2 併發買 7 賣出 14 件、超賣 4 件）與階段 5（`201`/`409` 零超賣、10 併發精準成交 5 筆、雙取消不重複補庫存）。參考 [教學](lessons/05-concurrency.md)、[架構](architecture/05-concurrency.md) 與 [實驗](experiments/05-concurrency.md)。
- **理解檢核**：畫出兩個請求同時搶 10 件庫存的時間線，標出 PostgreSQL `READ COMMITTED` 列鎖與 `WHERE available >= $2` 重估發生的位置。
- **面試題**：你會用條件式 `UPDATE`、列鎖或 `SERIALIZABLE` isolation 嗎？如何處理等待、回滾及重試成本？見 [完整題組](interview/05-concurrency.md)。
- **原始資料**：[PostgreSQL Transaction Isolation](https://www.postgresql.org/docs/current/transaction-iso.html)。

### 閱讀清單

> 程式碼連結開啟的是 `main` 最終版，請在 `stage-05` 的 worktree 開啟相同路徑閱讀。

| 順序 | 檔案路徑（相對 repo 根目錄） | 看什麼 |
| --- | --- | --- |
| 1 | [`docs/lessons/05-concurrency.md`](lessons/05-concurrency.md) | 主教材：Lost Update、ACID 交易、條件式原子 `UPDATE` 與 `FOR UPDATE`。 |
| 2 | [`src/db.ts`](../src/db.ts) → `openDatabase`、`withTransaction` | 單一 `PoolClient` 交易生命週期、`ROLLBACK` 與 `40001`/`40P01` 重試。 |
| 3 | [`src/catalog.ts`](../src/catalog.ts) → `createSingleItemOrder`、`cancelOrder` | 條件式扣庫存（`WHERE available >= $2`）與 `SELECT ... FOR UPDATE` 取消退庫存。 |
| 4 | [`src/api.ts`](../src/api.ts) → `POST /orders`、`POST /orders/:id/cancel` | 庫存不足與重複取消如何對應回傳 HTTP `409 Conflict`。 |
| 5 | [`docs/architecture/05-concurrency.md`](architecture/05-concurrency.md) | 兩條併發 Session 搶庫存的時序圖與不變量定義。 |
| 6 | [`docs/experiments/05-concurrency.md`](experiments/05-concurrency.md) | 動手重現超賣基準並驗證零超賣與雙取消防護。 |
| 7 | [`docs/interview/05-concurrency.md`](interview/05-concurrency.md) | 自我檢查：悲觀鎖、樂觀鎖、Deadlock 與 `SERIALIZABLE` 面試題。 |
| 8 | [`docs/adr/0005-transactional-inventory-locking.md`](adr/0005-transactional-inventory-locking.md) | 選讀：為何選條件式 `UPDATE` 與 `FOR UPDATE` 保護庫存。 |

## 06 · 效能與索引

- **學什麼與為什麼**：用 `EXPLAIN (ANALYZE, BUFFERS)`、p95、吞吐量及錯誤率辨認慢查詢。複合 B-Tree 索引大幅加速讀取，但會增加儲存與寫入成本，須以代表性 workload 權衡。
- **看程式碼**：讀 [`sql/migrations/003_indexes.sql`](../sql/migrations/003_indexes.sql)、[`src/catalog.ts`](../src/catalog.ts) 的 `listUserOrders` CTE，以及 [`experiments/stage-06-indexing.mjs`](../experiments/stage-06-indexing.mjs) 與 [`experiments/stage-06-k6.js`](../experiments/stage-06-k6.js)。
- **操作與觀察**：執行 `scripts/stage-06-install-k6.ps1`、`npm.cmd run test:stage-06` 與 `npm.cmd run experiment:stage-06`，對照 50k 訂單下索引前後的執行計畫（`Seq Scan` → `Index Only Scan`）、p95（21.98 → 6.95 ms）、吞吐量（781 → 2,295 req/s）與寫入成本（+36.6%）。參考 [教學](lessons/06-indexing.md)、[架構](architecture/06-indexing.md) 與 [實驗](experiments/06-indexing.md)。
- **理解檢核**：由 plan 及實測解釋為何 `(user_id, status, id)` 順序能省去排序節點，並指出至少兩個會影響壓測結果的變因。
- **面試題**：為何加索引後 PostgreSQL 仍可能做 sequential scan？你會先查哪些資料和計畫統計？見 [完整題組](interview/06-indexing.md)。
- **原始資料**：[PostgreSQL Using EXPLAIN](https://www.postgresql.org/docs/current/using-explain.html)、[k6 Built-in Metrics](https://grafana.com/docs/k6/latest/using-k6/metrics/reference/)。

### 閱讀清單

> 程式碼連結開啟的是 `main` 最終版，請在 `stage-06` 的 worktree 開啟相同路徑閱讀。

| 順序 | 檔案路徑（相對 repo 根目錄） | 看什麼 |
| --- | --- | --- |
| 1 | [`docs/lessons/06-indexing.md`](lessons/06-indexing.md) | 主教材：`EXPLAIN (ANALYZE, BUFFERS)`、複合 B-Tree 順序與寫入放大取捨。 |
| 2 | [`sql/migrations/003_indexes.sql`](../sql/migrations/003_indexes.sql) → `orders_user_id_id_idx`、`orders_user_id_status_id_idx` | 等值欄位在前、排序鍵 `id` 在後的複合索引定義。 |
| 3 | [`src/catalog.ts`](../src/catalog.ts) → `listUserOrders` | 先在 `page_orders` CTE 取單頁 21 筆再 `LEFT JOIN order_items` 的寫法。 |
| 4 | [`experiments/stage-06-indexing.mjs`](../experiments/stage-06-indexing.mjs) → `runExplain`、`runK6`、`measureWriteOverhead` | 50k 筆訂單基準、執行計畫解析與寫入／索引空間量測。 |
| 5 | [`experiments/stage-06-k6.js`](../experiments/stage-06-k6.js) → `options`、預設函式（`export default function`） | k6 虛擬使用者（VU）、壓測時長與失敗率門檻設定。 |
| 6 | [`docs/architecture/06-indexing.md`](architecture/06-indexing.md) | 索引前後的查詢路徑架構圖。 |
| 7 | [`docs/experiments/06-indexing.md`](experiments/06-indexing.md) | 安裝可攜式 k6 並重跑索引前後對照實測。 |
| 8 | [`docs/interview/06-indexing.md`](interview/06-indexing.md) | 自我檢查：複合索引前綴、尾延遲與線上建索引面試題。 |
| 9 | [`docs/adr/0006-composite-indexes-and-k6.md`](adr/0006-composite-indexes-and-k6.md) | 選讀：複合索引、CTE 改寫與 k6 選型理由。 |

## 07 · 快取

- **學什麼與為什麼**：認識 cache-aside、cold/warm cache、TTL、主動失效（`DEL`）與 Fail-Open 降級，衡量卸載資料庫讀取負載與陳舊資料視窗之間的取捨。
- **看程式碼**：讀 [`src/cache.ts`](../src/cache.ts) 與 [`src/api.ts`](../src/api.ts) 的 `GET/PATCH /api/products/:id`，追蹤 `X-Cache` 標頭與下單／取消時的快取失效點。
- **操作與觀察**：啟動 PostgreSQL 與 `scripts/stage-07-redis.ps1 start`，執行 `npm.cmd run test:stage-07` 與 `npm.cmd run experiment:stage-07`。觀察 300 次讀取的 DB 查詢數（300 → 0）、命中率（99.67%）、未失效陳舊視窗（1,730 ms）與 `PATCH` 立即失效（0 ms）。參考 [教學](lessons/07-caching.md)、[架構](architecture/07-caching.md) 與 [實驗](experiments/07-caching.md)。
- **理解檢核**：逐步說明一次 `MISS` 如何變成 `HIT`，並比較「先寫 DB 再刪快取」與「先刪快取再寫 DB」在併發下的風險。
- **面試題**：熱門快取一起過期時，資料庫會承受什麼負載？你如何量測並降低同時回源的風險？見 [完整題組](interview/07-caching.md)。
- **原始資料**：[Redis EXPIRE](https://redis.io/docs/latest/commands/expire/)。

### 閱讀清單

> 程式碼連結開啟的是 `main` 最終版，請在 `stage-07` 的 worktree 開啟相同路徑閱讀。

| 順序 | 檔案路徑（相對 repo 根目錄） | 看什麼 |
| --- | --- | --- |
| 1 | [`docs/lessons/07-caching.md`](lessons/07-caching.md) | 主教材：Cache-Aside、TTL、先寫 DB 再 `DEL` 與 Fail-Open 降級。 |
| 2 | [`src/cache.ts`](../src/cache.ts) → `ProductCache`、`createRedisProductCache` | Redis 命名空間前綴、`EX` TTL、統計計數與斷線 Fail-Open。 |
| 3 | [`src/catalog.ts`](../src/catalog.ts) → `getProduct`、`updateProductPrice` | 單一商品讀取與價格更新 SQL。 |
| 4 | [`src/api.ts`](../src/api.ts) → `GET /products/:id`、`PATCH /products/:id`、`POST /orders`、`POST /orders/:id/cancel` | `X-Cache: HIT/MISS/BYPASS` 標頭邏輯與所有寫入路徑的主動 `invalidate`。 |
| 5 | [`docs/architecture/07-caching.md`](architecture/07-caching.md) | Redis 快取讀寫與失效流向架構圖。 |
| 6 | [`docs/experiments/07-caching.md`](experiments/07-caching.md) | 啟動 Redis 實測冷熱快取、DB 回源數與陳舊資料視窗。 |
| 7 | [`docs/interview/07-caching.md`](interview/07-caching.md) | 自我檢查：Cache Stampede、快取穿透與失效競態面試題。 |
| 8 | [`docs/adr/0007-redis-cache-aside.md`](adr/0007-redis-cache-aside.md) | 選讀：引入 `redis` 套件與 Cache-Aside 選型取捨。 |

## 08 · 容器與水平擴展

- **學什麼與為什麼**：用 Multi-stage Docker 與 Docker Compose 封裝環境，以 Nginx 反向代理與負載平衡將請求分給兩個無狀態實例（`app-1`、`app-2`），消除應用層單點故障並驗證跨實例共享狀態。
- **看程式碼**：讀 [`Dockerfile`](../Dockerfile)、[`docker-compose.stage-08.yml`](../docker-compose.stage-08.yml)、[`docker/nginx/stage-08.conf`](../docker/nginx/stage-08.conf) 與 [`src/server.ts`](../src/server.ts) 的優雅關機與 `/ready`。
- **操作與觀察**：執行 `scripts/stage-08-compose.ps1 up`、`seed`、`npm.cmd run test:stage-08` 與 `npm.cmd run experiment:stage-08`，觀察 20/20 流量分配、跨實例 session 與 Redis HIT、停掉 `app-2` 時的 0% 錯誤率及停掉最後實例時的 100% 失敗。參考 [教學](lessons/08-scaling.md)、[架構](architecture/08-scaling.md) 與 [實驗](experiments/08-scaling.md)。
- **理解檢核**：說出 client、Nginx、`app-1`/`app-2`、Redis 與 PostgreSQL 的連線方向，解釋為何不需 sticky session 即可在兩個實例間無縫讀寫同一筆訂單。
- **面試題**：負載平衡器和共享資料庫各可能形成什麼單點？對滾動更新有何影響？見 [完整題組](interview/08-scaling.md)。
- **原始資料**：[Docker Compose 專案名稱](https://docs.docker.com/compose/how-tos/project-name/)、[Nginx HTTP Load Balancing](https://nginx.org/en/docs/http/load_balancing.html)。

### 閱讀清單

> 程式碼連結開啟的是 `main` 最終版，請在 `stage-08` 的 worktree 開啟相同路徑閱讀。

| 順序 | 檔案路徑（相對 repo 根目錄） | 看什麼 |
| --- | --- | --- |
| 1 | [`docs/lessons/08-scaling.md`](lessons/08-scaling.md) | 主教材：無狀態應用、Multi-stage Build、Round-Robin 與被動故障轉移。 |
| 2 | [`Dockerfile`](../Dockerfile) → `builder`、`runtime` 兩階段建置 | 如何分離編譯期與執行期映像，只打包 `dist/` 與正式依賴。 |
| 3 | [`docker-compose.stage-08.yml`](../docker-compose.stage-08.yml) → `postgres`、`redis`、`migrate`、`app-1`、`app-2`、`nginx` | 6 容器相依順序、healthcheck、具名 volume 與 loopback port 隔離。 |
| 4 | [`docker/nginx/stage-08.conf`](../docker/nginx/stage-08.conf) → `upstream lab_backend`、`proxy_next_upstream` | 雙實例負載平衡、`max_fails`、`fail_timeout` 與自動重試設定。 |
| 5 | [`src/app.ts`](../src/app.ts) → `createApp`、`GET /ready` | `X-Instance-Id` 識別標頭與檢查資料庫連線的 readiness 端點。 |
| 6 | [`src/server.ts`](../src/server.ts) → `shutdown` | 收到 `SIGTERM`/`SIGINT` 後排空連線並釋放 DB／Redis 資源。 |
| 7 | [`docs/architecture/08-scaling.md`](architecture/08-scaling.md) | 6 容器網路拓撲與共享狀態架構圖。 |
| 8 | [`docs/experiments/08-scaling.md`](experiments/08-scaling.md) | 啟動 Compose 叢集、驗證跨實例狀態與停止實例故障轉移。 |
| 9 | [`docs/interview/08-scaling.md`](interview/08-scaling.md) | 自我檢查：非冪等重試風險、Liveness vs Readiness 與滾動更新面試題。 |
| 10 | [`docs/adr/0008-docker-compose-nginx-scaling.md`](adr/0008-docker-compose-nginx-scaling.md) | 選讀：Docker Compose 與 Nginx 本機水平擴展取捨。 |

## 09 · 佇列與非同步通知

- **學什麼與為什麼**：用 RabbitMQ 與獨立 worker 拆開下單回應與模擬通知，認識 durable queue、Publisher Confirms、manual ACK、重送（`redelivered`）與冪等去重。
- **看程式碼**：讀 [`src/queue.ts`](../src/queue.ts)、[`src/worker.ts`](../src/worker.ts)、[`sql/migrations/004_notifications.sql`](../sql/migrations/004_notifications.sql) 與 [`src/api.ts`](../src/api.ts) 的下單發布路徑。
- **操作與觀察**：啟動 PostgreSQL 與 `scripts/stage-09-rabbit.ps1 start`，執行 `npm.cmd run test:stage-09` 與 `npm.cmd run experiment:stage-09`，比較 API p95（141.74 → 9.97 ms）並驗證 worker 在 ACK 前崩潰後的重送與去重（2 次投遞、1 次通知）。參考 [教學](lessons/09-queue.md)、[架構](architecture/09-queue.md) 與 [實驗](experiments/09-queue.md)。
- **理解檢核**：指出 worker 若在寫入去重表前或後停止，訊息和業務結果可能分別出現什麼狀態，並找出本階段仍存在的 Dual Write 故障窗口。
- **面試題**：當通知供應商缺少冪等介面，你如何降低重送造成重複通知的風險？見 [完整題組](interview/09-queue.md)。
- **原始資料**：[RabbitMQ Consumer Acknowledgements and Publisher Confirms](https://www.rabbitmq.com/docs/confirms)。

### 閱讀清單

> 程式碼連結開啟的是 `main` 最終版，請在 `stage-09` 的 worktree 開啟相同路徑閱讀。

| 順序 | 檔案路徑（相對 repo 根目錄） | 看什麼 |
| --- | --- | --- |
| 1 | [`docs/lessons/09-queue.md`](lessons/09-queue.md) | 主教材：非同步解耦、Publisher Confirm、Manual ACK 與 At-Least-Once 去重。 |
| 2 | [`sql/migrations/004_notifications.sql`](../sql/migrations/004_notifications.sql) → `notifications`、`notifications_order_id_idx` | 以 `event_id PRIMARY KEY` 實作消費者去重的資料表。 |
| 3 | [`src/queue.ts`](../src/queue.ts) → `createRabbitPublisher`、`startNotificationWorker` | ConfirmChannel 發布、`prefetch(1)`、`ON CONFLICT DO NOTHING` 去重與手動 `ack`。 |
| 4 | [`src/worker.ts`](../src/worker.ts) → 背景啟動 `startNotificationWorker` 與 `shutdown` | 獨立通知 worker 程序入口與優雅停止。 |
| 5 | [`src/api.ts`](../src/api.ts) → `POST /orders` | 訂單寫入後呼叫 `notificationPublisher.publishOrderCreated`（並觀察 Dual Write 視窗）。 |
| 6 | [`docs/architecture/09-queue.md`](architecture/09-queue.md) | API、RabbitMQ、Worker 與 PostgreSQL 非同步架構圖。 |
| 7 | [`docs/experiments/09-queue.md`](experiments/09-queue.md) | 啟動 RabbitMQ 比較同步 vs 排隊延遲並重現 ACK 前崩潰重送。 |
| 8 | [`docs/interview/09-queue.md`](interview/09-queue.md) | 自我檢查：毒丸訊息 DLQ、背壓與 Dual Write 漏洞面試題。 |
| 9 | [`docs/adr/0009-rabbitmq-async-notifications.md`](adr/0009-rabbitmq-async-notifications.md) | 選讀：引入 `amqplib` 與 RabbitMQ 的理由及風險。 |

## 10 · 分散式一致性

- **學什麼與為什麼**：用模擬付款理解跨元件 Dual Write 失敗窗口，練習 HTTP `Idempotency-Key`、Transactional Outbox（`FOR UPDATE SKIP LOCKED`）、Consumer 去重與付款失敗 Saga 補償。
- **看程式碼**：讀 [`src/outbox.ts`](../src/outbox.ts)、[`sql/migrations/005_outbox_and_payments.sql`](../sql/migrations/005_outbox_and_payments.sql) 與 [`src/catalog.ts`](../src/catalog.ts) 的 `idempotency_keys` 交易邏輯。
- **操作與觀察**：啟動 PostgreSQL 與 RabbitMQ，執行 `npm.cmd run test:stage-10` 與 `npm.cmd run experiment:stage-10`，對比 Dual Write 崩潰（永久 `pending`）與 Outbox 補送收斂（309 ms 達 `paid`、重送去重 1 次），並確認付款失敗時庫存精準歸還（13→9→13）。參考 [教學](lessons/10-outbox.md)、[架構](architecture/10-outbox.md) 與 [實驗](experiments/10-outbox.md)。
- **理解檢核**：畫出交易提交、崩潰重啟、Relay 重送與 Consumer 去重的時間線，標出哪些步驟可以安全重試、哪些需要補償。
- **面試題**：若 event 已收到而 consumer 的成功回覆遺失，如何保證訂單狀態與付款副作用一致？見 [完整題組](interview/10-outbox.md)。
- **原始資料**：[AWS Transactional Outbox Pattern](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html)。

### 閱讀清單

> 程式碼連結開啟的是 `main` 最終版，請在 `stage-10` 的 worktree 開啟相同路徑閱讀。

| 順序 | 檔案路徑（相對 repo 根目錄） | 看什麼 |
| --- | --- | --- |
| 1 | [`docs/lessons/10-outbox.md`](lessons/10-outbox.md) | 主教材：Dual Write 問題、`Idempotency-Key`、Transactional Outbox 與 Saga 補償。 |
| 2 | [`sql/migrations/005_outbox_and_payments.sql`](../sql/migrations/005_outbox_and_payments.sql) → `idempotency_keys`、`outbox_events`、`outbox_events_unpublished_idx`、`payments` | 冪等鍵表、未發布 partial index 與付款去重表。 |
| 3 | [`src/catalog.ts`](../src/catalog.ts) → `createSingleItemOrder` | 同一交易內以 `pg_advisory_xact_lock` 與 `idempotency_keys` 阻擋重試重複建單。 |
| 4 | [`src/outbox.ts`](../src/outbox.ts) → `requestOrderPayment`、`relayOutboxBatch`、`startPaymentConsumer` | 寫入 Outbox、`FOR UPDATE SKIP LOCKED` 補送、去重結算與失敗退庫存補償。 |
| 5 | [`src/api.ts`](../src/api.ts) → `POST /orders`、`POST /orders/:id/pay` | `Idempotency-Key` 回放標頭與 `202 Accepted` 非同步付款端點。 |
| 6 | [`docs/architecture/10-outbox.md`](architecture/10-outbox.md) | API、Outbox Relay、RabbitMQ 與 Payment Consumer 時序圖。 |
| 7 | [`docs/experiments/10-outbox.md`](experiments/10-outbox.md) | 實測 Dual Write 崩潰 vs Outbox 復原與 Saga 補償退庫存。 |
| 8 | [`docs/interview/10-outbox.md`](interview/10-outbox.md) | 自我檢查：Outbox 清理、Polling vs CDC 與併發取消競態面試題。 |
| 9 | [`docs/adr/0010-transactional-outbox-and-saga.md`](adr/0010-transactional-outbox-and-saga.md) | 選讀：Polling Outbox 與 Saga 補償的決策與取捨。 |

## 11 · 可靠性與高可用

- **學什麼與為什麼**：用雙層 timeout（per-attempt + overall deadline）、Full Jitter 退避、Retry Budget、Circuit Breaker 與 SLO 管理下游瞬斷、掛死與硬故障，避免重試風暴放大災情。
- **看程式碼**：讀 [`src/resilience.ts`](../src/resilience.ts) 的 `CircuitBreaker`、`RetryBudget`、`fetchWithResilience` 與 [`src/api.ts`](../src/api.ts) 的 `GET /api/products/:id/quote`。
- **操作與觀察**：執行 `npm.cmd run test:stage-11` 與 `npm.cmd run experiment:stage-11`，對照 33% 瞬斷成功率（66.67% → 100%）、硬故障下游嘗試數（100 → 7，減載 93%）與掛死最大延遲（613.8 → 108.9 ms）。參考 [教學](lessons/11-reliability.md)、[架構](architecture/11-reliability.md) 與 [實驗](experiments/11-reliability.md)。
- **理解檢核**：依實測結果說明 `OPEN → HALF_OPEN → CLOSED` 如何保護故障依賴並自動復原，並指出多層服務應由哪一層消耗 retry budget。
- **面試題**：多層服務各自重試，會如何改變尖峰流量和請求期限？你如何選擇重試的位置？見 [完整題組](interview/11-reliability.md)。
- **原始資料**：[AWS Timeouts, Retries and Backoff with Jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/)。

### 閱讀清單

> 程式碼連結開啟的是 `main` 最終版，請在 `stage-11` 的 worktree 開啟相同路徑閱讀。

| 順序 | 檔案路徑（相對 repo 根目錄） | 看什麼 |
| --- | --- | --- |
| 1 | [`docs/lessons/11-reliability.md`](lessons/11-reliability.md) | 主教材：雙層超時、Full Jitter 指數退避、Retry Budget、斷路器與 SLO。 |
| 2 | [`src/resilience.ts`](../src/resilience.ts) → `CircuitBreaker`、`RetryBudget`、`fetchWithResilience`、`createResilientQuoteClient` | 三態斷路器狀態機、比例重試上限與 `AbortSignal.timeout` 實作。 |
| 3 | [`src/api.ts`](../src/api.ts) → `GET /products/:id/quote` | 呼叫彈性客戶端並在熔斷開啟時回傳 `503` 與 `Retry-After`。 |
| 4 | [`docs/architecture/11-reliability.md`](architecture/11-reliability.md) | 斷路器 `CLOSED / OPEN / HALF_OPEN` 狀態轉換圖。 |
| 5 | [`docs/experiments/11-reliability.md`](experiments/11-reliability.md) | 執行瞬斷、硬故障防重試風暴與掛死超時三組對照實驗。 |
| 6 | [`docs/interview/11-reliability.md`](interview/11-reliability.md) | 自我檢查：多層重試放大、Full Jitter 與錯誤預算面試題。 |
| 7 | [`docs/adr/0011-resilience-primitives.md`](adr/0011-resilience-primitives.md) | 選讀：為何自建無外部依賴彈性原語而非引入黑箱套件。 |

## 12 · 可觀測性與維運

- **學什麼與為什麼**：用 Metrics（Prometheus RED）、Structured Logs 與 W3C OpenTelemetry Traces 聯動定位故障，並以 Prometheus 告警規則、Grafana 聲明式儀表板與 Blue/Green 回滾演練建立可觀測維運能力。
- **看程式碼**：讀 [`src/observability.ts`](../src/observability.ts)、[`ops/prometheus/prometheus.yml`](../ops/prometheus/prometheus.yml)、[`ops/prometheus/alerts.yml`](../ops/prometheus/alerts.yml) 與 [`ops/grafana/dashboards/system-design-lab.json`](../ops/grafana/dashboards/system-design-lab.json)。
- **操作與觀察**：執行 `npm.cmd run test:stage-12`、啟動 `scripts/stage-12-observability.ps1 start` 並於 WSL2 執行 `node experiments/stage-12-observability.mjs`。驗證 Prometheus 抓取、Grafana 儀表板、`HighHttp5xxErrorRate` 告警（1,213 ms）、`X-Request-Id`/`X-Trace-Id` 關聯與 `v1.1.0-bad → v1.0.0` 回滾（20 ms）。參考 [教學](lessons/12-observability.md)、[架構](architecture/12-observability.md) 與 [實驗](experiments/12-observability.md)。
- **理解檢核**：給定一個故障時間與 `X-Request-Id`，說出如何依序從 Prometheus 指標、Trace Span 與結構化日誌追到失敗版本與路由，並解釋為何禁止高基數 label。
- **面試題**：如何設計可回滾的部署，讓新舊版本短時間共用資料庫？哪些訊號可以決定回滾？見 [完整題組](interview/12-observability.md)。
- **原始資料**：[Prometheus Metric Types](https://prometheus.io/docs/concepts/metric_types/)、[OpenTelemetry Signals](https://opentelemetry.io/docs/concepts/signals/)。

### 閱讀清單

> 程式碼連結開啟的是 `main` 最終版，請在 `stage-12` 的 worktree 開啟相同路徑閱讀。

| 順序 | 檔案路徑（相對 repo 根目錄） | 看什麼 |
| --- | --- | --- |
| 1 | [`docs/lessons/12-observability.md`](lessons/12-observability.md) | 主教材：RED Metrics、W3C `traceparent`、結構化日誌與可回滾部署。 |
| 2 | [`src/observability.ts`](../src/observability.ts) → `ObservabilityRegistry`（`middleware`、`getSpans`、`getLogs`、`renderPrometheusMetrics`）、`parseTraceparent`、`normalizeRoute` | 低基數路由正規化、Prometheus 0.0.4 指標輸出與 Trace/Log 關聯。 |
| 3 | [`src/app.ts`](../src/app.ts) → `GET /metrics`、`GET /version`、`GET /debug/traces`、`GET /debug/logs` | 掛載可觀測性 middleware 與本機指標／追蹤／日誌端點。 |
| 4 | [`ops/prometheus/prometheus.yml`](../ops/prometheus/prometheus.yml) → `scrape_configs` | Prometheus 每秒抓取 `127.0.0.1:3012/metrics` 與載入告警規則設定。 |
| 5 | [`ops/prometheus/alerts.yml`](../ops/prometheus/alerts.yml) → `HighHttp5xxErrorRate`、`HighHttpP95Latency` | 以 PromQL 定義 5xx 錯誤率與 p95 延遲告警門檻。 |
| 6 | [`ops/grafana/dashboards/system-design-lab.json`](../ops/grafana/dashboards/system-design-lab.json) → `panels`（RED 與版本面板） | Dashboard as Code：自動掛載請求率、5xx 比例、p95 與版本資訊。 |
| 7 | [`docs/architecture/12-observability.md`](architecture/12-observability.md) | Blue/Green 路由、Prometheus 與 Grafana 三支柱串接架構圖。 |
| 8 | [`docs/experiments/12-observability.md`](experiments/12-observability.md) | 啟動 Prometheus/Grafana 演練缺陷版本告警、定位與自動回滾。 |
| 9 | [`docs/interview/12-observability.md`](interview/12-observability.md) | 自我檢查：高基數爆炸、Trace 採樣與 Expand-and-Contract 遷移面試題。 |
| 10 | [`docs/adr/0012-prometheus-grafana-otel-observability.md`](adr/0012-prometheus-grafana-otel-observability.md) | 選讀：Prometheus + W3C Trace + 聲明式 Grafana 選型理由。 |
