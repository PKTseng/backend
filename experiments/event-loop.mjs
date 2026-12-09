import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";

const child = fork(new URL("./event-loop-server.mjs", import.meta.url));
const childClosed = new Promise((resolve) => child.once("close", resolve));
const modes = ["blocking", "non-blocking"];
const warmupPairs = 3;
const measuredPairs = 15;

async function nextMessage() {
  const [message] = await once(child, "message", { signal: AbortSignal.timeout(5000) });
  return message;
}

async function measure(url) {
  const start = performance.now();
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
  await response.arrayBuffer();
  assert.equal(response.status, 200, url);
  return performance.now() - start;
}

async function runPair(baseUrl, mode) {
  const probe = nextMessage().then((message) => {
    assert.equal(message.mode, mode);
    return measure(`${baseUrl}/health`);
  });
  const slowRequest = measure(`${baseUrl}/lab/slow/${mode}`);
  const [healthMs, slowMs] = await Promise.all([probe, slowRequest]);
  return { healthMs, slowMs };
}

function percentile(values, fraction) {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.ceil(fraction * sorted.length) - 1].toFixed(2);
}

try {
  const { port } = await nextMessage();
  assert.ok(Number.isInteger(port) && port > 0);
  const baseUrl = `http://127.0.0.1:${port}`;
  const samples = { blocking: [], "non-blocking": [] };

  for (let pair = 0; pair < warmupPairs + measuredPairs; pair++) {
    const order = pair % 2 === 0 ? modes : [...modes].reverse();

    for (const mode of order) {
      const result = await runPair(baseUrl, mode);
      if (pair >= warmupPairs) samples[mode].push(result);
    }
  }

  console.table(modes.map((mode) => {
    const health = samples[mode].map(({ healthMs }) => healthMs);
    const slow = samples[mode].map(({ slowMs }) => slowMs);
    return {
      mode,
      samples: health.length,
      health_p50_ms: percentile(health, 0.5),
      health_p95_ms: percentile(health, 0.95),
      slow_p50_ms: percentile(slow, 0.5),
      slow_p95_ms: percentile(slow, 0.95),
    };
  }));
} finally {
  child.kill();
  await childClosed;
}
