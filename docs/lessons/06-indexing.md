# 階段 6 · 效能與索引

> 這份講義已併入本階段的架構、實驗、面試題與技術決策，從頭讀到尾即可。內文程式碼摘自 `stage-06`，「…」代表省略的部分。程式檔連結開啟的是 `main` 最終版，只在想看完整檔案時才需要點。

讀完 [階段 5](05-concurrency.md) 後，訂單寫入已能守住庫存不變量，但 `orders` 表只有主鍵 `id` 的 B-Tree 索引，沒有針對 `user_id` 或 `(user_id, status, id)` 的索引。在資料量僅數筆時這完全看不出問題；一旦訂單量成長到數萬筆，每次呼叫 `GET /api/orders?status=pending&limit=20` 都會迫使 PostgreSQL 執行 **Full Sequential Scan** 掃過整張表再排序。本階段用 `EXPLAIN (ANALYZE, BUFFERS)` 診斷執行計畫，以複合 B-Tree 索引解決瓶頸，並以 `k6` 壓測與寫入／儲存成本量測驗證取捨。

| 術語 | 在此階段的用途 |
| --- | --- |
| `EXPLAIN (ANALYZE, BUFFERS)` | 實際執行 SQL 並輸出節點類型、耗時、過濾列數與讀取的 8 KiB shared buffer 頁數。 |
| Sequential Scan (`Seq Scan`) | 逐頁掃描整張資料表，成本隨資料總列數線性成長（$O(N)$）。 |
| Composite B-Tree Index | `(user_id, status, id)`：等值欄位放前、範圍／排序鍵 `id` 放最後，一次滿足過濾與 `ORDER BY id LIMIT N`。 |
| Index Only Scan | 查詢所需欄位全在索引內且 visibility map 為 all-visible 時，免回 heap table。 |
| Selectivity（選擇性） | 篩選條件能排除多少列；低選擇性（例如單獨對 3 種 `status` 建索引）常不如全表掃描。 |
| Throughput / p95 / Error Rate | `k6` 量測每秒請求數（req/s）、第 95 百分位延遲與失敗率。 |

## 需求與架構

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

## 技術原理與程式碼

### 1. CTE 先分頁再 JOIN

- 原本寫法是先 `orders LEFT JOIN order_items` 聚合再 `LIMIT 21`；改為在 `page_orders` CTE 中先用 `(user_id, status, id)` 取出至多 21 筆訂單，再針對這 21 筆去 `JOIN order_items`，避免為整批歷史訂單做無效 JOIN。

**[`src/catalog.ts`](../../src/catalog.ts)**：先在 `page_orders` CTE 取單頁訂單，再 `LEFT JOIN order_items`。

```ts
export async function listUserOrders(
  database: CatalogDatabase,
  userId: number,
  afterId: number,
  limit: number,
  status?: OrderStatus,
) {
  const params: unknown[] = [userId, afterId, limit + 1];
  const statusFilter = status ? (params.push(status), `AND o.status = $${params.length}`) : "";
  const { rows } = await database.query<Order>(`
    WITH page_orders AS (
      SELECT o.id, o.user_id, o.status
      FROM orders o
      WHERE o.user_id = $1 ${statusFilter} AND o.id > $2
      ORDER BY o.id
      LIMIT $3
    )
    SELECT o.id, o.user_id AS "userId", o.status,
           COALESCE(
             json_agg(json_build_object(
               'productId', i.product_id, 'quantity', i.quantity, 'unitPriceCents', i.unit_price_cents
             ) ORDER BY i.product_id) FILTER (WHERE i.product_id IS NOT NULL), '[]'::json
           ) AS items
    FROM page_orders o
    LEFT JOIN order_items i ON i.order_id = o.id
    GROUP BY o.id, o.user_id, o.status
    ORDER BY o.id
  `, params);
  const items = rows.slice(0, limit);
  const nextAfterId = rows.length > limit ? items[items.length - 1].id : null;
  return { items, nextAfterId };
}
```

### 2. 複合索引欄位順序

- `orders_user_id_id_idx ON orders (user_id, id)`：支援無 `status` 條件之 `GET /api/orders`。
- `orders_user_id_status_id_idx ON orders (user_id, status, id)`：滿足 **Equality First, Range/Sort Last** 原則——先精準定位 `user_id = $1 AND status = $2`，接著直接沿 B-Tree 葉節點順序掃描 `id > $3` 並於 21 筆提早停止，連 `Sort` 節點都省去！

**[`sql/migrations/003_indexes.sql`](../../sql/migrations/003_indexes.sql)**：等值欄位在前、排序鍵 `id` 在後的複合索引定義。

