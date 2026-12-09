import { withTransaction, type Database } from "./db.js";

export type CatalogDatabase = Database;

export type Product = {
  id: number;
  sku: string;
  name: string;
  priceCents: number;
  available: number;
};

export type Order = {
  id: number;
  userId: number;
  status: "pending" | "paid" | "cancelled";
  items: { productId: number; quantity: number; unitPriceCents: number }[];
};

export type CreateOrder = {
  userId: number;
  productId: number;
  quantity: number;
  idempotencyKey?: string;
};

export type CreateOrderResult =
  | { outcome: "created"; order: Order; replayed: boolean }
  | { outcome: "not_found" }
  | { outcome: "insufficient_inventory" };

export type CancelOrderResult =
  | { outcome: "cancelled"; order: Order }
  | { outcome: "not_found" }
  | { outcome: "forbidden" }
  | { outcome: "not_cancellable" };

export async function listProducts(database: CatalogDatabase, afterId: number, limit: number) {
  const { rows } = await database.query<Product>(`
    SELECT p.id, p.sku, p.name, p.price_cents AS "priceCents",
           COALESCE(i.available, 0) AS available
    FROM products p
    LEFT JOIN inventory i ON i.product_id = p.id
    WHERE p.id > $1
    ORDER BY p.id
    LIMIT $2
  `, [afterId, limit + 1]);
  const items = rows.slice(0, limit);
  const nextAfterId = rows.length > limit ? items[items.length - 1].id : null;
  return { items, nextAfterId };
}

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

export type OrderStatus = Order["status"];

export async function listUserOrders(
  database: CatalogDatabase,
  userId: number,
  afterId: number,
  limit: number,
  status?: OrderStatus,
) {
  const params: unknown[] = [userId, afterId, limit + 1];
  const statusFilter = status ? (params.push(status), `AND o.status = $${params.length}`) : "";
  const { rows } = await database.query<Order>(`
    WITH page_orders AS (
      SELECT o.id, o.user_id, o.status
      FROM orders o
      WHERE o.user_id = $1 ${statusFilter} AND o.id > $2
      ORDER BY o.id
      LIMIT $3
    )
    SELECT o.id, o.user_id AS "userId", o.status,
           COALESCE(
             json_agg(json_build_object(
               'productId', i.product_id, 'quantity', i.quantity, 'unitPriceCents', i.unit_price_cents
             ) ORDER BY i.product_id) FILTER (WHERE i.product_id IS NOT NULL), '[]'::json
           ) AS items
    FROM page_orders o
    LEFT JOIN order_items i ON i.order_id = o.id
    GROUP BY o.id, o.user_id, o.status
    ORDER BY o.id
  `, params);
  const items = rows.slice(0, limit);
  const nextAfterId = rows.length > limit ? items[items.length - 1].id : null;
  return { items, nextAfterId };
}

export async function getOrder(database: CatalogDatabase, id: number) {
  const { rows } = await database.query<Order>(`
    SELECT o.id, o.user_id AS "userId", o.status,
           COALESCE(
             json_agg(json_build_object(
               'productId', i.product_id, 'quantity', i.quantity, 'unitPriceCents', i.unit_price_cents
             ) ORDER BY i.product_id) FILTER (WHERE i.product_id IS NOT NULL), '[]'::json
           ) AS items
    FROM orders o
    LEFT JOIN order_items i ON i.order_id = o.id
    WHERE o.id = $1
    GROUP BY o.id
  `, [id]);
  return rows[0];
}

export async function createSingleItemOrder(
  database: CatalogDatabase,
  input: CreateOrder,
): Promise<CreateOrderResult> {
  return withTransaction(database, async (tx) => {
    if (input.idempotencyKey) {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext($1), $2)", [input.idempotencyKey, input.userId]);
      const { rows: existing } = await tx.query<{ responseBody: Order }>(
        `SELECT response_body AS "responseBody"
         FROM idempotency_keys
         WHERE user_id = $1 AND idempotency_key = $2`,
        [input.userId, input.idempotencyKey],
      );
      if (existing[0]) {
        return { outcome: "created", order: existing[0].responseBody, replayed: true };
      }
    }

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

    const order: Order = {
      id: createdOrder.id,
      userId: createdOrder.userId,
      status: createdOrder.status,
      items: insertedItems,
    };

    if (input.idempotencyKey) {
      await tx.query(
        `INSERT INTO idempotency_keys (user_id, idempotency_key, order_id, response_body)
         VALUES ($1, $2, $3, $4::jsonb)`,
        [input.userId, input.idempotencyKey, order.id, JSON.stringify(order)],
      );
    }

    return { outcome: "created", order, replayed: false };
  });
}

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
