# 階段 7 · 快取（Redis Cache-Aside）

> 這份講義已併入本階段的架構、實驗、面試題與技術決策，從頭讀到尾即可。內文程式碼摘自 `stage-07`，「…」代表省略的部分。程式檔連結開啟的是 `main` 最終版，只在想看完整檔案時才需要點。

讀完 [階段 6](06-indexing.md) 後，資料庫查詢已透過複合索引優化，但熱門商品詳情（`GET /api/products/:id`）在促銷期間會被重複讀取數萬次，即便資料幾分鐘內沒有變動，每次請求仍要打進 PostgreSQL。本階段導入 **Redis** 實作 **Cache-Aside（Lazy Loading）**、**TTL** 與 **Explicit Invalidation**，並透過實測觀察快取命中率、資料庫回源次數與陳舊資料視窗（stale data window）。

| 術語 | 在此階段的用途 |
| --- | --- |
| Cache-Aside (Lazy Loading) | 讀時先查 Redis；miss 才查 PostgreSQL 並以 `SET ... EX <ttl>` 回填；寫時先改 DB 再 `DEL` 快取。 |
| Cold Cache / Warm Cache | 剛啟動或剛失效時第一次讀取必為 `MISS`（冷快取）；回填後連續讀取皆為 `HIT`（熱快取）。 |
| TTL (Time To Live) | Redis 鍵值的到期秒數，作為最後防線避免未失效的陳舊資料永久存在。 |
| Stale Data Window | 資料庫已更新但快取尚未刪除／過期的時間區間，此期間讀取會看到舊值。 |
| Fail-Open Degradation | Redis 故障時捕捉錯誤改為直接讀 PostgreSQL（回傳 `X-Cache: BYPASS`），維持讀取可用性。 |
| Cache Stampede (Thundering Herd) | 熱門鍵值同時過期，瞬間大量請求同時 miss 一起湧向 DB。 |

## 需求與架構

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

## 技術原理與程式碼

### 1. 為什麼選「先更新 DB，再刪除快取（`DEL`）」？

- 若採「先刪快取再改 DB」，併發讀取可能在 DB commit 前把舊資料回填進 Redis，導致長期髒資料。
- 若採「改 DB 後直接 `SET` 新值」，兩筆併發寫入可能因網路順序顛倒，讓較早的寫入把較晚的值蓋回舊值。
- 先讓 PostgreSQL 成為唯一真相（Source of Truth），成功後再 `DEL` 對應商品 key，把風險壓縮到極短的競爭視窗，並以 TTL 兜底。

**[`src/api.ts`](../../src/api.ts)**：`PATCH /products/:id` 先寫資料庫，成功後才 `invalidate`。

```ts
router.patch("/products/:id", authenticate, requireJson, parseJsonBody, async (req, res) => {
  const id = parseInteger(req.params.id, 1, MAX_SQL_INTEGER);
  const priceCents = parsePriceUpdate(req.body);
  if (id === undefined || priceCents === undefined) {
    res.status(400).json({ error: "invalid_request" });
    return;
  }
  const updated = await updateProductPrice(database, id, priceCents);
  if (!updated) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  if (productCache) {
    await productCache.invalidate(id);
  }
  res.json(updated);
});
```

**[`src/catalog.ts`](../../src/catalog.ts)**：單一商品讀取與價格更新 SQL。

```ts
export async function getProduct(database: CatalogDatabase, id: number): Promise<Product | undefined> {
  const { rows } = await database.query<Product>(`
    SELECT p.id, p.sku, p.name, p.price_cents AS "priceCents",
           COALESCE(i.available, 0) AS available
    FROM products p
    LEFT JOIN inventory i ON i.product_id = p.id
    WHERE p.id = $1
  `, [id]);
  return rows[0];
}

export async function updateProductPrice(
  database: CatalogDatabase,
  id: number,
  priceCents: number,
): Promise<Product | undefined> {
  const { rows } = await database.query<Product>(`
    WITH updated AS (
      UPDATE products
      SET price_cents = $2
      WHERE id = $1
      RETURNING id, sku, name, price_cents
    )
    SELECT u.id, u.sku, u.name, u.price_cents AS "priceCents",
           COALESCE(i.available, 0) AS available
    FROM updated u
    LEFT JOIN inventory i ON i.product_id = u.id
  `, [id, priceCents]);
  return rows[0];
}
```

