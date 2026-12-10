# 階段 1 · 從 localhost 追到 HTTP Response

> 這份講義已併入本階段的架構、實驗、面試題與技術決策，從頭讀到尾即可。內文程式碼摘自 `stage-01`，「…」代表省略的部分。程式檔連結開啟的是 `main` 最終版，只在想看完整檔案時才需要點。

## 前置知識

從前端熟悉的 URL、JSON、`fetch` 與 Promise 出發。先用 `curl.exe -v` 看出 client 發送了什麼，再對照 [Request Lifecycle](#請求流程)。查詞可用 [詞彙表](../glossary.md)。

## 需求與架構

| 類別 | 可驗收行為 |
| --- | --- |
| 功能 | `GET /health` 回傳 `200` 與 `{"status":"ok"}`。 |
| 功能 | `POST /echo` 接受 `application/json`，讀取字串 `message`，原樣回傳該欄位。 |
| 功能 | 格式或欄位錯誤回 `400`、未匹配路由回 `404`、body 超過 16 KiB 回 `413`、不支援的 body 媒體類型或編碼回 `415`。 |
| 非功能 | 正常服務只在 `127.0.0.1:3000` 監聽。對進入 Express 的請求加上 `X-Request-Id` 以辨識個別請求。 |
| 非功能 | 可從 lockfile 重裝、以 Node 原生測試工具重跑。實驗使用獨立程序與本機臨時 port。 |

此階段的資料全在個別請求的記憶體中。`/health` 表示目前程序能回應 HTTP。需求範圍是本機、單程序、HTTP/1.1。

```mermaid
flowchart LR
    C["本機 client · curl 或 Node fetch"]
    K["作業系統 · loopback / TCP socket"]
    subgraph P["單一 Node.js server process"]
        H["Node HTTP server"]
        M["Express · Request ID middleware"]
        R["Routing 與 route-specific JSON parser"]
        S["Handler／404／Error middleware"]
        H --> M --> R --> S
        S -->|"status、headers、body"| H
    end
    C <-->|"HTTP/1.1 over TCP"| K
    K <--> H
```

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

### 1. 啟動 HTTP server

[src/server.ts](../../src/server.ts) 把 `createApp()` 交給 Node 的 `createServer`，然後 `listen(port, host)`。Node 在大量網路細節之上提供 HTTP request 和 response 物件。

**[`src/server.ts`](../../src/server.ts)**：把 Express app 交給 `createServer`，並綁定 `127.0.0.1:3000`。

```ts
import { createServer } from "node:http";
import { createApp } from "./app.js";

const host = "127.0.0.1";
const port = 3000;
const server = createServer(createApp());

server.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});

server.listen(port, host, () => {
  console.log(`HTTP server listening on http://${host}:${port} (PID ${process.pid})`);
});
```

### 2. Middleware

[src/app.ts](../../src/app.ts) 最前面的 `app.use` 是 Middleware。它先加 `X-Request-Id`，再呼叫 `next()` 交給下一層。Middleware 也可直接回應。

**[`src/app.ts`](../../src/app.ts)**：每個請求先經過這裡，加上 `X-Request-Id` 後用 `next()` 往下傳。

```ts
export function createApp() {
  const app = express();

  app.use((_req, res, next) => {
    res.setHeader("X-Request-Id", randomUUID());
    next();
  });
```

### 3. Routing 與 JSON parser

`app.get` 和 `app.post` 宣告 Routing。Express 以 method 與 path 匹配。`/health?check=1` 仍可匹配 `/health`。`POST /echo` 先檢查媒體類型，JSON parser 把 body stream 轉成 JS 值。

**[`src/app.ts`](../../src/app.ts)**：`GET /health`，以及 `POST /echo` 的媒體類型檢查與 JSON parser。

```ts
app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.post(
  "/echo",
  (req, res, next) => {
    // A request with no body reaches the required-message check below.
    if (req.is("application/json") === false) {
      res.status(415).json({ error: "unsupported_media_type" });
      return;
    }

    next();
  },
  express.json({ limit: "16kb", inflate: false }),
```

### 4. 執行時驗證

TypeScript 的型別在編譯時檢查，HTTP 收到的資料要在執行時驗證。可以把 `const message: unknown = req.body?.message` 理解為「值從網路來，先檢查 `typeof`」。通過後才回傳 `res.json({ message })`。

**[`src/app.ts`](../../src/app.ts)**：接續上一段，`POST /echo` 的最後一個 handler。

```ts
  (req, res) => {
    const message: unknown = req.body?.message;
    if (typeof message !== "string") {
      res.status(400).json({ error: "invalid_message" });
      return;
    }

    res.json({ message });
  },
);
```

### 5. 404 與錯誤處理

找不到路由就落到 404 middleware。Parser 透過錯誤流程跳到最後的四參數 handler，由它回傳相應狀態碼及 JSON。已送出 headers 時用 `next(error)` 交回 Express 預設處理。 [Express Routing](https://expressjs.com/en/5x/guide/routing/) · [Express Middleware](https://expressjs.com/en/5x/guide/using-middleware/) · [Express Error Handling](https://expressjs.com/en/5x/guide/error-handling/)

**[`src/app.ts`](../../src/app.ts)**：先是 `createApp` 結尾的 404 fallback 與錯誤 middleware 掛載，再來是四參數的 `handleError`。

```ts
  app.use((_req, res) => {
    res.status(404).json({ error: "not_found" });
  });

  app.use(handleError);

  return app;
}

