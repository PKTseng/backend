import { once } from "node:events";
import { createServer } from "node:http";
import { performance } from "node:perf_hooks";
import { CircuitBreaker, RetryBudget, fetchWithResilience } from "../dist/resilience.js";

function percentile(sorted, p) {
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[Math.max(0, idx)].toFixed(2));
}

function createFaultUpstream() {
  let mode = "healthy"; // healthy | brownout | hang | hard_down
  let requestCounter = 0;
  let totalHits = 0;

  const server = createServer((req, res) => {
    totalHits++;
    requestCounter++;
    if (mode === "hard_down") {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "downstream_overloaded" }));
      return;
    }
    if (mode === "hang") {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ shippingCents: 250 }));
        }
      }, 600);
      return;
    }
    if (mode === "brownout" && requestCounter % 3 === 1) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "transient_503" }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ shippingCents: 250 }));
  });

  return {
    server,
    setMode(next) {
      mode = next;
      requestCounter = 0;
    },
    getHits: () => totalHits,
    resetHits() { totalHits = 0; },
  };
}

const upstream = createFaultUpstream();
upstream.server.listen(0, "127.0.0.1");
await once(upstream.server, "listening");
const upstreamUrl = `http://127.0.0.1:${upstream.server.address().port}/quote?productId=1`;