### 2. 不僅改價要失效，下單與取消訂單也要失效

- `GET /api/products/:id` 回傳包含即時 `available` 庫存。因此 `PATCH /api/products/:id`、`POST /api/orders` 與 `POST /api/orders/:id/cancel` 都會呼叫 `productCache.invalidate(productId)`。

**[`src/api.ts`](../../src/api.ts)**：`POST /orders` 成功扣庫存後刪除商品快取。

```ts
const authUser = getAuthUser(res);
const result = await createSingleItemOrder(database, {
  userId: authUser.id,
  productId: input.productId,
  quantity: input.quantity,
});

// …

if (productCache) {
  await productCache.invalidate(input.productId);
}
res.location(`/api/orders/${result.order.id}`).status(201).json(result.order);
```

**[`src/api.ts`](../../src/api.ts)**：`POST /orders/:id/cancel` 退庫存後刪除相關商品的快取。

```ts
const authUser = getAuthUser(res);
const result = await cancelOrder(database, id, authUser.id);

// …

if (productCache) {
  await Promise.all(result.order.items.map((item) => productCache.invalidate(item.productId)));
}
res.json(result.order);
```

### 3. 隔離命名空間與 Fail-Open

- 每輪測試使用獨立 key 前綴（如 `stage07_<uuid>:product:1`），避免不同實驗互相汙染。
- 回應附帶 `X-Cache: HIT | MISS | BYPASS`，學習者直接用 `curl.exe -i` 即可觀測快取狀態。

**[`src/cache.ts`](../../src/cache.ts)**：Redis 命名空間前綴、`EX` TTL、統計計數與斷線 Fail-Open。

```ts
}): Promise<ProductCache> {
  const url = options?.url ?? process.env.REDIS_URL ?? localRedisUrl;
  const namespace = options?.namespace ?? "stage07";
  const ttlSeconds = options?.ttlSeconds ?? 30;

  const client: RedisClientType = createClient({
    url,
    socket: { connectTimeout: 3000, reconnectStrategy: (retries) => (retries > 3 ? false : retries * 100) },
  });
  client.on("error", () => {
    // Handled gracefully per-command via fail-open fallback.
  });
  await client.connect();

  const counters: CacheStats = { hits: 0, misses: 0, bypasses: 0, invalidations: 0 };
  const keyFor = (productId: number) => `${namespace}:product:${productId}`;

  return {
    ttlSeconds,
    async get(productId: number) {
      try {
        const value = await client.get(keyFor(productId));
        if (value !== null) {
          counters.hits++;
          return value;
        }
        counters.misses++;
        return null;
      } catch {
        counters.bypasses++;
        return undefined;
      }
    },
    async set(productId: number, payload: string, ttl = ttlSeconds) {
      try {
        await client.set(keyFor(productId), payload, { EX: ttl });
      } catch {
        // Fail-open on cache populate failure.
      }
    },
    async invalidate(productId: number) {
      try {
        await client.del(keyFor(productId));
        counters.invalidations++;
      } catch {
        // Fail-open on cache invalidation failure.
      }
    },
```

**[`src/api.ts`](../../src/api.ts)**：`X-Cache: HIT/MISS/BYPASS` 標頭邏輯。

```ts
router.get("/products/:id", async (req, res) => {
  const id = parseInteger(req.params.id, 1, MAX_SQL_INTEGER);
  if (id === undefined) {
    res.status(400).json({ error: "invalid_request" });
    return;
  }

  if (productCache) {
    const cached = await productCache.get(id);
    if (typeof cached === "string") {
      res.setHeader("X-Cache", "HIT");
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.send(cached);
      return;
    }
    const product = await getProduct(database, id);
    if (!product) {
      res.setHeader("X-Cache", cached === undefined ? "BYPASS" : "MISS");
      res.status(404).json({ error: "not_found" });
      return;
    }
    const serialized = JSON.stringify(product);
    if (cached === null) {
      await productCache.set(id, serialized);
      res.setHeader("X-Cache", "MISS");
    } else {
      res.setHeader("X-Cache", "BYPASS");
    }
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.send(serialized);
    return;
  }
```

