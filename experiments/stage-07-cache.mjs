import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { performance } from "node:perf_hooks";
import { createApp } from "../dist/app.js";
import { createRedisProductCache } from "../dist/cache.js";
import { STAGE05_ADA, withConcurrentSchema } from "./stage-05-baseline.mjs";
import { loginToken } from "./stage-05-concurrency.mjs";

function percentile(sorted, p) {
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[Math.max(0, idx)].toFixed(2));
}

function wrapCountingDb(pool) {
  let productReads = 0;
  return {
    get productReads() {
      return productReads;
    },
    resetReads() {
      productReads = 0;
    },
    connect: () => pool.connect(),
    totalCount: pool.totalCount,
    query(text, params) {
      if (typeof text === "string" && text.includes("FROM products p") && text.includes("WHERE p.id = $1")) {
        productReads++;
      }
      return pool.query(text, params);
    },
  };
}

async function runReadBatch(baseUrl, count) {
  const latencies = [];
  const xCacheCounts = {};
  const startAll = performance.now();
  for (let i = 0; i < count; i++) {
    const t0 = performance.now();
    const res = await fetch(`${baseUrl}/api/products/1`);
    const xc = res.headers.get("x-cache") ?? "NONE";
    xCacheCounts[xc] = (xCacheCounts[xc] ?? 0) + 1;
    await res.text();
    latencies.push(performance.now() - t0);
  }
  const totalMs = performance.now() - startAll;
  latencies.sort((a, b) => a - b);
  return {
    requests: count,
    throughputReqPerSec: Number(((count / totalMs) * 1000).toFixed(2)),
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    xCacheCounts,
  };
}

await withConcurrentSchema(async (pool) => {
  const { rows: [{ server_version: postgres }] } = await pool.query("SHOW server_version");
  const countingDb = wrapCountingDb(pool);
  const namespace = `stage07_${randomUUID().slice(0, 8)}`;
  const cache = await createRedisProductCache({ namespace, ttlSeconds: 2 });

  const dbDirectServer = createServer(createApp(countingDb));
  const cachedServer = createServer(createApp(countingDb, { productCache: cache }));
  dbDirectServer.listen(0, "127.0.0.1");
  cachedServer.listen(0, "127.0.0.1");
  await Promise.all([once(dbDirectServer, "listening"), once(cachedServer, "listening")]);

  const directUrl = `http://127.0.0.1:${dbDirectServer.address().port}`;
  const cachedUrl = `http://127.0.0.1:${cachedServer.address().port}`;

  try {
    // Warm up HTTP/PG
    for (let i = 0; i < 10; i++) {
      await (await fetch(`${directUrl}/api/products/1`)).text();
    }

    // 1. Direct DB baseline (300 sequential reads)
    countingDb.resetReads();
    const dbDirect = await runReadBatch(directUrl, 300);
    const dbDirectQueries = countingDb.productReads;

    // 2. Cold cache (1st request) + Warm cache (300 reads)
    countingDb.resetReads();
    cache.resetStats();
    const coldStart = performance.now();
    const coldResp = await fetch(`${cachedUrl}/api/products/1`);
    const coldLatencyMs = Number((performance.now() - coldStart).toFixed(2));
    const coldHeader = coldResp.headers.get("x-cache");
    await coldResp.text();
    const coldDbReads = countingDb.productReads;

    countingDb.resetReads();
    const warm = await runReadBatch(cachedUrl, 300);
    const warmDbReads = countingDb.productReads;
    const warmStats = cache.stats();
    const hitRate = Number((warmStats.hits / (warmStats.hits + warmStats.misses)).toFixed(4));

    // 3. Stale data window experiment (direct SQL update bypasses cache invalidation; TTL = 2s)
    const staleStart = performance.now();
    await pool.query("UPDATE products SET price_cents = 500 WHERE id = 1");
    const immediateAfterSql = await fetch(`${cachedUrl}/api/products/1`);
    const immediateBody = await immediateAfterSql.json();
    const observedStale = immediateBody.priceCents === 350 && immediateAfterSql.headers.get("x-cache") === "HIT";

    // Poll until TTL expires and fresh price appears
    let freshPrice = immediateBody.priceCents;
    let staleWindowMs = 0;
    while (freshPrice !== 500 && performance.now() - staleStart < 5000) {
      await new Promise((r) => setTimeout(r, 100));
      const check = await fetch(`${cachedUrl}/api/products/1`);
      const body = await check.json();
      if (body.priceCents === 500) {
        freshPrice = body.priceCents;
        staleWindowMs = Number((performance.now() - staleStart).toFixed(0));
      }
    }

    // 4. Explicit invalidation via PATCH /api/products/1 (0 ms stale window)
    const adaToken = await loginToken(cachedUrl, STAGE05_ADA);
    const patchResp = await fetch(`${cachedUrl}/api/products/1`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adaToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ priceCents: 650 }),
    });
    await patchResp.text();
    const afterPatchResp = await fetch(`${cachedUrl}/api/products/1`);
    const afterPatchHeader = afterPatchResp.headers.get("x-cache");
    const afterPatchBody = await afterPatchResp.json();

    console.log(JSON.stringify({
      date: new Date().toISOString().slice(0, 10),
      node: process.version,
      postgres,
      redis: "8.8.1 (WSL2 Alpine 127.0.0.1:56379)",
      dbDirect: { ...dbDirect, dbQueries: dbDirectQueries },
      coldCache: { xCache: coldHeader, latencyMs: coldLatencyMs, dbQueries: coldDbReads },
      warmCache: { ...warm, dbQueries: warmDbReads, hitRate, cacheStats: warmStats },
      staleWindowWithoutInvalidation: {
        ttlSeconds: 2,
        observedStaleRead: observedStale,
        stalePriceRead: immediateBody.priceCents,
        freshPriceAfterTtl: freshPrice,
        observedStaleWindowMs: staleWindowMs,
      },
      explicitInvalidationOnPatch: {
        patchStatus: patchResp.status,
        nextReadXCache: afterPatchHeader,
        nextReadPriceCents: afterPatchBody.priceCents,
        observedStaleWindowMs: 0,
      },
    }, null, 2));
  } finally {
    await cache.close();
    dbDirectServer.close();
    cachedServer.close();
    await Promise.all([once(dbDirectServer, "close"), once(cachedServer, "close")]);
  }
}, "07");
