# 架構、程式與量測演進

跨階段對照表整理 `stage-01` 至 `stage-12` 的架構演進、核心程式碼差異與實測前後指標。段內比較皆控制變因，不同階段之資料集、工具、樣本數與限制條件詳見各階段講義的實驗段落。

| Git 階段 | 架構變化 | 核心差異檔案 | 實測前後比較（關鍵指標） |
| --- | --- | --- | --- |
| `stage-01` | 單一 Node.js / Express HTTP 程序 | `src/app.ts`、`src/server.ts` | 每組 15 次 Event Loop 實驗：同步忙等 `/health` p95 `151.60 ms` → 非阻塞等待 `1.40 ms`。 |
| `stage-02` | 新增 PostgreSQL 17.12 與 `pg` 原生 SQL 路徑 | `src/db.ts`、`sql/migrations/001_initial.sql` | 三類錯誤寫入（重複 email、孤兒訂單、負庫存）落地筆數由各 `1` 降至全 `0`（SQLSTATE `23505`/`23503`/`23514`）。 |
| `stage-03` | Express 串接商品／訂單 SQL 與 OpenAPI 3.1 | `src/api.ts`、`src/catalog.ts`、`src/openapi.ts` | 5 組契約請求由全 `404` 演進為 `200`/`200`/`201`/`400`/`200`，單句 CTE 保證表頭與明細原子寫入。 |
| `stage-04` | `scrypt` 密碼雜湊、PostgreSQL Opaque Session 與所有權隔離 | `src/auth.ts`、`src/api.ts`、`sql/migrations/002_auth.sql` | 匿名讀／冒充下單 `200`/`201` → `401`；跨帳號讀訂單 `200` → `403`；登出即刻撤銷。 |
| `stage-05` | `withTransaction`、條件式原子扣庫存、`FOR UPDATE` 取消與 `40001` 重試 | `src/db.ts`、`src/catalog.ts`、`src/api.ts` | 2 併發×7 買 10 庫存：基準超賣 `4` 件（`201×2`）→ 階段 5 零超賣（`201`+`409`）；10 併發×2 精準成交 5 筆剩 `0`。 |
| `stage-06` | `orders` 複合 B-Tree 索引與 CTE 分頁 + `EXPLAIN` / `k6` 壓測 | `sql/migrations/003_indexes.sql`、`src/catalog.ts` | 50k 訂單 10 VU×5s：`Seq Scan` → `Index Only Scan`，SQL `6.92 → 0.66 ms`，k6 p95 `21.98 → 6.95 ms`，吞吐 `781 → 2,295 req/s`，寫入 2k 筆 `+36.6%`。 |
| `stage-07` | Redis 8.8.1 商品 Cache-Aside、`X-Cache`、主動 `DEL` 與 Fail-Open | `src/cache.ts`、`src/api.ts`、`scripts/stage-07-redis.ps1` | 300 次熱讀：DB 查詢 `300 → 0`（命中率 `99.67%`），p95 `2.08 → 1.70 ms`；未失效陳舊視窗 `1,730 ms` vs `PATCH` 主動失效 `0 ms`。 |
| `stage-08` | Multi-stage Docker、Docker Compose 與 Nginx 雙實例負載平衡 | `Dockerfile`、`docker-compose.stage-08.yml`、`docker/nginx/stage-08.conf` | 40 次均分 `20/20`；雙實例停 `app-2` 錯誤率 `0%`（單實例停機 `100%`）；重啟復原 `8,752 ms`；跨實例共用 PG 與 Redis。 |
| `stage-09` | RabbitMQ 4.4.1、ConfirmChannel、手動 ACK Worker 與去重表 | `src/queue.ts`、`src/worker.ts`、`sql/migrations/004_notifications.sql` | 12 筆下單（120 ms 通知）：API p95 `141.74 → 9.97 ms`（14.2×）；Worker ACK 前崩潰重送 `2` 次，去重後僅寄 `1` 次。 |
| `stage-10` | `Idempotency-Key`、Transactional Outbox Relay 與付款失敗 Saga 補償 | `src/outbox.ts`、`sql/migrations/005_outbox_and_payments.sql` | Dual Write 崩潰遺失事件卡 `pending`；Outbox 補送 `309 ms` 收斂 `paid`；重送去重 `1` 次；付款失敗庫存 `13→9→13` 歸還。 |
| `stage-11` | 雙層超時、Full Jitter 退避、Retry Budget 與三態 Circuit Breaker | `src/resilience.ts`、`src/api.ts` | 33% 瞬斷成功率 `66.67% → 100%`（達 99% SLO）；硬故障下游請求 `100 → 7`（`-93%`）；掛死上限 `613.8 → 108.9 ms`。 |
| `stage-12` | Prometheus 0.0.4 `/metrics`、W3C Trace Context、JSON Logs、Grafana 與回滾 | `src/observability.ts`、`ops/prometheus/*`、`ops/grafana/*` | Prometheus 413 ms 就緒、1,213 ms 觸發 `HighHttp5xxErrorRate`；三支柱 1,236 ms 定位缺陷版 `1.1.0-bad`；回滾 `1.0.0` 驗證耗時 `20 ms`。 |

## 快速比對任兩階段程式碼差異

```powershell
git tag --list 'stage-*' --sort=version:refname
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
git diff stage-11 stage-12 -- src sql test experiments ops
```

各階段獨立環境切換與重置步驟見 [階段操作](stage-operations.md)，學習順序見 [學習指南](learning-guide.md)，完整驗收記錄見 [進度](progress.md)。
