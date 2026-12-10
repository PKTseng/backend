# 階段 5 · 併發與資料一致性

> 這份講義已併入本階段的架構、實驗、面試題與技術決策，從頭讀到尾即可。內文程式碼摘自 `stage-05`，「…」代表省略的部分。程式檔連結開啟的是 `main` 最終版，只在想看完整檔案時才需要點。

讀完 [階段 4](04-auth-and-access-control.md) 後，訂單 API 已具備認證與所有權隔離，但下單尚未扣減庫存。如果直接在應用層寫「先 `SELECT available`、檢查夠不夠、再 `UPDATE inventory SET available = $1`」，兩個同時到達的請求會讀到相同的舊庫存並互相覆蓋，造成 **Lost Update** 與 **超賣（Overselling）**。本階段用 PostgreSQL Transaction、條件式原子更新、`SELECT ... FOR UPDATE` 列鎖、Rollback 與 `SERIALIZABLE` 重試解決併發競爭。

| 術語 | 在此階段的用途 |
| --- | --- |
| Race Condition / Lost Update | 兩個 session 同時讀到 `available = 10` 各扣 7，後寫者蓋掉前寫者，賣出 14 件卻剩 3 件。 |
| ACID Transaction | 用單一 `PoolClient` 執行 `BEGIN` / `COMMIT` / `ROLLBACK`，確保扣庫存、建訂單、建明細同成同敗。 |
| Conditional Atomic `UPDATE` | `UPDATE inventory SET available = available - $2 WHERE product_id = $1 AND available >= $2`，利用 PostgreSQL `READ COMMITTED` 的列鎖與 re-evaluation 阻止超賣。 |
| Pessimistic Lock (`FOR UPDATE`) | 取消訂單時鎖住該筆 `orders` 列，防止同時兩次取消觸發重複退還庫存（double refund）。 |
| Isolation Level | `READ COMMITTED`（PostgreSQL 預設）、`REPEATABLE READ`、`SERIALIZABLE`（可能拋出 `40001` 需重試）。 |
| Deadlock (`40P01`) | 多交易互等鎖時 PostgreSQL 主動中止其中一方，應用層應固定鎖順序並保留可重試路徑。 |

## 需求與架構

| 操作 | 契約與一致性保證 |
| --- | --- |
| `POST /api/orders` | 需登入；同一 PostgreSQL 交易內原子扣庫存並建立訂單與明細。庫存不足回 `409 insufficient_inventory`，任意步驟失敗整筆交易 `ROLLBACK`。 |
| `POST /api/orders/:id/cancel` | 需登入 + 擁有者；以 `SELECT ... FOR UPDATE` 鎖定訂單，僅允許 `pending` 轉 `cancelled` 並補回庫存。非本人 `403`，非 `pending` 回 `409 order_not_cancellable`。 |

非功能需求：本機入口 `127.0.0.1:3005`；嚴守庫存不變量 `initial_inventory = remaining_inventory + sum(active_order_items.quantity)`；零超賣、零負庫存、零重複補庫存；連線池支援 `withTransaction` 與 `40001`/`40P01` 重試。

## 技術原理與程式碼

### 1. 同一交易必須綁定同一條 DB 連線

- 切勿直接對 `pool.query("BEGIN")` 呼叫，因為連線池可能把 `BEGIN` 與後續 `UPDATE` 配發到不同連線。本階段透過 `withTransaction()` 明確呼叫 `pool.connect()` 取得單一 `PoolClient`，在 `try/catch/finally` 中保證 `COMMIT` / `ROLLBACK` 與 `client.release()`。
- 內建針對 `40001`（serialization failure）與 `40P01`（deadlock detected）的重試機制，等待時間線性遞增（每次多 50 ms，上限 200 ms）並加上 jitter。

**[`src/db.ts`](../../src/db.ts)**：單一 `PoolClient` 交易生命週期、`ROLLBACK` 與 `40001`/`40P01` 重試。

