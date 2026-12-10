# 階段 2 · PostgreSQL、原生 SQL 與資料一致性

> 這份講義已併入本階段的架構、實驗、面試題與技術決策，從頭讀到尾即可。內文程式碼摘自 `stage-02`，「…」代表省略的部分。程式檔連結開啟的是 `main` 最終版，只在想看完整檔案時才需要點。

## 前置知識與目的

先能用 curl 分辨 server 與 TCP，再用兩個 client 共享一份資料。**Schema** 描述表與約束，**constraint** 定義資料庫要維持的規則，**invariant** 是業務希望永遠成立的條件。可先跑記憶體基準，理解缺少約束會留下哪些資料，再比對 [實驗](#動手做實驗)。

## 需求與架構

| 類別 | 驗收 |
| --- | --- |
| 功能 | 原生 SQL 建立使用者、商品、庫存、訂單與訂單明細。 |
| 功能 | Database 拒絕重複 email、孤兒訂單與負庫存，仍可用 JOIN 查詢合法訂單。 |
| 非功能 | 保留既有 HTTP 契約。用 pg 連線池送出帶參數查詢。 |
| 非功能 | 實驗限制 loopback，別名 schema 在結束後 rollback，獨立本機資料庫可重置。 |
| 發布 | 既有 HTTP 測試、SQL 整合測試、migration 重跑與實驗皆須實際成功。 |

~~~mermaid
erDiagram
    USERS ||--o{ ORDERS : places
    ORDERS ||--o{ ORDER_ITEMS : contains
    PRODUCTS ||--o{ ORDER_ITEMS : snapshots
    PRODUCTS ||--o| INVENTORY : tracks
~~~

## 從需求到資料模型

- **Primary Key** 識別資料列，系統以 identity 產生整數 ID。**Unique** 讓 email 與 SKU 各自不可重複。
- **Foreign Key** 讓訂單只能引用存在的使用者，明細只能引用存在的訂單與商品。`inventory.product_id` 同時是主鍵與外鍵，每個商品至多有一列庫存。
- **Check Constraint** 驗證單列條件，庫存不能小於 0，數量必須大於 0。`NOT NULL` 另行約束缺值。
- `price_cents`、`unit_price_cents` 使用整數分。訂單明細保存當時單價，商品日後調價，既有訂單仍按原價計算。本練習只有一種貨幣，且價格與數量須控制在整數資料型別範圍。
- `PRIMARY KEY (order_id, product_id)` 讓同一訂單的同商品只有一筆明細。實作若容許同商品分成不同促銷條目，可改用明細 ID。

**[`sql/migrations/001_initial.sql`](../../sql/migrations/001_initial.sql)**：五張核心資料表、外鍵關聯與 `CHECK` 規則。

```sql
CREATE TABLE users (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email text NOT NULL UNIQUE CHECK (length(trim(email)) > 0)
);

CREATE TABLE products (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    sku text NOT NULL UNIQUE,
    name text NOT NULL,
    price_cents integer NOT NULL CHECK (price_cents >= 0)
);

CREATE TABLE inventory (
    product_id integer PRIMARY KEY REFERENCES products(id),
    available integer NOT NULL CHECK (available >= 0)
);

CREATE TABLE orders (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id integer NOT NULL REFERENCES users(id),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'cancelled')),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE order_items (
    order_id integer NOT NULL REFERENCES orders(id),
    product_id integer NOT NULL REFERENCES products(id),
    quantity integer NOT NULL CHECK (quantity > 0),
    unit_price_cents integer NOT NULL CHECK (unit_price_cents >= 0),
    PRIMARY KEY (order_id, product_id)
);
```

[PostgreSQL Constraints](https://www.postgresql.org/docs/17/ddl-constraints.html)

## 讀程式與查詢

### 1. 連線池

[src/db.ts](../../src/db.ts) 用 `new Pool` 管理 TCP 連線。短查詢可借還連線，交易需要整段使用同一個 client。關閉測試時用 `pool.end()` 回收資源。

**[`src/db.ts`](../../src/db.ts)**：`pg.Pool` 連線池設定與本機資料庫位址。

```ts
import { Pool } from "pg";

export const localDatabaseUrl = "postgresql://lab:local-lab-only@127.0.0.1:55432/system_design_lab";

export function openDatabase(connectionString = process.env.DATABASE_URL ?? localDatabaseUrl) {
  return new Pool({ connectionString, connectionTimeoutMillis: 5000 });
}
```

### 2. Migration runner

[Migration runner](../../scripts/migrate.mjs) 把 `sql/migrations` 按檔名順序套用，並在相同交易記下檔名。已發布的檔案保持固定，下一次 schema 變更新增檔案。Advisory lock 讓同一資料庫中合作的 migration runner 依序執行。

**[`scripts/migrate.mjs`](../../scripts/migrate.mjs)**：取得 advisory lock 後，依檔名順序套用尚未執行的 migration。

```js
const migrationsDirectory = new URL("../sql/migrations/", import.meta.url);
const filenames = (await readdir(migrationsDirectory)).filter((file) => file.endsWith(".sql")).sort();
const pool = openDatabase();

try {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Serialize concurrent migration attempts against the same database.
    await client.query("SELECT pg_advisory_xact_lock(3621802)");
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (filename text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    for (const filename of filenames) {
      const { rowCount } = await client.query("SELECT filename FROM schema_migrations WHERE filename = $1", [filename]);
      if (rowCount) continue;

      const sql = await readFile(new URL(filename, migrationsDirectory), "utf8");
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [filename]);
      console.log("Applied " + filename);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
} finally {
  await pool.end();
}
```

### 3. 訂單 JOIN 與參數化查詢

[訂單 JOIN](../../sql/stage-02-order-summary.sql) 用訂單 ID 串接各表。`$1` 由 pg 綁定值，查詢結構與輸入分開，字串內的標點按一般資料處理。Column name 等識別字需要固定集合或適當識別字處理，無法用同一套值參數替換。

**[`sql/stage-02-order-summary.sql`](../../sql/stage-02-order-summary.sql)**：串接訂單、使用者、明細與商品。

```sql
SELECT o.id AS order_id, u.email, p.sku, i.quantity,
       i.quantity * i.unit_price_cents AS line_total_cents
FROM orders o
JOIN users u ON u.id = o.user_id
JOIN order_items i ON i.order_id = o.id
JOIN products p ON p.id = i.product_id
WHERE o.id = $1;
```

### 4. 實驗程式的隔離與 savepoint

[實驗程式](../../experiments/stage-02-db.mjs) 用 transaction 為個別驗證配置 schema，並以 savepoint 從預期的 constraint 錯誤恢復。`ROLLBACK` 移除實驗本次建立的 schema 與資料，成功和例外路徑皆歸還 client。

**[`experiments/stage-02-db.mjs`](../../experiments/stage-02-db.mjs)**：臨時 schema 隔離、`SAVEPOINT` 測試非法寫入與 SQLSTATE 收集。

```js
export async function withLabSchema(run) {
  const url = new URL(process.env.DATABASE_URL ?? localDatabaseUrl);
  if (!["127.0.0.1", "[::1]"].includes(url.hostname) || url.search) {
    throw new Error("Stage 02 experiments require a loopback DATABASE_URL without query options");
  }

  const pool = openDatabase(url.href);
  try {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const schema = "stage_02_" + randomUUID().replaceAll("-", "");
      await client.query("CREATE SCHEMA " + schema);
      await client.query("SET LOCAL search_path TO " + schema);
      await client.query(await readFile(initialSchema, "utf8"));
      await client.query(await readFile(sampleData, "utf8"));
      return await run(client);
    } finally {
      try {
        await client.query("ROLLBACK");
      } finally {
        client.release();
      }
    }
  } finally {
    await pool.end();
  }
}

async function tryWrite(client, statement, params) {
  await client.query("SAVEPOINT demo_write");
  try {
    await client.query(statement, params);
    return null;
  } catch (error) {
    await client.query("ROLLBACK TO SAVEPOINT demo_write");
    return error.code;
  } finally {
    await client.query("RELEASE SAVEPOINT demo_write");
  }
}

export async function measureConstraints() {
  return withLabSchema(async (client) => {
    const { rows: [{ server_version: version }] } = await client.query("SHOW server_version");
    const pgErrors = {
      duplicateEmail: await tryWrite(client, "INSERT INTO users (email) VALUES ($1)", ["ada@example.test"]),
      orphanOrder: await tryWrite(client, "INSERT INTO orders (user_id) VALUES ($1)", [9999]),
      negativeInventory: await tryWrite(client, "UPDATE inventory SET available = $1", [-1]),
    };
    const { rows: [invalidRows] } = await client.query(
      "SELECT (SELECT count(*) - count(DISTINCT email) FROM users)::int AS \"duplicateRows\", " +
      "(SELECT count(*) FROM orders o LEFT JOIN users u ON u.id = o.user_id WHERE u.id IS NULL)::int AS \"orphanOrders\", " +
      "(SELECT count(*) FROM inventory WHERE available < 0)::int AS \"negativeInventoryRows\"",
    );
    return { version, pgErrors, invalidRows };
  });
}
```

[node-postgres Queries](https://node-postgres.com/features/queries) · [node-postgres Pooling](https://node-postgres.com/features/pooling) · [PostgreSQL SAVEPOINT](https://www.postgresql.org/docs/17/sql-savepoint.html) · [PostgreSQL Advisory Locks](https://www.postgresql.org/docs/17/explicit-locking.html#ADVISORY-LOCKS)

## 請求流程

~~~mermaid
sequenceDiagram
    participant C as HTTP client
    participant E as Express
    participant D as SQL lab
    participant P as pg connection pool
    participant DB as PostgreSQL
    C->>E: GET /health
    E-->>C: 200 JSON
    D->>P: 測試取出 client，套用 schema 與 fixture
    P->>DB: 透過 TCP 連到 loopback
    D->>P: SQL 與參數分開傳入
    P->>DB: 執行 WHERE / JOIN 或寫入
    DB-->>D: rows 或 SQLSTATE
    D->>DB: ROLLBACK 並歸還 client
~~~

Stage 2 的資料路徑由 SQL 實驗與測試直接走 pg。HTTP 與資料庫之間的路由及應用邏輯留給 Stage 3。 [node-postgres Pooling](https://node-postgres.com/features/pooling)

## 動手做實驗

### 先重現問題

~~~powershell
node experiments/stage-02-baseline.mjs
~~~

2026-12-09 本機基準實測接受了 1 筆重複 email、1 筆孤兒訂單及 1 筆負庫存。基準只用本程序內的測試陣列。

### 啟動、驗證與重置

在 Windows 的 PowerShell 7（`pwsh`）用 [安裝腳本](../../scripts/stage-02-install.ps1) 準備固定版本，再用 [資料庫腳本](../../scripts/stage-02-db.ps1) 管理專用叢集。服務地址為 `127.0.0.1:55432`，資料置於本 checkout 的 `.lab/stage-02`。驗證時沿用既有執行政策。

~~~powershell
npm.cmd ci
./scripts/stage-02-install.ps1
./scripts/stage-02-db.ps1 start
npm.cmd run db:migrate
npm.cmd run db:migrate
npm.cmd test
npm.cmd run test:stage-02
npm.cmd run experiment:stage-02
~~~

第二次 migration 使用 PostgreSQL 記錄辨認已套用的檔案。測試及比較在自有 schema 內執行，測完自動 rollback。下列操作重建此 checkout 的實驗 DB，會刪除該 DB 內的手動練習資料。

~~~powershell
./scripts/stage-02-db.ps1 reset
npm.cmd run db:migrate
./scripts/stage-02-db.ps1 stop
~~~

用 `./scripts/stage-02-db.ps1 psql` 進入 SQL prompt，執行 `\dt`、`SELECT version();`、`TABLE schema_migrations;`，最後用 `\q` 離開。要手動查詢 seed，可在剛重置且已完成 migration 的資料庫用 `\i sql/stage-02-seed.sql`，再執行下列查詢。

~~~sql
SELECT o.id, u.email, i.quantity, i.unit_price_cents
FROM orders o
JOIN users u ON u.id = o.user_id
JOIN order_items i ON i.order_id = o.id;
~~~

比較約束前後資料筆數，以及合法訂單是否仍可查詢。這是三類輸入的正確性實驗，效能量測安排在 Stage 6。 [PostgreSQL Error Codes](https://www.postgresql.org/docs/17/errcodes-appendix.html)

### 實測結果

2026-12-09，Windows x64、Node.js 26.13.0、PostgreSQL 17.12。每類一筆故意違規的輸入。

| 檢查項目 | 記憶體基準的錯誤資料數 | PostgreSQL 的錯誤資料數 | SQLSTATE |
| --- | ---: | ---: | --- |
| 重複 email | 1 | 0 | `23505` |
| 孤兒訂單 | 1 | 0 | `23503` |
| 負庫存 | 1 | 0 | `23514` |

10 項 HTTP 整合測試與 3 項 SQL 整合測試通過。兩次 migration 只保留 1 筆 migration 紀錄。JOIN 結果為訂單 1、`MUG-01`、數量 2、總額 700 分。此結果只證明樣本的 schema 行為，無法估計更大資料集的延遲。

## 替代方案與取捨

| 選擇 | 使用時機與代價 |
| --- | --- |
| JavaScript 記憶體 | 單一程序中的暫時狀態容易建立與重置。跨程序可見性、持久化和 invariants 都需要額外處理。 |
| 檔案式 SQLite | 單機、低維運成本的持久化場景。PostgreSQL 則提供本階段要練習的 client/server 連線、跨程序存取和 SQL 生態。 |
| PostgreSQL + pg | 多 client 共同寫入，需要共享資料庫規則。需管理 server、憑證、連線數和 migrations。 |
| ORM | Schema 與 query pattern 穩定後，可減少應用程式樣板。原生 SQL 更容易直接檢查 JOIN、約束與查詢計畫。 |

### 技術決策紀錄（ADR 0002）

狀態：採用（階段 2）

**決策**：以 PostgreSQL 約束共享資料。

多個 client 需要共享商品與訂單。將資料關聯及跨 writer 一致需要的基本約束寫進 PostgreSQL migration。使用 pg 管理連線並直接送出參數化 SQL。相對記憶體，DB 提供程序重啟後可用的資料與統一的約束，代價是管理連線、schema 版本及叢集。SQLite 可降低維運成本，PostgreSQL 更貼合本路線的多連線交易與之後的併發實驗。ORM 可待理解 SQL 後重新評估。

原生 Windows PostgreSQL 使用專用 loopback 地址、port 及資料目錄。單次驗證使用 transaction 中的獨立 schema。

## 面試與理解檢核

1. 如果應用程式已檢查 email 是否存在，為什麼資料庫仍需要 `UNIQUE`？說出兩個 writer 看到相同舊狀態的情境。
2. 使用者可有多筆訂單、商品最多一筆庫存，分別由哪些欄位與 constraints 建模？
3. 商品改價後，舊訂單要顯示原價。指出 query 應該讀哪一個欄位。
4. 跑實驗並對照三個 SQLSTATE，解釋 savepoint 為何能讓同一交易繼續查詢。再說出 connection pool 的一個收益和一個容量風險。

## 原始檔案

想自己改程式或看完整內容時再開，建議在 `stage-02` 的 worktree 檢視。

- [`sql/migrations/001_initial.sql`](../../sql/migrations/001_initial.sql)：`users`、`products`、`inventory`、`orders`、`order_items`
- [`src/db.ts`](../../src/db.ts)：`localDatabaseUrl`、`openDatabase`
- [`experiments/stage-02-db.mjs`](../../experiments/stage-02-db.mjs)：`withLabSchema`、`tryWrite`、`measureConstraints`
