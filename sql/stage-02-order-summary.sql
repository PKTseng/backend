SELECT o.id AS order_id, u.email, p.sku, i.quantity,
       i.quantity * i.unit_price_cents AS line_total_cents
FROM orders o
JOIN users u ON u.id = o.user_id
JOIN order_items i ON i.order_id = o.id
JOIN products p ON p.id = i.product_id
WHERE o.id = $1;
