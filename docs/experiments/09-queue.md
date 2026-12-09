# 階段 9 · 佇列與非同步通知實驗

使用 [階段 checkout](../stage-operations.md) 選擇 `stage-09`。本階段於 WSL2 Alpine 啟動隔離的 RabbitMQ 4.4.1（`127.0.0.1:5679`，資料位於 `/tmp/stage-09-rmq`），HTTP 入口隔離於 `127.0.0.1:3009`，背景 worker 由 `npm.cmd run worker:stage-09` 獨立啟動。

## 啟動、驗證、停止與重置

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-db.ps1 start
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-09-rabbit.ps1 start
npm.cmd run db:migrate
npm.cmd run test:stage-09
npm.cmd run experiment:stage-09
```

先預測：
1. 模擬寄信延遲為 120 ms，連續下單 12 筆時，同步通知與 RabbitMQ 非同步排隊的 `POST /api/orders` p95 延遲各約多少？
2. Worker 在寫入 `notifications` 表後、呼叫 `channel.ack(msg)` 前強制中斷，重啟第二個 worker 後會看到幾次 delivery、幾次實際通知副作用與幾筆資料表紀錄？

停止與重置：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-09-rabbit.ps1 stop
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-09-rabbit.ps1 reset
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-db.ps1 stop
```

## 實測結果

2026-12-09，Windows x64、Node.js `v26.13.0`、PostgreSQL `17.12`、RabbitMQ `4.4.1`（WSL2 Alpine `127.0.0.1:5679`）。每組連續建立 12 筆訂單，模擬通知耗時 120 ms。

| 比較項目 | 基準（同步通知） | 階段 9（RabbitMQ Confirm + 背景 Worker） | 變化 |
| --- | ---: | ---: | --- |
| 下單 API `p50` 延遲 | 137.89 ms | **5.55 ms** | **24.8× 更快** |
| 下單 API `p95` 延遲 | 141.74 ms | **9.97 ms** | **14.2× 更低** |
| 12 筆背景消化總耗時 | 全部阻塞於 HTTP | 1,404 ms（非同步完成，12 筆全數送達） | 延遲自關鍵路徑移除 |

**Worker 於 ACK 前崩潰 → 重送與去重實測**：

| 觀察指標 | 實測值 |
| --- | --- |
| 跨兩代 Worker 總投遞次數 (`deliveries`) | **2** |
| 第二代 Worker 收到 `msg.fields.redelivered` | **true** |
| 第二代 Worker 觸發去重 (`ON CONFLICT DO NOTHING`) | **true** |
| 實際通知供應商呼叫次數 (`providerCalls`) | **1** |
| `notifications` 資料表最終筆數 | **1** |

自動化測試：`test:stage-09`（2/2）全數通過。限制：本階段下單仍採「DB commit 後直接呼叫 RabbitMQ publish」的 Dual Write 模式；若進程在 commit 後、publish 前崩潰，事件將遺失（階段 10 專題解決）。
