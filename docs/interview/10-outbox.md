# 階段 10 · 分散式一致性面試題

1. 客戶端用同一個 `Idempotency-Key` 第一次送 `{productId: 1, quantity: 2}`，第二次卻誤改參數送 `{productId: 1, quantity: 5}`。進階實作中，伺服器應該直接回傳第一次結果，還是比對 request payload fingerprint 回 `422/409`？為什麼？
2. `outbox_events` 表每天累積 500 萬筆已發布事件，不清理會發生什麼事？你會用 `DELETE`、Partial Index 還是按日分區（`DROP TABLE` partition）維護它？
3. 在我們的 Saga 補償裡，如果使用者在付款事件還在佇列排隊的同時按下「取消訂單」，可能出現 `cancelOrder` 與 `paymentConsumer` 同時搶改同一筆訂單的競爭。我們的 SQL 如何靠 `SELECT ... FOR UPDATE` 與 `status === 'pending'` 檢查守住最終狀態？若是金流已扣款成功才收到取消，該怎麼處理？
4. 若外部第三方金流支援自己的 `Idempotency-Key`，為何我們還要在自己資料庫維持 `payments.event_id PRIMARY KEY`？
5. 比較 Transactional Outbox（Polling）與 Debezium CDC 在「延遲」、「主資料庫負載」、「事件順序保證」與「運維風險」四個面向的取捨。
