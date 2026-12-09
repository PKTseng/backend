import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ADA_CREDENTIALS,
  BOB_CREDENTIALS,
  authHeaders,
  loginAs,
  withStage04Api,
} from "../experiments/stage-04-auth.mjs";

test("register stores an scrypt hash, never plaintext, and rejects duplicate emails", async () => {
  await withStage04Api(async (baseUrl, database) => {
    const password = "StrongLabPassword#9";
    const first = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "Carol@Example.Test", password }),
    });
    assert.equal(first.status, 201);
    const created = await first.json();
    assert.equal(created.email, "carol@example.test");
    assert.ok(Number.isInteger(created.id));

    const { rows: [stored] } = await database.query(
      "SELECT password_hash FROM users WHERE id = $1",
      [created.id],
    );
    assert.match(stored.password_hash, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    assert.notEqual(stored.password_hash, password);

    const duplicate = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "carol@example.test", password }),
    });
    assert.equal(duplicate.status, 409);
    assert.deepEqual(await duplicate.json(), { error: "email_taken" });

    const shortPassword = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "dave@example.test", password: "short" }),
    });
    assert.equal(shortPassword.status, 400);
    assert.deepEqual(await shortPassword.json(), { error: "invalid_request" });
  });
});

test("login issues a bearer token stored only as SHA-256 hash and logout immediately revokes it", async () => {
  await withStage04Api(async (baseUrl, database) => {
    const wrong = await loginAs(baseUrl, { email: ADA_CREDENTIALS.email, password: "WrongPassword99!" });
    assert.equal(wrong.status, 401);
    assert.deepEqual(wrong.body, { error: "invalid_credentials" });

    const missingUser = await loginAs(baseUrl, { email: "nobody@example.test", password: "SomePassword99!" });
    assert.equal(missingUser.status, 401);
    assert.deepEqual(missingUser.body, { error: "invalid_credentials" });

    const login = await loginAs(baseUrl, ADA_CREDENTIALS);
    assert.equal(login.status, 200);
    assert.equal(login.body.user.email, ADA_CREDENTIALS.email);
    assert.ok(typeof login.body.token === "string" && login.body.token.length >= 32);

    const { rows: [sessionRow] } = await database.query(
      "SELECT token_hash FROM sessions WHERE user_id = $1",
      [login.body.user.id],
    );
    assert.match(sessionRow.token_hash, /^[0-9a-f]{64}$/);
    assert.notEqual(sessionRow.token_hash, login.body.token);

    const meBefore = await fetch(`${baseUrl}/api/auth/me`, { headers: authHeaders(login.body.token) });
    assert.equal(meBefore.status, 200);
    assert.deepEqual(await meBefore.json(), { id: 1, email: ADA_CREDENTIALS.email });

    const logout = await fetch(`${baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: authHeaders(login.body.token),
    });
    assert.equal(logout.status, 204);

    const meAfter = await fetch(`${baseUrl}/api/auth/me`, { headers: authHeaders(login.body.token) });
    assert.equal(meAfter.status, 401);
    assert.deepEqual(await meAfter.json(), { error: "unauthorized" });
  });
});

test("expired sessions are rejected with 401", async () => {
  await withStage04Api(async (baseUrl, database) => {
    const login = await loginAs(baseUrl, ADA_CREDENTIALS);
    await database.query("UPDATE sessions SET expires_at = now() - interval '1 second'");

    const response = await fetch(`${baseUrl}/api/auth/me`, { headers: authHeaders(login.body.token) });
    assert.equal(response.status, 401);
    assert.match(response.headers.get("www-authenticate") ?? "", /^Bearer /);
    assert.deepEqual(await response.json(), { error: "unauthorized" });
  });
});

test("anonymous order access returns 401 while public catalog remains accessible", async () => {
  await withStage04Api(async (baseUrl) => {
    const products = await fetch(`${baseUrl}/api/products?limit=1`);
    assert.equal(products.status, 200);
    const page = await products.json();
    assert.equal(page.items.length, 1);
    assert.equal(page.nextAfterId, 1);

    for (const [method, path, body] of [
      ["GET", "/api/orders", undefined],
      ["GET", "/api/orders/1", undefined],
      ["POST", "/api/orders", JSON.stringify({ productId: 1, quantity: 1 })],
    ]) {
      const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body,
      });
      assert.equal(response.status, 401, `${method} ${path}`);
      assert.match(response.headers.get("www-authenticate") ?? "", /^Bearer /);
      assert.deepEqual(await response.json(), { error: "unauthorized" });
    }
  });
});

test("order ownership enforces 403 cross-user isolation and scopes order listings", async () => {
  await withStage04Api(async (baseUrl) => {
    const ada = await loginAs(baseUrl, ADA_CREDENTIALS);
    const bob = await loginAs(baseUrl, BOB_CREDENTIALS);

    const adaReadOwn = await fetch(`${baseUrl}/api/orders/1`, { headers: authHeaders(ada.body.token) });
    assert.equal(adaReadOwn.status, 200);
    assert.equal((await adaReadOwn.json()).userId, 1);

    const bobReadAda = await fetch(`${baseUrl}/api/orders/1`, { headers: authHeaders(bob.body.token) });
    assert.equal(bobReadAda.status, 403);
    assert.deepEqual(await bobReadAda.json(), { error: "forbidden" });

    const bobMissing = await fetch(`${baseUrl}/api/orders/999`, { headers: authHeaders(bob.body.token) });
    assert.equal(bobMissing.status, 404);
    assert.deepEqual(await bobMissing.json(), { error: "not_found" });

    const bobListBefore = await fetch(`${baseUrl}/api/orders`, { headers: authHeaders(bob.body.token) });
    assert.equal(bobListBefore.status, 200);
    assert.deepEqual(await bobListBefore.json(), { items: [], nextAfterId: null });

    const spoofAttempt = await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers: authHeaders(bob.body.token, "application/json"),
      body: JSON.stringify({ userId: 1, productId: 1, quantity: 1 }),
    });
    assert.equal(spoofAttempt.status, 400);
    assert.deepEqual(await spoofAttempt.json(), { error: "invalid_request" });

    const bobCreate = await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers: authHeaders(bob.body.token, "application/json"),
      body: JSON.stringify({ productId: 1, quantity: 2 }),
    });
    assert.equal(bobCreate.status, 201);
    const created = await bobCreate.json();
    assert.equal(created.userId, 2);
    assert.equal(bobCreate.headers.get("location"), `/api/orders/${created.id}`);

    const adaReadBob = await fetch(`${baseUrl}/api/orders/${created.id}`, {
      headers: authHeaders(ada.body.token),
    });
    assert.equal(adaReadBob.status, 403);

    const bobListAfter = await fetch(`${baseUrl}/api/orders`, { headers: authHeaders(bob.body.token) });
    const listBody = await bobListAfter.json();
    assert.equal(listBody.items.length, 1);
    assert.equal(listBody.items[0].id, created.id);
    assert.equal(listBody.items[0].userId, 2);
  });
});

test("price snapshot, rollback atomicity, and OpenAPI 3.1 contract hold with auth enabled", async () => {
  await withStage04Api(async (baseUrl, database) => {
    const ada = await loginAs(baseUrl, ADA_CREDENTIALS);

    await database.query("UPDATE products SET price_cents = 420 WHERE id = 1");
    const createResp = await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers: authHeaders(ada.body.token, "application/json"),
      body: JSON.stringify({ productId: 1, quantity: 2 }),
    });
    assert.equal(createResp.status, 201);
    const created = await createResp.json();
    assert.equal(created.items[0].unitPriceCents, 420);

    await database.query("ALTER TABLE order_items ADD CHECK (quantity <> 3)");
    await database.query("SAVEPOINT before_fail");
    const failResp = await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers: authHeaders(ada.body.token, "application/json"),
      body: JSON.stringify({ productId: 1, quantity: 3 }),
    });
    assert.equal(failResp.status, 500);
    await database.query("ROLLBACK TO SAVEPOINT before_fail");
    const { rows: [counts] } = await database.query("SELECT count(*)::int AS orders FROM orders");
    assert.equal(counts.orders, 2);

    const specResp = await fetch(`${baseUrl}/openapi.json`);
    assert.equal(specResp.status, 200);
    const spec = await specResp.json();
    assert.match(spec.info.version, /^0\.\d+\.\d+$/);
    assert.ok(spec.components.securitySchemes.bearerAuth);
    assert.ok(spec.paths["/api/auth/login"].post);
    assert.ok(spec.paths["/api/orders/{id}"].get.responses["401"]);
    assert.ok(spec.paths["/api/orders/{id}"].get.responses["403"]);
  });
});
