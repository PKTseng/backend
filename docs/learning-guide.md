# System Design Lab 學習指南

用同一個電商訂單系統練習如何辨識問題、量測結果與解釋技術取捨。先查 [進度](progress.md) 確認已發布版本，再依 [階段操作](stage-operations.md) 啟動自己的本機環境。[路線圖](roadmap.md) 列出階段實作範圍與驗收條件。

每個階段依「預測 → 操作 → 觀察 → 解釋」練習。先用一句話預測結果，追一次程式碼路徑，再執行階段文件的命令。記下環境、輸入、輸出、一次對照結果與限制，最後用自己的觀察回答理解檢核與面試題。

已發布階段附有實際命令、程式路徑及結果。規劃中的現象可當作預測，實驗觀察請記錄自己執行時的輸出。

## 如何使用這份指南

### `docs/` 各資料夾與檔案用途

| 路徑 | 用途 | 建議閱讀時機 |
| --- | --- | --- |
| `docs/lessons/` | 每階段一份完整講義：觀念、架構圖、程式碼摘錄、實驗與實測、取捨、技術決策、面試題與學習檢核。 | 每階段從頭讀到尾，不需要切換檔案。 |
| [`docs/glossary.md`](glossary.md) | 中英文技術詞彙表。 | 隨時查閱，遇到陌生英文術語就翻。 |
| [`docs/roadmap.md`](roadmap.md) / [`docs/evolution.md`](evolution.md) | 12 階段完整課綱與跨階段架構／效能比較總覽。 | 建議學到中段（約階段 4–6）再回頭看全景。 |
| [`docs/progress.md`](progress.md) | 各階段實作驗收狀態與個人學習檢核勾選表。 | 每完成一階段動手練習後記錄進度。 |
| [`docs/stage-operations.md`](stage-operations.md) | 各階段環境隔離、版本切換、啟動、停止與重置手冊。 | 準備在獨立環境動手跑實驗時查閱。 |

### 每階段固定閱讀順序

1. 先看本指南的該階段段落，知道這一關要學什麼。
2. 打開 `docs/lessons/XX-*.md`，依序讀觀念、架構圖、程式碼摘錄與請求流程。程式碼就貼在說明下方。
3. 讀到「動手做實驗」時，先寫下預測，再開終端機執行，最後對照實測結果。
4. 讀完取捨後，用自己的話回答面試題並勾選學習檢核。

### 為什麼要用 Git Tag 看該階段程式碼？

講義內的程式碼已經摘自對應階段的 tag，只讀講義時不需要切換版本。想看完整檔案或動手改程式時，再依下列方式開啟該階段。

`main` 分支包含全部 12 階段疊加後的最終程式；如果你剛開始學第 1 階段卻直接看 `main`，會同時看到資料庫、登入、Redis、RabbitMQ、監控等後續檔案而眼花撩亂。建議用 `git worktree` 為目前學習的階段開一個乾淨資料夾（例如階段 1）：

```powershell
git worktree add ..\system-design-lab-stage-01 stage-01
```

> **注意**：本指南與 `docs/lessons/` 中指向 `src/`、`sql/`、`experiments/`、`ops/` 等程式檔的連結，點開的都是 `main` 的最終版，內容已包含後續所有階段。要看某階段當時的程式，請在該階段的 worktree 資料夾（例如 `..\system-design-lab-stage-01`）開啟相同路徑的檔案。

想快速看相鄰兩階段新增或修改了哪些檔案，可用：

```powershell
git diff stage-01 stage-02 --stat
```

> 進階離線 bundle 切換與隔離重置做法見 [階段操作](stage-operations.md)。

## 01 · HTTP 與 Node.js

**本階段講義**：[`docs/lessons/01-http-node-express.md`](lessons/01-http-node-express.md)

