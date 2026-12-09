# 階段 7 · 快取（Redis Cache-Aside）

## 本階段搭配檔案

完整閱讀順序見 [學習指南](../learning-guide.md)。

**搭配文件**
- 架構：[07-caching.md](../architecture/07-caching.md)
- 實驗：[07-caching.md](../experiments/07-caching.md)
- 面試題：[07-caching.md](../interview/07-caching.md)
- ADR：[0007-redis-cache-aside.md](../adr/0007-redis-cache-aside.md)

**對照程式碼**（建議於 `stage-07` 檢視）
- [`src/cache.ts`](../../src/cache.ts)：`ProductCache`、`createRedisProductCache`
- [`src/catalog.ts`](../../src/catalog.ts)：`getProduct`、`updateProductPrice`
- [`src/api.ts`](../../src/api.ts)：`GET /products/:id`、`PATCH /products/:id`、`POST /orders`、`POST /orders/:id/cancel`

---

讀完 [階段 6](06-indexing.md) 後，資料庫查詢已透過複合索引優化，但熱門商品詳情（`GET /api/products/:id`）在促銷期間會被重複讀取數萬次，即便資料幾分鐘內沒有變動，每次請求仍要打進 PostgreSQL。本階段導入 **Redis** 實作 **Cache-Aside（Lazy Loading）**、**TTL** 與 **Explicit Invalidation**，並透過實測觀察快取命中率、資料庫回源次數與陳舊資料視窗（stale data window）。

| 術語 | 在此階段的用途 |
| --- | --- |
| Cache-Aside (Lazy Loading) | 讀時先查 Redis；miss 才查 PostgreSQL 並以 `SET ... EX <ttl>` 回填；寫時先改 DB 再 `DEL` 快取。 |
| Cold Cache / Warm Cache | 剛啟動或剛失效時第一次讀取必為 `MISS`（冷快取）；回填後連續讀取皆為 `HIT`（熱快取）。 |
| TTL (Time To Live) | Redis 鍵值的到期秒數，作為最後防線避免未失效的陳舊資料永久存在。 |
| Stale Data Window | 資料庫已更新但快取尚未刪除／過期的時間區間，此期間讀取會看到舊值。 |
| Fail-Open Degradation | Redis 故障時捕捉錯誤改為直接讀 PostgreSQL（回傳 `X-Cache: BYPASS`），維持讀取可用性。 |
| Cache Stampede (Thundering Herd) | 熱門鍵值同時過期，瞬間大量請求同時 miss 一起湧向 DB。 |

## 技術原理與選擇理由

1. **為什麼選「先更新 DB，再刪除快取（`DEL`）」？**（[`src/api.ts`](../../src/api.ts)）
   - 若採「先刪快取再改 DB」，併發讀取可能在 DB commit 前把舊資料回填進 Redis，導致長期髒資料。
   - 若採「改 DB 後直接 `SET` 新值」，兩筆併發寫入可能因網路順序顛倒，讓較早的寫入把較晚的值蓋回舊值。
   - 先讓 PostgreSQL 成為唯一真相（Source of Truth），成功後再 `DEL` 對應商品 key，把風險壓縮到極短的競爭視窗，並以 TTL 兜底。
2. **不僅改價要失效，下單與取消訂單也要失效**：
   - `GET /api/products/:id` 回傳包含即時 `available` 庫存。因此 `PATCH /api/products/:id`、`POST /api/orders` 與 `POST /api/orders/:id/cancel` 都會呼叫 `productCache.invalidate(productId)`。
3. **隔離命名空間與 Fail-Open（[`src/cache.ts`](../../src/cache.ts)）**：
   - 每輪測試使用獨立 key 前綴（如 `stage07_<uuid>:product:1`），避免不同實驗互相汙染。
   - 回應附帶 `X-Cache: HIT | MISS | BYPASS`，學習者直接用 `curl.exe -i` 即可觀測快取狀態。

## 替代方案與 Architecture Trade-offs

| 方案 | 優點 | 缺點與風險 | 適用時機 |
| --- | --- | --- | --- |
| **本階段：Redis Cache-Aside + `DEL` + TTL** | 實作單純、只快取真正被讀到的熱門鍵、跨多台應用實例共享快取。 | 首次讀取必 miss；繞過應用的 DB 修改在 TTL 到期前會讀到舊值。 | 讀多寫少、可容忍極短暫最終一致的商品目錄與設定檔。 |
| In-Process Memory Cache（如 LRU Map） | 零網路往返（亞毫秒級延遲）、不需額外元件。 | 階段 8 多實例擴展後各台快取不一致，且單機失效無法通知其他實例。 | 極高頻讀取、幾乎不變或可接受各實例獨立短 TTL 的靜態設定。 |
| Write-Through Cache | 寫入同時更新快取，降低讀取 miss。 | 寫入延遲增加；冷門資料也佔用 Redis 記憶體；仍需處理並發寫順序。 | 寫後立刻會被大量讀取且資料量可控的熱點資料。 |
| CDC（Debezium）驅動失效 | 連繞過應用的 SQL 更新也能自動觸發快取失效。 | 基礎設施複雜度大幅提高（WAL 邏輯解碼 + 串流管線）。 | 多服務直接寫入同資料庫、需要低延遲跨系統失效時。 |

## 學習檢核

- [ ] 連續兩次呼叫 `GET /api/products/1`，核對 `X-Cache` 從 `MISS` 變 `HIT`，並確認 DB 查詢數沒有增加。
- [ ] 直接透過 SQL 修改商品價格而不刪 Redis，觀察在 TTL 到期前讀取回傳舊價，並記錄陳舊視窗長度。
- [ ] 改以 `PATCH /api/products/1` 修改價格，觀察下一次讀取立即變 `MISS` 且回傳新價格。
- [ ] 停止 Redis 後再次讀取 `GET /api/products/1`，觀察服務降級為 `X-Cache: BYPASS` 而非回 `500`。

依 [階段 7 實驗](../experiments/07-caching.md) 實測驗證，並回答 [階段 7 面試題](../interview/07-caching.md)。

**參考來源**：[Redis `SET` & `EXPIRE`](https://redis.io/docs/latest/commands/set/) · [node-redis Documentation](https://redis.js.org/) · [AWS Caching Best Practices](https://aws.amazon.com/caching/best-practices/)
