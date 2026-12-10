# 階段 8 · 容器與水平擴展（Docker Compose + Nginx）

> 這份講義已併入本階段的架構、實驗、面試題與技術決策，從頭讀到尾即可。內文程式碼摘自 `stage-08`，「…」代表省略的部分。程式檔連結開啟的是 `main` 最終版，只在想看完整檔案時才需要點。

讀完 [階段 7](07-caching.md) 後，單一 Node.js 實例已能透過 PostgreSQL 索引與 Redis 快取扛住更高讀取量，但仍存在兩大結構瓶頸：**單點故障（Single Point of Failure, SPOF）** 與 **單機環境漂移**——只要單一應用程序掛掉或重啟，整個 API 立刻 100% 不可用。本階段以 **Multi-stage `Dockerfile`**、**Docker Compose** 與 **Nginx Reverse Proxy / Load Balancer** 封裝並水平擴展為兩個無狀態應用實例（`app-1`、`app-2`），驗證跨實例共享狀態與實例故障自動轉移。

| 術語 | 在此階段的用途 |
| --- | --- |
| Container / Multi-stage Build | 在 `builder` 階段編譯 TypeScript，在精簡 `runtime` 映像僅複製 `dist/` 與 production 依賴，確保跨機器一致。 |
| Reverse Proxy / Load Balancer | Nginx 監聽 `127.0.0.1:8088`，透過 `upstream` 將請求以 Round-Robin 分流至 `app-1` 與 `app-2`。 |
| Stateless Application | 應用程序不把 session 或商品快取存於本機記憶體，改放共享 PostgreSQL 與 Redis，任意實例皆可服務任意請求。 |
| Readiness Probe (`/ready`) | 檢查應用與 PostgreSQL 連線是否就緒（回 `200` 或 `503`），區分「程序活著（`/health`）」與「能接流量（`/ready`）」。 |
| Passive Health Check & Failover | Nginx `max_fails=1 fail_timeout=3s` 與 `proxy_next_upstream` 偵測後端失效並自動重試健康實例。 |
| Graceful Shutdown (`SIGTERM`) | 收到停止訊號後停止接收新連線、排空進行中請求，再關閉 DB Pool 與 Redis 連線。 |

## 需求與架構

- **功能需求**：維持所有既有 API，新增 `X-Instance-Id` 識別標頭、`GET /ready`（檢查資料庫連線）與 `SIGTERM`/`SIGINT` 優雅關機；以 Docker Compose 封裝 `postgres`、`redis`、`migrate`、`app-1`、`app-2` 與 `nginx`。
- **非功能需求**：對外僅暴露 `127.0.0.1:8088`；Round-Robin 均勻分派流量至兩個無狀態實例；單一應用實例停止時流量自動轉移至存活實例並維持低／零錯誤率；獨立 Compose project name（`system-design-lab-stage-08`）與具名 volume 隔離持久資料。

```mermaid
flowchart LR
    Client["HTTP Client (127.0.0.1:8088)"] --> Nginx["Nginx 1.27 Reverse Proxy\n(Round-Robin + Passive Failover)"]
    Nginx --> App1["app-1 (Node 24, :3008)"]
    Nginx --> App2["app-2 (Node 24, :3008)"]
    App1 --> Redis[(Redis 8 Shared Cache)]
    App2 --> Redis
    App1 --> PG[(PostgreSQL 17 Shared DB\nvolume: stage08_pgdata)]
    App2 --> PG
```

## 技術原理與程式碼

### 1. 為何無狀態應用才能水平擴展？

- 階段 4 我們刻意把 session 存於 PostgreSQL 而非 Node.js 記憶體 `Map`，階段 7 把快取放進 Redis 而非程序內 LRU。到了階段 8 啟動兩個容器（`app-1`、`app-2`），完全不需 sticky session，任何請求落在哪個實例都能正確驗身、讀寫同一筆訂單與命中同一份 Redis 快取。

**[`src/app.ts`](../../src/app.ts)**：`X-Instance-Id` 識別標頭與檢查資料庫連線的 readiness 端點。