```sql
CREATE INDEX orders_user_id_id_idx ON orders (user_id, id);
CREATE INDEX orders_user_id_status_id_idx ON orders (user_id, status, id);
```

### 3. 索引不是免費的

- 每次 `INSERT INTO orders` 或修改 `status` 都必須同步更新額外的 B-Tree 索引頁，並佔用磁碟空間與 `shared_buffers`。因此基準實驗同時量測 2,000 筆批次寫入耗時與 `pg_indexes_size('orders')`。

**[`experiments/stage-06-indexing.mjs`](../../experiments/stage-06-indexing.mjs)**：量測寫入耗時與索引空間。

```js
async function measureWriteOverhead(pool) {
  const start = performance.now();
  await pool.query(`
    INSERT INTO orders (user_id, status)
    SELECT 1 + (g % 500), (ARRAY['pending','paid','cancelled'])[1 + (g % 3)]
    FROM generate_series(1, 2000) AS g
  `);
  const insert2000Ms = Number((performance.now() - start).toFixed(2));
  const { rows: [sizes] } = await pool.query(`
    SELECT pg_relation_size('orders')::bigint AS table_bytes,
           pg_indexes_size('orders')::bigint AS indexes_bytes
  `);
  return {
    insert2000OrdersMs: insert2000Ms,
    tableBytes: Number(sizes.table_bytes),
    indexesBytes: Number(sizes.indexes_bytes),
  };
}
```

## 動手做實驗

使用 [階段 checkout](../stage-operations.md) 選擇 `stage-06`。本階段在隔離 schema 中建立 **500 名使用者、50,001 筆訂單與對應明細**，固定資料集、暖身 10 次與相同 `k6` 負載（10 VUs、5 秒），在同一個實驗程序內量測「建立複合索引前」與「建立複合索引後」的 `EXPLAIN (ANALYZE, BUFFERS)`、`k6` 延遲／吞吐量／錯誤率，以及批次寫入耗時與索引磁碟空間。

### 先預測

先預測：在 50,001 筆訂單中查詢特定使用者前 20 筆 `pending` 訂單，加上 `(user_id, status, id)` 複合索引後：
1. `EXPLAIN` 節點會從什麼變成什麼？過濾掉的無關列數會怎麼變化？
2. `k6` 的 p95 延遲與每秒請求數大約會改善幾倍？
3. 批次 `INSERT` 2,000 筆訂單的時間與 `pg_indexes_size('orders')` 會上升還是下降？

### 啟動與驗證

```powershell
npm.cmd ci
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-install.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-06-install-k6.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-db.ps1 start
npm.cmd run db:migrate
npm.cmd test
npm.cmd run test:stage-02
npm.cmd run test:stage-04
npm.cmd run test:stage-05
npm.cmd run test:stage-06
npm.cmd run experiment:stage-06
```

### 實驗怎麼量

**[`experiments/stage-06-indexing.mjs`](../../experiments/stage-06-indexing.mjs)**：執行 `EXPLAIN` 並取出 `orders` 的掃描節點。

```js
async function runExplain(pool, userId) {
  const { rows } = await pool.query(EXPLAIN_SQL, [userId, "pending", 0, 21]);
  const root = rows[0]["QUERY PLAN"][0];
  const nodes = collectPlanNodes(root.Plan);
  const ordersScan = nodes.find((n) => n.relation === "orders" || n.index?.startsWith("orders_"));
  return {
    executionTimeMs: Number(root["Execution Time"].toFixed(3)),
    planningTimeMs: Number(root["Planning Time"].toFixed(3)),
    ordersScan,
  };
}
```

**[`experiments/stage-06-k6.js`](../../experiments/stage-06-k6.js)**：k6 虛擬使用者（VU）、壓測時長與失敗率門檻設定。

```js
export const options = {
  vus: Number(__ENV.VUS || 10),
  duration: __ENV.DURATION || "5s",
  thresholds: {
    http_req_failed: ["rate<0.01"],
  },
};

export default function () {
  const res = http.get(`${__ENV.BASE_URL}/api/orders?status=pending&limit=20`, {
    headers: { Authorization: `Bearer ${__ENV.TOKEN}` },
  });
  check(res, {
    "status is 200": (r) => r.status === 200,
  });
}
```

**[`experiments/stage-06-indexing.mjs`](../../experiments/stage-06-indexing.mjs)**：同一份資料先刪索引量一次，再建索引量一次。

