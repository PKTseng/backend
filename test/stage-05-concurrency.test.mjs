import assert from "node:assert/strict";
import { test } from "node:test";
import { withTransaction } from "../dist/db.js";
import { STAGE05_ADA, STAGE05_BOB, withConcurrentSchema } from "../experiments/stage-05-baseline.mjs";
import { loginToken, withStage05Server } from "../experiments/stage-05-concurrency.mjs";

test("two concurrent orders for 7 units against 10 stock allow exactly one and preserve invariant", async () => {
  await withStage05Server(async (baseUrl, pool) => {
    const adaToken = await loginToken(baseUrl, STAGE05_ADA);
    const bobToken = await loginToken(baseUrl, STAGE05_BOB);

    const responses = await Promise.all([
      fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adaToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ productId: 1, quantity: 7 }),
      }),
      fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { Authorization: `Bearer ${bobToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ productId: 1, quantity: 7 }),
      }),
    ]);

    const statuses = responses.map((r) => r.status).sort();
    assert.deepEqual(statuses, [201, 409]);
    const bodies = await Promise.all(responses.map((r) => r.json()));
    assert.ok(bodies.some((b) => b.error === "insufficient_inventory"));

    const { rows: [state] } = await pool.query(`
      SELECT
        (SELECT available FROM inventory WHERE product_id = 1) AS available,
        (SELECT count(*)::int FROM orders WHERE id > 1) AS new_orders,
        (SELECT COALESCE(sum(quantity), 0)::int FROM order_items WHERE order_id > 1) AS sold_qty
    `);
    assert.deepEqual(state, { available: 3, new_orders: 1, sold_qty: 7 });
  });
});

test("ten concurrent orders for 2 units against 10 stock sell exactly 5 orders and leave 0 stock", async () => {
  await withStage05Server(async (baseUrl, pool) => {
    const adaToken = await loginToken(baseUrl, STAGE05_ADA);
    const bobToken = await loginToken(baseUrl, STAGE05_BOB);

    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        fetch(`${baseUrl}/api/orders`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${idx % 2 === 0 ? adaToken : bobToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ productId: 1, quantity: 2 }),
        }),
      ),
    );
    const created = responses.filter((r) => r.status === 201).length;
    const conflicts = responses.filter((r) => r.status === 409).length;
    await Promise.all(responses.map((r) => r.body?.cancel()));
    assert.equal(created, 5);
    assert.equal(conflicts, 5);

    const { rows: [state] } = await pool.query(`
      SELECT
        (SELECT available FROM inventory WHERE product_id = 1) AS available,
        (SELECT count(*)::int FROM orders WHERE id > 1) AS new_orders
    `);
    assert.deepEqual(state, { available: 0, new_orders: 5 });
  });
});

test("failure after inventory deduction rolls back inventory and leaves zero partial orders", async () => {
  await withStage05Server(async (baseUrl, pool) => {
    const adaToken = await loginToken(baseUrl, STAGE05_ADA);
    await pool.query("ALTER TABLE order_items ADD CHECK (quantity <> 4)");

    const response = await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adaToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ productId: 1, quantity: 4 }),
    });
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: "internal_error" });

    const { rows: [state] } = await pool.query(`
      SELECT
        (SELECT available FROM inventory WHERE product_id = 1) AS available,
        (SELECT count(*)::int FROM orders WHERE id > 1) AS new_orders
    `);
    assert.deepEqual(state, { available: 10, new_orders: 0 });
  });
});

test("concurrent cancel requests use FOR UPDATE to restore inventory exactly once", async () => {
  await withStage05Server(async (baseUrl, pool) => {
    const adaToken = await loginToken(baseUrl, STAGE05_ADA);
    const bobToken = await loginToken(baseUrl, STAGE05_BOB);

    const createResp = await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adaToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ productId: 1, quantity: 6 }),
    });
    assert.equal(createResp.status, 201);
    const created = await createResp.json();

    const forbiddenCancel = await fetch(`${baseUrl}/api/orders/${created.id}/cancel`, {
      method: "POST",
      headers: { Authorization: `Bearer ${bobToken}` },
    });
    assert.equal(forbiddenCancel.status, 403);

    const cancelPair = await Promise.all([
      fetch(`${baseUrl}/api/orders/${created.id}/cancel`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adaToken}` },
      }),
      fetch(`${baseUrl}/api/orders/${created.id}/cancel`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adaToken}` },
      }),
    ]);
    assert.deepEqual(cancelPair.map((r) => r.status).sort(), [200, 409]);
    await Promise.all(cancelPair.map((r) => r.body?.cancel()));

    const { rows: [state] } = await pool.query(`
      SELECT
        (SELECT available FROM inventory WHERE product_id = 1) AS available,
        (SELECT status FROM orders WHERE id = $1) AS status
    `, [created.id]);
    assert.deepEqual(state, { available: 10, status: "cancelled" });
  });
});

test("withTransaction automatically retries SERIALIZABLE 40001 write-skew conflicts", async () => {
  await withConcurrentSchema(async (pool) => {
    let attemptsA = 0;
    let attemptsB = 0;
    let firstReadCount = 0;
    let releaseFirstReads;
    const bothRead = new Promise((resolve) => {
      releaseFirstReads = resolve;
    });

    const runSerializable = (incAttempt) =>
      withTransaction(
        pool,
        async (tx) => {
          const attempt = incAttempt();
          const { rows: [{ available }] } = await tx.query("SELECT available FROM inventory WHERE product_id = 1");
          if (attempt === 1) {
            firstReadCount++;
            if (firstReadCount >= 2) releaseFirstReads();
            await bothRead;
          }
          await tx.query("UPDATE inventory SET available = $1 WHERE product_id = 1", [available - 1]);
          return attempt;
        },
        { isolationLevel: "SERIALIZABLE", maxRetries: 5 },
      );

    const results = await Promise.all([
      runSerializable(() => ++attemptsA),
      runSerializable(() => ++attemptsB),
    ]);

    const { rows: [{ available }] } = await pool.query("SELECT available FROM inventory WHERE product_id = 1");
    assert.equal(available, 8);
    assert.ok(Math.max(...results) >= 2, `Expected at least one SERIALIZABLE retry, got attempts ${results}`);
  });
});
