# 中英文技術詞彙

| English | 中文 | 這個專案中的意思 |
| --- | --- | --- |
| localhost / loopback | 本機名稱／迴路 | `localhost` 可指向 IPv4 `127.0.0.1` 或 IPv6 `::1`。資料回到自己的網路堆疊。 |
| IP address | IP 位址 | `127.0.0.1` 是本機 IPv4 loopback 位址。 |
| TCP | 傳輸控制協定 | 提供連線和有序的 byte stream，承載本實驗的 HTTP/1.1。 |
| Port | 通訊埠 | OS 用它在指定 IP 和傳輸協定上分派流量。 |
| Socket | 通訊端點 | OS 提供給程式使用的網路端點，可用於監聽或收發。 |
| Bind / Listen | 綁定／監聽 | Server 請 OS 保留位址和 port，然後等候連線。 |
| HTTP Request / Response | HTTP 請求／回應 | Client 送出 method、target、headers 與可能的 body，server 傳回 status、headers 與可能的 body。 |
| Header / Body | 標頭／訊息主體 | `Content-Type` 是格式描述，`{"message":"hello"}` 是 body。 |
| Routing / Handler | 路由匹配／處理函式 | Express 根據 method 和 path 選出一組處理函式。 |
| Middleware | 中介軟體 | 在流程中檢查、補充資訊、回應或呼叫 `next()`。 |
| Request Lifecycle | 請求生命週期 | 一筆請求自 client 送出，到完成回應的路徑。 |
| Process / PID | 程序／程序識別碼 | 執行中的 Node 程序及 OS 分配的識別碼。 |
| Thread | 執行緒 | OS 排程的執行單位。一般 Express handler 跑在主 JavaScript thread。 |
| Event Loop | 事件迴圈 | 協調 I/O、timer、callback 等工作與 JS 執行時機。 |
| Asynchronous I/O | 非同步輸入／輸出 | 發出 I/O 後可處理其他工作，等待完成通知後再接續。 |
| Blocking / Non-blocking | 阻塞／非阻塞 | 觀察等待期間主 JavaScript thread 是否能服務其他請求。 |
| p50 / p95 | 第 50／95 百分位數 | 將延遲樣本排序後的兩個位置。本實驗用 nearest-rank。 |

[HTTP 語義](https://www.rfc-editor.org/rfc/rfc9110.html) · [HTTP/1.1 訊息](https://www.rfc-editor.org/rfc/rfc9112.html) · [Node.js Net](https://nodejs.org/api/net.html) · [Node.js Event Loop](https://nodejs.org/learn/asynchronous-work/event-loop-timers-and-nexttick)
