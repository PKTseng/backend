# ADR 0006：為 `orders` 建立複合 B-Tree 索引並以 CTE 限制 JOIN 範圍

- **狀態**：已採用（階段 6）
- **決策**：在 `orders` 新增 `(user_id, id)` 與 `(user_id, status, id)` 複合索引，並改寫 `listUserOrders` 先以 CTE 取得單頁 21 筆訂單再 `LEFT JOIN order_items`；引入可攜式 `k6`（SHA-256 鎖定）作為隔離本機壓測工具。
- **理由**：精準對應 keyset pagination 與狀態篩選查詢模式，消除 50k 資料量下的全表掃描與排序；`k6` 提供標準化 p50/p95、吞吐量與錯誤率指標。
- **取捨**：每次寫入 `orders` 需多維護兩棵 B-Tree 並增加磁碟空間；實測記錄寫入耗時與索引大小以供評估。
