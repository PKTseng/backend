# 架構、程式與量測演進

| Git 階段 | 架構變化 | 閱讀的差異 | 已量測情境 |
| --- | --- | --- | --- |
| `stage-01` | 單一 Node.js / Express HTTP 程序 | `src/app.ts`、`src/server.ts` | 每組 15 次的 Event Loop 實驗。同步忙等時 `/health` p95 151.60 ms，非阻塞等待 1.40 ms。 |
| `stage-02` | 新增 PostgreSQL 與 pg SQL 路徑，HTTP 介面沿用 | `src/db.ts`、`sql/migrations/001_initial.sql` | 每類 1 筆，三類錯誤輸入的落地數皆從 1 降到 0。 |
| `stage-03` | Express 接商品與訂單 SQL，提供 OpenAPI | `src/api.ts`、`src/catalog.ts`、`src/openapi.ts` | 5 組 HTTP 請求，基準全部 404，實作後為 200、200、201、400、200。 |
| `stage-04` | 新增 `scrypt` 密碼雜湊、PostgreSQL opaque session 與訂單所有權隔離 | `src/auth.ts`、`src/api.ts`、`sql/migrations/002_auth.sql` | 匿名讀／冒充下單由 200／201 降至 401；跨帳號讀訂單由 200 降至 403；登出立即失效。 |
| `stage-05` | 導入 `withTransaction`、條件式原子扣庫存、`FOR UPDATE` 取消訂單與 `40001` 重試 | `src/db.ts`、`src/catalog.ts`、`src/api.ts` | 2 併發×7 買 10 庫存：基準超賣 4 件（`201×2`），階段 5 零超賣（`201`+`409`）；10 併發×2 精準成交 5 筆剩 0。 |
| `stage-06` | 新增 `orders` 複合索引與 CTE 分頁，導入 `EXPLAIN ANALYZE` 與 `k6` 壓測 | `sql/migrations/003_indexes.sql`、`src/catalog.ts`、`experiments/stage-06-indexing.mjs` | 50k 訂單 10 VU×5s：`Seq Scan` → `Index Only Scan`，p95 21.98 → 6.95 ms，吞吐 781 → 2295 req/s，寫入 2k 筆 +36.6%。 |
| `stage-07` | 導入 Redis 8.8.1 商品 Cache-Aside、`X-Cache`、主動 `DEL` 與 Fail-Open 降級 | `src/cache.ts`、`src/api.ts`、`scripts/stage-07-redis.ps1` | 300 次熱讀：DB 查詢 300 → 0（命中率 99.67%），p95 2.08 → 1.70 ms；未失效陳舊視窗 1,730 ms vs `PATCH` 主動失效 0 ms。 |
| `stage-08` | Multi-stage Docker、Docker Compose 與 Nginx 雙實例負載平衡與故障轉移 | `Dockerfile`、`docker-compose.stage-08.yml`、`docker/nginx/stage-08.conf` | 40 次均分 `20/20`；停 `app-2` 錯誤率 `0%`（單實例停機 `100%`）；重啟復原 8,752 ms；跨實例共用 PG 與 Redis。 |
| `stage-09` | 導入 RabbitMQ 4.4.1、ConfirmChannel、手動 ACK Worker 與去重表 | `src/queue.ts`、`src/worker.ts`、`sql/migrations/004_notifications.sql` | 12 筆下單（120ms 通知）：API p95 141.74 → 9.97 ms；Worker ACK 前崩潰重送 2 次，去重後僅發送 1 次通知。 |
| `stage-10` | 新增 `Idempotency-Key`、Transactional Outbox Relay 與付款失敗 Saga 補償 | `src/outbox.ts`、`sql/migrations/005_outbox_and_payments.sql` | Dual Write 崩潰遺失事件卡 `pending`；Outbox 補送收斂 309 ms 達 `paid`；重送去重 1 次；付款失敗庫存 13→9→13 歸還。 |
| `stage-11` | 新增雙層超時、Full Jitter 退避、Retry Budget 與 Circuit Breaker | `src/resilience.ts`、`src/api.ts`、`experiments/stage-11-reliability.mjs` | 33% 瞬斷成功率 66.7% → 100%（達 99% SLO）；硬故障下游負載 100 → 7 次（-93%）；掛死上限 613.8 → 108.9 ms。 |

段內比較會控制變因。不同 URL、負載、樣本數及測量單位各自列出。吞吐量、延遲、成功率、資料正確性與快取命中率須按各自的實驗條件比較。

~~~powershell
git tag --list 'stage-*' --sort=version:refname
git show --stat stage-01
git diff stage-01 stage-02 -- src sql test experiments
git diff stage-02 stage-03 -- src sql test experiments
git diff stage-03 stage-04 -- src sql test experiments
git diff stage-04 stage-05 -- src sql test experiments
git diff stage-05 stage-06 -- src sql test experiments
git diff stage-06 stage-07 -- src sql test experiments
git diff stage-07 stage-08 -- src sql test experiments docker-compose.stage-08.yml Dockerfile docker
git diff stage-08 stage-09 -- src sql test experiments
git diff stage-09 stage-10 -- src sql test experiments
git diff stage-10 stage-11 -- src sql test experiments
~~~

`git diff <上一個標籤> <下一個標籤> -- src sql test experiments` 比對兩階段的程式與實驗。切換及隔離準則見 [階段操作](stage-operations.md)，實作證據和學習進度見 [進度](progress.md)。
