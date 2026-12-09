# 階段 7 · Redis 快取實驗

使用 [階段 checkout](../stage-operations.md) 選擇 `stage-07`。本階段在 Windows 本機執行 PostgreSQL（`127.0.0.1:55432`）與 HTTP 服務（預設 `127.0.0.1:3007`），並在隔離的 WSL2 Alpine 實例啟動真實 Redis 8.8.1（`127.0.0.1:56379`，停用磁碟持久化）。

## 啟動與驗證

```powershell
npm.cmd ci
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-install.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-db.ps1 start
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-07-redis.ps1 start
npm.cmd run db:migrate
npm.cmd run test:stage-07
npm.cmd run experiment:stage-07
```

先預測：
1. 連續發送 300 次 `GET /api/products/1`，直連 DB 與熱快取的 **PostgreSQL 查詢次數** 各是多少？
2. 繞過應用直接執行 SQL 改價後，在 `TTL = 2s` 到期前馬上讀 `GET /api/products/1` 會看到新價還是舊價？
3. 改用 `PATCH /api/products/1` 改價並觸發主動 `DEL`，下一次讀取的 `X-Cache` 與價格會是什麼？

結束與重置：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-07-redis.ps1 reset
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-07-redis.ps1 stop
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-db.ps1 stop
```

## 實測結果

2026-12-09，Windows x64、Node.js `v26.13.0`、PostgreSQL `17.12`、Redis `8.8.1`（WSL2 Alpine `127.0.0.1:56379`）。每組連續送出 300 次 `GET /api/products/1`（冷快取 1 次 + 熱快取 300 次）。

| 模式 | `X-Cache` | DB 查詢次數 | 命中率 | `p50` | `p95` | 吞吐量 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| DB 直讀（無快取，300 次） | `BYPASS` × 300 | **300** | 0.00% | 1.14 ms | 2.08 ms | 806.03 req/s |
| 冷快取（第 1 次讀取） | `MISS` × 1 | 1 | — | 5.43 ms（單次） | — | — |
| 熱快取（Redis Cache-Aside，300 次） | `HIT` × 300 | **0** | **99.67%**（300/301） | 0.85 ms | 1.70 ms | 1,040.04 req/s |

**陳舊資料視窗 vs 主動失效實測（`TTL = 2s`）**：

| 更新方式 | 立即重讀 `X-Cache` | 立即讀到價格 | 觀察到之陳舊視窗 |
| --- | --- | ---: | ---: |
| 繞過應用直接 SQL `UPDATE`（350 → 500） | `HIT`（舊值） | 350（陳舊） | **1,730 ms**（TTL 到期後變 500） |
| 透過 `PATCH /api/products/1`（500 → 650） | `MISS`（主動 `DEL`） | 650（最新） | **0 ms** |

自動化測試：`test:stage-07`（4/4）全數通過。限制：本實驗為單執行緒連續請求且 Redis 跨越 Windows↔WSL2 localhost 轉發層，因此延遲降幅較同機原生 Linux 溫和，但資料庫回源查詢數從 300 筆直接降至 0 筆，清楚展現卸載 DB 讀取負載的核心價值。
