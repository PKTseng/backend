# 階段 1 · 從 localhost 追到 HTTP Response

## 本階段搭配檔案

完整閱讀順序見 [學習指南](../learning-guide.md)。

**搭配文件**
- 架構：[01-http-server.md](../architecture/01-http-server.md)
- 實驗：[01-http-and-event-loop.md](../experiments/01-http-and-event-loop.md)
- 面試題：[01-http-node.md](../interview/01-http-node.md)
- ADR：[0001-http-server-foundation.md](../adr/0001-http-server-foundation.md)

**對照程式碼**（建議於 `stage-01` 檢視）
- [`src/server.ts`](../../src/server.ts)：`server.listen`
- [`src/app.ts`](../../src/app.ts)：`createApp`、`GET /health`、`POST /echo`、`handleError`
- [`experiments/event-loop.mjs`](../../experiments/event-loop.mjs)：`runPair`、`measure`、`percentile`

## 前置知識

從前端熟悉的 URL、JSON、`fetch` 與 Promise 出發。先用 `curl.exe -v` 看出 client 發送了什麼，再對照 [Request Lifecycle](../architecture/01-http-server.md)。查詞可用 [詞彙表](../glossary.md)。

## localhost、IP、Port 與 Socket

`http://127.0.0.1:3000/health` 的 scheme 是 `http`，目標 IPv4 是 `127.0.0.1`，TCP port 是 `3000`，path 是 `/health`。`localhost` 是指向 loopback 的特殊主機名稱，常解析成 `127.0.0.1` 或 `::1`。本服務綁在 IPv4 loopback，使用數字地址能固定測試的地址家族。Loopback 封包由自己機器的網路堆疊處理。 [RFC 6761 §6.3](https://www.rfc-editor.org/rfc/rfc6761.html#section-6.3) · [Node.js Net](https://nodejs.org/api/net.html)

Port 讓 OS 在特定位址和傳輸協定上找到 listener。Server 的 listening socket 等候新連線。TCP 連線建立後，client 與 server 各自有 connected socket，可用來雙向收發 bytes。Client 通常使用 OS 分配的短暫 port。兩條連線即使共用 server 的 IP 和 port，也能由兩端的 IP/port 組合區分。HTTP/1.1 可以在同一條 TCP 連線先後交換多筆 HTTP 訊息。 [Node.js Net](https://nodejs.org/api/net.html) · [RFC 9112](https://www.rfc-editor.org/rfc/rfc9112.html)

## HTTP Request 與 Response

以 `POST /echo` 為例。HTTP/1.1 request 起始行含 method、request target 與 HTTP 版本，後面接 headers、空行與選擇性的 body。`Content-Type` 描述 body 格式，`Host` 指出目標主機。Response 的起始行含 HTTP 版本與 status code，之後是 headers 與可能存在的 body。實際 body 邊界須依 HTTP 訊息 framing 判斷。 [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html) · [RFC 9112](https://www.rfc-editor.org/rfc/rfc9112.html)

| 看到的結果 | 推論 |
| --- | --- |
| curl 無法建立連線 | 優先查地址、port、listener。尚未收到 HTTP 狀態碼。 |
| `200` 與 JSON | 請求到達 Node，Express 選到相符 handler，handler 產生回應。 |
| `400`、`413`、`415` | 本服務拒絕 JSON 格式、欄位、大小、媒體類型或編碼，可用 JSON 的 `error` 觀察差異。 |
| `404` 與 `not_found` | TCP 與 HTTP 已成功，Express 走到本專案的路由 fallback。 |

## 用原始碼追流程

1. [src/server.ts](../../src/server.ts) 把 `createApp()` 交給 Node 的 `createServer`，然後 `listen(port, host)`。Node 在大量網路細節之上提供 HTTP request 和 response 物件。
2. [src/app.ts](../../src/app.ts) 最前面的 `app.use` 是 Middleware。它先加 `X-Request-Id`，再呼叫 `next()` 交給下一層。Middleware 也可直接回應。
3. `app.get` 和 `app.post` 宣告 Routing。Express 以 method 與 path 匹配。`/health?check=1` 仍可匹配 `/health`。`POST /echo` 先檢查媒體類型，JSON parser 把 body stream 轉成 JS 值。
4. TypeScript 的型別在編譯時檢查，HTTP 收到的資料要在執行時驗證。可以把 `const message: unknown = req.body?.message` 理解為「值從網路來，先檢查 `typeof`」。通過後才回傳 `res.json({ message })`。
5. 找不到路由就落到 404 middleware。Parser 透過錯誤流程跳到最後的四參數 handler，由它回傳相應狀態碼及 JSON。已送出 headers 時用 `next(error)` 交回 Express 預設處理。 [Express Routing](https://expressjs.com/en/5x/guide/routing/) · [Express Middleware](https://expressjs.com/en/5x/guide/using-middleware/) · [Express Error Handling](https://expressjs.com/en/5x/guide/error-handling/)

## Process、Thread、Event Loop 與非同步 I/O

Process 是作業系統執行程式的單位，具有 PID、位址空間與資源。Thread 是 OS 的執行與排程單位，同一個 process 中的 threads 共享該 process 的位址空間。此服務用一個 Node process，平常的 JavaScript handler 在其中的主 JavaScript thread 上執行。Node runtime 還可以使用其他 threads。

Event Loop 協調 timer、I/O 事件與 callback 執行。網路 I/O 通常由 OS 和 libuv 協調完成通知。`node:fs/promises` 的多數檔案操作使用 Node 的底層 thread pool。等待未完成的 Promise 時，`await` 暫停當前 async function，當呼叫堆疊清空後，Event Loop 有機會處理其他請求，等 Promise settled 再恢復該函式。長時間同步迴圈會占住主 JavaScript thread，即使外層函式宣告成 `async`。 [Node.js Event Loop](https://nodejs.org/learn/asynchronous-work/event-loop-timers-and-nexttick) · [Node.js Worker Pool](https://nodejs.org/learn/asynchronous-work/dont-block-the-event-loop) · [Node.js File System](https://nodejs.org/api/fs.html)

先預測慢請求與 `/health` 的完成順序，再跑 [實驗](../experiments/01-http-and-event-loop.md)。用 [面試題](../interview/01-http-node.md) 練口頭解釋，最後做 [理解測驗](../progress.md)。
