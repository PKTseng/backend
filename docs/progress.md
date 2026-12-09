# 學習進度與檢核

兩欄獨立更新。實作狀態依自動化驗收及真實實驗紀錄更新，理解確認由學習者自行標記。

| 階段 | 實作狀態 | 學習者檢核 |
| --- | --- | --- |
| 1．HTTP、Node.js、Express | `stage-01`，10 項整合測試與本機實驗通過。 | 待操作。 |
| 2．PostgreSQL、SQL 與資料模型 | `stage-02`，10 項 HTTP、3 項 SQL 測試，重跑 migration 與約束驗證通過。 | 待操作。 |
| 3．API 與應用架構 | `stage-03`，原 13 項測試、新增 7 項整合測試、API 前後比較與正式入口驗證通過。 | 待操作。 |
| 4．身分與存取控制 | `stage-04`，10 項 HTTP、3 項 SQL、6 項認證與授權整合測試及基準前後實驗通過。 | 待操作。 |
| 5．交易、併發與資料一致性 | `stage-05`，原 19 項與新增 5 項併發／回滾／重試測試及超賣前後對照實驗通過。 | 待操作。 |
| 6．效能與索引 | `stage-06`，原 24 項與新增 2 項索引／計畫測試、`EXPLAIN ANALYZE` 與 `k6` 壓測對照通過。 | 待操作。 |
| 7．Redis 快取 | `stage-07`，4 項 Redis cache-aside／失效／TTL／降級測試與冷熱快取／陳舊視窗實測通過。 | 待操作。 |
| 8．Docker Compose、Nginx 與水平擴展 | `stage-08`，6 容器 Compose 拓撲、2 項跨實例測試與雙實例故障轉移實測通過。 | 待操作。 |
| 9．RabbitMQ 與非同步通知 | `stage-09`，2 項非同步佇列／重送去重測試與同步 vs 排隊延遲對照實驗通過。 | 待操作。 |
| 10．分散式一致性 | `stage-10`，3 項冪等／Outbox／Saga 補償測試與 Dual Write 崩潰對照實驗通過。 | 待操作。 |
| 11．可靠性與高可用 | `stage-11`，5 項超時／退避／預算／斷路器測試與三情境故障對照實驗通過。 | 待操作。 |
| 12．可觀測性與維運 | 規劃。 | 待操作。 |

## 階段 1 操作檢核

- [ ] 能啟動服務並送出 GET 與 POST，指出 request 的 method、path、headers、body，以及 response 的 status、headers、body。
- [ ] 能重現錯誤 JSON、404、連線失敗及 `EADDRINUSE`，解釋各自發生在哪一層。
- [ ] 能執行 `npm.cmd test` 並說明一個案例檢查的行為。
- [ ] 能重跑 Event Loop 實驗並記下兩組 `/health` p95，說明為何慢請求本身仍約 150 ms。

## 理解測驗

1. `curl.exe -6` 打 `localhost:3000` 連不上，`curl.exe -4` 卻得到 `200`。從名稱解析和 bind address 解釋。
2. 一個 Express middleware 執行後既沒有呼叫 `next()` 也沒有送回應，client 會觀察到什麼？把 middleware 放到 router 後面會影響哪些回應？
3. 為什麼宣告 `async` 後仍可卡住 `/health`？用自己的兩筆 p95 數字說明哪段工作佔住共同的 thread。
4. 有了 TypeScript，為什麼 `POST /echo` 仍要做 `typeof` 檢查？請舉一個 curl 可傳的反例。

把觀察到的輸出和自己的因果解釋記在學習筆記。可隨時回到 [學習指南](learning-guide.md) 依自己的步調繼續。
