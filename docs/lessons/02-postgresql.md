# 階段 2 · PostgreSQL、原生 SQL 與資料一致性

## 本階段搭配檔案

完整閱讀順序見 [學習指南](../learning-guide.md)。

**搭配文件**
- 架構：[02-postgresql.md](../architecture/02-postgresql.md)
- 實驗：[02-postgresql.md](../experiments/02-postgresql.md)
- 面試題：本階段無獨立文件（見 [學習指南](../learning-guide.md) 階段 02）
- ADR：[0002-postgresql-relational-storage.md](../adr/0002-postgresql-relational-storage.md)

**對照程式碼**（建議於 `stage-02` 檢視）
- [`sql/migrations/001_initial.sql`](../../sql/migrations/001_initial.sql)：`users`、`products`、`inventory`、`orders`、`order_items`
- [`src/db.ts`](../../src/db.ts)：`localDatabaseUrl`、`openDatabase`
- [`experiments/stage-02-db.mjs`](../../experiments/stage-02-db.mjs)：`withLabSchema`、`tryWrite`、`measureConstraints`

## 前置知識與目的

先能用 curl 分辨 server 與 TCP，再用兩個 client 共享一份資料。**Schema** 描述表與約束，**constraint** 定義資料庫要維持的規則，**invariant** 是業務希望永遠成立的條件。可先跑記憶體基準，理解缺少約束會留下哪些資料，再比對 [實驗](../experiments/02-postgresql.md)。

## 從需求到資料模型

- **Primary Key** 識別資料列，系統以 identity 產生整數 ID。**Unique** 讓 email 與 SKU 各自不可重複。
- **Foreign Key** 讓訂單只能引用存在的使用者，明細只能引用存在的訂單與商品。`inventory.product_id` 同時是主鍵與外鍵，每個商品至多有一列庫存。
- **Check Constraint** 驗證單列條件，庫存不能小於 0，數量必須大於 0。`NOT NULL` 另行約束缺值。
- `price_cents`、`unit_price_cents` 使用整數分。訂單明細保存當時單價，商品日後調價，既有訂單仍按原價計算。本練習只有一種貨幣，且價格與數量須控制在整數資料型別範圍。
- `PRIMARY KEY (order_id, product_id)` 讓同一訂單的同商品只有一筆明細。實作若容許同商品分成不同促銷條目，可改用明細 ID。

先讀 [DDL](../../sql/migrations/001_initial.sql) 和 [架構圖](../architecture/02-postgresql.md)。 [PostgreSQL Constraints](https://www.postgresql.org/docs/17/ddl-constraints.html)

## 讀程式與查詢

1. [src/db.ts](../../src/db.ts) 用 `new Pool` 管理 TCP 連線。短查詢可借還連線，交易需要整段使用同一個 client。關閉測試時用 `pool.end()` 回收資源。
2. [Migration runner](../../scripts/migrate.mjs) 把 `sql/migrations` 按檔名順序套用，並在相同交易記下檔名。已發布的檔案保持固定，下一次 schema 變更新增檔案。Advisory lock 讓同一資料庫中合作的 migration runner 依序執行。
3. [訂單 JOIN](../../sql/stage-02-order-summary.sql) 用訂單 ID 串接各表。`$1` 由 pg 綁定值，查詢結構與輸入分開，字串內的標點按一般資料處理。Column name 等識別字需要固定集合或適當識別字處理，無法用同一套值參數替換。
4. [實驗程式](../../experiments/stage-02-db.mjs) 用 transaction 為個別驗證配置 schema，並以 savepoint 從預期的 constraint 錯誤恢復。`ROLLBACK` 移除實驗本次建立的 schema 與資料，成功和例外路徑皆歸還 client。

[node-postgres Queries](https://node-postgres.com/features/queries) · [node-postgres Pooling](https://node-postgres.com/features/pooling) · [PostgreSQL SAVEPOINT](https://www.postgresql.org/docs/17/sql-savepoint.html) · [PostgreSQL Advisory Locks](https://www.postgresql.org/docs/17/explicit-locking.html#ADVISORY-LOCKS)

## 替代方案與取捨

| 選擇 | 使用時機與代價 |
| --- | --- |
| JavaScript 記憶體 | 單一程序中的暫時狀態容易建立與重置。跨程序可見性、持久化和 invariants 都需要額外處理。 |
| 檔案式 SQLite | 單機、低維運成本的持久化場景。PostgreSQL 則提供本階段要練習的 client/server 連線、跨程序存取和 SQL 生態。 |
| PostgreSQL + pg | 多 client 共同寫入，需要共享資料庫規則。需管理 server、憑證、連線數和 migrations。 |
| ORM | Schema 與 query pattern 穩定後，可減少應用程式樣板。原生 SQL 更容易直接檢查 JOIN、約束與查詢計畫。 |

## 面試與理解檢核

1. 如果應用程式已檢查 email 是否存在，為什麼資料庫仍需要 `UNIQUE`？說出兩個 writer 看到相同舊狀態的情境。
2. 使用者可有多筆訂單、商品最多一筆庫存，分別由哪些欄位與 constraints 建模？
3. 商品改價後，舊訂單要顯示原價。指出 query 應該讀哪一個欄位。
4. 跑實驗並對照三個 SQLSTATE，解釋 savepoint 為何能讓同一交易繼續查詢。再說出 connection pool 的一個收益和一個容量風險。
