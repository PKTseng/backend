import assert from "node:assert/strict";
import { test } from "node:test";
import { createSession } from "../dist/auth.js";
import { withConcurrentSchema } from "../experiments/stage-05-baseline.mjs";
import { withStage05Server, loginToken } from "../experiments/stage-05-concurrency.mjs";
import { STAGE05_ADA } from "../experiments/stage-05-baseline.mjs";

test("GET /api/orders filters by status and rejects invalid status values", async () => {
  await withStage05Server(async (baseUrl, pool) => {
    const token = await loginToken(baseUrl, STAGE05_ADA);
    const createdResp = await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ productId: 1, quantity: 1 }),
    });
    assert.equal(createdResp.status, 201);
    const created = await createdResp.json();

    await fetch(`${baseUrl}/api/orders/${created.id}/cancel`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });

    const pendingResp = await fetch(`${baseUrl}/api/orders?status=pending`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(pendingResp.status, 200);
    const pendingBody = await pendingResp.json();
    assert.ok(pendingBody.items.every((o) => o.status === "pending"));
    assert.equal(pendingBody.items.length, 1);

    const cancelledResp = await fetch(`${baseUrl}/api/orders?status=cancelled`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(cancelledResp.status, 200);
    const cancelledBody = await cancelledResp.json();
    assert.equal(cancelledBody.items.length, 1);
    assert.equal(cancelledBody.items[0].id, created.id);

    const invalidResp = await fetch(`${baseUrl}/api/orders?status=shipped`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(invalidResp.status, 400);
    assert.deepEqual(await invalidResp.json(), { error: "invalid_request" });

    const specResp = await fetch(`${baseUrl}/openapi.json`);
    const spec = await specResp.json();
    const statusParam = spec.paths["/api/orders"].get.parameters.find((p) => p.name === "status");
    assert.ok(statusParam);
    assert.deepEqual(statusParam.schema.enum, ["pending", "paid", "cancelled"]);

    // Verify migration created expected indexes on orders
    const { rows: idxRows } = await pool.query(`
      SELECT indexname FROM pg_indexes
      WHERE schemaname = current_schema() AND tablename = 'orders'
    `);
    const names = idxRows.map((r) => r.indexname);
    assert.ok(names.includes("orders_user_id_id_idx"));
    assert.ok(names.includes("orders_user_id_status_id_idx"));
  });
});

test("composite index switches orders lookup plan from Seq Scan to Index Scan on 10,000 rows", async () => {
  await withConcurrentSchema(async (pool) => {
    await pool.query(`
      INSERT INTO users (email)
      SELECT 'plan' || g || '@example.test' FROM generate_series(3, 200) AS g
    `);
    await pool.query(`
      INSERT INTO orders (user_id, status)
      SELECT 1 + (g % 200), (ARRAY['pending','paid','cancelled'])[1 + (g % 3)]
      FROM generate_series(1, 10000) AS g
    `);
    const session = await createSession(pool, 42);
    assert.ok(session.token);

    const query = `
      EXPLAIN (FORMAT JSON)
      SELECT id, user_id, status FROM orders
      WHERE user_id = $1 AND status = $2 AND id > $3
      ORDER BY id LIMIT $4
    `;

    await pool.query("DROP INDEX orders_user_id_id_idx");
    await pool.query("DROP INDEX orders_user_id_status_id_idx");
    await pool.query("ANALYZE orders");
    const { rows: beforeRows } = await pool.query(query, [42, "pending", 0, 21]);
    const beforePlanText = JSON.stringify(beforeRows[0]["QUERY PLAN"]);
    assert.match(beforePlanText, /"Node Type":"Seq Scan"/);

    await pool.query("CREATE INDEX orders_user_id_status_id_idx ON orders (user_id, status, id)");
    await pool.query("ANALYZE orders");
    const { rows: afterRows } = await pool.query(query, [42, "pending", 0, 21]);
    const afterPlanText = JSON.stringify(afterRows[0]["QUERY PLAN"]);
    assert.match(afterPlanText, /"Index Name":"orders_user_id_status_id_idx"/);
  }, "06");
});
