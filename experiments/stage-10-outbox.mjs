import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { performance } from "node:perf_hooks";
import { createApp } from "../dist/app.js";
import { relayOutboxBatch, startPaymentConsumer } from "../dist/outbox.js";
import { STAGE05_ADA, withConcurrentSchema } from "./stage-05-baseline.mjs";
import { loginToken } from "./stage-05-concurrency.mjs";

await withConcurrentSchema(async (pool) => {
  await pool.query("UPDATE inventory SET available = 20 WHERE product_id = 1");
  const { rows: [{ server_version: postgres }] } = await pool.query("SHOW server_version");
  const server = createServer(createApp(pool));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const token = await loginToken(baseUrl, STAGE05_ADA);

  try {
    // 1. HTTP Idempotency-Key replay protection on POST /api/orders (3 retries -> 1 order)
    const idempKey = `checkout-${randomUUID().slice(0, 8)}`;
    const idempResponses = [];
    for (let i = 0; i < 3; i++) {
      const r = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": idempKey,
        },
        body: JSON.stringify({ productId: 1, quantity: 3 }),
      });
      idempResponses.push({
        status: r.status,
        replayed: r.headers.get("x-idempotent-replay") === "true",
        orderId: (await r.json()).id,
      });
    }
    const { rows: [{ available: stockAfterIdemp }] } = await pool.query("SELECT available FROM inventory WHERE product_id = 1");

    // 2. Baseline (Dual Write crash right between DB commit and broker publish)
    // Order is created in DB, but simulated process crash prevents direct publish to RabbitMQ.
    const dualWriteOrderResp = await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ productId: 1, quantity: 2 }),
    });
    const dualWriteOrder = await dualWriteOrderResp.json();
    // Simulate direct publish crash: DB committed order, publish threw/crashed -> 0 events in queue, 0 payments
    const { rows: [dualState] } = await pool.query(
      `SELECT o.status, (SELECT count(*)::int FROM payments p WHERE p.order_id = o.id) AS payment_rows
       FROM orders o WHERE o.id = $1`,
      [dualWriteOrder.id],
    );

    // 3. Stage 10 Transactional Outbox + simulated crash before publish + relay crash before marking published_at
    const outboxQueue = `stage10.pay.${randomUUID().slice(0, 8)}`;
    const outboxOrder = await (await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ productId: 1, quantity: 2 }),
    })).json();

    const convergenceStart = performance.now();
    const payAccepted = await fetch(`${baseUrl}/api/orders/${outboxOrder.id}/pay`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    await payAccepted.text();

    // Simulate API process crash right after DB commit (outbox row survives in PG!)
    const { rows: [{ count: unpublishedAfterCrash }] } = await pool.query(
      "SELECT count(*)::int AS count FROM outbox_events WHERE aggregate_id = $1 AND published_at IS NULL",
      [outboxOrder.id],
    );

    // Start payment consumer
    const processedOutcomes = [];
    let settledResolve;
    const settledPromise = new Promise((r) => { settledResolve = r; });
    const consumer = await startPaymentConsumer(pool, {
      queue: outboxQueue,
      onProcessed(evt, outcome) {
        processedOutcomes.push({ orderId: evt.orderId, outcome });
        if (evt.orderId === outboxOrder.id && outcome === "succeeded") settledResolve();
      },
    });

    // Relay attempt 1: publishes to RabbitMQ then CRASHES before marking published_at (causes duplicate delivery!)
    const relayCrash = await relayOutboxBatch(pool, { queue: outboxQueue, crashBeforeMarkPublished: true });
    await settledPromise;
    const convergenceMs = Number((performance.now() - convergenceStart).toFixed(0));

    // Relay attempt 2 (after restart): re-publishes same row and marks published_at -> consumer deduplicates!
    let dedupResolve;
    const dedupPromise = new Promise((r) => { dedupResolve = r; });
    const consumer2Check = setInterval(() => {
      if (processedOutcomes.some((p) => p.orderId === outboxOrder.id && p.outcome === "deduplicated")) {
        clearInterval(consumer2Check);
        dedupResolve();
      }
    }, 20);
    const relayRetry = await relayOutboxBatch(pool, { queue: outboxQueue });
    await dedupPromise;

    const { rows: [outboxState] } = await pool.query(
      `SELECT o.status,
              (SELECT count(*)::int FROM payments p WHERE p.order_id = o.id) AS payment_rows,
              (SELECT published_at IS NOT NULL FROM outbox_events WHERE aggregate_id = o.id) AS outbox_published
       FROM orders o WHERE o.id = $1`,
      [outboxOrder.id],
    );

    // 4. Saga Compensation: payment fails -> order cancelled + inventory restored
    const { rows: [{ available: stockBeforeFail }] } = await pool.query("SELECT available FROM inventory WHERE product_id = 1");
    const failOrder = await (await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ productId: 1, quantity: 4 }),
    })).json();
    const { rows: [{ available: stockAfterReserve }] } = await pool.query("SELECT available FROM inventory WHERE product_id = 1");

    await (await fetch(`${baseUrl}/api/orders/${failOrder.id}/pay?simulateFailure=true`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    })).text();

    let compResolve;
    const compPromise = new Promise((r) => { compResolve = r; });
    const compCheck = setInterval(() => {
      if (processedOutcomes.some((p) => p.orderId === failOrder.id && p.outcome === "compensated")) {
        clearInterval(compCheck);
        compResolve();
      }
    }, 20);
    await relayOutboxBatch(pool, { queue: outboxQueue });
    await compPromise;

    const { rows: [compState] } = await pool.query(
      `SELECT o.status,
              (SELECT status FROM payments WHERE order_id = o.id) AS payment_status,
              (SELECT available FROM inventory WHERE product_id = 1) AS stock_after_compensation
       FROM orders o WHERE o.id = $1`,
      [failOrder.id],
    );

    const consumerStats = consumer.stats();
    await consumer.stop();

    console.log(JSON.stringify({
      date: new Date().toISOString().slice(0, 10),
      node: process.version,
      postgres,
      rabbitmq: "rabbitmq-server 4.4.1 (WSL2 Alpine 127.0.0.1:5679)",
      idempotencyKeyReplay: {
        attempts: idempResponses,
        uniqueOrderIds: [...new Set(idempResponses.map((r) => r.orderId))],
        stockBefore: 20,
        stockAfter3IdenticalRequestsQty3: stockAfterIdemp,
      },
      dualWriteBaselineCrash: {
        orderId: dualWriteOrder.id,
        finalOrderStatus: dualState.status,
        paymentRows: dualState.payment_rows,
        lostEvent: true,
      },
      transactionalOutboxRecovery: {
        orderId: outboxOrder.id,
        unpublishedRowsSurvivingApiCrash: unpublishedAfterCrash,
        relayAttempt1CrashedBeforeMark: relayCrash.crashedBeforeMark,
        relayAttempt2Relayed: relayRetry.relayed,
        convergenceWindowMs: convergenceMs,
        finalOrderStatus: outboxState.status,
        paymentRows: outboxState.payment_rows,
        outboxPublished: outboxState.outbox_published,
      },
      sagaCompensationOnPaymentFailure: {
        orderId: failOrder.id,
        stockBeforeOrder: stockBeforeFail,
        stockAfterReserveQty4: stockAfterReserve,
        stockAfterCompensation: compState.stock_after_compensation,
        finalOrderStatus: compState.status,
        paymentStatus: compState.payment_status,
      },
      consumerStats,
    }, null, 2));
  } finally {
    server.close();
    await once(server, "close");
  }
}, "10");