// …

const handleError: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  const status = error instanceof Error && "status" in error ? error.status : 500;

  switch (status) {
    case 400:
      res.status(400).json({ error: "invalid_request" });
      break;
    case 413:
      res.status(413).json({ error: "payload_too_large" });
      break;
    case 415:
      res.status(415).json({ error: "unsupported_media_type" });
      break;
    default:
      res.status(500).json({ error: "internal_error" });
  }
};
```

## 請求流程

```mermaid
sequenceDiagram
    participant C as curl
    participant OS as OS TCP
    participant N as Node HTTP
    participant E as Express
    C->>OS: 連線至 127.0.0.1:3000 或重用 socket
    C->>OS: 送出 POST /echo 的 HTTP bytes
    OS->>N: 上交可讀的資料
    N->>E: 建立 request 與 response 物件
    E->>E: 產生 X-Request-Id，呼叫 next()
    E->>E: 匹配 method / path，解析 JSON 並驗證 message
    E-->>N: res.json() 提交狀態碼、headers、body
    N-->>OS: 將 HTTP response 寫入 socket
    OS-->>C: 傳回 HTTP bytes
```

遇到 JSON 解析錯誤時，Express 跳至 error middleware。未匹配的請求走一般 404 middleware。連線建立失敗、或 Node 在解析 HTTP 時直接拒絕的請求，都可能在 Express 接手前結束。 [Node.js HTTP API](https://nodejs.org/api/http.html) · [Express Routing](https://expressjs.com/en/5x/guide/routing/)

## Process、Thread、Event Loop 與非同步 I/O

Process 是作業系統執行程式的單位，具有 PID、位址空間與資源。Thread 是 OS 的執行與排程單位，同一個 process 中的 threads 共享該 process 的位址空間。此服務用一個 Node process，平常的 JavaScript handler 在其中的主 JavaScript thread 上執行。Node runtime 還可以使用其他 threads。

Event Loop 協調 timer、I/O 事件與 callback 執行。網路 I/O 通常由 OS 和 libuv 協調完成通知。`node:fs/promises` 的多數檔案操作使用 Node 的底層 thread pool。等待未完成的 Promise 時，`await` 暫停當前 async function，當呼叫堆疊清空後，Event Loop 有機會處理其他請求，等 Promise settled 再恢復該函式。長時間同步迴圈會占住主 JavaScript thread，即使外層函式宣告成 `async`。 [Node.js Event Loop](https://nodejs.org/learn/asynchronous-work/event-loop-timers-and-nexttick) · [Node.js Worker Pool](https://nodejs.org/learn/asynchronous-work/dont-block-the-event-loop) · [Node.js File System](https://nodejs.org/api/fs.html)

## 動手做實驗

### 環境與操作範圍

2026-12-09 實測。Windows x64（10.0.26300，12 個邏輯 CPU）、Node.js 26.13.0、npm 11.20.0、Git 2.44.0.windows.1、curl 8.23.0。`npm ci` 已重裝成功，lockfile 解析為 Express 5.3.0、TypeScript 5.9.3、`@types/express` 5.0.6 與 `@types/node` 24.19.4。`psql`、`docker`、`k6` 未出現在此次 shell 的 PATH 中。Node 24 是本專案的版本下限，本次實測使用已安裝的 Node 26。

只對自己電腦的 loopback 位址操作。實驗 C 會短時間占用一個 CPU core 的執行時間，由獨立程序提供暫時路由，結束後關閉該程序。

### A · 分辨 TCP、HTTP 與 Express 錯誤

先在 `stage-01` 的資料夾啟動服務。

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd start
```

