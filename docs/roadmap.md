# System Design Lab 學習路線

以電商訂單為主線，從單體 HTTP 服務逐步延伸到使用者、商品、庫存、下單、模擬付款與通知。下表列出各階段的實作範圍、導入工具與實驗驗收條件。各階段的實作狀態、Git 版本與學習者檢核見 [進度](progress.md)。

| 階段 | 學習與實作 | 導入工具 | 基準與驗收證據 |
| --- | --- | --- | --- |
| 1．HTTP 與 Node.js | Loopback、TCP、HTTP 訊息、Routing、Middleware 與 Event Loop | Node.js、Express、TypeScript、curl | 追蹤請求路徑並區分連線失敗和 HTTP 404。比較同步阻塞與非阻塞等待時的 `/health` 延遲。 |
| 2．SQL 與資料模型 | 用原生 SQL 建使用者、商品、庫存、訂單與訂單明細 schema，練習 key、constraint、JOIN、migration、參數化查詢與連線池。 | PostgreSQL、psql、node-postgres（pg） | 對相同輸入比較有無 constraint 時的寫入結果，使用 JOIN 驗證關聯與資料 invariant。 |
| 3．API 與應用架構 | 串接商品、庫存查詢與基本訂單，練習輸入驗證、錯誤契約、分頁及應用邊界。 | OpenAPI / Swagger | 先重現缺少一致驗證時的行為，對同一批正常及無效請求檢查 HTTP 契約與持久資料。 |
| 4．身分與存取控制 | 登入、密碼儲存、認證方式取捨與訂單所有權檢查。 | Node.js 安全原語與階段選定的方案 | 用隔離資料比較授權前後匿名、本人及其他測試帳號的回應，驗證 401、403 與資料邊界。 |
| 5．併發與資料一致性 | 原子更新庫存、交易隔離、鎖、rollback 與重試。 | PostgreSQL Transaction、pg | 用兩個 session 重現競態，再確認改良方案下的成功訂單、庫存及交易回滾結果。 |
| 6．效能與索引 | 執行計畫、索引成本、延遲分位數、吞吐量與錯誤率。 | EXPLAIN ANALYZE、k6 | 固定資料與負載，比較索引前後的計畫、吞吐量、錯誤率與 p95。 |
| 7．快取 | 對商品讀取加 cache-aside、TTL、失效策略，觀察陳舊資料與 cache miss。 | Redis | 比較直接讀取資料庫與 cold/warm cache，記錄命中率、延遲、資料庫查詢數及陳舊資料視窗。 |
| 8．容器與水平擴展 | 封裝單體和相依服務、反向代理、負載平衡與跨實例狀態。 | Docker Compose、Nginx | 比較單實例與多實例的請求分布，停止一個實例並記錄錯誤率與恢復時間。 |
| 9．佇列與非同步通知 | 用 worker 處理模擬通知，了解 acknowledgement、重送與去重。 | RabbitMQ | 比較同步通知與排隊時的 API 延遲，在重啟 worker 後驗證重送及業務結果。 |
| 10．分散式一致性 | 模擬付款跨元件流程，研究冪等、Transactional Outbox、補償與一致性視窗。 | 沿用 PostgreSQL、RabbitMQ | 在交易與送訊息之間中斷流程，比較直接發布與 Outbox 的最終狀態、重複事件及一致性時間。 |
| 11．可靠性與高可用 | Timeout、retry/backoff、SLO、依賴故障、故障轉移與復原。 | 沿用本機隔離拓撲 | 在相同故障條件下比較成功率、恢復時間與下游嘗試次數。 |
| 12．可觀測性與維運 | Metrics、logs、traces、儀表板、部署、版本驗證與回滾。 | Prometheus、Grafana、OpenTelemetry | 重現同一故障並比較定位證據與耗時，再於本機驗證版本部署、告警及回滾。 |

## 階段切換

先啟動上一個已驗收版本，建立本階段的基準。實作後實際跑自動化測試、實驗與環境操作，記錄結果及限制。全部通過後提交該階段並建立 `stage-XX` tag，再推進下一階段。學習者可透過 [學習指南](learning-guide.md) 按自己的進度操作，版本及環境管理見 [階段操作](stage-operations.md)。
