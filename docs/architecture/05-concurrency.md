# 階段 5 · 併發與資料一致性架構

## 功能與非功能需求

| 操作 | 契約與一致性保證 |
| --- | --- |
| `POST /api/orders` | 需登入；同一 PostgreSQL 交易內原子扣庫存並建立訂單與明細。庫存不足回 `409 insufficient_inventory`，任意步驟失敗整筆交易 `ROLLBACK`。 |
| `POST /api/orders/:id/cancel` | 需登入 + 擁有者；以 `SELECT ... FOR UPDATE` 鎖定訂單，僅允許 `pending` 轉 `cancelled` 並補回庫存。非本人 `403`，非 `pending` 回 `409 order_not_cancellable`。 |

非功能需求：本機入口 `127.0.0.1:3005`；嚴守庫存不變量 `initial_inventory = remaining_inventory + sum(active_order_items.quantity)`；零超賣、零負庫存、零重複補庫存；連線池支援 `withTransaction` 與 `40001`/`40P01` 重試。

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

關鍵檔案：[`src/db.ts`](../../src/db.ts)、[`src/catalog.ts`](../../src/catalog.ts)、[`src/api.ts`](../../src/api.ts)、[`src/openapi.ts`](../../src/openapi.ts)。