另開 PowerShell 執行。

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

### B · 觀察一次真實的非同步檔案 I/O

預測哪一行會先顯示。在專案根目錄執行。

```powershell
node --input-type=module -e "import { readFile } from 'node:fs/promises'; const pending = readFile('README.md', 'utf8'); console.log('read scheduled'); console.log((await pending).split('\n')[0]);"
```

實測先輸出 `read scheduled`，再輸出 `# System Design Lab`。呼叫 `readFile()` 後，JavaScript 繼續執行第一個 `console.log`，使用讀取結果的那一行則要等 Promise 完成。小檔案可能命中 OS cache，這個實驗只觀察執行順序。 [Node.js File System](https://nodejs.org/api/fs.html)

### C · 改善前後量測

先預測慢請求與 `/health` 的完成順序，再執行。

```powershell
npm.cmd run experiment:event-loop
```

[實驗入口](../../experiments/event-loop.mjs) 啟動一個綁到 `127.0.0.1` 臨時 port 的 [實驗 server](../../experiments/event-loop-server.mjs)。同一個 server 先後執行兩種變體。慢請求的 handler 開始後經 IPC 通知 driver，driver 立即送出 `GET /health`，用 `performance.now()` 計算各自從 client 發出到讀完 body 的時間。

**[`experiments/event-loop-server.mjs`](../../experiments/event-loop-server.mjs)**：實驗用的慢請求。`blocking` 用迴圈占住主 thread，`non-blocking` 用 timer 等待。

```js
app.get("/lab/slow/:mode", async (req, res) => {
  const durationMs = 150;
  const { mode } = req.params;

  if (mode !== "blocking" && mode !== "non-blocking") {
    res.sendStatus(404);
    return;
  }

  // Let the client send its health probe while this handler is active.
  process.send({ mode });

  if (mode === "blocking") {
    const until = performance.now() + durationMs;
    while (performance.now() < until) {
      // Busy-wait deliberately occupies the main JavaScript thread.
    }
  } else {
    await delay(durationMs);
  }

  res.json({ mode });
});
```

**[`experiments/event-loop.mjs`](../../experiments/event-loop.mjs)**：並發送出慢請求與 `/health`，並計算 p50 與 p95。

```js
async function measure(url) {
  const start = performance.now();
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
  await response.arrayBuffer();
  assert.equal(response.status, 200, url);
  return performance.now() - start;
}

async function runPair(baseUrl, mode) {
  const probe = nextMessage().then((message) => {
    assert.equal(message.mode, mode);
    return measure(`${baseUrl}/health`);
  });
  const slowRequest = measure(`${baseUrl}/lab/slow/${mode}`);
  const [healthMs, slowMs] = await Promise.all([probe, slowRequest]);
  return { healthMs, slowMs };
}

function percentile(values, fraction) {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.ceil(fraction * sorted.length) - 1].toFixed(2);
}
```

每個變體固定等待 150 ms，先暖身各 3 次，再各量 15 次，交替變體順序。p50 與 p95 用 nearest-rank，對 15 筆樣本分別取排序後第 8 與第 15 筆。

| 變體 | `/health` p50 | `/health` p95 | 慢請求 p50 | 慢請求 p95 |
| --- | ---: | ---: | ---: | ---: |
| 改善前 · 同步 busy-wait | 150.81 ms | 151.60 ms | 151.08 ms | 151.78 ms |
| 改善後 · `await` 非阻塞 timer | 0.72 ms | 1.40 ms | 155.24 ms | 162.36 ms |

重裝依賴後重跑，兩組 `/health` p95 分別為 151.51 ms 與 2.83 ms。

慢請求仍需約 150 ms。非阻塞等待讓主 JavaScript thread 在這段時間處理 `/health`。Timer 模擬等待，可把現象類比為等待外部 I/O。若是必要的 CPU 計算，例如影像轉碼，需考慮分段、Worker Threads 或外部程序，並把排隊與通訊成本算進去。少量 loopback 樣本受 IPC、OS 排程、timer 和本機負載影響，適合判斷阻塞現象，無法推估正式環境容量。 [Node.js Timers](https://nodejs.org/api/timers.html) · [Don't Block the Event Loop](https://nodejs.org/learn/asynchronous-work/dont-block-the-event-loop)

### 自動化驗證

```powershell
npm.cmd test
```

[整合測試](../../test/http.test.mjs) 在真實 TCP listener 上驗證 HTTP 狀態與 JSON，涵蓋正常回應、個別 Request ID、echo、破損 JSON、欄位型別、空 body、錯誤媒體類型、錯誤字元集、body 大小及 404。空 Express app 的基準實測為 9 失敗。空 body 的回歸測試先重現 `415`，修正後回 `400`，全套 10 通過、0 失敗。延遲單獨量測，避免以固定毫秒門檻讓功能測試受機器負載影響。 [Node.js Test Runner](https://nodejs.org/api/test.html)

## 替代方案與取捨

| 選項 | 收益與成本 |
| --- | --- |
| 原生 `node:http` | 可逐步看清 body stream 和 method/path 分派，需手動寫路由、body 讀取與錯誤處理。這些細節可在既有 Node HTTP API 觀察。 |
| Express 5 | 少寫 JSON、路由與 middleware 樣板，有更多篇幅追流程。多了框架行為與間接依賴，因此保留 lockfile，並從實際 HTTP 契約驗證。 |
| `tsc` 後執行 JS | 編譯階段就會依 TSConfig 檢查型別，建置與執行流程明確。需要顯式建置。 |
| 用 Node 直接跑可擦除的 TypeScript | 縮短啟動流程。仍須另做型別檢查，且 Node 的型別擦除有支援範圍。 |
| Mock Express request/response | 快速檢查純業務邏輯。真實 loopback 測試可涵蓋 socket、parser、middleware 順序與回應格式，代價是啟動一次本機 listener。 |

[Node HTTP API](https://nodejs.org/api/http.html) · [Express Middleware](https://expressjs.com/en/5x/guide/using-middleware/) · [TypeScript NodeNext](https://www.typescriptlang.org/tsconfig/module.html) · [Node TypeScript 支援](https://nodejs.org/api/typescript.html)

### 技術決策紀錄（ADR 0001）

狀態：採用（階段 1）

**背景**：單一 Node.js 程序的本機 HTTP Server。

先觀察一條 HTTP 請求如何通過 OS、Node 與 Express，並能用相同的 HTTP API 重跑測試與故障實驗。單體是程式的架構邊界，本階段執行時用單一 server process。

**決策**

- 用 Node 內建 `createServer` 明確展示 HTTP server，再把 Express app 傳入作為 request listener。入口只綁 `127.0.0.1:3000`，測試用 port `0` 讓 OS 分配。
- Express 5 提供 method/path routing、middleware 鏈和 JSON parser。只在 `POST /echo` 解析 JSON，限制 16 KiB 並拒絕壓縮 body，縮小初次實驗的輸入變因。
- 用 TypeScript 的 `strict` 與 `NodeNext` 編譯成 JS，再讓 Node 執行。`package-lock.json` 固定本次解析的版本。TypeScript 與 `@types/*` 是開發依賴，Express 是直接執行期依賴。
- 用 `node:test`、Node fetch 與真實 loopback socket 驗證 HTTP。故意阻塞的程式位於獨立實驗入口。

**實作順序**

1. 固定路由行為與本機監聽方式，先寫透過 TCP 驗證的 HTTP 整合測試。
2. 實作 `src/app.ts` 與 `src/server.ts`，以 `npm test` 驗證。
3. 重現 HTTP 錯誤與本機 port 衝突，執行隔離的 Event Loop 實驗，將命令與量測記入實驗文件。
4. 驗證 README 命令與文件導覽，保存 Git 紀錄並等待學習檢核回覆。

## 面試題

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

## 學習檢核

讀完並跑過實驗後，到 [進度表](../progress.md#階段-1-操作檢核) 勾選階段 1 的操作檢核。

## 原始檔案

想自己改程式或看完整內容時再開，建議在 `stage-01` 的 worktree 檢視。

- [`src/server.ts`](../../src/server.ts)：`server.listen`
- [`src/app.ts`](../../src/app.ts)：`createApp`、`GET /health`、`POST /echo`、`handleError`
- [`experiments/event-loop.mjs`](../../experiments/event-loop.mjs)：`runPair`、`measure`、`percentile`