```ts
const RETRYABLE_PG_CODES = new Set(["40001", "40P01"]);

function isPgErrorCode(error: unknown, codes: Set<string>): boolean {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" && codes.has(error.code);
}

// …

export async function withTransaction<T>(
  database: Database,
  work: (client: Queryable) => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> {
  const maxRetries = options.maxRetries ?? 3;
  const isolationClause = options.isolationLevel ? ` ISOLATION LEVEL ${options.isolationLevel}` : "";

  // …

  for (let attempt = 1; ; attempt++) {
    const client: PoolClient = await database.connect();
    try {
      await client.query(`BEGIN${isolationClause}`);
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Ignore rollback failure when connection itself is broken.
      }
      if (attempt <= maxRetries && isPgErrorCode(error, RETRYABLE_PG_CODES)) {
        const delayMs = Math.min(50 * attempt, 200) + Math.floor(Math.random() * 25);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      throw error;
    } finally {
      client.release();
    }
  }
}
```

### 2. 下單扣庫存採用「條件式原子 `UPDATE`」

- `UPDATE inventory SET available = available - $2 WHERE product_id = $1 AND available >= $2 RETURNING available`。
- 在 PostgreSQL `READ COMMITTED` 隔離層級下，第二個併發交易會等待第一個交易釋放列鎖；第一個交易 commit 後，第二個交易會**重新評估 `WHERE available >= $2`**。若新庫存不足，直接更新 0 列並回傳 HTTP `409 insufficient_inventory`，既不超賣也不需要 `SERIALIZABLE` 重試。
- 後續若 `INSERT INTO order_items` 違反約束失敗，整筆交易 `ROLLBACK`，已扣的庫存自動恢復。

**[`src/catalog.ts`](../../src/catalog.ts)**：條件式扣庫存（`WHERE available >= $2`），扣庫存、建訂單、建明細都在同一個交易。

```ts
export async function createSingleItemOrder(
  database: CatalogDatabase,
  input: CreateOrder,
): Promise<CreateOrderResult> {
  return withTransaction(database, async (tx) => {
    const { rows: products } = await tx.query<{ id: number; priceCents: number }>(
      `SELECT id, price_cents AS "priceCents" FROM products WHERE id = $1`,
      [input.productId],
    );
    const product = products[0];
    if (!product) {
      return { outcome: "not_found" };
    }

    const { rows: updated } = await tx.query<{ available: number }>(
      `UPDATE inventory
       SET available = available - $2
       WHERE product_id = $1 AND available >= $2
       RETURNING available`,
      [input.productId, input.quantity],
    );
    if (updated.length === 0) {
      return { outcome: "insufficient_inventory" };
    }

    const { rows: insertedOrders } = await tx.query<{ id: number; userId: number; status: Order["status"] }>(
      `INSERT INTO orders (user_id) VALUES ($1) RETURNING id, user_id AS "userId", status`,
      [input.userId],
    );
    const createdOrder = insertedOrders[0];

    const { rows: insertedItems } = await tx.query<{ productId: number; quantity: number; unitPriceCents: number }>(
      `INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents)
       VALUES ($1, $2, $3, $4)
       RETURNING product_id AS "productId", quantity, unit_price_cents AS "unitPriceCents"`,
      [createdOrder.id, input.productId, input.quantity, product.priceCents],
    );

    return {
      outcome: "created",
      order: {
        id: createdOrder.id,
        userId: createdOrder.userId,
        status: createdOrder.status,
        items: insertedItems,
      },
    };
  });
}
```

**[`src/api.ts`](../../src/api.ts)**：庫存不足對應回傳 HTTP `409 Conflict`。

```ts
const authUser = getAuthUser(res);
const result = await createSingleItemOrder(database, {
  userId: authUser.id,
  productId: input.productId,
  quantity: input.quantity,
});
if (result.outcome === "not_found") {
  res.status(404).json({ error: "not_found" });
  return;
}
if (result.outcome === "insufficient_inventory") {
  res.status(409).json({ error: "insufficient_inventory" });
  return;
}
res.location(`/api/orders/${result.order.id}`).status(201).json(result.order);
```

