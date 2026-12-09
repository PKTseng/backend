# ADR 0001 · 單一 Node.js 程序的本機 HTTP Server

狀態：採用（階段 1）

## 背景

先觀察一條 HTTP 請求如何通過 OS、Node 與 Express，並能用相同的 HTTP API 重跑測試與故障實驗。單體是程式的架構邊界，本階段執行時用單一 server process。

## 決策

- 用 Node 內建 `createServer` 明確展示 HTTP server，再把 Express app 傳入作為 request listener。入口只綁 `127.0.0.1:3000`，測試用 port `0` 讓 OS 分配。
- Express 5 提供 method/path routing、middleware 鏈和 JSON parser。只在 `POST /echo` 解析 JSON，限制 16 KiB 並拒絕壓縮 body，縮小初次實驗的輸入變因。
- 用 TypeScript 的 `strict` 與 `NodeNext` 編譯成 JS，再讓 Node 執行。`package-lock.json` 固定本次解析的版本。TypeScript 與 `@types/*` 是開發依賴，Express 是直接執行期依賴。
- 用 `node:test`、Node fetch 與真實 loopback socket 驗證 HTTP。故意阻塞的程式位於獨立實驗入口。

## 取捨

| 選項 | 收益與成本 |
| --- | --- |
| 原生 `node:http` | 可逐步看清 body stream 和 method/path 分派，需手動寫路由、body 讀取與錯誤處理。這些細節可在既有 Node HTTP API 觀察。 |
| Express 5 | 少寫 JSON、路由與 middleware 樣板，有更多篇幅追流程。多了框架行為與間接依賴，因此保留 lockfile，並從實際 HTTP 契約驗證。 |
| `tsc` 後執行 JS | 編譯階段就會依 TSConfig 檢查型別，建置與執行流程明確。需要顯式建置。 |
| 用 Node 直接跑可擦除的 TypeScript | 縮短啟動流程。仍須另做型別檢查，且 Node 的型別擦除有支援範圍。 |
| Mock Express request/response | 快速檢查純業務邏輯。真實 loopback 測試可涵蓋 socket、parser、middleware 順序與回應格式，代價是啟動一次本機 listener。 |

[Node HTTP API](https://nodejs.org/api/http.html) · [Express Middleware](https://expressjs.com/en/5x/guide/using-middleware/) · [TypeScript NodeNext](https://www.typescriptlang.org/tsconfig/module.html) · [Node TypeScript 支援](https://nodejs.org/api/typescript.html)
