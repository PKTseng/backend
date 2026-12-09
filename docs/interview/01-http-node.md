# 階段 1 · System Design 面試題

先用自己的話回答，再展開對照。每題至少引用一個本機實驗現象。

1. **用 URL `http://127.0.0.1:3000/health` 推演一次請求。** 從 client、TCP、Node HTTP、Express 到回應，說明 port、socket 與 route 各自在何處使用。
2. **同事看到 API 無法存取，你如何區分連線失敗、HTTP 404 和 HTTP 400？** 指出第一個診斷命令與各結果可排查的範圍。
3. **一個 handler 等待 150 ms 時，同程序能否回答既有的 health request？** 說明等待外部 I/O 與執行 CPU-heavy JavaScript 的差異。
4. **若 CPU-heavy 工作必須完成，你會如何隔離？** 考慮 Worker Threads、另一個程序與分段執行。比較失敗隔離、資料傳輸與排程成本。
5. **Request ID middleware 應放在 router 前還是後？** 推演正常回應、404 與 JSON parser 拋錯三種路徑。
6. **目前的 `/health` 能證明哪些條件？** 當未來增加 PostgreSQL，應如何區分程序仍可回應與服務可接收訂單？

<details>
<summary>回答要點</summary>

1. TCP 連到綁定的 IP/port，Node 解析 bytes，Express 依 method/path 與 middleware 鏈決定 HTTP 回應。
2. 用 `curl.exe -v`。連線失敗先看 listener，404 檢查 method/path 與 fallback，400 檢查 body 內容、格式與欄位。
3. I/O 等待期間 Event Loop 可處理其他請求，busy-wait 會占住主 JavaScript thread。用實驗的兩組 `/health` p95 支持解釋。
4. Worker Threads 有各自的 JavaScript 執行緒，需要處理訊息或共享資料。獨立程序提供位址空間與故障隔離，會增加記憶體和 IPC 成本。分段可改善公平性，總計算量仍在原 thread 上。
5. 放前面可涵蓋到達 Express 的這三類回應。放在會結束回應的 handler 後面，請求可能永遠走不到它。
6. 目前只驗證 HTTP 程序能回應。將來可用分開的檢查反映 liveness 與 readiness，並定義 DB 不可用時的接流行為。

</details>