### 3. 取消訂單採用 `SELECT ... FOR UPDATE`

- `POST /api/orders/:id/cancel` 先鎖住目標訂單列，驗證擁有者與 `status === 'pending'` 後才改為 `'cancelled'` 並加回庫存。第二個同時到達的取消請求在鎖釋放後會看到新狀態 `'cancelled'`，立即回 `409 order_not_cancellable`，徹底杜絕重複補庫存。

**[`src/catalog.ts`](../../src/catalog.ts)**：先鎖訂單列、檢查擁有者與狀態，再退庫存。

```ts
export async function cancelOrder(
  database: CatalogDatabase,
  orderId: number,
  userId: number,
): Promise<CancelOrderResult> {
  return withTransaction(database, async (tx) => {
    const { rows: locked } = await tx.query<{ id: number; userId: number; status: Order["status"] }>(
      `SELECT id, user_id AS "userId", status
       FROM orders
       WHERE id = $1
       FOR UPDATE`,
      [orderId],
    );
    const order = locked[0];
    if (!order) {
      return { outcome: "not_found" };
    }
    if (order.userId !== userId) {
      return { outcome: "forbidden" };
    }
    if (order.status !== "pending") {
      return { outcome: "not_cancellable" };
    }

    await tx.query("UPDATE orders SET status = 'cancelled' WHERE id = $1", [orderId]);

    const { rows: items } = await tx.query<{ productId: number; quantity: number; unitPriceCents: number }>(
      `SELECT product_id AS "productId", quantity, unit_price_cents AS "unitPriceCents"
       FROM order_items
       WHERE order_id = $1
       ORDER BY product_id`,
      [orderId],
    );

    for (const item of items) {
      await tx.query(
        `UPDATE inventory SET available = available + $2 WHERE product_id = $1`,
        [item.productId, item.quantity],
      );
    }

    return {
      outcome: "cancelled",
      order: {
        id: order.id,
        userId: order.userId,
        status: "cancelled",
        items,
      },
    };
  });
}
```

**[`src/api.ts`](../../src/api.ts)**：重複取消對應回傳 `409 order_not_cancellable`。

```ts
const authUser = getAuthUser(res);
const result = await cancelOrder(database, id, authUser.id);
if (result.outcome === "not_found") {
  res.status(404).json({ error: "not_found" });
  return;
}
if (result.outcome === "forbidden") {
  res.status(403).json({ error: "forbidden" });
  return;
}
if (result.outcome === "not_cancellable") {
  res.status(409).json({ error: "order_not_cancellable" });
  return;
}
res.json(result.order);
```

## 請求流程（兩個人同時搶庫存）

```mermaid
sequenceDiagram
    participant A as Session A (買 7)
    participant B as Session B (買 7)
    participant PG as PostgreSQL (stock=10)

    par 同時送出 POST /api/orders
        A->>PG: BEGIN; UPDATE inventory SET available=available-7 WHERE available>=7
        B->>PG: BEGIN; UPDATE inventory SET available=available-7 WHERE available>=7
    end
    Note over PG: A 取得 product_id=1 列鎖，B 等待列鎖
    A->>PG: INSERT orders + order_items; COMMIT (available=3)
    Note over PG: A 釋放列鎖，B 重估 WHERE available>=7 (3>=7 為 false)
    PG-->>B: 0 rows updated
    B->>PG: ROLLBACK
    PG-->>A: 201 Created (qty=7)
    PG-->>B: 409 Conflict (insufficient_inventory)
```

## 動手做實驗

使用 [階段 checkout](../stage-operations.md) 選擇 `stage-05`。正式 HTTP 服務隔離於 `127.0.0.1:3005`。由於併發鎖與隔離實驗必須透過**多條真實 PostgreSQL 連線**同時執行，本階段測試與實驗會建立獨立的 `stage_05_*` schema（設定 `Pool` 連線層級 `options: -c search_path=...`），結束後以 `DROP SCHEMA ... CASCADE` 完整清除。