- **學什麼與為什麼**：認識 loopback、TCP socket、HTTP、Express middleware 與 Event Loop。這些概念讓你從 client 的結果定位故障發生在哪一層。
- **看程式碼**：從 [`src/server.ts`](../src/server.ts) 的 `listen` 追到 [`src/app.ts`](../src/app.ts) 的 Request ID、路由、JSON parser 與錯誤處理，再讀 [Event Loop 實驗入口](../experiments/event-loop.mjs)。
- **操作與觀察**：啟動服務後，用 `curl.exe -i http://127.0.0.1:3000/health` 看 status、headers 與 body。執行 `npm.cmd test` 和 `npm.cmd run experiment:event-loop`，比較兩種等待方式對 `/health` p95 的影響。步驟與實測見 [講義的實驗段落](lessons/01-http-node-express.md#動手做實驗)。
- **理解檢核**：用 curl 輸出區分連線失敗、404 與無效 JSON，並以實測解釋同步阻塞對同一程序的影響。
- **面試題**：為什麼 `async` handler 裡的同步計算仍能拖慢健康檢查？你會考慮哪種隔離方式？見 [完整題組](lessons/01-http-node-express.md#面試題)。

## 02 · SQL 與資料模型

**本階段講義**：[`docs/lessons/02-postgresql.md`](lessons/02-postgresql.md)

- **學什麼與為什麼**：用 migration、key、constraint、JOIN 和參數化查詢表示使用者、商品、庫存、訂單與明細。資料庫需在不同寫入路徑下守住資料 invariant。
- **看程式碼**：讀 [DDL](../sql/migrations/001_initial.sql)、[pg 連線池](../src/db.ts) 及 [實驗查詢](../experiments/stage-02-db.mjs)。找出約束、參數綁定與 savepoint。
- **操作與觀察**：依 [操作與實測](lessons/02-postgresql.md#動手做實驗) 啟動 PostgreSQL，執行 `npm.cmd run db:migrate`、`npm.cmd run test:stage-02` 和 `npm.cmd run experiment:stage-02`，對照三個 SQLSTATE 與錯誤資料筆數。
- **理解檢核**：畫出一筆訂單與多筆明細的關聯，說明一條 constraint 阻止的資料錯誤，從 JOIN 輸出核對。
- **面試題**：哪些規則適合留在資料庫，哪些規則需要應用服務參與？若寫入量變大，這個決策有何代價？
- **原始資料**：[PostgreSQL Constraints](https://www.postgresql.org/docs/current/ddl-constraints.html)、[node-postgres Queries](https://node-postgres.com/features/queries)。

## 03 · API 與應用架構

**本階段講義**：[`docs/lessons/03-api-and-openapi.md`](lessons/03-api-and-openapi.md)

- **學什麼與為什麼**：用 OpenAPI 表達商品、庫存與訂單契約，設計輸入驗證、錯誤回應、分頁及各層責任。穩定契約有助 client 判斷可重試或須修正輸入。
- **看程式碼**：把 [OpenAPI](../src/openapi.ts) 的 operation 和 schema 對到 [路由](../src/api.ts) 及 [SQL](../src/catalog.ts)，追正常回應和錯誤回應各一次。
- **操作與觀察**：啟動專用 PostgreSQL 並套用 migration，以 `npm.cmd run test:stage-03` 和 `npm.cmd run experiment:stage-03` 檢查分頁、訂單和契約。記錄 HTTP status、欄位及資料庫的訂單筆數。
- **理解檢核**：指出 request 哪一層拒絕無效頁碼或訂單欄位，預測超出資料範圍的分頁回應。
- **面試題**：Offset pagination 與 cursor pagination 各適用於什麼資料更新型態？排序欄位相同時會發生什麼？
- **原始資料**：[OpenAPI Specification](https://spec.openapis.org/oas/v3.1.1.html)。

## 04 · 身分與存取控制

**本階段講義**：[`docs/lessons/04-auth-and-access-control.md`](lessons/04-auth-and-access-control.md)

- **學什麼與為什麼**：理解 authentication、authorization、password hashing（`scrypt`）、opaque session token 及資源所有權。知道請求者身分後，服務還需要判斷可讀寫的資料。
- **看程式碼**：讀 [認證模組](../src/auth.ts)、[受保護路由](../src/api.ts) 與 [session migration](../sql/migrations/002_auth.sql)，追一次登入、`requireAuth` 與訂單 `userId` 比對。
- **操作與觀察**：套用 migration 後執行 `npm.cmd run test:stage-04` 與 `npm.cmd run experiment:stage-04`。對照基準與階段 4 的 `401`、`403`、`200`、登出撤銷及資料庫訂單數。步驟與實測見 [講義的實驗段落](lessons/04-auth-and-access-control.md#動手做實驗)。
- **理解檢核**：寫出匿名、登入者本人和另一使用者的預期回應，解釋為何密碼用 `scrypt` 而 session token 用 `SHA-256`。
- **面試題**：伺服器端 session 與 bearer JWT 在撤銷、跨實例驗證及遭竊後影響上各有什麼代價？見 [完整題組](lessons/04-auth-and-access-control.md#面試題)。
- **原始資料**：[Node.js Crypto](https://nodejs.org/api/crypto.html#cryptoscryptpassword-salt-keylen-options-callback)、[RFC 9110 HTTP Semantics](https://www.rfc-editor.org/rfc/rfc9110.html)。

## 05 · 併發與資料一致性

**本階段講義**：[`docs/lessons/05-concurrency.md`](lessons/05-concurrency.md)

- **學什麼與為什麼**：認識 atomic update、transaction、isolation、lock（`FOR UPDATE`）、rollback 與 `40001` 重試，避免並行下單超賣或重複取消補庫存。
- **看程式碼**：讀 [`src/db.ts`](../src/db.ts) 的 `withTransaction` 與 [`src/catalog.ts`](../src/catalog.ts) 的 `createSingleItemOrder`／`cancelOrder`，確認單一 `PoolClient` 交易邊界與條件式 `UPDATE`。
- **操作與觀察**：執行 `npm.cmd run test:stage-05` 與 `npm.cmd run experiment:stage-05`，對照基準（2 併發買 7 賣出 14 件、超賣 4 件）與階段 5（`201`/`409` 零超賣、10 併發精準成交 5 筆、雙取消不重複補庫存）。步驟與實測見 [講義的實驗段落](lessons/05-concurrency.md#動手做實驗)。
- **理解檢核**：畫出兩個請求同時搶 10 件庫存的時間線，標出 PostgreSQL `READ COMMITTED` 列鎖與 `WHERE available >= $2` 重估發生的位置。
- **面試題**：你會用條件式 `UPDATE`、列鎖或 `SERIALIZABLE` isolation 嗎？如何處理等待、回滾及重試成本？見 [完整題組](lessons/05-concurrency.md#面試題)。
- **原始資料**：[PostgreSQL Transaction Isolation](https://www.postgresql.org/docs/current/transaction-iso.html)。

## 06 · 效能與索引

**本階段講義**：[`docs/lessons/06-indexing.md`](lessons/06-indexing.md)

- **學什麼與為什麼**：用 `EXPLAIN (ANALYZE, BUFFERS)`、p95、吞吐量及錯誤率辨認慢查詢。複合 B-Tree 索引大幅加速讀取，但會增加儲存與寫入成本，須以代表性 workload 權衡。
- **看程式碼**：讀 [`sql/migrations/003_indexes.sql`](../sql/migrations/003_indexes.sql)、[`src/catalog.ts`](../src/catalog.ts) 的 `listUserOrders` CTE，以及 [`experiments/stage-06-indexing.mjs`](../experiments/stage-06-indexing.mjs) 與 [`experiments/stage-06-k6.js`](../experiments/stage-06-k6.js)。
- **操作與觀察**：執行 `scripts/stage-06-install-k6.ps1`、`npm.cmd run test:stage-06` 與 `npm.cmd run experiment:stage-06`，對照 50k 訂單下索引前後的執行計畫（`Seq Scan` → `Index Only Scan`）、p95（21.98 → 6.95 ms）、吞吐量（781 → 2,295 req/s）與寫入成本（+36.6%）。步驟與實測見 [講義的實驗段落](lessons/06-indexing.md#動手做實驗)。
- **理解檢核**：由 plan 及實測解釋為何 `(user_id, status, id)` 順序能省去排序節點，並指出至少兩個會影響壓測結果的變因。
- **面試題**：為何加索引後 PostgreSQL 仍可能做 sequential scan？你會先查哪些資料和計畫統計？見 [完整題組](lessons/06-indexing.md#面試題)。
- **原始資料**：[PostgreSQL Using EXPLAIN](https://www.postgresql.org/docs/current/using-explain.html)、[k6 Built-in Metrics](https://grafana.com/docs/k6/latest/using-k6/metrics/reference/)。

## 07 · 快取

**本階段講義**：[`docs/lessons/07-caching.md`](lessons/07-caching.md)

- **學什麼與為什麼**：認識 cache-aside、cold/warm cache、TTL、主動失效（`DEL`）與 Fail-Open 降級，衡量卸載資料庫讀取負載與陳舊資料視窗之間的取捨。
- **看程式碼**：讀 [`src/cache.ts`](../src/cache.ts) 與 [`src/api.ts`](../src/api.ts) 的 `GET/PATCH /api/products/:id`，追蹤 `X-Cache` 標頭與下單／取消時的快取失效點。
- **操作與觀察**：啟動 PostgreSQL 與 `scripts/stage-07-redis.ps1 start`，執行 `npm.cmd run test:stage-07` 與 `npm.cmd run experiment:stage-07`。觀察 300 次讀取的 DB 查詢數（300 → 0）、命中率（99.67%）、未失效陳舊視窗（1,730 ms）與 `PATCH` 立即失效（0 ms）。步驟與實測見 [講義的實驗段落](lessons/07-caching.md#動手做實驗)。
- **理解檢核**：逐步說明一次 `MISS` 如何變成 `HIT`，並比較「先寫 DB 再刪快取」與「先刪快取再寫 DB」在併發下的風險。
- **面試題**：熱門快取一起過期時，資料庫會承受什麼負載？你如何量測並降低同時回源的風險？見 [完整題組](lessons/07-caching.md#面試題)。
- **原始資料**：[Redis EXPIRE](https://redis.io/docs/latest/commands/expire/)。

## 08 · 容器與水平擴展

**本階段講義**：[`docs/lessons/08-scaling.md`](lessons/08-scaling.md)

- **學什麼與為什麼**：用 Multi-stage Docker 與 Docker Compose 封裝環境，以 Nginx 反向代理與負載平衡將請求分給兩個無狀態實例（`app-1`、`app-2`），消除應用層單點故障並驗證跨實例共享狀態。
- **看程式碼**：讀 [`Dockerfile`](../Dockerfile)、[`docker-compose.stage-08.yml`](../docker-compose.stage-08.yml)、[`docker/nginx/stage-08.conf`](../docker/nginx/stage-08.conf) 與 [`src/server.ts`](../src/server.ts) 的優雅關機與 `/ready`。
- **操作與觀察**：執行 `scripts/stage-08-compose.ps1 up`、`seed`、`npm.cmd run test:stage-08` 與 `npm.cmd run experiment:stage-08`，觀察 20/20 流量分配、跨實例 session 與 Redis HIT、停掉 `app-2` 時的 0% 錯誤率及停掉最後實例時的 100% 失敗。步驟與實測見 [講義的實驗段落](lessons/08-scaling.md#動手做實驗)。
- **理解檢核**：說出 client、Nginx、`app-1`/`app-2`、Redis 與 PostgreSQL 的連線方向，解釋為何不需 sticky session 即可在兩個實例間無縫讀寫同一筆訂單。
- **面試題**：負載平衡器和共享資料庫各可能形成什麼單點？對滾動更新有何影響？見 [完整題組](lessons/08-scaling.md#面試題)。
- **原始資料**：[Docker Compose 專案名稱](https://docs.docker.com/compose/how-tos/project-name/)、[Nginx HTTP Load Balancing](https://nginx.org/en/docs/http/load_balancing.html)。

## 09 · 佇列與非同步通知

**本階段講義**：[`docs/lessons/09-queue.md`](lessons/09-queue.md)

- **學什麼與為什麼**：用 RabbitMQ 與獨立 worker 拆開下單回應與模擬通知，認識 durable queue、Publisher Confirms、manual ACK、重送（`redelivered`）與冪等去重。
- **看程式碼**：讀 [`src/queue.ts`](../src/queue.ts)、[`src/worker.ts`](../src/worker.ts)、[`sql/migrations/004_notifications.sql`](../sql/migrations/004_notifications.sql) 與 [`src/api.ts`](../src/api.ts) 的下單發布路徑。
- **操作與觀察**：啟動 PostgreSQL 與 `scripts/stage-09-rabbit.ps1 start`，執行 `npm.cmd run test:stage-09` 與 `npm.cmd run experiment:stage-09`，比較 API p95（141.74 → 9.97 ms）並驗證 worker 在 ACK 前崩潰後的重送與去重（2 次投遞、1 次通知）。步驟與實測見 [講義的實驗段落](lessons/09-queue.md#動手做實驗)。
- **理解檢核**：指出 worker 若在寫入去重表前或後停止，訊息和業務結果可能分別出現什麼狀態，並找出本階段仍存在的 Dual Write 故障窗口。
- **面試題**：當通知供應商缺少冪等介面，你如何降低重送造成重複通知的風險？見 [完整題組](lessons/09-queue.md#面試題)。
- **原始資料**：[RabbitMQ Consumer Acknowledgements and Publisher Confirms](https://www.rabbitmq.com/docs/confirms)。

## 10 · 分散式一致性

**本階段講義**：[`docs/lessons/10-outbox.md`](lessons/10-outbox.md)

- **學什麼與為什麼**：用模擬付款理解跨元件 Dual Write 失敗窗口，練習 HTTP `Idempotency-Key`、Transactional Outbox（`FOR UPDATE SKIP LOCKED`）、Consumer 去重與付款失敗 Saga 補償。
- **看程式碼**：讀 [`src/outbox.ts`](../src/outbox.ts)、[`sql/migrations/005_outbox_and_payments.sql`](../sql/migrations/005_outbox_and_payments.sql) 與 [`src/catalog.ts`](../src/catalog.ts) 的 `idempotency_keys` 交易邏輯。
- **操作與觀察**：啟動 PostgreSQL 與 RabbitMQ，執行 `npm.cmd run test:stage-10` 與 `npm.cmd run experiment:stage-10`，對比 Dual Write 崩潰（永久 `pending`）與 Outbox 補送收斂（309 ms 達 `paid`、重送去重 1 次），並確認付款失敗時庫存精準歸還（13→9→13）。步驟與實測見 [講義的實驗段落](lessons/10-outbox.md#動手做實驗)。
- **理解檢核**：畫出交易提交、崩潰重啟、Relay 重送與 Consumer 去重的時間線，標出哪些步驟可以安全重試、哪些需要補償。
- **面試題**：若 event 已收到而 consumer 的成功回覆遺失，如何保證訂單狀態與付款副作用一致？見 [完整題組](lessons/10-outbox.md#面試題)。
- **原始資料**：[AWS Transactional Outbox Pattern](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html)。

## 11 · 可靠性與高可用

**本階段講義**：[`docs/lessons/11-reliability.md`](lessons/11-reliability.md)

- **學什麼與為什麼**：用雙層 timeout（per-attempt + overall deadline）、Full Jitter 退避、Retry Budget、Circuit Breaker 與 SLO 管理下游瞬斷、掛死與硬故障，避免重試風暴放大災情。
- **看程式碼**：讀 [`src/resilience.ts`](../src/resilience.ts) 的 `CircuitBreaker`、`RetryBudget`、`fetchWithResilience` 與 [`src/api.ts`](../src/api.ts) 的 `GET /api/products/:id/quote`。
- **操作與觀察**：執行 `npm.cmd run test:stage-11` 與 `npm.cmd run experiment:stage-11`，對照 33% 瞬斷成功率（66.67% → 100%）、硬故障下游嘗試數（100 → 7，減載 93%）與掛死最大延遲（613.8 → 108.9 ms）。步驟與實測見 [講義的實驗段落](lessons/11-reliability.md#動手做實驗)。
- **理解檢核**：依實測結果說明 `OPEN → HALF_OPEN → CLOSED` 如何保護故障依賴並自動復原，並指出多層服務應由哪一層消耗 retry budget。
- **面試題**：多層服務各自重試，會如何改變尖峰流量和請求期限？你如何選擇重試的位置？見 [完整題組](lessons/11-reliability.md#面試題)。
- **原始資料**：[AWS Timeouts, Retries and Backoff with Jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/)。

## 12 · 可觀測性與維運

**本階段講義**：[`docs/lessons/12-observability.md`](lessons/12-observability.md)

- **學什麼與為什麼**：用 Metrics（Prometheus RED）、Structured Logs 與 W3C OpenTelemetry Traces 聯動定位故障，並以 Prometheus 告警規則、Grafana 聲明式儀表板與 Blue/Green 回滾演練建立可觀測維運能力。
- **看程式碼**：讀 [`src/observability.ts`](../src/observability.ts)、[`ops/prometheus/prometheus.yml`](../ops/prometheus/prometheus.yml)、[`ops/prometheus/alerts.yml`](../ops/prometheus/alerts.yml) 與 [`ops/grafana/dashboards/system-design-lab.json`](../ops/grafana/dashboards/system-design-lab.json)。
- **操作與觀察**：執行 `npm.cmd run test:stage-12`、啟動 `scripts/stage-12-observability.ps1 start` 並於 WSL2 執行 `node experiments/stage-12-observability.mjs`。驗證 Prometheus 抓取、Grafana 儀表板、`HighHttp5xxErrorRate` 告警（1,213 ms）、`X-Request-Id`/`X-Trace-Id` 關聯與 `v1.1.0-bad → v1.0.0` 回滾（20 ms）。步驟與實測見 [講義的實驗段落](lessons/12-observability.md#動手做實驗)。
- **理解檢核**：給定一個故障時間與 `X-Request-Id`，說出如何依序從 Prometheus 指標、Trace Span 與結構化日誌追到失敗版本與路由，並解釋為何禁止高基數 label。
- **面試題**：如何設計可回滾的部署，讓新舊版本短時間共用資料庫？哪些訊號可以決定回滾？見 [完整題組](lessons/12-observability.md#面試題)。
- **原始資料**：[Prometheus Metric Types](https://prometheus.io/docs/concepts/metric_types/)、[OpenTelemetry Signals](https://opentelemetry.io/docs/concepts/signals/)。
