# 階段 6 · 效能與索引

## 本階段搭配檔案

完整閱讀順序見 [學習指南](../learning-guide.md)。

**搭配文件**
- 架構：[06-indexing.md](../architecture/06-indexing.md)
- 實驗：[06-indexing.md](../experiments/06-indexing.md)
- 面試題：[06-indexing.md](../interview/06-indexing.md)
- ADR：[0006-composite-indexes-and-k6.md](../adr/0006-composite-indexes-and-k6.md)

**對照程式碼**（建議於 `stage-06` 檢視）
- [`sql/migrations/003_indexes.sql`](../../sql/migrations/003_indexes.sql)：`orders_user_id_id_idx`、`orders_user_id_status_id_idx`
- [`src/catalog.ts`](../../src/catalog.ts)：`listUserOrders`
- [`experiments/stage-06-indexing.mjs`](../../experiments/stage-06-indexing.mjs)：`runExplain`、`runK6`、`measureWriteOverhead`
- [`experiments/stage-06-k6.js`](../../experiments/stage-06-k6.js)：`options`、預設函式

---

讀完 [階段 5](05-concurrency.md) 後，訂單寫入已能守住庫存不變量，但 `orders` 表只有主鍵 `id` 的 B-Tree 索引，沒有針對 `user_id` 或 `(user_id, status, id)` 的索引。在資料量僅數筆時這完全看不出問題；一旦訂單量成長到數萬筆，每次呼叫 `GET /api/orders?status=pending&limit=20` 都會迫使 PostgreSQL 執行 **Full Sequential Scan** 掃過整張表再排序。本階段用 `EXPLAIN (ANALYZE, BUFFERS)` 診斷執行計畫，以複合 B-Tree 索引解決瓶頸，並以 `k6` 壓測與寫入／儲存成本量測驗證取捨。

| 術語 | 在此階段的用途 |
| --- | --- |
| `EXPLAIN (ANALYZE, BUFFERS)` | 實際執行 SQL 並輸出節點類型、耗時、過濾列數與讀取的 8 KiB shared buffer 頁數。 |
| Sequential Scan (`Seq Scan`) | 逐頁掃描整張資料表，成本隨資料總列數線性成長（$O(N)$）。 |
| Composite B-Tree Index | `(user_id, status, id)`：等值欄位放前、範圍／排序鍵 `id` 放最後，一次滿足過濾與 `ORDER BY id LIMIT N`。 |
| Index Only Scan | 查詢所需欄位全在索引內且 visibility map 為 all-visible 時，免回 heap table。 |
| Selectivity（選擇性） | 篩選條件能排除多少列；低選擇性（例如單獨對 3 種 `status` 建索引）常不如全表掃描。 |
| Throughput / p95 / Error Rate | `k6` 量測每秒請求數（req/s）、第 95 百分位延遲與失敗率。 |

## 技術原理與選擇理由

1. **CTE 先分頁再 JOIN（[`src/catalog.ts`](../../src/catalog.ts)）**：
   - 原本寫法是先 `orders LEFT JOIN order_items` 聚合再 `LIMIT 21`；改為在 `page_orders` CTE 中先用 `(user_id, status, id)` 取出至多 21 筆訂單，再針對這 21 筆去 `JOIN order_items`，避免為整批歷史訂單做無效 JOIN。
2. **複合索引欄位順序（[`sql/migrations/003_indexes.sql`](../../sql/migrations/003_indexes.sql)）**：
   - `orders_user_id_id_idx ON orders (user_id, id)`：支援無 `status` 條件之 `GET /api/orders`。
   - `orders_user_id_status_id_idx ON orders (user_id, status, id)`：滿足 **Equality First, Range/Sort Last** 原則——先精準定位 `user_id = $1 AND status = $2`，接著直接沿 B-Tree 葉節點順序掃描 `id > $3` 並於 21 筆提早停止，連 `Sort` 節點都省去！
3. **索引不是免費的**：
   - 每次 `INSERT INTO orders` 或修改 `status` 都必須同步更新額外的 B-Tree 索引頁，並佔用磁碟空間與 `shared_buffers`。因此基準實驗同時量測 2,000 筆批次寫入耗時與 `pg_indexes_size('orders')`。

## 替代方案與 Architecture Trade-offs

| 方案 | 優點 | 缺點與風險 | 適用時機 |
| --- | --- | --- | --- |
| **本階段：複合 B-Tree 索引** | 讀取從全表掃描降至對數查詢，支援 `ORDER BY id` 免排序。 | 增加寫入放大（write amplification）與磁碟／記憶體佔用。 | 查詢模式穩定且讀多於寫的 OLTP 路徑。 |
| Partial Index（如 `WHERE status = 'pending'`） | 索引體積極小，且 `paid`/`cancelled` 寫入不需維護該索引。 | 僅加速特定狀態查詢，查歷史已完成訂單仍需其他索引。 | 90% 流量只查少數「進行中」訂單時。 |
| Covering Index (`INCLUDE (...)`) | 讓更多查詢命中 `Index Only Scan`，省去回表 I/O。 | 索引鍵體積變大，減少每頁可放鍵值數，可能降低快取命中率。 | 查詢固定讀取少數非鍵值欄位且回表 I/O 成瓶頸時。 |
| Read Replica / 分區（Partitioning） | 分攤讀取或縮小單一分區索引體積。 | 引入複製延遲（replication lag）或跨分區查詢複雜度。 | 單表達數千萬列、單機索引已超出記憶體時。 |

## 學習檢核

- [ ] 比較索引前後 `EXPLAIN (ANALYZE, BUFFERS)` 的 `Node Type`、`Rows Removed by Filter` 與 `Shared Hit Blocks`。
- [ ] 解釋為何索引順序設計成 `(user_id, status, id)` 而非 `(id, status, user_id)`。
- [ ] 對照 2,000 筆寫入時間與 `pg_indexes_size('orders')`，說明建立過多無用索引對寫入密集系統的傷害。
- [ ] 解釋為何在只有 5 筆資料的表格上，即使建了索引 PostgreSQL 仍可能選 `Seq Scan`。

依 [階段 6 實驗](../experiments/06-indexing.md) 實測對照，並回答 [階段 6 面試題](../interview/06-indexing.md)。

**參考來源**：[PostgreSQL Using EXPLAIN](https://www.postgresql.org/docs/17/using-explain.html) · [PostgreSQL Multicolumn Indexes](https://www.postgresql.org/docs/17/indexes-multicolumn.html) · [k6 Metrics Reference](https://grafana.com/docs/k6/latest/using-k6/metrics/reference/)
