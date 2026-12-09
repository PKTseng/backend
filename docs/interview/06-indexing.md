# 階段 6 · 效能與索引面試題

1. 建了 `(user_id, status, id)` 複合索引後，以下三條查詢各能不能有效使用該索引？為什麼？
   - `WHERE user_id = 42 ORDER BY id LIMIT 20`
   - `WHERE status = 'pending' ORDER BY id LIMIT 20`
   - `WHERE user_id = 42 AND status = 'pending' AND id > 100 ORDER BY id LIMIT 20`
2. 為什麼加了索引後，PostgreSQL 查詢規劃器有時仍選擇 `Seq Scan`？除了資料量少，還有哪些統計或查詢寫法（如 `LOWER(email)`、隱式轉型、未 `ANALYZE`）會導致索引失效？
3. 壓測報告顯示平均延遲（avg）只有 5 ms，但 p99 是 450 ms。為何 System Design 討論 SLO 時都盯著 p95/p99 而非平均值？常見造成尾延遲（tail latency）的元兇有哪些？
4. 若某張表每天寫入 1 億筆日誌、每週只查一次，你還會在上頭建 5 個 B-Tree 索引嗎？如何用索引體積、checkpoint I/O 與寫入延遲論證？
5. 在不停機（zero-downtime）的正式 PostgreSQL 資料庫上新增索引，直接跑 `CREATE INDEX` 會出什麼事？應改用什麼語法及其注意事項？
