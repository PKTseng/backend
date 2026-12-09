INSERT INTO users (email) VALUES ('ada@example.test');
INSERT INTO products (sku, name, price_cents) VALUES ('MUG-01', 'Lab Mug', 350);
INSERT INTO inventory (product_id, available)
SELECT id, 10 FROM products WHERE sku = 'MUG-01';
INSERT INTO orders (user_id)
SELECT id FROM users WHERE email = 'ada@example.test';
INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents)
SELECT o.id, p.id, 2, p.price_cents
FROM orders o JOIN users u ON u.id = o.user_id
CROSS JOIN products p
WHERE u.email = 'ada@example.test' AND p.sku = 'MUG-01';