```js
try {
  // BEFORE: drop the Stage 06 composite indexes
  await pool.query("DROP INDEX IF EXISTS orders_user_id_id_idx");
  await pool.query("DROP INDEX IF EXISTS orders_user_id_status_id_idx");
  await pool.query("ANALYZE orders; ANALYZE order_items;");

  const beforeExplain = await runExplain(pool, targetUserId);
  const beforeLoad = await runK6(baseUrl, session.token, 10, "5s");
  const beforeWrite = await measureWriteOverhead(pool);

  // AFTER: create the Stage 06 composite indexes
  await pool.query("CREATE INDEX orders_user_id_id_idx ON orders (user_id, id)");
  await pool.query("CREATE INDEX orders_user_id_status_id_idx ON orders (user_id, status, id)");
  await pool.query("ANALYZE orders; ANALYZE order_items;");

  const afterExplain = await runExplain(pool, targetUserId);
  const afterLoad = await runK6(baseUrl, session.token, 10, "5s");
  const afterWrite = await measureWriteOverhead(pool);
```

### 停止與清理

結束實驗時按 `Ctrl+C` 停止手動 HTTP 服務（預設 `127.0.0.1:3006`），並執行 `scripts/stage-02-db.ps1 stop` 關閉 PostgreSQL。實驗建立的 `stage_06_*` schema 會在腳本結束時自動 `DROP SCHEMA ... CASCADE`。

### 實測結果

2026-12-09，Windows x64、Node.js `v26.13.0`、PostgreSQL `17.12`、`k6 v2.4.0`（windows/amd64）。資料集：500 名使用者、50,001 筆初始訂單、`targetUserId = 42`；負載：10 VUs 持續 5 秒打 `GET /api/orders?status=pending&limit=20`。

| 指標 | 索引前（僅主鍵 `id`） | 索引後（`(user_id, id)` + `(user_id, status, id)`） | 變化 |
| --- | ---: | ---: | --- |
| `EXPLAIN` 掃描節點 | `Seq Scan` (`orders`) | `Index Only Scan` (`orders_user_id_status_id_idx`) | 免全表掃描與排序 |
| 過濾丟棄列數 (`Rows Removed`) | 49,968 | 0（僅讀 21 列） | -100% |
| `Shared Hit + Read Blocks` | 1 + 335 = 336 | 0 + 24 = 24 | -92.9% |
| SQL `Execution Time` | 6.917 ms | 0.655 ms | **10.6× 更快** |
| `k6` 總請求數（5 秒） | 3,911 | 11,480 | **2.94× 請求量** |
| `k6` 吞吐量 (`http_reqs`) | 781.39 req/s | 2,295.23 req/s | **+193.7%** |
| `k6` `p50` 延遲 | 10.12 ms | 3.82 ms | -62.3% |
| `k6` `p95` 延遲 | 21.98 ms | 6.95 ms | **3.16× 更低** |
| `k6` `max` 延遲 | 384.94 ms | 31.30 ms | -91.9% |
| `k6` 錯誤率 (`http_req_failed`) | 0.00% | 0.00% | 皆無錯誤 |
| 寫入 2,000 筆訂單耗時 | 28.16 ms | 38.48 ms | **+36.6% 寫入成本** |
| `pg_indexes_size('orders')` | 1,179,648 B（1.13 MiB） | 4,243,456 B（4.05 MiB） | **+2.92 MiB（3.6×）** |

自動化測試：`npm test`（10/10）、`test:stage-02`（3/3）、`test:stage-04`（6/6）、`test:stage-05`（5/5）、`test:stage-06`（2/2）全數通過。限制：壓測與資料庫同處單一 Windows loopback 主機，不含真實網路 RTT，且 50k 資料完全落於記憶體快取內；高並發寫入與超大表（超出 RAM）下，索引維護與磁碟 I/O 成本會更顯著。

## 替代方案與取捨

| 方案 | 優點 | 缺點與風險 | 適用時機 |
| --- | --- | --- | --- |
| **本階段：複合 B-Tree 索引** | 讀取從全表掃描降至對數查詢，支援 `ORDER BY id` 免排序。 | 增加寫入放大（write amplification）與磁碟／記憶體佔用。 | 查詢模式穩定且讀多於寫的 OLTP 路徑。 |
| Partial Index（如 `WHERE status = 'pending'`） | 索引體積極小，且 `paid`/`cancelled` 寫入不需維護該索引。 | 僅加速特定狀態查詢，查歷史已完成訂單仍需其他索引。 | 90% 流量只查少數「進行中」訂單時。 |
| Covering Index (`INCLUDE (...)`) | 讓更多查詢命中 `Index Only Scan`，省去回表 I/O。 | 索引鍵體積變大，減少每頁可放鍵值數，可能降低快取命中率。 | 查詢固定讀取少數非鍵值欄位且回表 I/O 成瓶頸時。 |
| Read Replica / 分區（Partitioning） | 分攤讀取或縮小單一分區索引體積。 | 引入複製延遲（replication lag）或跨分區查詢複雜度。 | 單表達數千萬列、單機索引已超出記憶體時。 |

