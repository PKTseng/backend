import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { createApp } from "../dist/app.js";
import { ObservabilityRegistry } from "../dist/observability.js";

test("metrics endpoint exports Prometheus 0.0.4 counters, histograms, and build info", async () => {
  const obs = new ObservabilityRegistry({ version: "1.2.3", instanceId: "obs-1" });
  const server = createServer(createApp(undefined, { observability: obs, version: "1.2.3" }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const h = await fetch(`${baseUrl}/health`);
    assert.equal(h.status, 200);
    await h.body?.cancel();

    const missing = await fetch(`${baseUrl}/does-not-exist`);
    assert.equal(missing.status, 404);
    await missing.body?.cancel();

    const m = await fetch(`${baseUrl}/metrics`);
    assert.equal(m.status, 200);
    assert.match(m.headers.get("content-type") ?? "", /text\/plain; version=0\.0\.4/);
    const body = await m.text();
    assert.match(body, /app_build_info\{service="system-design-lab",version="1\.2\.3",instance="obs-1"\} 1/);
    assert.match(body, /http_requests_total\{method="GET",route="\/health",status="200",status_class="2xx",version="1\.2\.3"\} 1/);
    assert.match(body, /http_requests_total\{method="GET",route="\/does-not-exist",status="404",status_class="4xx",version="1\.2\.3"\} 1/);
    assert.match(body, /http_request_duration_seconds_bucket\{method="GET",route="\/health",le="\+Inf"\} 1/);
  } finally {
    server.close();
    await once(server, "close");
  }
});

test("W3C traceparent propagates traceId across response headers, spans, and structured logs", async () => {
  const obs = new ObservabilityRegistry({ version: "1.0.0", instanceId: "obs-trace" });
  const server = createServer(createApp(undefined, { observability: obs, version: "1.0.0" }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const incomingTraceId = "0123456789abcdef0123456789abcdef";
    const incomingParentSpan = "1122334455667788";
    const resp = await fetch(`${baseUrl}/version`, {
      headers: { traceparent: `00-${incomingTraceId}-${incomingParentSpan}-01` },
    });
    assert.equal(resp.status, 200);
    assert.equal(resp.headers.get("x-trace-id"), incomingTraceId);
    assert.match(resp.headers.get("traceparent") ?? "", new RegExp(`^00-${incomingTraceId}-[0-9a-f]{16}-01$`));
    const requestId = resp.headers.get("x-request-id");
    assert.ok(requestId);
    assert.deepEqual(await resp.json(), { service: "system-design-lab", version: "1.0.0", instanceId: "obs-trace" });

    const tracesResp = await fetch(`${baseUrl}/debug/traces?traceId=${incomingTraceId}`);
    const { spans } = await tracesResp.json();
    assert.equal(spans.length, 1);
    assert.equal(spans[0].traceId, incomingTraceId);
    assert.equal(spans[0].parentSpanId, incomingParentSpan);
    assert.equal(spans[0].status, "OK");

    const logsResp = await fetch(`${baseUrl}/debug/logs?requestId=${requestId}`);
    const { logs } = await logsResp.json();
    assert.equal(logs.length, 1);
    assert.equal(logs[0].traceId, incomingTraceId);
    assert.equal(logs[0].requestId, requestId);
    assert.equal(logs[0].level, "info");
  } finally {
    server.close();
    await once(server, "close");
  }
});

test("faulty release simulation triggers 500 error spans, error logs, and rollback restores 200", async () => {
  const fakeDb = {
    query: async () => ({ rows: [{ id: 1, sku: "MUG-01", name: "Lab Mug", priceCents: 350, available: 10 }] }),
  };
  const v1Server = createServer(createApp(fakeDb, { version: "1.0.0" }));
  const v2BadServer = createServer(createApp(fakeDb, { version: "1.1.0-bad", simulateFaultyRelease: true }));
  v1Server.listen(0, "127.0.0.1");
  v2BadServer.listen(0, "127.0.0.1");
  await Promise.all([once(v1Server, "listening"), once(v2BadServer, "listening")]);

  const v1Port = v1Server.address().port;
  const v2Port = v2BadServer.address().port;
  let activePort = v1Port;

  // Local loopback blue/green release router
  const router = createServer(async (req, res) => {
    const upstream = await fetch(`http://127.0.0.1:${activePort}${req.url}`, { method: req.method });
    const body = await upstream.text();
    res.writeHead(upstream.status, {
      "Content-Type": upstream.headers.get("content-type") ?? "application/json",
      "X-Request-Id": upstream.headers.get("x-request-id") ?? "",
      "X-Trace-Id": upstream.headers.get("x-trace-id") ?? "",
      "X-App-Version": upstream.headers.get("x-app-version") ?? "",
    });
    res.end(body);
  });
  router.listen(0, "127.0.0.1");
  await once(router, "listening");
  const routerUrl = `http://127.0.0.1:${router.address().port}`;

  try {
    // 1. v1.0.0 healthy
    const ok1 = await fetch(`${routerUrl}/api/products?limit=1`);
    assert.equal(ok1.status, 200);
    assert.equal(ok1.headers.get("x-app-version"), "1.0.0");

    // 2. Deploy v1.1.0-bad -> verification gate detects 500 regression
    activePort = v2Port;
    const bad = await fetch(`${routerUrl}/api/products?limit=1`);
    assert.equal(bad.status, 500);
    assert.equal(bad.headers.get("x-app-version"), "1.1.0-bad");
    const badTraceId = bad.headers.get("x-trace-id");

    const badTraces = await (await fetch(`http://127.0.0.1:${v2Port}/debug/traces?traceId=${badTraceId}`)).json();
    assert.equal(badTraces.spans[0].status, "ERROR");
    assert.equal(badTraces.spans[0].attributes["http.status_code"], 500);

    // 3. Rollback to v1.0.0 -> verified recovered
    activePort = v1Port;
    const recovered = await fetch(`${routerUrl}/api/products?limit=1`);
    assert.equal(recovered.status, 200);
    assert.equal(recovered.headers.get("x-app-version"), "1.0.0");
  } finally {
    router.close();
    v1Server.close();
    v2BadServer.close();
    await Promise.all([once(router, "close"), once(v1Server, "close"), once(v2BadServer, "close")]);
  }
});
