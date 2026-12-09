# 階段 9 · 佇列與非同步通知面試題

1. 某筆格式損毀或永遠失敗的毒丸訊息（Poison Pill）不斷被 `nack(msg, false, true)` 放回原佇列，會對系統造成什麼影響？你如何用 Dead Letter Exchange（DLX / DLQ）與重試次數上限處理？
2. 我們的去重寫法是先 `INSERT INTO notifications ... ON CONFLICT DO NOTHING`，成功才呼叫外部寄信 API。如果呼叫外部寄信 API 時發生 504 Timeout（實際上寄信商可能已寄出，也可能沒寄出），你會怎麼處理「漏寄」與「重寄」的取捨？
3. 為什麼需要同時開啟 **Durable Queue**、**Persistent Message (`deliveryMode: 2`)** 與 **Publisher Confirms** 才能降低 broker 重啟掉訊？只開其中一項有什麼漏洞？
4. 若下單尖峰每秒產生 2,000 筆事件，而寄信供應商限流每秒只能消化 100 筆（Backpressure），RabbitMQ 佇列會發生什麼事？系統應該監控哪些指標並採取什麼應對？
5. 說明本階段「DB Commit 後直接呼叫 `publishOrderCreated`」為何無法保證強一致，以及哪兩種失敗時序會導致「有單無訊」或「有訊無單」。
