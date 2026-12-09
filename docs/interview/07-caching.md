# 階段 7 · Redis 快取面試題

1. 熱點商品快取在整點促銷時剛好過期（Cache Stampede / Thundering Herd），1,000 個併發請求同時 miss 湧進 PostgreSQL，你有哪些工程手段能把回源請求壓成 1 次？（提示：singleflight / mutex lock / logical expiration / jittered TTL）
2. 攻擊者用隨機不存在的商品 ID（`/api/products/9999991`、`/api/products/9999992`...）發動 **Cache Penetration（快取穿透）**，每次都 miss 打穿資料庫。如何用 Negative Caching 或 Bloom Filter 防禦？兩者各有什麼限制？
3. 為什麼快取失效通常建議「先更新資料庫，再刪除快取」，而不是「先刪除快取，再更新資料庫」或「更新資料庫後直接覆寫快取」？請畫出併發讀寫的交錯時序圖說明。
4. 我們選擇在 Redis 故障時 Fail-Open（直接打 DB）。如果平日 Redis 扛了 95% 的流量，Redis 突然掛掉導致 20 倍流量直衝 PostgreSQL，可能會引發什麼連鎖反應？何時反而應該限流或 Fail-Closed？
5. 在我們的系統裡，`available`（庫存）被放進商品詳情快取，但真正下單扣庫存時仍然讀寫 PostgreSQL。為什麼快取裡的庫存可以容忍毫秒級陳舊，卻絕不能直接用快取庫存當作扣減依據？
