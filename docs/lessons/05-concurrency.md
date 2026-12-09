# 階段 5 · 併發與資料一致性

## 本階段搭配檔案

完整閱讀順序見 [學習指南](../learning-guide.md)。

**搭配文件**
- 架構：[05-concurrency.md](../architecture/05-concurrency.md)
- 實驗：[05-concurrency.md](../experiments/05-concurrency.md)
- 面試題：[05-concurrency.md](../interview/05-concurrency.md)
- ADR：[0005-transactional-inventory-locking.md](../adr/0005-transactional-inventory-locking.md)

**對照程式碼**（建議於 `stage-05` 檢視）
- [`src/db.ts`](../../src/db.ts)：`openDatabase`、`withTransaction`
- [`src/catalog.ts`](../../src/catalog.ts)：`createSingleItemOrder`、`cancelOrder`
- [`src/api.ts`](../../src/api.ts)：`POST /orders`、`POST /orders/:id/cancel`

---

讀完 [階段 4](04-auth-and-access-control.md) 後，訂單 API 已具備認證與所有權隔離，但下單尚未扣減庫存。如果直接在應用層寫「先 `SELECT available`、檢查夠不夠、再 `UPDATE inventory SET available = $1`」，兩個同時到達的請求會讀到相同的舊庫存並互相覆蓋，造成 **Lost Update** 與 **超賣（Overselling）**。本階段用 PostgreSQL Transaction、條件式原子更新、`SELECT ... FOR UPDATE` 列鎖、Rollback 與 `SERIALIZABLE` 重試解決併發競爭。

| 術語 | 在此階段的用途 |
| --- | --- |
| Race Condition / Lost Update | 兩個 session 同時讀到 `available = 10` 各扣 7，後寫者蓋掉前寫者，賣出 14 件卻剩 3 件。 |
| ACID Transaction | 用單一 `PoolClient` 執行 `BEGIN` / `COMMIT` / `ROLLBACK`，確保扣庫存、建訂單、建明細同成同敗。 |
| Conditional Atomic `UPDATE` | `UPDATE inventory SET available = available - $2 WHERE product_id = $1 AND available >= $2`，利用 PostgreSQL `READ COMMITTED` 的列鎖與 re-evaluation 阻止超賣。 |
| Pessimistic Lock (`FOR UPDATE`) | 取消訂單時鎖住該筆 `orders` 列，防止同時兩次取消觸發重複退還庫存（double refund）。 |
| Isolation Level | `READ COMMITTED`（PostgreSQL 預設）、`REPEATABLE READ`、`SERIALIZABLE`（可能拋出 `40001` 需重試）。 |
| Deadlock (`40P01`) | 多交易互等鎖時 PostgreSQL 主動中止其中一方，應用層應固定鎖順序並保留可重試路徑。 |

## 技術原理與選擇理由

1. **同一交易必須綁定同一條 DB 連線（[`src/db.ts`](../../src/db.ts)）**：
   - 切勿直接對 `pool.query("BEGIN")` 呼叫，因為連線池可能把 `BEGIN` 與後續 `UPDATE` 配發到不同連線。本階段透過 `withTransaction()` 明確呼叫 `pool.connect()` 取得單一 `PoolClient`，在 `try/catch/finally` 中保證 `COMMIT` / `ROLLBACK` 與 `client.release()`。
   - 內建針對 `40001`（serialization failure）與 `40P01`（deadlock detected）的 exponential backoff + jitter 重試機制。
2. **下單扣庫存採用「條件式原子 `UPDATE`」（[`src/catalog.ts`](../../src/catalog.ts)）**：
   - `UPDATE inventory SET available = available - $2 WHERE product_id = $1 AND available >= $2 RETURNING available`。
   - 在 PostgreSQL `READ COMMITTED` 隔離層級下，第二個併發交易會等待第一個交易釋放列鎖；第一個交易 commit 後，第二個交易會**重新評估 `WHERE available >= $2`**。若新庫存不足，直接更新 0 列並回傳 HTTP `409 insufficient_inventory`，既不超賣也不需要 `SERIALIZABLE` 重試。
   - 後續若 `INSERT INTO order_items` 違反約束失敗，整筆交易 `ROLLBACK`，已扣的庫存自動恢復。
3. **取消訂單採用 `SELECT ... FOR UPDATE`（[`src/catalog.ts`](../../src/catalog.ts)）**：
   - `POST /api/orders/:id/cancel` 先鎖住目標訂單列，驗證擁有者與 `status === 'pending'` 後才改為 `'cancelled'` 並加回庫存。第二個同時到達的取消請求在鎖釋放後會看到新狀態 `'cancelled'`，立即回 `409 order_not_cancellable`，徹底杜絕重複補庫存。

## 替代方案與 Architecture Trade-offs

| 方案 | 優點 | 缺點與風險 | 適用時機 |
| --- | --- | --- | --- |
| **本階段：Conditional `UPDATE` + `FOR UPDATE`** | 鎖粒度為單列、延遲低、不需高頻重試、邏輯直覺。 | 多商品購物車時須依 `product_id` 排序鎖定，避免 deadlock。 | 高競爭熱點單品搶購、明確狀態機轉換（如取消訂單）。 |
| Optimistic Locking（`version` 欄位） | 讀取不持鎖，低衝突場景吞吐好。 | 高衝突搶購時大量請求失敗重試，浪費 CPU 與 DB 往返。 | 衝突率低、使用者編輯表單（如管理後台修改商品資訊）。 |
| `SERIALIZABLE` Isolation（SSI） | 連跨表 Write Skew 都能自動偵測保護，應用層不需手寫鎖。 | 衝突時拋 `40001`，呼叫端必須實作冪等重試，且效能開銷較高。 | 跨多表複雜不變量（例如「全店同時排班人數 >= 1」）。 |
| Redis 預扣庫存（Lua） | 將搶購流量擋在 RDBMS 之外，極高 TPS。 | 需處理 Redis 與 DB 最終一致、超時釋放與故障對帳。 | 瞬時萬級 QPS 秒殺活動（單體 PostgreSQL 撐不住時）。 |

## 學習檢核

- [ ] 畫出兩個 session 同時讀 `available = 10` 各買 7 件的時間線，標出基準版為何賣出 14 件而階段 5 只賣出 7 件。
- [ ] 解釋為何在 `node-postgres` 不可用 `pool.query("BEGIN")` 搭配 `pool.query("UPDATE ...")`。
- [ ] 觸發 `order_items` 寫入失敗，確認先前扣掉的 `inventory.available` 是否隨交易 `ROLLBACK` 復原。
- [ ] 解釋若把取消訂單的 `SELECT ... FOR UPDATE` 拿掉，兩個併發 cancel 請求會發生什麼事。

依 [階段 5 實驗](../experiments/05-concurrency.md) 驗證實測結果，再作答 [階段 5 面試題](../interview/05-concurrency.md)。

**參考來源**：[PostgreSQL Transaction Isolation](https://www.postgresql.org/docs/17/transaction-iso.html) · [PostgreSQL Explicit Locking](https://www.postgresql.org/docs/17/explicit-locking.html) · [node-postgres Transactions](https://node-postgres.com/features/transactions)