### 先預測

先預測：商品初始庫存 `10`，兩個併發請求同時購買 `7` 件：
1. 基準（應用層先 `SELECT` 再 `UPDATE`）：兩邊各回什麼狀態碼？剩餘庫存與總賣出件數各是多少？
2. 階段 5（單一交易內條件式原子 `UPDATE`）：兩邊各回什麼狀態碼？剩餘庫存與總賣出件數各是多少？
3. 對同一筆已建立訂單同時送出兩個 `POST /api/orders/:id/cancel`，庫存會被補回 1 次還是 2 次？

### 啟動與驗證

```powershell
npm.cmd ci
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-install.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-db.ps1 start
npm.cmd run db:migrate
npm.cmd test
npm.cmd run test:stage-02
npm.cmd run test:stage-04
npm.cmd run test:stage-05
npm.cmd run experiment:stage-05
```

手動啟動與重設指令與階段 4 相同，HTTP 入口改為 `127.0.0.1:3005`，按 `Ctrl+C` 停止 HTTP，以 `scripts/stage-02-db.ps1 stop` 停止本機 PostgreSQL。

### 實測結果

2026-12-09，Windows x64、Node.js `v26.13.0`、PostgreSQL `17.12`。每組實驗皆以初始庫存 `10` 之獨立 schema 與多連線 `pg.Pool`（`max=20`）執行。

| 實驗情境 | 基準（Read-Modify-Write） | 階段 5（Transaction + Conditional `UPDATE` / `FOR UPDATE`） |
| --- | --- | --- |
| 2 併發下單 × 數量 7（庫存 10） | `[201, 201]`，賣出 14 件，剩餘 3（**超賣 4 件**） | `[201, 409]`，賣出 7 件，剩餘 3（**超賣 0 件**） |
| 2 併發取消同一筆 7 件訂單 | — | `[200, 409]`，庫存精準復原為 `10`（無重複補庫存） |
| 10 併發下單 × 數量 2（庫存 10） | — | `201` × 5、`409` × 5，剩餘庫存 `0` |
| 扣庫存後明細約束失敗 | — | HTTP `500`，整筆交易 `ROLLBACK`，庫存維持 `10`、新增訂單 `0` |
| `SERIALIZABLE` 雙寫衝突 | — | `withTransaction` 自動重試 `40001`，兩筆扣減皆正確落地（10 → 8） |

自動化測試結果：`npm test`（10/10）、`test:stage-02`（3/3）、`test:stage-04`（6/6）、`test:stage-05`（5/5）全數通過。限制：基準使用 barrier 決定性重現 Lost Update 視窗；單機單品熱點鎖競爭下的高 QPS 尾延遲（p95/p99）將於階段 6 透過壓測工具進一步量測。

## 替代方案與取捨

| 方案 | 優點 | 缺點與風險 | 適用時機 |
| --- | --- | --- | --- |
| **本階段：Conditional `UPDATE` + `FOR UPDATE`** | 鎖粒度為單列、延遲低、不需高頻重試、邏輯直覺。 | 多商品購物車時須依 `product_id` 排序鎖定，避免 deadlock。 | 高競爭熱點單品搶購、明確狀態機轉換（如取消訂單）。 |
| Optimistic Locking（`version` 欄位） | 讀取不持鎖，低衝突場景吞吐好。 | 高衝突搶購時大量請求失敗重試，浪費 CPU 與 DB 往返。 | 衝突率低、使用者編輯表單（如管理後台修改商品資訊）。 |
| `SERIALIZABLE` Isolation（SSI） | 連跨表 Write Skew 都能自動偵測保護，應用層不需手寫鎖。 | 衝突時拋 `40001`，呼叫端必須實作冪等重試，且效能開銷較高。 | 跨多表複雜不變量（例如「全店同時排班人數 >= 1」）。 |
| Redis 預扣庫存（Lua） | 將搶購流量擋在 RDBMS 之外，極高 TPS。 | 需處理 Redis 與 DB 最終一致、超時釋放與故障對帳。 | 瞬時萬級 QPS 秒殺活動（單體 PostgreSQL 撐不住時）。 |

