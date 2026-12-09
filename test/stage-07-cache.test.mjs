import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { createApp } from "../dist/app.js";
import { createRedisProductCache } from "../dist/cache.js";
import { STAGE05_ADA, withConcurrentSchema } from "../experiments/stage-05-baseline.mjs";
import { loginToken } from "../experiments/stage-05-concurrency.mjs";

async function withStage07Server(run, ttlSeconds = 30) {
  return withConcurrentSchema(async (pool) => {
    let productReads = 0;
    const countingDb = {
      connect: () => pool.connect(),
      totalCount: pool.totalCount,
      query(text, params) {
        if (typeof text === "string" && text.includes("FROM products p") && text.includes("WHERE p.id = $1")) {
          productReads++;
        }
        return pool.query(text, params);
      },
    };
    const cache = await createRedisProductCache({
      namespace: `test07_${randomUUID().slice(0, 8)}`,
      ttlSeconds,
    });
    const server = createServer(createApp(countingDb, { productCache: cache }));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    try {
      return await run({ baseUrl, pool, cache, getProductReads: () => productReads });
    } finally {
      await cache.close();
      server.close();
      await once(server, "close");
    }
  }, "07");
}

test("cache-aside serves MISS then HIT with zero extra DB reads", async () => {
  await withStage07Server(async ({ baseUrl, cache, getProductReads }) => {
    const first = await fetch(`${baseUrl}/api/products/1`);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("x-cache"), "MISS");
    const body1 = await first.json();
    assert.equal(body1.priceCents, 350);
    assert.equal(getProductReads(), 1);

    const second = await fetch(`${baseUrl}/api/products/1`);
    assert.equal(second.status, 200);
    assert.equal(second.headers.get("x-cache"), "HIT");
    assert.deepEqual(await second.json(), body1);
    assert.equal(getProductReads(), 1);
    assert.deepEqual(cache.stats(), { hits: 1, misses: 1, bypasses: 0, invalidations: 0 });
  });
});

test("PATCH /api/products/:id and order mutations invalidate cached product immediately", async () => {
  await withStage07Server(async ({ baseUrl }) => {
    const token = await loginToken(baseUrl, STAGE05_ADA);

    const warm = await fetch(`${baseUrl}/api/products/1`);
    assert.equal(warm.headers.get("x-cache"), "MISS");
    assert.equal((await warm.json()).available, 10);

    const patch = await fetch(`${baseUrl}/api/products/1`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ priceCents: 499 }),
    });
    assert.equal(patch.status, 200);

    const afterPatch = await fetch(`${baseUrl}/api/products/1`);
    assert.equal(afterPatch.headers.get("x-cache"), "MISS");
    assert.equal((await afterPatch.json()).priceCents, 499);

    const orderResp = await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ productId: 1, quantity: 3 }),
    });
    assert.equal(orderResp.status, 201);
    const created = await orderResp.json();

    const afterOrder = await fetch(`${baseUrl}/api/products/1`);
    assert.equal(afterOrder.headers.get("x-cache"), "MISS");
    assert.equal((await afterOrder.json()).available, 7);

    const cancelResp = await fetch(`${baseUrl}/api/orders/${created.id}/cancel`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(cancelResp.status, 200);

    const afterCancel = await fetch(`${baseUrl}/api/products/1`);
    assert.equal(afterCancel.headers.get("x-cache"), "MISS");
    assert.equal((await afterCancel.json()).available, 10);
  });
});

test("TTL expiration heals stale cache after out-of-band DB modification", async () => {
  await withStage07Server(async ({ baseUrl, pool }) => {
    const first = await fetch(`${baseUrl}/api/products/1`);
    assert.equal((await first.json()).priceCents, 350);

    await pool.query("UPDATE products SET price_cents = 777 WHERE id = 1");
    const stale = await fetch(`${baseUrl}/api/products/1`);
    assert.equal(stale.headers.get("x-cache"), "HIT");
    assert.equal((await stale.json()).priceCents, 350);

    await new Promise((r) => setTimeout(r, 1250));
    const fresh = await fetch(`${baseUrl}/api/products/1`);
    assert.equal(fresh.headers.get("x-cache"), "MISS");
    assert.equal((await fresh.json()).priceCents, 777);
  }, 1);
});

test("cache failure degrades gracefully to DB direct with X-Cache: BYPASS", async () => {
  await withConcurrentSchema(async (pool) => {
    const brokenCache = {
      ttlSeconds: 30,
      async get() { return undefined; },
      async set() {},
      async invalidate() {},
      stats() { return { hits: 0, misses: 0, bypasses: 1, invalidations: 0 }; },
      resetStats() {},
      async close() {},
    };
    const server = createServer(createApp(pool, { productCache: brokenCache }));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    try {
      const resp = await fetch(`${baseUrl}/api/products/1`);
      assert.equal(resp.status, 200);
      assert.equal(resp.headers.get("x-cache"), "BYPASS");
      assert.equal((await resp.json()).sku, "MUG-01");
    } finally {
      server.close();
      await once(server, "close");
    }
  }, "07");
});
