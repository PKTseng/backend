import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

const baseUrl = process.env.STAGE08_BASE_URL ?? "http://127.0.0.1:8088";

test("Nginx distributes /health and /ready across app-1 and app-2", async () => {
  const seen = new Set();
  for (let i = 0; i < 12; i++) {
    const res = await fetch(`${baseUrl}/ready`);
    assert.equal(res.status, 200);
    const id = res.headers.get("x-instance-id");
    assert.ok(id === "app-1" || id === "app-2", `Unexpected instance header: ${id}`);
    seen.add(id);
    const body = await res.json();
    assert.equal(body.status, "ready");
    assert.equal(body.instanceId, id);
  }
  assert.deepEqual([...seen].sort(), ["app-1", "app-2"]);
});

test("authenticated session, order reads, and Redis cache are consistent across app-1 and app-2", async () => {
  const email = `test08-${randomUUID().slice(0, 8)}@example.test`;
  const password = "Test08Password!";
  const reg = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(reg.status, 201);

  const login = await (await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  })).json();
  assert.ok(login.token);

  const orderResp = await fetch(`${baseUrl}/api/orders`, {
    method: "POST",
    headers: { Authorization: `Bearer ${login.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ productId: 1, quantity: 1 }),
  });
  assert.equal(orderResp.status, 201);
  const created = await orderResp.json();

  const seenOrderInstances = new Set();
  for (let i = 0; i < 10; i++) {
    const getResp = await fetch(`${baseUrl}/api/orders/${created.id}`, {
      headers: { Authorization: `Bearer ${login.token}` },
    });
    assert.equal(getResp.status, 200);
    seenOrderInstances.add(getResp.headers.get("x-instance-id"));
    assert.equal((await getResp.json()).id, created.id);
  }
  assert.deepEqual([...seenOrderInstances].sort(), ["app-1", "app-2"]);

  // Warm cache then verify HIT occurs on both app-1 and app-2
  await (await fetch(`${baseUrl}/api/products/1`)).text();
  const hitInstances = new Set();
  for (let i = 0; i < 10; i++) {
    const prod = await fetch(`${baseUrl}/api/products/1`);
    assert.equal(prod.status, 200);
    assert.equal(prod.headers.get("x-cache"), "HIT");
    hitInstances.add(prod.headers.get("x-instance-id"));
    await prod.text();
  }
  assert.deepEqual([...hitInstances].sort(), ["app-1", "app-2"]);
});
