import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { createApp } from "../dist/app.js";
import { createRabbitPublisher, startNotificationWorker } from "../dist/queue.js";
import { STAGE05_ADA, withConcurrentSchema } from "../experiments/stage-05-baseline.mjs";
import { loginToken } from "../experiments/stage-05-concurrency.mjs";

test("POST /api/orders publishes to RabbitMQ and worker persists notification asynchronously", async () => {
  await withConcurrentSchema(async (pool) => {
    const queue = `test09.async.${randomUUID().slice(0, 8)}`;
    const publisher = await createRabbitPublisher({ queue });
    const server = createServer(createApp(pool, { notificationPublisher: publisher }));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    let processedResolve;
    const processed = new Promise((r) => { processedResolve = r; });
    const worker = await startNotificationWorker(pool, {
      queue,
      simulatedDelayMs: 5,
      onDelivery(event) { processedResolve(event); },
    });

    try {
      const token = await loginToken(baseUrl, STAGE05_ADA);
      const resp = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ productId: 1, quantity: 1 }),
      });
      assert.equal(resp.status, 201);
      const created = await resp.json();

      const delivered = await processed;
      assert.equal(delivered.orderId, created.id);
      assert.equal(delivered.eventId, `order-created:${created.id}`);

      const { rows } = await pool.query("SELECT event_id, order_id, status FROM notifications WHERE order_id = $1", [created.id]);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].status, "sent");
    } finally {
      await worker.stop();
      await publisher.close();
      server.close();
      await once(server, "close");
    }
  }, "09");
});

test("worker crash before ACK triggers RabbitMQ redelivery and DB primary key deduplicates side effect", async () => {
  await withConcurrentSchema(async (pool) => {
    const queue = `test09.redeliver.${randomUUID().slice(0, 8)}`;
    const publisher = await createRabbitPublisher({ queue });
    await publisher.publishOrderCreated({
      eventId: "order-created:crash-1",
      orderId: 1,
      userId: 1,
      createdAt: new Date().toISOString(),
    });

    let firstResolve;
    const firstSeen = new Promise((r) => { firstResolve = r; });
    const worker1 = await startNotificationWorker(pool, {
      queue,
      simulatedDelayMs: 5,
      crashBeforeAckPredicate: () => true,
      onDelivery(_evt, info) { firstResolve(info); },
    });
    const info1 = await firstSeen;
    assert.equal(info1.redelivered, false);
    assert.equal(info1.deduplicated, false);
    await new Promise((r) => setTimeout(r, 150));

    let secondResolve;
    const secondSeen = new Promise((r) => { secondResolve = r; });
    const worker2 = await startNotificationWorker(pool, {
      queue,
      simulatedDelayMs: 5,
      onDelivery(_evt, info) { secondResolve(info); },
    });
    const info2 = await secondSeen;
    assert.equal(info2.redelivered, true);
    assert.equal(info2.deduplicated, true);
    assert.equal(worker1.stats().providerCalls + worker2.stats().providerCalls, 1);

    const { rows: [{ count }] } = await pool.query(
      "SELECT count(*)::int AS count FROM notifications WHERE event_id = 'order-created:crash-1'",
    );
    assert.equal(count, 1);

    await worker2.stop();
    await publisher.close();
  }, "09");
});
