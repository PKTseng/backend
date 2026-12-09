# ADR 0005：條件式原子 `UPDATE` 與 `FOR UPDATE` 保護庫存與訂單狀態機

- **狀態**：已採用（階段 5）
- **決策**：下單扣庫存採用單一 PostgreSQL 交易內的條件式原子 `UPDATE inventory ... WHERE available >= $2`，取消訂單採用 `SELECT ... FOR UPDATE` 鎖定訂單列；在 `src/db.ts` 統一提供 `withTransaction` 管理單一 `PoolClient` 與 `40001`/`40P01` 重試。
- **理由**：相較應用層 Read-Modify-Write 完全消除 Lost Update 與超賣；相較全域 `SERIALIZABLE` 降低不必要的中止重試；相較導入外部鎖服務（如 Redlock）更單純且與資料本身同交易原子化。
- **取捨**：單一熱門商品極端高併發時會形成單列鎖排隊；後續多商品訂單需強制按 `product_id` 升冪加鎖以防 deadlock。
