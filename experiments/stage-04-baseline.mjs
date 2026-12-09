import { once } from "node:events";
import { createServer } from "node:http";
import express from "express";
import { createSingleItemOrder, getOrder } from "../dist/catalog.js";
import { parseJsonBody, requireJson } from "../dist/http-json.js";
import { withLabSchema } from "./stage-02-db.mjs";

// Isolated local-lab baseline reproducing stage-03 unprotected order access (no auth / no ownership check).
function createUnprotectedBaselineApp(database) {
  const app = express();

  app.get("/api/orders/:id", async (req, res) => {
    const id = Number(req.params.id);
    const order = await getOrder(database, id);
    if (!order) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.json(order);
  });

  app.post("/api/orders", requireJson, parseJsonBody, async (req, res) => {
    const { userId, productId, quantity } = req.body ?? {};
    const result = await createSingleItemOrder(database, { userId, productId, quantity });
    if (result.outcome !== "created") {
      res.status(result.outcome === "insufficient_inventory" ? 409 : 404).json({ error: result.outcome });
      return;
    }
    res.location(`/api/orders/${result.order.id}`).status(201).json(result.order);
  });

  return app;
}

await withLabSchema(async (database) => {
  await database.query("INSERT INTO users (email) VALUES ($1)", ["bob@example.test"]);
  const { rows: [{ server_version: postgres }] } = await database.query("SHOW server_version");
  const server = createServer(createUnprotectedBaselineApp(database));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const anonReadOrder1 = await fetch(`${baseUrl}/api/orders/1`);
    const anonSpoofCreate = await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: 1, productId: 1, quantity: 1 }),
    });
    const otherUserReadOrder1 = await fetch(`${baseUrl}/api/orders/1`, {
      headers: { "X-Simulated-Caller": "bob@example.test" },
    });
    const { rows: [counts] } = await database.query("SELECT count(*)::int AS orders FROM orders");

    console.log(JSON.stringify({
      scenario: "stage-04-baseline-unprotected",
      node: process.version,
      postgres,
      results: {
        anonymousGetOrder1: anonReadOrder1.status,
        anonymousSpoofPostOrderAsAda: anonSpoofCreate.status,
        bobGetAdaOrder1: otherUserReadOrder1.status,
      },
      ordersInDb: counts.orders,
    }, null, 2));
  } finally {
    server.close();
    await once(server, "close");
  }
}, "04");
