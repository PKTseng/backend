# 階段 8 · 容器與水平擴展（Docker Compose + Nginx）

## 本階段搭配檔案

完整閱讀順序見 [學習指南](../learning-guide.md)。

**搭配文件**
- 架構：[08-scaling.md](../architecture/08-scaling.md)
- 實驗：[08-scaling.md](../experiments/08-scaling.md)
- 面試題：[08-scaling.md](../interview/08-scaling.md)
- ADR：[0008-docker-compose-nginx-scaling.md](../adr/0008-docker-compose-nginx-scaling.md)

**對照程式碼**（建議於 `stage-08` 檢視）
- [`Dockerfile`](../../Dockerfile)：`builder`、`runtime`
- [`docker-compose.stage-08.yml`](../../docker-compose.stage-08.yml)：`postgres`、`redis`、`migrate`、`app-1`、`app-2`、`nginx`
- [`docker/nginx/stage-08.conf`](../../docker/nginx/stage-08.conf)：`upstream lab_backend`、`proxy_next_upstream`
- [`src/app.ts`](../../src/app.ts)：`createApp`、`GET /ready`
- [`src/server.ts`](../../src/server.ts)：`shutdown`

---

讀完 [階段 7](07-caching.md) 後，單一 Node.js 實例已能透過 PostgreSQL 索引與 Redis 快取扛住更高讀取量，但仍存在兩大結構瓶頸：**單點故障（Single Point of Failure, SPOF）** 與 **單機環境漂移**——只要單一應用程序掛掉或重啟，整個 API 立刻 100% 不可用。本階段以 **Multi-stage `Dockerfile`**、**Docker Compose** 與 **Nginx Reverse Proxy / Load Balancer** 封裝並水平擴展為兩個無狀態應用實例（`app-1`、`app-2`），驗證跨實例共享狀態與實例故障自動轉移。

| 術語 | 在此階段的用途 |
| --- | --- |
| Container / Multi-stage Build | 在 `builder` 階段編譯 TypeScript，在精簡 `runtime` 映像僅複製 `dist/` 與 production 依賴，確保跨機器一致。 |
| Reverse Proxy / Load Balancer | Nginx 監聽 `127.0.0.1:8088`，透過 `upstream` 將請求以 Round-Robin 分流至 `app-1` 與 `app-2`。 |
| Stateless Application | 應用程序不把 session 或商品快取存於本機記憶體，改放共享 PostgreSQL 與 Redis，任意實例皆可服務任意請求。 |
| Readiness Probe (`/ready`) | 檢查應用與 PostgreSQL 連線是否就緒（回 `200` 或 `503`），區分「程序活著（`/health`）」與「能接流量（`/ready`）」。 |
| Passive Health Check & Failover | Nginx `max_fails=1 fail_timeout=3s` 與 `proxy_next_upstream` 偵測後端失效並自動重試健康實例。 |
| Graceful Shutdown (`SIGTERM`) | 收到停止訊號後停止接收新連線、排空進行中請求，再關閉 DB Pool 與 Redis 連線。 |

## 技術原理與選擇理由

1. **為何無狀態應用才能水平擴展？**
   - 階段 4 我們刻意把 session 存於 PostgreSQL 而非 Node.js 記憶體 `Map`，階段 7 把快取放進 Redis 而非程序內 LRU。到了階段 8 啟動兩個容器（`app-1`、`app-2`），完全不需 sticky session，任何請求落在哪個實例都能正確驗身、讀寫同一筆訂單與命中同一份 Redis 快取。
2. **Docker Compose 隔離原則（[`docker-compose.stage-08.yml`](../../docker-compose.stage-08.yml)）**：
   - 使用固定專案名 `system-design-lab-stage-08`、專用網路、具名 volume `stage08_pgdata`、獨立 migration 一次性容器（`service_completed_successfully`）以及僅綁定本機 `127.0.0.1:8088` 的 Nginx 對外入口，與先前本機 PostgreSQL（`55432`）完全隔離。
3. **Nginx 負載平衡與故障轉移（[`docker/nginx/stage-08.conf`](../../docker/nginx/stage-08.conf)）**：
   - 啟用 `keepalive 16` 與 HTTP/1.1 復用後端連線；設定 `proxy_connect_timeout 1s`、`max_fails=1 fail_timeout=3s` 與 `proxy_next_upstream error timeout http_502 http_503 http_504`，當 `app-2` 突然停止時，Nginx 可將受影響請求透明重試到 `app-1` 並在 3 秒冷卻期內只導流給健康節點。

## 替代方案與 Architecture Trade-offs

| 方案 | 優點 | 缺點與風險 | 適用時機 |
| --- | --- | --- | --- |
| **本階段：Docker Compose + Nginx (Round-Robin)** | 單機即可完整重現多實例、網路隔離與反向代理，學習曲線低。 | 仍屬單宿主機（Docker Compose 不具備跨機自動調度與自我修復）。 | 本機開發、整合實驗與中小型單機多容器部署。 |
| Sticky Sessions（IP Hash / Cookie） | 可相容本機記憶體 session 的舊系統。 | 負載易傾斜；該實例重啟時黏著其上的使用者全部斷線重登。 | 遺留系統遷移過渡期。 |
| Kubernetes + Envoy / Traefik | 跨節點自動排程、滾動更新、HPA 自動伸縮與 L7 主動健康檢查。 | 維運複雜度與資源開銷高出數倍。 | 多節點高可用正式叢集。 |
| L4 Load Balancer（如 NLB / HAProxy TCP） | 效能極高、不解 HTTP 封包。 | 無法針對單筆 HTTP 請求做重試或路由，HTTP/1.1 keep-alive 連線可能造成流量不均。 | 超高吞吐或非 HTTP 協定（如 gRPC/TCP 代理）。 |

## 學習檢核

- [ ] 透過 `curl.exe -i http://127.0.0.1:8088/ready` 連打數次，觀察 `X-Instance-Id` 在 `app-1` 與 `app-2` 之間輪替。
- [ ] 解釋為何在 `app-1` 登入取得 token 後，下一次請求落到 `app-2` 仍能讀到訂單並得到 `X-Cache: HIT`。
- [ ] 對照「雙實例停掉 `app-2`」與「單實例停掉 `app-1`」的錯誤率，說明 Nginx 單點與 PostgreSQL 單點尚未解決哪些風險。
- [ ] 說明 `docker compose down` 與 `docker compose down --volumes` 對 `stage08_pgdata` 的差別。

依 [階段 8 實驗](../experiments/08-scaling.md) 實作觀察，並回答 [階段 8 面試題](../interview/08-scaling.md)。

**參考來源**：[Docker Compose Project Name](https://docs.docker.com/compose/how-tos/project-name/) · [Nginx HTTP Load Balancing](https://nginx.org/en/docs/http/load_balancing.html) · [Nginx `proxy_next_upstream`](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_next_upstream)
