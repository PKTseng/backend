import { once } from "node:events";
import { createServer } from "node:http";
import { performance } from "node:perf_hooks";
import { createApp } from "../dist/app.js";
import { ObservabilityRegistry } from "../dist/observability.js";

const promUrl = process.env.PROMETHEUS_URL ?? "http://127.0.0.1:9090";
const grafanaUrl = process.env.GRAFANA_URL ?? "http://127.0.0.1:3030";
const routerPort = Number(process.env.STAGE12_PORT ?? 3012);

const fakeDb = {
  query: async () => ({ rows: [{ id: 1, sku: "MUG-01", name: "Lab Mug", priceCents: 350, available: 10 }] }),
};

const obsV1 = new ObservabilityRegistry({ version: "1.0.0", instanceId: "release-v1" });
const obsV2 = new ObservabilityRegistry({ version: "1.1.0-bad", instanceId: "release-v2" });

const v1Server = createServer(createApp(fakeDb, { observability: obsV1, version: "1.0.0" }));
const v2Server = createServer(createApp(fakeDb, { observability: obsV2, version: "1.1.0-bad", simulateFaultyRelease: true }));

v1Server.listen(0, "127.0.0.1");
v2Server.listen(0, "127.0.0.1");
await Promise.all([once(v1Server, "listening"), once(v2Server, "listening")]);

const v1Port = v1Server.address().port;
const v2Port = v2Server.address().port;
let activePort = v1Port;

// Local loopback blue/green router on 127.0.0.1:3012 (scraped by Prometheus)
const router = createServer(async (req, res) => {
  try {
    const upstream = await fetch(`http://127.0.0.1:${activePort}${req.url}`, {
      method: req.method,
      headers: req.headers.traceparent ? { traceparent: String(req.headers.traceparent) } : undefined,
    });
    const text = await upstream.text();
    const outHeaders = { "Content-Type": upstream.headers.get("content-type") ?? "text/plain" };
    for (const h of ["x-request-id", "x-trace-id", "traceparent", "x-app-version", "x-instance-id"]) {
      const val = upstream.headers.get(h);
      if (val) outHeaders[h] = val;
    }
    res.writeHead(upstream.status, outHeaders);
    res.end(text);
  } catch (err) {
    res.writeHead(502, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "bad_gateway", detail: err.message }));
  }
});

router.listen(routerPort, "127.0.0.1");
await once(router, "listening");
const baseUrl = `http://127.0.0.1:${routerPort}`;

async function promQuery(expr) {
  const r = await fetch(`${promUrl}/api/v1/query?query=${encodeURIComponent(expr)}`);
  return r.json();
}