```ts
export function createApp(database?: CatalogDatabase, options?: ApiOptions) {
  const app = express();
  const instanceId = process.env.INSTANCE_ID ?? "local";

  app.use((_req, res, next) => {
    res.setHeader("X-Request-Id", randomUUID());
    res.setHeader("X-Instance-Id", instanceId);
    next();
  });

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.get("/ready", async (_req, res) => {
    if (!database) {
      res.json({ status: "ready", instanceId });
      return;
    }
    try {
      await database.query("SELECT 1");
      res.json({ status: "ready", instanceId });
    } catch {
      res.status(503).json({ status: "not_ready", instanceId });
    }
  });
```

### 2. Docker Compose 隔離原則

- 使用固定專案名 `system-design-lab-stage-08`、專用網路、具名 volume `stage08_pgdata`、獨立 migration 一次性容器（`service_completed_successfully`）以及僅綁定本機 `127.0.0.1:8088` 的 Nginx 對外入口，與先前本機 PostgreSQL（`55432`）完全隔離。

**[`Dockerfile`](../../Dockerfile)**：分離編譯期與執行期映像，只打包 `dist/` 與正式依賴。

```dockerfile
FROM node:24-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci
COPY src ./src
RUN npm run build

FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --from=builder /app/dist ./dist
COPY scripts/migrate.mjs ./scripts/migrate.mjs
COPY sql ./sql
EXPOSE 3008
CMD ["node", "dist/server.js"]
```

**[`docker-compose.stage-08.yml`](../../docker-compose.stage-08.yml)**：6 容器相依順序、healthcheck、具名 volume 與 loopback port 隔離。省略的 `app-2` 除了 `INSTANCE_ID` 之外與 `app-1` 相同。

```yaml
name: system-design-lab-stage-08

services:
  postgres:
    image: postgres:17-alpine
    environment:
      POSTGRES_USER: lab
      POSTGRES_PASSWORD: local-lab-only
      POSTGRES_DB: system_design_lab
    volumes:
      - stage08_pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U lab -d system_design_lab"]
      interval: 2s
      timeout: 3s
      retries: 15

  redis:
    image: redis:8-alpine
    command: ["redis-server", "--save", "", "--appendonly", "no"]
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 2s
      timeout: 3s
      retries: 15

  migrate:
    build: .
    environment:
      DATABASE_URL: postgresql://lab:local-lab-only@postgres:5432/system_design_lab
    command: ["sh", "-c", "node scripts/migrate.mjs"]
    depends_on:
      postgres:
        condition: service_healthy
    restart: "no"

  app-1:
    build: .
    environment:
      HOST: 0.0.0.0
      PORT: "3008"
      INSTANCE_ID: app-1
      DATABASE_URL: postgresql://lab:local-lab-only@postgres:5432/system_design_lab
      REDIS_URL: redis://redis:6379
      CACHE_TTL_SECONDS: "30"
    depends_on:
      migrate:
        condition: service_completed_successfully
      redis:
        condition: service_healthy
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://127.0.0.1:3008/ready >/dev/null || exit 1"]
      interval: 2s
      timeout: 3s
      retries: 10

  # …

  nginx:
    image: nginx:1.27-alpine
    ports:
      - "127.0.0.1:8088:8088"
    volumes:
      - ./docker/nginx/stage-08.conf:/etc/nginx/conf.d/default.conf:ro
    depends_on:
      app-1:
        condition: service_healthy
      app-2:
        condition: service_healthy

volumes:
  stage08_pgdata:
```

### 3. Nginx 負載平衡與故障轉移

- 啟用 `keepalive 16` 與 HTTP/1.1 復用後端連線；設定 `proxy_connect_timeout 1s`、`max_fails=1 fail_timeout=3s` 與 `proxy_next_upstream error timeout http_502 http_503 http_504`，當 `app-2` 突然停止時，Nginx 可將受影響請求透明重試到 `app-1` 並在 3 秒冷卻期內只導流給健康節點。

**[`docker/nginx/stage-08.conf`](../../docker/nginx/stage-08.conf)**：雙實例負載平衡、`max_fails`、`fail_timeout` 與自動重試設定。

```nginx
upstream lab_backend {
    server app-1:3008 max_fails=1 fail_timeout=3s;
    server app-2:3008 max_fails=1 fail_timeout=3s;
    keepalive 16;
}

server {
    listen 8088;
    server_name localhost;

    location / {
        proxy_pass http://lab_backend;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_connect_timeout 1s;
        proxy_read_timeout 5s;
        proxy_next_upstream error timeout http_502 http_503 http_504;
        proxy_next_upstream_tries 2;
    }
}
```

### 4. 優雅關機

