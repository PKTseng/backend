# System Design Lab 學習路線

以電商訂單為主線，從單體 HTTP 服務逐步延伸到使用者、商品、庫存、下單、模擬付款與通知。表中第 2–12 階段為規劃。進入每一階段前，先確認前一階段的操作、實測與理解檢核。

| 階段 | 學習與實作 | 導入工具 | 驗收問題與實驗方向 |
| --- | --- | --- | --- |
| 1．HTTP 與 Node.js | Loopback、TCP、HTTP 訊息、Routing、Middleware 與 Event Loop | Node.js、Express、TypeScript、curl | 能追一次請求、區分連線失敗與 HTTP 404，實測同步阻塞對其他請求的影響。 |
| 2．SQL 與資料模型 | 用原生 SQL 建使用者、商品、庫存、訂單與訂單明細 schema。練習 key、constraint、JOIN、migration、參數化查詢與連線池。 | PostgreSQL、psql、node-postgres（pg） | 能解釋關聯與 invariant，重現 constraint 違反並用 SQL 查出結果。 |
| 3．API 與應用架構 | 串接商品、庫存查詢與基本訂單。練習輸入驗證、錯誤契約、分頁與合適的應用邊界。 | OpenAPI / Swagger | 能由 OpenAPI 描述 request/response，驗證程式與契約一致。 |
| 4．身分與存取控制 | 登入、密碼儲存、認證方式取捨與訂單所有權檢查。 | Node.js 安全原語與階段選定的方案 | 測試匿名與跨使用者存取，解釋 401、403 與資料邊界。 |
| 5．併發與資料一致性 | 原子更新庫存、交易隔離、鎖、rollback 與重試。 | PostgreSQL Transaction、pg | 用兩個 session 觀察競態，驗證並行下單後的庫存與訂單 invariant。 |
| 6．效能與索引 | 執行計畫、索引成本、延遲分位數、吞吐量與錯誤率。 | EXPLAIN ANALYZE、k6 | 固定資料與負載，比較索引前後的計畫、吞吐量和 p95。 |
| 7．快取 | 對商品讀取加 cache-aside、TTL、失效策略，觀察陳舊資料與 cache miss。 | Redis | 比較 cold/warm cache，記錄命中率、延遲及陳舊資料視窗。 |
| 8．容器與水平擴展 | 封裝單體和相依服務、反向代理、負載平衡與跨實例狀態。 | Docker Compose、Nginx | 觀察請求分布，停止一個實例並記錄錯誤率與復原時間。 |
| 9．佇列與非同步通知 | 用 worker 處理模擬通知，了解 acknowledgement、重送與去重。 | RabbitMQ | 中止並重啟 worker，驗證重送後的業務結果。 |
| 10．分散式一致性 | 模擬付款跨元件流程，研究冪等、Transactional Outbox、補償與一致性視窗。 | 沿用 PostgreSQL、RabbitMQ | 在交易與送訊息之間注入故障，對照可恢復的狀態與最終結果。 |
| 11．可靠性與高可用 | Timeout、retry/backoff、SLO、依賴故障、故障轉移與復原。 | 沿用本機隔離拓撲 | 用故障實驗量測成功率、恢復時間與重試對下游的影響。 |
| 12．可觀測性與維運 | Metrics、logs、traces、儀表板、部署、版本驗證與回滾。 | Prometheus、Grafana、OpenTelemetry | 從告警定位單筆請求與故障元件，執行一次部署與回滾演練。 |

第一階段入口見 [README](../README.md)，各階段的使用者理解確認見 [學習進度](progress.md)。
