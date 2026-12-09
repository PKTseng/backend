# System Design Lab

這是以電商訂單為主線的後端學習專案。從 [學習指南](docs/learning-guide.md) 選擇已驗收的階段，再依 [階段操作](docs/stage-operations.md) 切換版本、隔離資料及重置。實作驗收與個人學習進度分開記錄。

## 第一階段 HTTP 啟動與驗證

以下指令在 `stage-01` checkout 執行。需要 Node.js 24 以上、npm 與 Git。其他 shell 可用 `npm` 與 `curl` 取代 Windows PowerShell 指令中的 `npm.cmd` 與 `curl.exe`。

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd start
```

另開終端視窗，檢查 status、headers 與 body。

```powershell
curl.exe -i http://127.0.0.1:3000/health
'{"message":"hello"}' | curl.exe -i http://127.0.0.1:3000/echo -H 'Content-Type: application/json' --data-binary '@-'
```

| 請求 | 成功回應 |
| --- | --- |
| `GET /health` | `200` · `{"status":"ok"}` |
| `POST /echo` | `200` · `{"message":"hello"}` |

`Ctrl+C` 可停止服務。測試與實驗各自取得臨時 loopback port，可獨立執行。

```powershell
npm.cmd test
npm.cmd run experiment:event-loop
```

## 學習順序

1. [階段 1 教學](docs/lessons/01-http-node-express.md) · 從 URL、Socket 到 Middleware 和 Event Loop。
2. [階段 1 架構](docs/architecture/01-http-server.md) · 功能與非功能需求、架構圖及 Request Lifecycle。
3. [階段 1 實驗](docs/experiments/01-http-and-event-loop.md) · HTTP 診斷、port 衝突、非同步 I/O、實測與自動化驗證。
4. [學習進度與檢核](docs/progress.md) · 自我測驗與階段確認。

延伸閱讀涵蓋 [完整路線](docs/roadmap.md)、[架構與量測比較](docs/evolution.md)、[詞彙表](docs/glossary.md)、[技術決策](docs/adr/0001-http-server-foundation.md)、[面試題](docs/interview/01-http-node.md) 及 [協作規範](AGENTS.md)。
