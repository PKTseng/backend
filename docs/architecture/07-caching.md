# 階段 7 · Redis 快取架構

## 功能與非功能需求

- **功能需求**：新增 `GET /api/products/:id`（支援 Redis cache-aside 與 `X-Cache` 標頭）與 `PATCH /api/products/:id`（需認證、更新價格後主動 `DEL` 快取）；`POST /api/orders` 與 `POST /api/orders/:id/cancel` 亦同步失效對應商品快取。
- **非功能需求**：本機 HTTP 服務於 `127.0.0.1:3007`，隔離 Redis 實例於 `127.0.0.1:56379`（WSL2 Alpine，關閉 RDB/AOF 持久化）；熱點商品命中率接近 100% 且 DB 回源次數降至 1 次；Redis 不可用時自動 fail-open 降級回直連 DB。

```mermaid
flowchart LR
    Client[HTTP Client] --> API["GET /api/products/:id"]
    API -->|1. GET ns:product:id| Redis[(Redis 127.0.0.1:56379)]
    Redis -->|HIT: X-Cache=HIT| Client
    Redis -->|MISS| PG[(PostgreSQL 127.0.0.1:55432)]
    PG -->|2. SET EX ttl| Redis
    PG -->|X-Cache=MISS| Client
    Write["PATCH /products/:id / POST /orders / cancel"] -->|先寫 DB| PG
    Write -->|後 DEL key| Redis
```

關鍵檔案：[`src/cache.ts`](../../src/cache.ts)、[`src/api.ts`](../../src/api.ts)、[`src/catalog.ts`](../../src/catalog.ts)、[`scripts/stage-07-redis.ps1`](../../scripts/stage-07-redis.ps1)。
