import { once } from "node:events";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { createApp } from "../dist/app.js";
import { hashPassword } from "../dist/auth.js";
import { withLabSchema } from "./stage-02-db.mjs";

export const ADA_CREDENTIALS = { email: "ada@example.test", password: "AdaLabPassword1!" };
export const BOB_CREDENTIALS = { email: "bob@example.test", password: "BobLabPassword2!" };

export async function withStage04Api(run) {
  return withLabSchema(async (database) => {
    const adaHash = await hashPassword(ADA_CREDENTIALS.password);
    const bobHash = await hashPassword(BOB_CREDENTIALS.password);
    await database.query("UPDATE users SET password_hash = $1 WHERE id = 1", [adaHash]);
    await database.query("INSERT INTO users (email, password_hash) VALUES ($1, $2)", [BOB_CREDENTIALS.email, bobHash]);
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
  }, "04");
}

export async function loginAs(baseUrl, credentials) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(credentials),
  });
  const body = await response.json();
  return { status: response.status, body };
}

export function authHeaders(token, contentType) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (contentType) headers["Content-Type"] = contentType;
  return headers;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await withStage04Api(async (baseUrl, database) => {
    const { rows: [{ server_version: postgres }] } = await database.query("SHOW server_version");

    const anonGetOrder1 = await fetch(`${baseUrl}/api/orders/1`);
    const anonSpoofPost = await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: 1, productId: 1, quantity: 1 }),
    });

    const adaLogin = await loginAs(baseUrl, ADA_CREDENTIALS);
    const bobLogin = await loginAs(baseUrl, BOB_CREDENTIALS);

    const bobGetAdaOrder1 = await fetch(`${baseUrl}/api/orders/1`, {
      headers: authHeaders(bobLogin.body.token),
    });
    const adaGetOwnOrder1 = await fetch(`${baseUrl}/api/orders/1`, {
      headers: authHeaders(adaLogin.body.token),
    });
    const bobCreateOrder = await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers: authHeaders(bobLogin.body.token, "application/json"),
      body: JSON.stringify({ productId: 1, quantity: 1 }),
    });
    const bobCreated = await bobCreateOrder.json();
    const bobLogout = await fetch(`${baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: authHeaders(bobLogin.body.token),
    });
    const bobAfterLogout = await fetch(`${baseUrl}/api/auth/me`, {
      headers: authHeaders(bobLogin.body.token),
    });

    const { rows: [counts] } = await database.query(
      "SELECT count(*)::int AS orders, count(*) FILTER (WHERE user_id = 2)::int AS bob_orders FROM orders",
    );

    console.log(JSON.stringify({
      scenario: "stage-04-protected",
      node: process.version,
      postgres,
      results: {
        anonymousGetOrder1: anonGetOrder1.status,
        anonymousSpoofPostOrderAsAda: anonSpoofPost.status,
        bobGetAdaOrder1: bobGetAdaOrder1.status,
        adaGetOwnOrder1: adaGetOwnOrder1.status,
        bobCreateOwnOrder: bobCreateOrder.status,
        bobCreatedOrderUserId: bobCreated.userId,
        bobLogout: bobLogout.status,
        bobMeAfterLogout: bobAfterLogout.status,
      },
      counts,
    }, null, 2));
  });
}
