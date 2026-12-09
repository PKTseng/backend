import { once } from "node:events";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { createApp } from "../dist/app.js";
import { withLabSchema } from "./stage-02-db.mjs";

export async function withStage03Api(run) {
  return withLabSchema(async (database) => {
    await database.query("INSERT INTO products (sku, name, price_cents) VALUES ('NOTE-01', 'Lab Notebook', 150)");
    const server = createServer(createApp(database));
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const baseUrl = `http://127.0.0.1:${server.address().port}`;
      return await run(baseUrl, database);
    } finally {
      if (server.listening) {
        const closed = once(server, "close");
        server.close();
        await closed;
      }
    }
  }, "03");
}

export function postOrder(baseUrl, body, contentType = "application/json") {
  return fetch(`${baseUrl}/api/orders`, {
    method: "POST",
    headers: { "Content-Type": contentType },
    body,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await withStage03Api(async (baseUrl, database) => {
    const { rows: [{ server_version: postgres }] } = await database.query("SHOW server_version");
    const create = JSON.stringify({ userId: 1, productId: 1, quantity: 2 });
    const cases = [
      ["GET /api/products?limit=1", () => fetch(`${baseUrl}/api/products?limit=1`)],
      ["GET /api/orders/1", () => fetch(`${baseUrl}/api/orders/1`)],
      ["POST /api/orders (valid)", () => postOrder(baseUrl, create)],
      ["POST /api/orders (invalid)", () => postOrder(baseUrl, '{"quantity":0}')],
      ["GET /openapi.json", () => fetch(`${baseUrl}/openapi.json`)],
    ];
    const statuses = {};
    for (const [name, send] of cases) {
      const response = await send();
      statuses[name] = response.status;
      await response.body?.cancel();
    }
    const { rows: [state] } = await database.query(`
      SELECT (SELECT count(*) FROM orders)::int AS orders,
             (SELECT count(*) FROM order_items)::int AS items,
             (SELECT available FROM inventory WHERE product_id = 1) AS available
    `);
    console.log(JSON.stringify({ node: process.version, postgres, statuses, state }, null, 2));
  });
}