async function waitForCondition(checkFn, timeoutMs = 15000, intervalMs = 400) {
  const start = performance.now();
  while (performance.now() - start < timeoutMs) {
    const val = await checkFn();
    if (val) return { value: val, elapsedMs: Number((performance.now() - start).toFixed(0)) };
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return { value: null, elapsedMs: Number((performance.now() - start).toFixed(0)) };
}

try {
  // 1. Verify v1.0.0 healthy traffic & Prometheus scrape
  for (let i = 0; i < 10; i++) {
    const r = await fetch(`${baseUrl}/api/products?limit=1`);
    await r.body?.cancel();
  }
  const v1Version = await (await fetch(`${baseUrl}/version`)).json();

  const scrapeWait = await waitForCondition(async () => {
    const q = await promQuery('up{job="system-design-lab"}');
    return q.data?.result?.[0]?.value?.[1] === "1" ? q.data.result[0] : null;
  });

  // 2. Verify Grafana health + provisioned Prometheus datasource + dashboard
  const grafanaAuth = { Authorization: "Basic " + Buffer.from("admin:admin").toString("base64") };
  const grafanaHealth = await (await fetch(`${grafanaUrl}/api/health`)).json();
  const grafanaDatasources = await (await fetch(`${grafanaUrl}/api/datasources`, { headers: grafanaAuth })).json();
  const grafanaDashboards = await (await fetch(`${grafanaUrl}/api/search?query=System%20Design%20Lab`, { headers: grafanaAuth })).json();

  // 3. Deploy v1.1.0-bad (faulty release) -> trigger 5xx spike -> correlate metrics, alert, logs & trace
  const deployStart = performance.now();
  activePort = v2Port;
  const v2Version = await (await fetch(`${baseUrl}/version`)).json();

  let sampleBadTraceId = null;
  let sampleBadRequestId = null;
  let v2Failures = 0;
  for (let i = 0; i < 10; i++) {
    const r = await fetch(`${baseUrl}/api/products?limit=1`);
    if (r.status >= 500) {
      v2Failures++;
      if (!sampleBadTraceId) {
        sampleBadTraceId = r.headers.get("x-trace-id");
        sampleBadRequestId = r.headers.get("x-request-id");
      }
    }
    await r.body?.cancel();
  }

  // Wait for Prometheus HighHttp5xxErrorRate alert to enter pending or firing
  const alertWait = await waitForCondition(async () => {
    const alertsResp = await (await fetch(`${promUrl}/api/v1/alerts`)).json();
    const match = (alertsResp.data?.alerts ?? []).find((a) => a.labels?.alertname === "HighHttp5xxErrorRate");
    return match ?? null;
  }, 12000, 300);

  // Correlate via traceId and requestId (three pillars evidence)
  const correlatedSpans = await (await fetch(`http://127.0.0.1:${v2Port}/debug/traces?traceId=${sampleBadTraceId}`)).json();
  const correlatedLogs = await (await fetch(`http://127.0.0.1:${v2Port}/debug/logs?requestId=${sampleBadRequestId}`)).json();
  const diagnosisElapsedMs = Number((performance.now() - deployStart).toFixed(0));

  // 4. Automated Rollback to v1.0.0 & Post-Rollback Verification
  const rollbackStart = performance.now();
  activePort = v1Port;
  const rolledBackVersion = await (await fetch(`${baseUrl}/version`)).json();
  let postRollbackOk = 0;
  for (let i = 0; i < 10; i++) {
    const r = await fetch(`${baseUrl}/api/products?limit=1`);
    if (r.status === 200) postRollbackOk++;
    await r.body?.cancel();
  }
  const rollbackTimeMs = Number((performance.now() - rollbackStart).toFixed(0));

  // Wait briefly for Prometheus to observe v1.0.0 build_info back up
  const prom5xxQuery = await promQuery('sum(http_requests_total{status_class="5xx"})');

  console.log(JSON.stringify({
    date: new Date().toISOString().slice(0, 10),
    node: process.version,
    prometheusScrape: {
      up: scrapeWait.value !== null,
      scrapeReadyMs: scrapeWait.elapsedMs,
      observed5xxCountInProm: prom5xxQuery.data?.result?.[0]?.value?.[1] ?? "0",
    },
    grafana: {
      database: grafanaHealth.database,
      version: grafanaHealth.version,
      datasources: grafanaDatasources.map((d) => ({ name: d.name, type: d.type, url: d.url })),
      dashboards: grafanaDashboards.map((d) => ({ uid: d.uid, title: d.title })),
    },
    baselineDiagnosisWithoutObservability: {
      clientSignalOnly: "HTTP 500",
      correlatedMetrics: 0,
      correlatedTraces: 0,
      correlatedLogs: 0,
    },
    stage12FaultDiagnosis: {
      deployedFaultyVersion: v2Version.version,
      v2FailuresOutOf10: v2Failures,
      prometheusAlertName: alertWait.value?.labels?.alertname ?? null,
      prometheusAlertState: alertWait.value?.state ?? null,
      alertDetectedInMs: alertWait.elapsedMs,
      sampleRequestId: sampleBadRequestId,
      sampleTraceId: sampleBadTraceId,
      matchedSpanStatus: correlatedSpans.spans?.[0]?.status ?? null,
      matchedSpanRoute: correlatedSpans.spans?.[0]?.attributes?.["http.route"] ?? null,
      matchedLogLevel: correlatedLogs.logs?.[0]?.level ?? null,
      totalDiagnosisTimeMs: diagnosisElapsedMs,
    },
    deploymentAndRollback: {
      initialVersion: v1Version.version,
      faultyVersion: v2Version.version,
      rolledBackVersion: rolledBackVersion.version,
      postRollbackSuccessesOutOf10: postRollbackOk,
      rollbackVerificationMs: rollbackTimeMs,
    },
  }, null, 2));
} finally {
  router.close();
  v1Server.close();
  v2Server.close();
  await Promise.all([once(router, "close"), once(v1Server, "close"), once(v2Server, "close")]);
}
