import type { Pool } from "pg";

export type CatalogDatabase = Pick<Pool, "query">;

type Product = {
  id: number;
  sku: string;
  name: string;
  priceCents: number;
  available: number;
};

type Order = {
  id: number;
  userId: number;
  status: "pending" | "paid" | "cancelled";
  items: { productId: number; quantity: number; unitPriceCents: number }[];
};

export type CreateOrder = { userId: number; productId: number; quantity: number };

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

export async function listUserOrders(database: CatalogDatabase, userId: number, afterId: number, limit: number) {
  const { rows } = await database.query<Order>(`
    SELECT o.id, o.user_id AS "userId", o.status,
           COALESCE(
             json_agg(json_build_object(
               'productId', i.product_id, 'quantity', i.quantity, 'unitPriceCents', i.unit_price_cents
             ) ORDER BY i.product_id) FILTER (WHERE i.product_id IS NOT NULL), '[]'::json
           ) AS items
    FROM orders o
    LEFT JOIN order_items i ON i.order_id = o.id
    WHERE o.user_id = $1 AND o.id > $2
    GROUP BY o.id
    ORDER BY o.id
    LIMIT $3
  `, [userId, afterId, limit + 1]);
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

export async function createSingleItemOrder(database: CatalogDatabase, input: CreateOrder) {
  const { rows } = await database.query<Order>(`
    WITH candidate AS (
      SELECT u.id AS user_id, p.id AS product_id, p.price_cents
      FROM users u CROSS JOIN products p
      WHERE u.id = $1 AND p.id = $2
    ), inserted_order AS (
      INSERT INTO orders (user_id)
      SELECT user_id FROM candidate
      RETURNING id, user_id, status
    ), inserted_item AS (
      INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents)
      SELECT o.id, c.product_id, $3, c.price_cents
      FROM inserted_order o CROSS JOIN candidate c
      RETURNING order_id, product_id, quantity, unit_price_cents
    )
    SELECT o.id, o.user_id AS "userId", o.status,
           json_build_array(json_build_object(
             'productId', i.product_id, 'quantity', i.quantity, 'unitPriceCents', i.unit_price_cents
           )) AS items
    FROM inserted_order o JOIN inserted_item i ON i.order_id = o.id
  `, [input.userId, input.productId, input.quantity]);
  return rows[0];
}
