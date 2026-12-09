import { once } from "node:events";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { createApp } from "../dist/app.js";
import { STAGE05_ADA, STAGE05_BOB, withConcurrentSchema } from "./stage-05-baseline.mjs";

export async function withStage05Server(run) {
  return withConcurrentSchema(async (pool) => {
    const server = createServer(createApp(pool));
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const baseUrl = `http://127.0.0.1:${server.address().port}`;
      return await run(baseUrl, pool);
    } finally {
      if (server.listening) {
        const closed = once(server, "close");
        server.close();
        await closed;
      }
    }
  }, "05", 20);
}

export async function loginToken(baseUrl, credentials) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(credentials),
  });
  const body = await response.json();
  return body.token;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await withStage05Server(async (baseUrl, pool) => {
    const { rows: [{ server_version: postgres }] } = await pool.query("SHOW server_version");
    const adaToken = await loginToken(baseUrl, STAGE05_ADA);
    const bobToken = await loginToken(baseUrl, STAGE05_BOB);

    // Experiment A: 2 concurrent sessions x qty 7 against stock 10
    const twoSessionResponses = await Promise.all([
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
    const twoSessionStatuses = twoSessionResponses.map((r) => r.status).sort();
    const createdBodies = await Promise.all(twoSessionResponses.map((r) => r.json()));
    const { rows: [afterTwo] } = await pool.query(`
      SELECT
        (SELECT available FROM inventory WHERE product_id = 1) AS remaining_inventory,
        (SELECT count(*)::int FROM orders WHERE id > 1) AS created_orders,
        (SELECT COALESCE(sum(quantity), 0)::int FROM order_items WHERE order_id > 1) AS total_sold_qty
    `);

    // Experiment B: 2 concurrent cancels on the winning order (prevent double refund)
    const winner = createdBodies.find((b) => typeof b.id === "number");
    const winnerToken = winner.userId === 1 ? adaToken : bobToken;
    const cancelResponses = await Promise.all([
      fetch(`${baseUrl}/api/orders/${winner.id}/cancel`, {
        method: "POST",
        headers: { Authorization: `Bearer ${winnerToken}` },
      }),
      fetch(`${baseUrl}/api/orders/${winner.id}/cancel`, {
        method: "POST",
        headers: { Authorization: `Bearer ${winnerToken}` },
      }),
    ]);
    const cancelStatuses = cancelResponses.map((r) => r.status).sort();
    await Promise.all(cancelResponses.map((r) => r.body?.cancel()));
    const { rows: [afterCancel] } = await pool.query(
      "SELECT available AS remaining_inventory FROM inventory WHERE product_id = 1",
    );

    // Experiment C: 10 concurrent sessions x qty 2 against stock 10
    const burstResponses = await Promise.all(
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
    const burstStatusCounts = burstResponses.reduce((acc, r) => {
      acc[r.status] = (acc[r.status] ?? 0) + 1;
      return acc;
    }, {});
    await Promise.all(burstResponses.map((r) => r.body?.cancel()));
    const { rows: [afterBurst] } = await pool.query(`
      SELECT
        (SELECT available FROM inventory WHERE product_id = 1) AS remaining_inventory,
        (SELECT count(*)::int FROM orders WHERE status = 'pending' AND id > 1) AS pending_burst_orders
    `);

    console.log(JSON.stringify({
      scenario: "stage-05-transactional-atomic-inventory",
      node: process.version,
      postgres,
      twoSessionsQty7Against10: {
        statuses: twoSessionStatuses,
        state: afterTwo,
        oversoldUnits: Math.max(0, afterTwo.total_sold_qty - 10),
      },
      concurrentDoubleCancel: {
        statuses: cancelStatuses,
        restoredInventory: afterCancel.remaining_inventory,
      },
      tenSessionsQty2Against10: {
        statusCounts: burstStatusCounts,
        state: afterBurst,
      },
    }, null, 2));
  });
}