### 技術決策紀錄（ADR 0006）

- **狀態**：已採用（階段 6）
- **決策**：在 `orders` 新增 `(user_id, id)` 與 `(user_id, status, id)` 複合索引，並改寫 `listUserOrders` 先以 CTE 取得單頁 21 筆訂單再 `LEFT JOIN order_items`；引入可攜式 `k6`（SHA-256 鎖定）作為隔離本機壓測工具。
- **理由**：精準對應 keyset pagination 與狀態篩選查詢模式，消除 50k 資料量下的全表掃描與排序；`k6` 提供標準化 p50/p95、吞吐量與錯誤率指標。
- **取捨**：每次寫入 `orders` 需多維護兩棵 B-Tree 並增加磁碟空間；實測記錄寫入耗時與索引大小以供評估。

## 面試題

1. 建了 `(user_id, status, id)` 複合索引後，以下三條查詢各能不能有效使用該索引？為什麼？
   - `WHERE user_id = 42 ORDER BY id LIMIT 20`
   - `WHERE status = 'pending' ORDER BY id LIMIT 20`
   - `WHERE user_id = 42 AND status = 'pending' AND id > 100 ORDER BY id LIMIT 20`
2. 為什麼加了索引後，PostgreSQL 查詢規劃器有時仍選擇 `Seq Scan`？除了資料量少，還有哪些統計或查詢寫法（如 `LOWER(email)`、隱式轉型、未 `ANALYZE`）會導致索引失效？
3. 壓測報告顯示平均延遲（avg）只有 5 ms，但 p99 是 450 ms。為何 System Design 討論 SLO 時都盯著 p95/p99 而非平均值？常見造成尾延遲（tail latency）的元兇有哪些？
4. 若某張表每天寫入 1 億筆日誌、每週只查一次，你還會在上頭建 5 個 B-Tree 索引嗎？如何用索引體積、checkpoint I/O 與寫入延遲論證？
5. 在不停機（zero-downtime）的正式 PostgreSQL 資料庫上新增索引，直接跑 `CREATE INDEX` 會出什麼事？應改用什麼語法及其注意事項？

## 學習檢核

- [ ] 比較索引前後 `EXPLAIN (ANALYZE, BUFFERS)` 的 `Node Type`、`Rows Removed by Filter` 與 `Shared Hit Blocks`。
- [ ] 解釋為何索引順序設計成 `(user_id, status, id)` 而非 `(id, status, user_id)`。
- [ ] 對照 2,000 筆寫入時間與 `pg_indexes_size('orders')`，說明建立過多無用索引對寫入密集系統的傷害。
- [ ] 解釋為何在只有 5 筆資料的表格上，即使建了索引 PostgreSQL 仍可能選 `Seq Scan`。

## 原始檔案

想自己改程式或看完整內容時再開，建議在 `stage-06` 的 worktree 檢視。

- [`sql/migrations/003_indexes.sql`](../../sql/migrations/003_indexes.sql)：`orders_user_id_id_idx`、`orders_user_id_status_id_idx`
- [`src/catalog.ts`](../../src/catalog.ts)：`listUserOrders`
- [`experiments/stage-06-indexing.mjs`](../../experiments/stage-06-indexing.mjs)：`runExplain`、`runK6`、`measureWriteOverhead`
- [`experiments/stage-06-k6.js`](../../experiments/stage-06-k6.js)：`options`、預設函式

關鍵檔案：[`sql/migrations/003_indexes.sql`](../../sql/migrations/003_indexes.sql)、[`src/catalog.ts`](../../src/catalog.ts)、[`experiments/stage-06-indexing.mjs`](../../experiments/stage-06-indexing.mjs)、[`experiments/stage-06-k6.js`](../../experiments/stage-06-k6.js)。

**參考來源**：[PostgreSQL Using EXPLAIN](https://www.postgresql.org/docs/17/using-explain.html) · [PostgreSQL Multicolumn Indexes](https://www.postgresql.org/docs/17/indexes-multicolumn.html) · [k6 Metrics Reference](https://grafana.com/docs/k6/latest/using-k6/metrics/reference/)
