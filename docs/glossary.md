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
| Keyset Pagination | 游標分頁 | 以索引排序鍵（如 `id > afterId`）取得下一頁，避免 `OFFSET` 跳行與深頁掃描。 |
| Authentication / Authorization | 身分驗證／權限控管 | AuthN 確認請求者身分，AuthZ 檢查其對特定資源（如訂單）的讀寫權限。 |
| IDOR / BOLA | 不安全直接物件參考 | 未檢查資源所有權，導致透過猜測 ID 讀寫他人資料。 |
| Opaque Session Token | 不透明工作階段權杖 | 伺服器端核發的高熵隨機 token，資料庫僅存其 SHA-256 雜湊，登出即刻失效。 |
| Lost Update | 遺失更新 | 兩併發交易讀到同一舊值後各自覆寫，造成後寫覆蓋前寫與超賣。 |
| Conditional Atomic `UPDATE` | 條件式原子更新 | 將庫存檢查寫進 `WHERE available >= $2`，靠資料庫列鎖與重估防止超賣。 |
| `SELECT ... FOR UPDATE` | 悲觀列鎖 | 讀取並鎖定目標列至交易結束，阻擋其他交易併發修改或重複取消。 |
| Isolation Level | 交易隔離層級 | 控制併發交易彼此可見的資料狀態（`READ COMMITTED`、`REPEATABLE READ`、`SERIALIZABLE`）。 |
| Composite B-Tree Index | 複合 B-Tree 索引 | 依 `(user_id, status, id)` 等值在前、範圍在後排列，同時滿足過濾與免排序分頁。 |
| Cache-Aside / TTL | 旁路快取／存活時間 | 讀時先查 Redis，miss 回源 DB 並設 TTL 回填；寫時先改 DB 再 `DEL` 失效。 |
| Reverse Proxy / Load Balancer | 反向代理／負載平衡器 | 如 Nginx，將外部流量分發至多台無狀態應用實例並在故障時轉移。 |
| Durable Queue / Manual ACK | 持久化佇列／手動確認 | RabbitMQ 將訊息落盤並等待 worker 完成處理後回傳 `ack`，未確認則自動重送。 |
| Transactional Outbox | 交易性發件箱 | 將業務資料與事件寫在同一 DB ACID 交易，由背景 Relay 非同步發布，消滅 Dual Write。 |
| Saga Compensation | 補償交易 | 跨元件流程下游失敗時，以反向業務交易（取消訂單＋補回庫存）恢復最終一致。 |
| Circuit Breaker / Retry Budget | 斷路器／重試預算 | 連續故障時快速失敗並限制重試比例，避免重試風暴壓垮故障依賴。 |
| RED Method / W3C Trace Context | RED 指標／分散式追蹤標準 | Rate/Errors/Duration 指標搭配 `traceparent` 標頭串聯跨元件 Trace 與結構化日誌。 |

[HTTP 語義](https://www.rfc-editor.org/rfc/rfc9110.html) · [HTTP/1.1 訊息](https://www.rfc-editor.org/rfc/rfc9112.html) · [Node.js Net](https://nodejs.org/api/net.html) · [Node.js Event Loop](https://nodejs.org/learn/asynchronous-work/event-loop-timers-and-nexttick)
