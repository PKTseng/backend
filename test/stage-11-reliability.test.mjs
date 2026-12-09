import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { createApp } from "../dist/app.js";
import {
  CircuitBreaker,
  CircuitOpenError,
  RetryBudget,
  createResilientQuoteClient,
  fetchWithResilience,
} from "../dist/resilience.js";

async function withMockUpstream(handler, run) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    return await run(baseUrl);
  } finally {
    server.close();
    await once(server, "close");
  }
}

test("retries transient 503 with backoff and succeeds, but never retries 400", async () => {
  let count503 = 0;
  let count400 = 0;
  await withMockUpstream((req, res) => {
    if (req.url === "/flaky") {
      count503++;
      if (count503 < 3) {
        res.writeHead(503).end();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true }));
      return;
    }
    count400++;
    res.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "bad" }));
  }, async (baseUrl) => {
    const ok = await fetchWithResilience(`${baseUrl}/flaky`, {}, { maxRetries: 3, baseDelayMs: 5, maxDelayMs: 20 });
    assert.equal(ok.response.status, 200);
    assert.equal(ok.attempts, 3);
    await ok.response.body?.cancel();

    const bad = await fetchWithResilience(`${baseUrl}/bad`, {}, { maxRetries: 3, baseDelayMs: 5, maxDelayMs: 20 });
    assert.equal(bad.response.status, 400);
    assert.equal(bad.attempts, 1);
    assert.equal(count400, 1);
    await bad.response.body?.cancel();
  });
});

test("attempt timeout and overall deadline bound stalled upstreams", async () => {
  await withMockUpstream((_req, res) => {
    setTimeout(() => {
      if (!res.writableEnded) res.writeHead(200).end("late");
    }, 500);
  }, async (baseUrl) => {
    const start = performance.now();
    await assert.rejects(
      fetchWithResilience(`${baseUrl}/slow`, {}, { attemptTimeoutMs: 80, overallDeadlineMs: 140, maxRetries: 1, baseDelayMs: 5 }),
    );
    const elapsed = performance.now() - start;
    assert.ok(elapsed < 300, `Expected bounded timeout < 300ms, got ${elapsed}ms`);
  });
});

test("circuit breaker opens after threshold, fast-fails, half-opens after cooldown, and recovers", async () => {
  let healthy = false;
  let hits = 0;
  await withMockUpstream((_req, res) => {
    hits++;
    if (!healthy) {
      res.writeHead(503).end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ shippingCents: 300 }));
  }, async (baseUrl) => {
    const breaker = new CircuitBreaker({ failureThreshold: 3, openDurationMs: 150 });

    for (let i = 0; i < 3; i++) {
      await assert.rejects(
        fetchWithResilience(`${baseUrl}/quote`, {}, { maxRetries: 0, circuitBreaker: breaker }),
      );
    }
    assert.equal(breaker.getState(), "OPEN");
    assert.equal(hits, 3);

    // While OPEN, upstream receives 0 hits and throws CircuitOpenError immediately
    await assert.rejects(
      fetchWithResilience(`${baseUrl}/quote`, {}, { maxRetries: 0, circuitBreaker: breaker }),
      CircuitOpenError,
    );
    assert.equal(hits, 3);

    // Wait for cooldown -> HALF_OPEN -> healthy upstream closes breaker
    healthy = true;
    await new Promise((r) => setTimeout(r, 170));
    assert.equal(breaker.getState(), "HALF_OPEN");

    const recovered = await fetchWithResilience(`${baseUrl}/quote`, {}, { maxRetries: 0, circuitBreaker: breaker });
    assert.equal(recovered.response.status, 200);
    await recovered.response.body?.cancel();
    assert.equal(breaker.getState(), "CLOSED");
  });
});

test("retry budget caps retry amplification during systemic errors", async () => {
  let hits = 0;
  await withMockUpstream((_req, res) => {
    hits++;
    res.writeHead(503).end();
  }, async (baseUrl) => {
    const budget = new RetryBudget({ maxRetryRatio: 0.2, minRetriesFloor: 2 });
    for (let i = 0; i < 10; i++) {
      await assert.rejects(
        fetchWithResilience(`${baseUrl}/down`, {}, { maxRetries: 3, baseDelayMs: 1, maxDelayMs: 5, retryBudget: budget }),
      );
    }
    // 10 primary calls + at most 2 retries allowed by 20% budget = 12 total hits (vs 40 without budget!)
    assert.equal(hits, 12);
    assert.equal(budget.stats().totalRetries, 2);
  });
});

test("Express GET /api/products/:id/quote returns 503 + Retry-After when circuit opens and recovers cleanly", async () => {
  let healthy = false;
  await withMockUpstream((_req, res) => {
    if (!healthy) {
      res.writeHead(503).end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ shippingCents: 299 }));
  }, async (upstreamUrl) => {
    const quoteClient = createResilientQuoteClient(upstreamUrl, {
      maxRetries: 0,
      circuitBreaker: new CircuitBreaker({ failureThreshold: 2, openDurationMs: 120 }),
    });
    const fakeDb = { query: async () => ({ rows: [] }) };
    const appServer = createServer(createApp(fakeDb, { quoteClient }));
    appServer.listen(0, "127.0.0.1");
    await once(appServer, "listening");
    const apiBase = `http://127.0.0.1:${appServer.address().port}`;
    try {
      const r1 = await fetch(`${apiBase}/api/products/1/quote`);
      assert.equal(r1.status, 503);
      const r2 = await fetch(`${apiBase}/api/products/1/quote`);
      assert.equal(r2.status, 503);
      const r3 = await fetch(`${apiBase}/api/products/1/quote`);
      assert.equal(r3.status, 503);
      assert.ok(r3.headers.get("retry-after"));
      assert.deepEqual(await r3.json(), { error: "upstream_circuit_open" });

      healthy = true;
      await new Promise((r) => setTimeout(r, 150));
      const r4 = await fetch(`${apiBase}/api/products/1/quote`);
      assert.equal(r4.status, 200);
      const body = await r4.json();
      assert.equal(body.shippingCents, 299);
      assert.equal(body.source, "upstream");
      assert.equal(body.circuitState, "CLOSED");
    } finally {
      appServer.close();
      await once(appServer, "close");
    }
  });
});
