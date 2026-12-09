import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { performance } from "node:perf_hooks";
import { createApp } from "../dist/app.js";
import { createRabbitPublisher, startNotificationWorker } from "../dist/queue.js";
import { STAGE05_ADA, withConcurrentSchema } from "./stage-05-baseline.mjs";
import { loginToken } from "./stage-05-concurrency.mjs";

function percentile(sorted, p) {
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[Math.max(0, idx)].toFixed(2));
}

async function waitForCount(pool, expected, timeoutMs = 10000) {
  const start = performance.now();
  while (performance.now() - start < timeoutMs) {
    const { rows: [{ count }] } = await pool.query("SELECT count(*)::int AS count FROM notifications");
    if (count >= expected) return Number((performance.now() - start).toFixed(0));
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`Timed out waiting for ${expected} notifications`);
}

await withConcurrentSchema(async (pool) => {
  await pool.query("UPDATE inventory SET available = 100 WHERE product_id = 1");
  const { rows: [{ server_version: postgres }] } = await pool.query("SHOW server_version");
  const queueName = `stage09.exp.${randomUUID().slice(0, 8)}`;
  const simulatedNotificationDelayMs = 120;

  // 1. Baseline: synchronous inline 120ms notification during POST /api/orders
  const syncServer = createServer(createApp(pool, {
    async syncNotificationHandler(orderId, userId) {
      await new Promise((r) => setTimeout(r, simulatedNotificationDelayMs));
      await pool.query(
        `INSERT INTO notifications (event_id, order_id, user_id, channel, status)
         VALUES ($1, $2, $3, 'email', 'sent') ON CONFLICT (event_id) DO NOTHING`,
        [`sync-order:${orderId}`, orderId, userId],
      );
    },
  }));
  syncServer.listen(0, "127.0.0.1");
  await once(syncServer, "listening");
  const syncUrl = `http://127.0.0.1:${syncServer.address().port}`;
  const token = await loginToken(syncUrl, STAGE05_ADA);

  const syncLatencies = [];
  for (let i = 0; i < 12; i++) {
    const t0 = performance.now();
    const r = await fetch(`${syncUrl}/api/orders`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ productId: 1, quantity: 1 }),
    });
    await r.text();
    syncLatencies.push(performance.now() - t0);
  }
  syncLatencies.sort((a, b) => a - b);
  syncServer.close();
  await once(syncServer, "close");

  // 2. Stage 09: RabbitMQ async publish + background worker
  await pool.query("TRUNCATE notifications");
  const publisher = await createRabbitPublisher({ queue: queueName });
  const asyncServer = createServer(createApp(pool, { notificationPublisher: publisher }));
  asyncServer.listen(0, "127.0.0.1");
  await once(asyncServer, "listening");
  const asyncUrl = `http://127.0.0.1:${asyncServer.address().port}`;

  const asyncLatencies = [];
  for (let i = 0; i < 12; i++) {
    const t0 = performance.now();
    const r = await fetch(`${asyncUrl}/api/orders`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ productId: 1, quantity: 1 }),
    });
    await r.text();
    asyncLatencies.push(performance.now() - t0);
  }
  asyncLatencies.sort((a, b) => a - b);

  const drainWorker = await startNotificationWorker(pool, {
    queue: queueName,
    simulatedDelayMs: simulatedNotificationDelayMs,
  });
  const drainMs = await waitForCount(pool, 12);
  const drainStats = drainWorker.stats();
  await drainWorker.stop();

  // 3. Worker crash-before-ACK -> RabbitMQ redelivery -> Idempotent deduplication
  await pool.query("TRUNCATE notifications");
  const crashQueue = `stage09.crash.${randomUUID().slice(0, 8)}`;
  const crashPub = await createRabbitPublisher({ queue: crashQueue });
  await crashPub.publishOrderCreated({
    eventId: "order-created:dedup-test-1",
    orderId: 1,
    userId: 1,
    createdAt: new Date().toISOString(),
  });

  let crashedResolve;
  const crashedPromise = new Promise((r) => { crashedResolve = r; });
  const crashingWorker = await startNotificationWorker(pool, {
    queue: crashQueue,
    simulatedDelayMs: 10,
    crashBeforeAckPredicate: () => true,
    onDelivery() { crashedResolve(); },
  });
  await crashedPromise;
  await new Promise((r) => setTimeout(r, 200));
  const firstWorkerStats = crashingWorker.stats();

  let secondDoneResolve;
  const secondDone = new Promise((r) => { secondDoneResolve = r; });
  const recoveredWorker = await startNotificationWorker(pool, {
    queue: crashQueue,
    simulatedDelayMs: 10,
    onDelivery(_evt, info) { secondDoneResolve(info); },
  });
  const secondDeliveryInfo = await secondDone;
  await new Promise((r) => setTimeout(r, 100));
  const secondWorkerStats = recoveredWorker.stats();
  await recoveredWorker.stop();
  await crashPub.close();

  const { rows: [{ count: storedNotifications }] } = await pool.query(
    "SELECT count(*)::int AS count FROM notifications WHERE event_id = 'order-created:dedup-test-1'",
  );

  await publisher.close();
  asyncServer.close();
  await once(asyncServer, "close");

  console.log(JSON.stringify({
    date: new Date().toISOString().slice(0, 10),
    node: process.version,
    postgres,
    rabbitmq: "rabbitmq-server 4.4.1 (WSL2 Alpine 127.0.0.1:5679)",
    simulatedNotificationDelayMs,
    samplesPerMode: 12,
    syncBaseline: {
      apiP50Ms: percentile(syncLatencies, 50),
      apiP95Ms: percentile(syncLatencies, 95),
    },
    asyncRabbitMQ: {
      apiP50Ms: percentile(asyncLatencies, 50),
      apiP95Ms: percentile(asyncLatencies, 95),
      workerDrainTimeMs: drainMs,
      workerStats: drainStats,
    },
    crashBeforeAckAndDeduplication: {
      totalDeliveriesAcrossWorkers: firstWorkerStats.deliveries + secondWorkerStats.deliveries,
      redeliveredFlagOnSecondWorker: secondDeliveryInfo.redelivered,
      deduplicatedOnSecondWorker: secondDeliveryInfo.deduplicated,
      totalProviderCalls: firstWorkerStats.providerCalls + secondWorkerStats.providerCalls,
      storedNotificationRows: storedNotifications,
    },
  }, null, 2));
}, "09");
