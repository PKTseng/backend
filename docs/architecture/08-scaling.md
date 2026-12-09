# 階段 8 · 容器與水平擴展架構

## 功能與非功能需求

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

關鍵檔案：[`Dockerfile`](../../Dockerfile)、[`docker-compose.stage-08.yml`](../../docker-compose.stage-08.yml)、[`docker/nginx/stage-08.conf`](../../docker/nginx/stage-08.conf)、[`scripts/stage-08-compose.ps1`](../../scripts/stage-08-compose.ps1)、[`src/server.ts`](../../src/server.ts)。