## 動手做實驗

使用 [階段 checkout](../stage-operations.md) 選擇 `stage-07`。本階段在 Windows 本機執行 PostgreSQL（`127.0.0.1:55432`）與 HTTP 服務（預設 `127.0.0.1:3007`），並在隔離的 WSL2 Alpine 實例啟動真實 Redis 8.8.1（`127.0.0.1:56379`，停用磁碟持久化）。

### 先預測

先預測：
1. 連續發送 300 次 `GET /api/products/1`，直連 DB 與熱快取的 **PostgreSQL 查詢次數** 各是多少？
2. 繞過應用直接執行 SQL 改價後，在 `TTL = 2s` 到期前馬上讀 `GET /api/products/1` 會看到新價還是舊價？
3. 改用 `PATCH /api/products/1` 改價並觸發主動 `DEL`，下一次讀取的 `X-Cache` 與價格會是什麼？

### 啟動與驗證

```powershell
npm.cmd ci
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-install.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-db.ps1 start
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-07-redis.ps1 start
npm.cmd run db:migrate
npm.cmd run test:stage-07
npm.cmd run experiment:stage-07
```

### 停止與重置

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-07-redis.ps1 reset
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-07-redis.ps1 stop
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-db.ps1 stop
```

### 實測結果

2026-12-09，Windows x64、Node.js `v26.13.0`、PostgreSQL `17.12`、Redis `8.8.1`（WSL2 Alpine `127.0.0.1:56379`）。每組連續送出 300 次 `GET /api/products/1`（冷快取 1 次 + 熱快取 300 次）。

| 模式 | `X-Cache` | DB 查詢次數 | 命中率 | `p50` | `p95` | 吞吐量 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| DB 直讀（無快取，300 次） | `BYPASS` × 300 | **300** | 0.00% | 1.14 ms | 2.08 ms | 806.03 req/s |
| 冷快取（第 1 次讀取） | `MISS` × 1 | 1 | — | 5.43 ms（單次） | — | — |
| 熱快取（Redis Cache-Aside，300 次） | `HIT` × 300 | **0** | **99.67%**（300/301） | 0.85 ms | 1.70 ms | 1,040.04 req/s |

**陳舊資料視窗 vs 主動失效實測（`TTL = 2s`）**：

| 更新方式 | 立即重讀 `X-Cache` | 立即讀到價格 | 觀察到之陳舊視窗 |
| --- | --- | ---: | ---: |
| 繞過應用直接 SQL `UPDATE`（350 → 500） | `HIT`（舊值） | 350（陳舊） | **1,730 ms**（TTL 到期後變 500） |
| 透過 `PATCH /api/products/1`（500 → 650） | `MISS`（主動 `DEL`） | 650（最新） | **0 ms** |

自動化測試：`test:stage-07`（4/4）全數通過。限制：本實驗為單執行緒連續請求且 Redis 跨越 Windows↔WSL2 localhost 轉發層，因此延遲降幅較同機原生 Linux 溫和，但資料庫回源查詢數從 300 筆直接降至 0 筆，清楚展現卸載 DB 讀取負載的核心價值。

## 替代方案與取捨

| 方案 | 優點 | 缺點與風險 | 適用時機 |
| --- | --- | --- | --- |
| **本階段：Redis Cache-Aside + `DEL` + TTL** | 實作單純、只快取真正被讀到的熱門鍵、跨多台應用實例共享快取。 | 首次讀取必 miss；繞過應用的 DB 修改在 TTL 到期前會讀到舊值。 | 讀多寫少、可容忍極短暫最終一致的商品目錄與設定檔。 |
| In-Process Memory Cache（如 LRU Map） | 零網路往返（亞毫秒級延遲）、不需額外元件。 | 階段 8 多實例擴展後各台快取不一致，且單機失效無法通知其他實例。 | 極高頻讀取、幾乎不變或可接受各實例獨立短 TTL 的靜態設定。 |
| Write-Through Cache | 寫入同時更新快取，降低讀取 miss。 | 寫入延遲增加；冷門資料也佔用 Redis 記憶體；仍需處理並發寫順序。 | 寫後立刻會被大量讀取且資料量可控的熱點資料。 |
| CDC（Debezium）驅動失效 | 連繞過應用的 SQL 更新也能自動觸發快取失效。 | 基礎設施複雜度大幅提高（WAL 邏輯解碼 + 串流管線）。 | 多服務直接寫入同資料庫、需要低延遲跨系統失效時。 |

### 技術決策紀錄（ADR 0007）

- **狀態**：已採用（階段 7）
- **新依賴理由**：導入官方 `redis`（node-redis）npm 套件（僅新增 6 個套件、0 已知漏洞），用於與真實 Redis 8.8.1（WSL2 Alpine 隔離實例 `127.0.0.1:56379`）進行 RESP 通訊、連線超時與自動重連管理。
- **替代方案**：`ioredis`（功能完整但較重）；手寫原生 TCP RESP2 parser（零依賴但容易忽略重連、pipeline 與邊界協定處理）。
- **風險與緩解**：快取可能與 DB 短暫不同步或 Redis 斷線；透過「先寫 DB 後 `DEL`」、有限 TTL 與 Fail-Open 降級保護主服務可用性。

## 面試題

1. 熱點商品快取在整點促銷時剛好過期（Cache Stampede / Thundering Herd），1,000 個併發請求同時 miss 湧進 PostgreSQL，你有哪些工程手段能把回源請求壓成 1 次？（提示：singleflight / mutex lock / logical expiration / jittered TTL）
2. 攻擊者用隨機不存在的商品 ID（`/api/products/9999991`、`/api/products/9999992`...）發動 **Cache Penetration（快取穿透）**，每次都 miss 打穿資料庫。如何用 Negative Caching 或 Bloom Filter 防禦？兩者各有什麼限制？
3. 為什麼快取失效通常建議「先更新資料庫，再刪除快取」，而不是「先刪除快取，再更新資料庫」或「更新資料庫後直接覆寫快取」？請畫出併發讀寫的交錯時序圖說明。
4. 我們選擇在 Redis 故障時 Fail-Open（直接打 DB）。如果平日 Redis 扛了 95% 的流量，Redis 突然掛掉導致 20 倍流量直衝 PostgreSQL，可能會引發什麼連鎖反應？何時反而應該限流或 Fail-Closed？
5. 在我們的系統裡，`available`（庫存）被放進商品詳情快取，但真正下單扣庫存時仍然讀寫 PostgreSQL。為什麼快取裡的庫存可以容忍毫秒級陳舊，卻絕不能直接用快取庫存當作扣減依據？

## 學習檢核

- [ ] 連續兩次呼叫 `GET /api/products/1`，核對 `X-Cache` 從 `MISS` 變 `HIT`，並確認 DB 查詢數沒有增加。
- [ ] 直接透過 SQL 修改商品價格而不刪 Redis，觀察在 TTL 到期前讀取回傳舊價，並記錄陳舊視窗長度。
- [ ] 改以 `PATCH /api/products/1` 修改價格，觀察下一次讀取立即變 `MISS` 且回傳新價格。
- [ ] 停止 Redis 後再次讀取 `GET /api/products/1`，觀察服務降級為 `X-Cache: BYPASS` 而非回 `500`。

## 原始檔案

想自己改程式或看完整內容時再開，建議在 `stage-07` 的 worktree 檢視。

- [`src/cache.ts`](../../src/cache.ts)：`ProductCache`、`createRedisProductCache`
- [`src/catalog.ts`](../../src/catalog.ts)：`getProduct`、`updateProductPrice`
- [`src/api.ts`](../../src/api.ts)：`GET /products/:id`、`PATCH /products/:id`、`POST /orders`、`POST /orders/:id/cancel`

關鍵檔案：[`src/cache.ts`](../../src/cache.ts)、[`src/api.ts`](../../src/api.ts)、[`src/catalog.ts`](../../src/catalog.ts)、[`scripts/stage-07-redis.ps1`](../../scripts/stage-07-redis.ps1)。

**參考來源**：[Redis `SET` & `EXPIRE`](https://redis.io/docs/latest/commands/set/) · [node-redis Documentation](https://redis.js.org/) · [AWS Caching Best Practices](https://aws.amazon.com/caching/best-practices/)
