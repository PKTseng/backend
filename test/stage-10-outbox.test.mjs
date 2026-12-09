import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { createApp } from "../dist/app.js";
import { relayOutboxBatch, startPaymentConsumer } from "../dist/outbox.js";
import { STAGE05_ADA, withConcurrentSchema } from "../experiments/stage-05-baseline.mjs";
import { loginToken } from "../experiments/stage-05-concurrency.mjs";

test("Idempotency-Key deduplicates retried POST /api/orders and protects inventory", async () => {
  await withConcurrentSchema(async (pool) => {
    const server = createServer(createApp(pool));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    try {
      const token = await loginToken(baseUrl, STAGE05_ADA);
      const key = `idem-${randomUUID().slice(0, 8)}`;

      const r1 = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Idempotency-Key": key },
        body: JSON.stringify({ productId: 1, quantity: 4 }),
      });
      assert.equal(r1.status, 201);
      assert.equal(r1.headers.get("x-idempotent-replay"), null);
      const order1 = await r1.json();

      const r2 = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Idempotency-Key": key },
        body: JSON.stringify({ productId: 1, quantity: 4 }),
      });
      assert.equal(r2.status, 201);
      assert.equal(r2.headers.get("x-idempotent-replay"), "true");
      assert.deepEqual(await r2.json(), order1);

      const { rows: [{ available }] } = await pool.query("SELECT available FROM inventory WHERE product_id = 1");
      assert.equal(available, 6);
    } finally {
      server.close();
      await once(server, "close");
    }
  }, "10");
});

test("Transactional Outbox survives relay crash, deduplicates redelivery, and settles payment", async () => {
  await withConcurrentSchema(async (pool) => {
    const queue = `test10.outbox.${randomUUID().slice(0, 8)}`;
    const server = createServer(createApp(pool));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    const seen = [];
    const consumer = await startPaymentConsumer(pool, {
      queue,
      onProcessed(_evt, outcome) { seen.push(outcome); },
    });

    try {
      const token = await loginToken(baseUrl, STAGE05_ADA);
      const order = await (await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ productId: 1, quantity: 2 }),
      })).json();

      const payResp = await fetch(`${baseUrl}/api/orders/${order.id}/pay`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(payResp.status, 202);

      // First relay crashes after publish before marking published_at -> triggers duplicate event on second relay
      const firstRelay = await relayOutboxBatch(pool, { queue, crashBeforeMarkPublished: true });
      assert.equal(firstRelay.relayed, 1);
      assert.equal(firstRelay.crashedBeforeMark, true);

      const secondRelay = await relayOutboxBatch(pool, { queue });
      assert.equal(secondRelay.relayed, 1);

      // Wait until consumer processes both deliveries
      for (let i = 0; i < 40 && seen.length < 2; i++) {
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.deepEqual(seen, ["succeeded", "deduplicated"]);

      const { rows: [state] } = await pool.query(
        `SELECT o.status, (SELECT count(*)::int FROM payments p WHERE p.order_id = o.id) AS payments
         FROM orders o WHERE o.id = $1`,
        [order.id],
      );
      assert.deepEqual(state, { status: "paid", payments: 1 });
    } finally {
      await consumer.stop();
      server.close();
      await once(server, "close");
    }
  }, "10");
});

test("payment failure triggers Saga compensation cancelling order and restoring inventory", async () => {
  await withConcurrentSchema(async (pool) => {
    const queue = `test10.comp.${randomUUID().slice(0, 8)}`;
    const server = createServer(createApp(pool));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    let compDoneResolve;
    const compDone = new Promise((r) => { compDoneResolve = r; });
    const consumer = await startPaymentConsumer(pool, {
      queue,
      onProcessed(_evt, outcome) { if (outcome === "compensated") compDoneResolve(); },
    });

    try {
      const token = await loginToken(baseUrl, STAGE05_ADA);
      const order = await (await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ productId: 1, quantity: 5 }),
      })).json();

      const { rows: [{ available: reserved }] } = await pool.query("SELECT available FROM inventory WHERE product_id = 1");
      assert.equal(reserved, 5);

      const payResp = await fetch(`${baseUrl}/api/orders/${order.id}/pay?simulateFailure=true`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(payResp.status, 202);

      await relayOutboxBatch(pool, { queue });
      await compDone;

      const { rows: [state] } = await pool.query(
        `SELECT o.status,
                (SELECT status FROM payments WHERE order_id = o.id) AS payment_status,
                (SELECT available FROM inventory WHERE product_id = 1) AS available
         FROM orders o WHERE o.id = $1`,
        [order.id],
      );
      assert.deepEqual(state, { status: "cancelled", payment_status: "failed", available: 10 });
    } finally {
      await consumer.stop();
      server.close();
      await once(server, "close");
    }
  }, "10");
});