try {
  // === Scenario 1: 33% transient 503 brownout (30 client requests) ===
  // Baseline: no retry
  upstream.resetHits();
  upstream.setMode("brownout");
  let baselineOk = 0;
  const baselineLatencies = [];
  for (let i = 0; i < 30; i++) {
    const t0 = performance.now();
    const r = await fetch(upstreamUrl);
    await r.body?.cancel();
    if (r.ok) baselineOk++;
    baselineLatencies.push(performance.now() - t0);
  }
  baselineLatencies.sort((a, b) => a - b);
  const brownoutBaseline = {
    requests: 30,
    successRate: Number((baselineOk / 30).toFixed(4)),
    downstreamAttempts: upstream.getHits(),
    p95Ms: percentile(baselineLatencies, 95),
  };

  // Stage 11: bounded retry + full jitter backoff + retry budget
  upstream.resetHits();
  upstream.setMode("brownout");
  let resilientOk = 0;
  const resilientLatencies = [];
  const brownoutBreaker = new CircuitBreaker({ failureThreshold: 5, openDurationMs: 300 });
  const brownoutBudget = new RetryBudget({ maxRetryRatio: 0.5, minRetriesFloor: 15 });
  for (let i = 0; i < 30; i++) {
    const t0 = performance.now();
    try {
      const { response } = await fetchWithResilience(upstreamUrl, {}, {
        attemptTimeoutMs: 120,
        overallDeadlineMs: 350,
        maxRetries: 2,
        baseDelayMs: 15,
        maxDelayMs: 60,
        circuitBreaker: brownoutBreaker,
        retryBudget: brownoutBudget,
      });
      await response.body?.cancel();
      if (response.ok) resilientOk++;
    } catch {
      // counted as failed
    }
    resilientLatencies.push(performance.now() - t0);
  }
  resilientLatencies.sort((a, b) => a - b);
  const brownoutResilient = {
    requests: 30,
    successRate: Number((resilientOk / 30).toFixed(4)),
    downstreamAttempts: upstream.getHits(),
    p95Ms: percentile(resilientLatencies, 95),
  };

  // === Scenario 2: Hard Outage / 600ms Hang (25 requests) -> then Recovery ===
  // Baseline: naive 3 immediate retries, NO circuit breaker, NO retry budget
  upstream.resetHits();
  upstream.setMode("hard_down");
  let naiveOutageOk = 0;
  const naiveLatencies = [];
  for (let i = 0; i < 25; i++) {
    const t0 = performance.now();
    for (let a = 0; a < 4; a++) {
      const r = await fetch(upstreamUrl);
      await r.body?.cancel();
      if (r.ok) { naiveOutageOk++; break; }
    }
    naiveLatencies.push(performance.now() - t0);
  }
  const naiveOutageAttempts = upstream.getHits();

  // Baseline hang test (5 requests, no timeout -> every request waits full 600ms)
  upstream.resetHits();
  upstream.setMode("hang");
  const hangBaselineLatencies = [];
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    const r = await fetch(upstreamUrl);
    await r.body?.cancel();
    hangBaselineLatencies.push(performance.now() - t0);
  }
  hangBaselineLatencies.sort((a, b) => a - b);

  // Stage 11: Circuit Breaker + Timeout + Retry Budget under same 25 hard_down requests, then recovery
  upstream.resetHits();
  upstream.setMode("hard_down");
  const outageBreaker = new CircuitBreaker({ failureThreshold: 4, openDurationMs: 250 });
  const outageBudget = new RetryBudget({ maxRetryRatio: 0.2, minRetriesFloor: 3 });
  let fastFailedOpenCount = 0;
  const cbLatencies = [];
  for (let i = 0; i < 25; i++) {
    const t0 = performance.now();
    try {
      const { response } = await fetchWithResilience(upstreamUrl, {}, {
        attemptTimeoutMs: 100,
        overallDeadlineMs: 250,
        maxRetries: 2,
        baseDelayMs: 10,
        maxDelayMs: 40,
        circuitBreaker: outageBreaker,
        retryBudget: outageBudget,
      });
      await response.body?.cancel();
    } catch (err) {
      if (err.name === "CircuitOpenError") fastFailedOpenCount++;
    }
    cbLatencies.push(performance.now() - t0);
  }
  cbLatencies.sort((a, b) => a - b);
  const cbOutageAttempts = upstream.getHits();

  // Hang protection (5 requests capped by 100ms attempt timeout + 180ms overall deadline)
  upstream.setMode("hang");
  const hangBreaker = new CircuitBreaker({ failureThreshold: 10, openDurationMs: 250 });
  const hangResilientLatencies = [];
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    try {
      const { response } = await fetchWithResilience(upstreamUrl, {}, {
        attemptTimeoutMs: 100,
        overallDeadlineMs: 180,
        maxRetries: 0,
        circuitBreaker: hangBreaker,
      });
      await response.body?.cancel();
    } catch {
      // expected TimeoutError
    }
    hangResilientLatencies.push(performance.now() - t0);
  }
  hangResilientLatencies.sort((a, b) => a - b);

  // Recovery after cooldown when downstream becomes healthy again
  upstream.setMode("healthy");
  const recoverStart = performance.now();
  let recovered = false;
  while (!recovered && performance.now() - recoverStart < 2000) {
    try {
      const { response } = await fetchWithResilience(upstreamUrl, {}, {
        attemptTimeoutMs: 100,
        overallDeadlineMs: 200,
        maxRetries: 0,
        circuitBreaker: outageBreaker,
      });
      await response.body?.cancel();
      if (response.ok) recovered = true;
    } catch {
      await new Promise((r) => setTimeout(r, 40));
    }
  }
  const recoveryTimeMs = Number((performance.now() - recoverStart).toFixed(0));

  console.log(JSON.stringify({
    date: new Date().toISOString().slice(0, 10),
    node: process.version,
    scenario1TransientBrownout: {
      baselineNoRetry: brownoutBaseline,
      stage11Resilient: brownoutResilient,
      sloTargetAvailability: 0.99,
      baselineMeetsSlo: brownoutBaseline.successRate >= 0.99,
      stage11MeetsSlo: brownoutResilient.successRate >= 0.99,
    },
    scenario2HardOutageRetryStormProtection: {
      naive3RetriesNoBreaker: {
        requests: 25,
        successes: naiveOutageOk,
        downstreamAttempts: naiveOutageAttempts,
        amplificationFactor: Number((naiveOutageAttempts / 25).toFixed(2)),
      },
      stage11CircuitBreakerAndBudget: {
        requests: 25,
        fastFailedWhileOpen: fastFailedOpenCount,
        downstreamAttempts: cbOutageAttempts,
        amplificationFactor: Number((cbOutageAttempts / 25).toFixed(2)),
        downstreamLoadReductionPct: Number((((naiveOutageAttempts - cbOutageAttempts) / naiveOutageAttempts) * 100).toFixed(1)),
        p95LatencyMs: percentile(cbLatencies, 95),
        recoveryTimeAfterHealthyMs: recoveryTimeMs,
        circuitStateAfterRecovery: outageBreaker.getState(),
      },
    },
    scenario3DownstreamHangTimeout: {
      baselineNoTimeoutMaxMs: Number(Math.max(...hangBaselineLatencies).toFixed(1)),
      stage11CappedTimeoutMaxMs: Number(Math.max(...hangResilientLatencies).toFixed(1)),
    },
  }, null, 2));
} finally {
  upstream.server.close();
  await once(upstream.server, "close");
}