**[`src/server.ts`](../../src/server.ts)**：收到 `SIGTERM`/`SIGINT` 後排空連線並釋放 DB／Redis 資源。

```ts
let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}, draining connections on ${instanceId}...`);
  server.close(async () => {
    await productCache?.close().catch(() => {});
    await database.end().catch(() => {});
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
```

## 動手做實驗

使用 [階段 checkout](../stage-operations.md) 選擇 `stage-08`。本階段以專屬 Compose project `system-design-lab-stage-08` 在隔離網路中啟動 6 個容器（`postgres`、`redis`、`migrate`、`app-1`、`app-2`、`nginx`），僅對本機暴露 `127.0.0.1:8088`，持久資料隔離在具名 volume `stage08_pgdata`。

### 先預測

先預測：
1. 經由 Nginx `127.0.0.1:8088` 發送 40 次請求，`app-1` 與 `app-2` 的請求分布比例為何？
2. 在 `app-2` 建立帳號、登入並下單，之後落在 `app-1` 的請求能讀取同一筆訂單並命中 Redis 快取嗎？
3. 在持續流量下停止 `app-2`（雙實例剩 1 台）與再停止 `app-1`（單實例剩 0 台），兩者的錯誤率差異為何？

### 啟動與驗證

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-08-compose.ps1 up
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-08-compose.ps1 seed
npm.cmd run test:stage-08
npm.cmd run experiment:stage-08
```

### 停止與重置

停止（保留 volume）與徹底重置（刪除 `stage08_pgdata` volume）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-08-compose.ps1 down
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-08-compose.ps1 reset
```

### 實測結果

2026-12-09，Windows x64 + WSL2 Alpine Docker Engine `29.10.1`、Docker Compose `v5.8.1`、Node.js `24-alpine`（容器內）／`v26.13.0`（客戶端）、`nginx:1.27-alpine`、`postgres:17-alpine`、`redis:8-alpine`。

| 實驗項目 | 觀測結果 |
| --- | --- |
| 雙實例 Round-Robin（40 次 `GET /health`） | `app-1`: **20**、`app-2`: **20**（精準 50/50 均分） |
| 跨實例認證與訂單讀取（`app-2` 建單後 16 次讀） | `app-1`: **8**、`app-2`: **8**，錯誤數 **0** |
| 跨實例共享 Redis 快取（10 次 `GET /api/products/1`） | `app-2:MISS`: **1**，`app-1:HIT`: **5**，`app-2:HIT`: **4** |
| 雙實例故障轉移（流量中停止 `app-2`，40 次請求） | 成功 **40**、失敗 **0**（**錯誤率 0.00%**，`app-1`: 31 / `app-2`: 9）；停止後 10 次請求 100% 導向 `app-1` |
| 單實例基準故障（停止最後一台 `app-1`，10 次請求） | `502` × 8、`504` × 2（**錯誤率 100.00%**） |
| 雙實例重啟復原 | 總復原耗時 **8,752 ms**（含容器啟動、`/ready` 與 Nginx `fail_timeout=3s`），20 次請求恢復 `app-1`: **10**、`app-2`: **10** |

自動化測試：`test:stage-08`（2/2）全數通過。限制：實驗中的 `GET /health` 屬於冪等讀取，Nginx `proxy_next_upstream` 可安全重試；對於非冪等 `POST` 請求，Nginx 預設不會在送出後重試，實例中斷時該筆正在進行的寫入仍可能回錯（將於階段 10 透過冪等鍵與 Outbox 補強）。

## 替代方案與取捨

| 方案 | 優點 | 缺點與風險 | 適用時機 |
| --- | --- | --- | --- |
| **本階段：Docker Compose + Nginx (Round-Robin)** | 單機即可完整重現多實例、網路隔離與反向代理，學習曲線低。 | 仍屬單宿主機（Docker Compose 不具備跨機自動調度與自我修復）。 | 本機開發、整合實驗與中小型單機多容器部署。 |
| Sticky Sessions（IP Hash / Cookie） | 可相容本機記憶體 session 的舊系統。 | 負載易傾斜；該實例重啟時黏著其上的使用者全部斷線重登。 | 遺留系統遷移過渡期。 |
| Kubernetes + Envoy / Traefik | 跨節點自動排程、滾動更新、HPA 自動伸縮與 L7 主動健康檢查。 | 維運複雜度與資源開銷高出數倍。 | 多節點高可用正式叢集。 |
| L4 Load Balancer（如 NLB / HAProxy TCP） | 效能極高、不解 HTTP 封包。 | 無法針對單筆 HTTP 請求做重試或路由，HTTP/1.1 keep-alive 連線可能造成流量不均。 | 超高吞吐或非 HTTP 協定（如 gRPC/TCP 代理）。 |

### 技術決策紀錄（ADR 0008）

- **狀態**：已採用（階段 8）
- **決策**：使用 `node:24-alpine` multi-stage `Dockerfile` 封裝單體服務，並透過專案專屬的 `docker-compose.stage-08.yml`（project name `system-design-lab-stage-08`）編排 `postgres:17-alpine`、`redis:8-alpine`、`app-1`、`app-2` 與 `nginx:1.27-alpine`（對外僅綁定 `127.0.0.1:8088`）。
- **理由**：完整呈現無狀態應用、反向代理負載平衡、跨實例共享狀態與實例故障轉移，且以獨立網路與具名 volume 徹底隔離於本機先前階段。
- **取捨**：單機 Docker Compose 不含跨節點自動恢復與 Nginx/PostgreSQL 高可用備援（屬於階段 11 與生產級編排議題）。

## 面試題

1. 我們的 Nginx 設定了 `proxy_next_upstream error timeout http_502 http_503`。若上游回傳超時的是 `POST /api/orders`（非冪等寫入請求），自動重試另一台實例會引發什麼災難？Nginx 預設如何處理非冪等方法？
2. 水平擴展把應用層變成 2 台以上後，系統剩下的單點故障（SPOF）有哪些？擴展 Nginx 與擴展 PostgreSQL 各自有哪些架構選項？
3. `/health`（liveness）與 `/ready`（readiness）為什麼要分開設計？如果把資料庫連線檢查放進 liveness probe，資料庫短暫抖動 5 秒時會觸發什麼雪崩效應？
4. HTTP/1.1 Keep-Alive 與 gRPC（HTTP/2 長連線）在 L4 負載平衡器後面為何常出現流量分配極度不均？L7 代理如何解決？
5. 執行滾動更新（Rolling Update）時，容器收到 `SIGTERM` 但負載平衡器還沒把該節點移出流量池，這段時間窗（通常 1–5 秒）內進來的請求要怎麼避免出現 `502`？

## 學習檢核

- [ ] 透過 `curl.exe -i http://127.0.0.1:8088/ready` 連打數次，觀察 `X-Instance-Id` 在 `app-1` 與 `app-2` 之間輪替。
- [ ] 解釋為何在 `app-1` 登入取得 token 後，下一次請求落到 `app-2` 仍能讀到訂單並得到 `X-Cache: HIT`。
- [ ] 對照「雙實例停掉 `app-2`」與「單實例停掉 `app-1`」的錯誤率，說明 Nginx 單點與 PostgreSQL 單點尚未解決哪些風險。
- [ ] 說明 `docker compose down` 與 `docker compose down --volumes` 對 `stage08_pgdata` 的差別。

## 原始檔案

想自己改程式或看完整內容時再開，建議在 `stage-08` 的 worktree 檢視。

- [`Dockerfile`](../../Dockerfile)：`builder`、`runtime`
- [`docker-compose.stage-08.yml`](../../docker-compose.stage-08.yml)：`postgres`、`redis`、`migrate`、`app-1`、`app-2`、`nginx`
- [`docker/nginx/stage-08.conf`](../../docker/nginx/stage-08.conf)：`upstream lab_backend`、`proxy_next_upstream`
- [`src/app.ts`](../../src/app.ts)：`createApp`、`GET /ready`
- [`src/server.ts`](../../src/server.ts)：`shutdown`

關鍵檔案：[`Dockerfile`](../../Dockerfile)、[`docker-compose.stage-08.yml`](../../docker-compose.stage-08.yml)、[`docker/nginx/stage-08.conf`](../../docker/nginx/stage-08.conf)、[`scripts/stage-08-compose.ps1`](../../scripts/stage-08-compose.ps1)、[`src/server.ts`](../../src/server.ts)。

**參考來源**：[Docker Compose Project Name](https://docs.docker.com/compose/how-tos/project-name/) · [Nginx HTTP Load Balancing](https://nginx.org/en/docs/http/load_balancing.html) · [Nginx `proxy_next_upstream`](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_next_upstream)
