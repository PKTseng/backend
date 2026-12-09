# 階段 1 · 本機 HTTP 與 Event Loop 實驗

## 環境與操作範圍

2026-12-09 實測。Windows x64（10.0.26300，12 個邏輯 CPU）、Node.js 26.13.0、npm 11.20.0、Git 2.44.0.windows.1、curl 8.23.0。`npm ci` 已重裝成功，lockfile 解析為 Express 5.3.0、TypeScript 5.9.3、`@types/express` 5.0.6 與 `@types/node` 24.19.4。`psql`、`docker`、`k6` 未出現在此次 shell 的 PATH 中。Node 24 是本專案的版本下限，本次實測使用已安裝的 Node 26。

只對自己電腦的 loopback 位址操作。實驗 C 會短時間占用一個 CPU core 的執行時間，由獨立程序提供暫時路由，結束後關閉該程序。

## A · 分辨 TCP、HTTP 與 Express 錯誤

先依 [README](../../README.md) 啟動服務。另開 PowerShell 執行。

```powershell
[System.Net.Dns]::GetHostAddresses('localhost') | Select-Object IPAddressToString
curl.exe -4 -v http://localhost:3000/health
curl.exe -6 -v http://localhost:3000/health
curl.exe -i http://127.0.0.1:3000/missing
'{"message":"hello"}' | curl.exe -i http://127.0.0.1:3000/echo -H 'Content-Type: application/json' --data-binary '@-'
'{"message":' | curl.exe -i http://127.0.0.1:3000/echo -H 'Content-Type: application/json' --data-binary '@-'
```

在 curl `-v` 輸出找連線完成訊息、標為 `>` 的 request 與標為 `<` 的 response。比較不同回應的 `X-Request-Id`。啟動視窗列出 server PID。保持第一份 server 執行，在另一個終端執行 `node dist/server.js`，觀察兩個程序競爭同一地址和 port 的結果。最後在啟動視窗按 `Ctrl+C`，再呼叫 `curl.exe -i http://127.0.0.1:3000/health`。

| 本機場景 | 觀察值 |
| --- | --- |
| `localhost` 解析 | `::1` 與 `127.0.0.1` |
| IPv4 `GET /health` | HTTP/1.1 `200`，`{"status":"ok"}` |
| 強制 IPv6 | curl exit `7`，未收到 HTTP response |
| `GET /missing` | HTTP `404`，`{"error":"not_found"}` |
| 正常 JSON / 破損 JSON | HTTP `200` 與 echo／HTTP `400` 與 `invalid_request` |
| 另一個程序監聽相同位址與 port | `EADDRINUSE`，第二個程序 exit `1` |
| 服務停止後呼叫 IPv4 | curl exit `7`，未收到 HTTP response |

## B · 觀察一次真實的非同步檔案 I/O

預測哪一行會先顯示。在專案根目錄執行。

```powershell
node --input-type=module -e "import { readFile } from 'node:fs/promises'; const pending = readFile('README.md', 'utf8'); console.log('read scheduled'); console.log((await pending).split('
')[0]);"
```

實測先輸出 `read scheduled`，再輸出 `# System Design Lab`。呼叫 `readFile()` 後，JavaScript 繼續執行第一個 `console.log`，使用讀取結果的那一行則要等 Promise 完成。小檔案可能命中 OS cache，這個實驗只觀察執行順序。 [Node.js File System](https://nodejs.org/api/fs.html)

## C · 改善前後量測

```powershell
npm.cmd run experiment:event-loop
```

[實驗入口](../../experiments/event-loop.mjs) 啟動一個綁到 `127.0.0.1` 臨時 port 的 [實驗 server](../../experiments/event-loop-server.mjs)。同一個 server 先後執行兩種變體。慢請求的 handler 開始後經 IPC 通知 driver，driver 立即送出 `GET /health`，用 `performance.now()` 計算各自從 client 發出到讀完 body 的時間。

每個變體固定等待 150 ms，先暖身各 3 次，再各量 15 次，交替變體順序。p50 與 p95 用 nearest-rank，對 15 筆樣本分別取排序後第 8 與第 15 筆。

| 變體 | `/health` p50 | `/health` p95 | 慢請求 p50 | 慢請求 p95 |
| --- | ---: | ---: | ---: | ---: |
| 改善前 · 同步 busy-wait | 150.81 ms | 151.60 ms | 151.08 ms | 151.78 ms |
| 改善後 · `await` 非阻塞 timer | 0.72 ms | 1.40 ms | 155.24 ms | 162.36 ms |

重裝依賴後重跑，兩組 `/health` p95 分別為 151.51 ms 與 2.83 ms。

慢請求仍需約 150 ms。非阻塞等待讓主 JavaScript thread 在這段時間處理 `/health`。Timer 模擬等待，可把現象類比為等待外部 I/O。若是必要的 CPU 計算，例如影像轉碼，需考慮分段、Worker Threads 或外部程序，並把排隊與通訊成本算進去。少量 loopback 樣本受 IPC、OS 排程、timer 和本機負載影響，適合判斷阻塞現象，無法推估正式環境容量。 [Node.js Timers](https://nodejs.org/api/timers.html) · [Don't Block the Event Loop](https://nodejs.org/learn/asynchronous-work/dont-block-the-event-loop)

## 自動化驗證

```powershell
npm.cmd test
```

[整合測試](../../test/http.test.mjs) 在真實 TCP listener 上驗證 HTTP 狀態與 JSON，涵蓋正常回應、個別 Request ID、echo、破損 JSON、欄位型別、空 body、錯誤媒體類型、錯誤字元集、body 大小及 404。空 Express app 的基準實測為 9 失敗。空 body 的回歸測試先重現 `415`，修正後回 `400`，全套 10 通過、0 失敗。延遲單獨量測，避免以固定毫秒門檻讓功能測試受機器負載影響。 [Node.js Test Runner](https://nodejs.org/api/test.html)
