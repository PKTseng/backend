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

## 學習順序與完整演進（階段 1–12）

本專案已完成第 1 至第 12 階段的實作、自動化測試、前後對照實驗與獨立 Git Tag（`stage-01` 至 `stage-12`），開發進度與個人學習檢核已完全解耦：

1. [統一學習入口（docs/learning-guide.md）](docs/learning-guide.md) · 逐階段說明學什麼、為何需要、必讀程式碼、執行指令、觀察指標與面試題。
2. [階段環境操作（docs/stage-operations.md）](docs/stage-operations.md) · 如何透過 Git Tag 切出各階段獨立實驗副本、啟停依賴與重置資料。
3. [跨階段架構與效能比較（docs/evolution.md）](docs/evolution.md) · 12 階段架構演進、`git diff` 指令與實測數據彙總。
4. [實作驗收與個人檢核表（docs/progress.md）](docs/progress.md) · 獨立記錄實作驗收證據與個人學習進度。

延伸閱讀涵蓋 [完整路線](docs/roadmap.md)、[詞彙表](docs/glossary.md)、[各階段講義（docs/lessons/）](docs/lessons/01-http-node-express.md) 及 [協作規範](AGENTS.md)。
