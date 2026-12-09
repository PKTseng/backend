# 階段 5 · 併發與資料一致性面試題

1. 在 PostgreSQL 預設的 `READ COMMITTED` 下，為何 `UPDATE inventory SET available = available - $2 WHERE product_id = $1 AND available >= $2` 能避免超賣，不需要把整個交易升到 `SERIALIZABLE`？它跟先 `SELECT` 再 `UPDATE` 的關鍵差異是什麼？
2. 假設一筆訂單可以同時買多個商品（例如訂單 A 買商品 1 與 2，訂單 B 買商品 2 與 1），直接逐筆 `UPDATE inventory` 可能引發什麼問題？你會如何從 SQL 或應用層避免？
3. 樂觀鎖（`WHERE version = $v`）與悲觀鎖（`SELECT ... FOR UPDATE`）在「冷門商品偶爾修改」與「熱門商品 1000 人同時搶 10 件」兩種場景下，各自的資料庫負載與失敗率表現如何？
4. 如果 `BEGIN` 到 `COMMIT` 之間插入了一個外部 HTTP 呼叫（例如打第三方金流 API 耗時 2 秒），會對 PostgreSQL 連線池與列鎖造成什麼災難？應該怎麼解耦？（預告階段 9–10）
5. `SERIALIZABLE` 交易遇到 `40001` 重試時，若交易內包含寄信或呼叫外部付款 API，重試會帶來什麼副作用？