### 技術決策紀錄（ADR 0005）

- **狀態**：已採用（階段 5）
- **決策**：下單扣庫存採用單一 PostgreSQL 交易內的條件式原子 `UPDATE inventory ... WHERE available >= $2`，取消訂單採用 `SELECT ... FOR UPDATE` 鎖定訂單列；在 `src/db.ts` 統一提供 `withTransaction` 管理單一 `PoolClient` 與 `40001`/`40P01` 重試。
- **理由**：相較應用層 Read-Modify-Write 完全消除 Lost Update 與超賣；相較全域 `SERIALIZABLE` 降低不必要的中止重試；相較導入外部鎖服務（如 Redlock）更單純且與資料本身同交易原子化。
- **取捨**：單一熱門商品極端高併發時會形成單列鎖排隊；後續多商品訂單需強制按 `product_id` 升冪加鎖以防 deadlock。

## 面試題

1. 在 PostgreSQL 預設的 `READ COMMITTED` 下，為何 `UPDATE inventory SET available = available - $2 WHERE product_id = $1 AND available >= $2` 能避免超賣，不需要把整個交易升到 `SERIALIZABLE`？它跟先 `SELECT` 再 `UPDATE` 的關鍵差異是什麼？
2. 假設一筆訂單可以同時買多個商品（例如訂單 A 買商品 1 與 2，訂單 B 買商品 2 與 1），直接逐筆 `UPDATE inventory` 可能引發什麼問題？你會如何從 SQL 或應用層避免？
3. 樂觀鎖（`WHERE version = $v`）與悲觀鎖（`SELECT ... FOR UPDATE`）在「冷門商品偶爾修改」與「熱門商品 1000 人同時搶 10 件」兩種場景下，各自的資料庫負載與失敗率表現如何？
4. 如果 `BEGIN` 到 `COMMIT` 之間插入了一個外部 HTTP 呼叫（例如打第三方金流 API 耗時 2 秒），會對 PostgreSQL 連線池與列鎖造成什麼災難？應該怎麼解耦？（預告階段 9–10）
5. `SERIALIZABLE` 交易遇到 `40001` 重試時，若交易內包含寄信或呼叫外部付款 API，重試會帶來什麼副作用？

## 學習檢核

- [ ] 畫出兩個 session 同時讀 `available = 10` 各買 7 件的時間線，標出基準版為何賣出 14 件而階段 5 只賣出 7 件。
- [ ] 解釋為何在 `node-postgres` 不可用 `pool.query("BEGIN")` 搭配 `pool.query("UPDATE ...")`。
- [ ] 觸發 `order_items` 寫入失敗，確認先前扣掉的 `inventory.available` 是否隨交易 `ROLLBACK` 復原。
- [ ] 解釋若把取消訂單的 `SELECT ... FOR UPDATE` 拿掉，兩個併發 cancel 請求會發生什麼事。

## 原始檔案

想自己改程式或看完整內容時再開，建議在 `stage-05` 的 worktree 檢視。

- [`src/db.ts`](../../src/db.ts)：`openDatabase`、`withTransaction`
- [`src/catalog.ts`](../../src/catalog.ts)：`createSingleItemOrder`、`cancelOrder`
- [`src/api.ts`](../../src/api.ts)：`POST /orders`、`POST /orders/:id/cancel`

關鍵檔案：[`src/db.ts`](../../src/db.ts)、[`src/catalog.ts`](../../src/catalog.ts)、[`src/api.ts`](../../src/api.ts)、[`src/openapi.ts`](../../src/openapi.ts)。

**參考來源**：[PostgreSQL Transaction Isolation](https://www.postgresql.org/docs/17/transaction-iso.html) · [PostgreSQL Explicit Locking](https://www.postgresql.org/docs/17/explicit-locking.html) · [node-postgres Transactions](https://node-postgres.com/features/transactions)
