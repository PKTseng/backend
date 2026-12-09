import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const baseUrl = process.env.STAGE08_BASE_URL ?? "http://127.0.0.1:8088";

async function composeAction(action) {
  await execFileAsync("powershell", [
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    "scripts/stage-08-compose.ps1",
    action,
  ]);
}

async function waitForHealth(expectedStatus = 200, timeoutMs = 15000) {
  const start = performance.now();
  while (performance.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${baseUrl}/ready`);
      await r.body?.cancel();
      if (r.status === expectedStatus) return Number((performance.now() - start).toFixed(0));
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for status ${expectedStatus}`);
}

// 1. Multi-instance Round-Robin distribution
const distribution = {};
for (let i = 0; i < 40; i++) {
  const r = await fetch(`${baseUrl}/health`);
  const id = r.headers.get("x-instance-id") ?? "unknown";
  distribution[id] = (distribution[id] ?? 0) + 1;
  await r.body?.cancel();
}

// 2. Cross-instance shared state (PostgreSQL sessions/orders + Redis product cache)
const email = `scale-${randomUUID().slice(0, 8)}@example.test`;
const password = "ScalePassword1!";
await (await fetch(`${baseUrl}/api/auth/register`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email, password }),
})).text();
const loginBody = await (await fetch(`${baseUrl}/api/auth/login`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email, password }),
})).json();
const token = loginBody.token;

const createOrderResp = await fetch(`${baseUrl}/api/orders`, {
  method: "POST",
  headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  body: JSON.stringify({ productId: 1, quantity: 1 }),
});
const createdOrder = await createOrderResp.json();
const createdOnInstance = createOrderResp.headers.get("x-instance-id");

const crossInstanceOrderReads = {};
let crossInstanceErrors = 0;
for (let i = 0; i < 16; i++) {
  const r = await fetch(`${baseUrl}/api/orders/${createdOrder.id}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (r.status === 200) {
    const id = r.headers.get("x-instance-id") ?? "unknown";
    crossInstanceOrderReads[id] = (crossInstanceOrderReads[id] ?? 0) + 1;
  } else {
    crossInstanceErrors++;
  }
  await r.body?.cancel();
}

const cacheHitsByInstance = {};
for (let i = 0; i < 10; i++) {
  const r = await fetch(`${baseUrl}/api/products/1`);
  const id = r.headers.get("x-instance-id") ?? "unknown";
  const xc = r.headers.get("x-cache") ?? "NONE";
  const key = `${id}:${xc}`;
  cacheHitsByInstance[key] = (cacheHitsByInstance[key] ?? 0) + 1;
  await r.body?.cancel();
}

// 3. Multi-instance failover: stop app-2 while sending 40 live requests
let failoverSending = true;
const failoverStats = { ok: 0, failed: 0, byInstance: {}, firstFailAtMs: null, recoveredAtMs: null };
const failoverStart = performance.now();
const stopPromise = (async () => {
  await new Promise((r) => setTimeout(r, 250));
  await composeAction("stop-app2");
})();

let sent = 0;
while (sent < 40 && failoverSending) {
  sent++;
  try {
    const r = await fetch(`${baseUrl}/health`);
    if (r.status === 200) {
      failoverStats.ok++;
      const id = r.headers.get("x-instance-id") ?? "unknown";
      failoverStats.byInstance[id] = (failoverStats.byInstance[id] ?? 0) + 1;
      if (failoverStats.firstFailAtMs !== null && failoverStats.recoveredAtMs === null) {
        failoverStats.recoveredAtMs = Number((performance.now() - failoverStart).toFixed(0));
      }
    } else {
      failoverStats.failed++;
      if (failoverStats.firstFailAtMs === null) {
        failoverStats.firstFailAtMs = Number((performance.now() - failoverStart).toFixed(0));
      }
    }
    await r.body?.cancel();
  } catch {
    failoverStats.failed++;
  }
  await new Promise((r) => setTimeout(r, 60));
}
await stopPromise;

// Post-stop check: 10 requests with only app-1 alive
const degradedDistribution = {};
let degradedErrors = 0;
for (let i = 0; i < 10; i++) {
  const r = await fetch(`${baseUrl}/health`);
  if (r.status === 200) {
    const id = r.headers.get("x-instance-id") ?? "unknown";
    degradedDistribution[id] = (degradedDistribution[id] ?? 0) + 1;
  } else {
    degradedErrors++;
  }
  await r.body?.cancel();
}

// 4. Single-instance outage baseline: stop app-1 too (0 healthy instances)
await composeAction("stop-app1");
const singleInstanceOutageStatuses = {};
for (let i = 0; i < 10; i++) {
  const r = await fetch(`${baseUrl}/health`);
  singleInstanceOutageStatuses[r.status] = (singleInstanceOutageStatuses[r.status] ?? 0) + 1;
  await r.body?.cancel();
}

// 5. Restore both instances and measure recovery time
const recoverStart = performance.now();
await Promise.all([composeAction("start-app1"), composeAction("start-app2")]);
await waitForHealth(200);
// Wait briefly for Nginx fail_timeout=3s to clear so both backends receive traffic again
await new Promise((r) => setTimeout(r, 3200));
const recoveryTimeMs = Number((performance.now() - recoverStart).toFixed(0));

const recoveredDistribution = {};
for (let i = 0; i < 20; i++) {
  const r = await fetch(`${baseUrl}/health`);
  const id = r.headers.get("x-instance-id") ?? "unknown";
  recoveredDistribution[id] = (recoveredDistribution[id] ?? 0) + 1;
  await r.body?.cancel();
}

console.log(JSON.stringify({
  date: new Date().toISOString().slice(0, 10),
  node: process.version,
  baseUrl,
  multiInstanceRoundRobin: distribution,
  sharedStateAcrossInstances: {
    createdOnInstance,
    crossInstanceOrderReads,
    crossInstanceErrors,
    cacheHitsByInstance,
  },
  multiInstanceFailoverStopApp2: {
    duringStop: failoverStats,
    errorRate: Number((failoverStats.failed / (failoverStats.ok + failoverStats.failed)).toFixed(4)),
    afterStopDistribution: degradedDistribution,
    afterStopErrors: degradedErrors,
  },
  singleInstanceOutageBaseline: {
    requests: 10,
    statuses: singleInstanceOutageStatuses,
    errorRate: 1,
  },
  recoveryAfterRestart: {
    recoveryTimeMs,
    recoveredDistribution,
  },
}, null, 2));
