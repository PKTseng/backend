# 學習進度與檢核

兩欄獨立更新。實作狀態依自動化驗收及真實實驗紀錄更新，理解確認由學習者自行標記。所有 12 個階段皆已獨立完成實作、自動化測試、前後實驗驗證與 Git Tag 封存。

| 階段 | 實作狀態 | 學習者檢核 |
| --- | --- | --- |
| 1．HTTP、Node.js、Express | `stage-01`，10 項整合測試與本機 Event Loop 實驗通過。 | 待操作。 |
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
| 12．可觀測性與維運 | `stage-12`，3 項指標／追蹤／回滾測試，及本機 Prometheus 3.13.5、Grafana 12.4.14 告警與回滾實測通過。 | 待操作。 |

## 階段 1 操作檢核

- [ ] 能啟動服務並送出 GET 與 POST，指出 request 的 method、path、headers、body，以及 response 的 status、headers、body。
- [ ] 能重現錯誤 JSON、404、連線失敗及 `EADDRINUSE`，解釋各自發生在哪一層。
- [ ] 能執行 `npm.cmd test` 並說明一個案例檢查的行為。
- [ ] 能重跑 Event Loop 實驗並記下兩組 `/health` p95，說明為何慢請求本身仍約 150 ms。

## 階段 2–12 操作檢核入口

各階段的操作檢核清單、實驗與面試題都在同一份講義內，可從 [學習指南](learning-guide.md) 依序勾選與記錄筆記：

- 階段 2：[講義](lessons/02-postgresql.md) · [實驗](lessons/02-postgresql.md#動手做實驗) · [檢核](lessons/02-postgresql.md#面試與理解檢核)
- 階段 3：[講義](lessons/03-api-and-openapi.md) · [實驗](lessons/03-api-and-openapi.md#動手做實驗) · [檢核](lessons/03-api-and-openapi.md#學習檢核)
- 階段 4：[講義](lessons/04-auth-and-access-control.md) · [實驗](lessons/04-auth-and-access-control.md#動手做實驗) · [檢核](lessons/04-auth-and-access-control.md#學習檢核)
- 階段 5：[講義](lessons/05-concurrency.md) · [實驗](lessons/05-concurrency.md#動手做實驗) · [檢核](lessons/05-concurrency.md#學習檢核)
- 階段 6：[講義](lessons/06-indexing.md) · [實驗](lessons/06-indexing.md#動手做實驗) · [檢核](lessons/06-indexing.md#學習檢核)
- 階段 7：[講義](lessons/07-caching.md) · [實驗](lessons/07-caching.md#動手做實驗) · [檢核](lessons/07-caching.md#學習檢核)
- 階段 8：[講義](lessons/08-scaling.md) · [實驗](lessons/08-scaling.md#動手做實驗) · [檢核](lessons/08-scaling.md#學習檢核)
- 階段 9：[講義](lessons/09-queue.md) · [實驗](lessons/09-queue.md#動手做實驗) · [檢核](lessons/09-queue.md#學習檢核)
- 階段 10：[講義](lessons/10-outbox.md) · [實驗](lessons/10-outbox.md#動手做實驗) · [檢核](lessons/10-outbox.md#學習檢核)
- 階段 11：[講義](lessons/11-reliability.md) · [實驗](lessons/11-reliability.md#動手做實驗) · [檢核](lessons/11-reliability.md#學習檢核)
- 階段 12：[講義](lessons/12-observability.md) · [實驗](lessons/12-observability.md#動手做實驗) · [檢核](lessons/12-observability.md#學習檢核)
