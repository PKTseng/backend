# 階段 1 · HTTP Server 架構

## 需求

| 類別 | 可驗收行為 |
| --- | --- |
| 功能 | `GET /health` 回傳 `200` 與 `{"status":"ok"}`。 |
| 功能 | `POST /echo` 接受 `application/json`，讀取字串 `message`，原樣回傳該欄位。 |
| 功能 | 格式或欄位錯誤回 `400`、未匹配路由回 `404`、body 超過 16 KiB 回 `413`、不支援的 body 媒體類型或編碼回 `415`。 |
| 非功能 | 正常服務只在 `127.0.0.1:3000` 監聽。對進入 Express 的請求加上 `X-Request-Id` 以辨識個別請求。 |
| 非功能 | 可從 lockfile 重裝、以 Node 原生測試工具重跑。實驗使用獨立程序與本機臨時 port。 |

此階段的資料全在個別請求的記憶體中。`/health` 表示目前程序能回應 HTTP。需求範圍是本機、單程序、HTTP/1.1。

## 架構圖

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

## Request Lifecycle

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

## 實作順序

1. 固定路由行為與本機監聽方式，先寫透過 TCP 驗證的 HTTP 整合測試。
2. 實作 `src/app.ts` 與 `src/server.ts`，以 `npm test` 驗證。
3. 重現 HTTP 錯誤與本機 port 衝突，執行隔離的 Event Loop 實驗，將命令與量測記入實驗文件。
4. 驗證 README 命令與文件導覽，保存 Git 紀錄並等待學習檢核回覆。

技術取捨見 [ADR 0001](../adr/0001-http-server-foundation.md)。
