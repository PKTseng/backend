import { execFile } from "node:child_process";
import { once } from "node:events";
import { readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";
import { createApp } from "../dist/app.js";
import { createSession } from "../dist/auth.js";
import { withConcurrentSchema } from "./stage-05-baseline.mjs";

const execFileAsync = promisify(execFile);
const k6Path = resolve(".lab/stage-06/k6/k6.exe");
const k6Script = resolve("experiments/stage-06-k6.js");

const EXPLAIN_SQL = `
EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
WITH page_orders AS (
  SELECT o.id, o.user_id, o.status
  FROM orders o
  WHERE o.user_id = $1 AND o.status = $2 AND o.id > $3
  ORDER BY o.id
  LIMIT $4
)
SELECT o.id, o.user_id AS "userId", o.status,
       COALESCE(
         json_agg(json_build_object(
           'productId', i.product_id, 'quantity', i.quantity, 'unitPriceCents', i.unit_price_cents
         ) ORDER BY i.product_id) FILTER (WHERE i.product_id IS NOT NULL), '[]'::json
       ) AS items
FROM page_orders o
LEFT JOIN order_items i ON i.order_id = o.id
GROUP BY o.id, o.user_id, o.status
ORDER BY o.id
`;

function collectPlanNodes(node, out = []) {
  if (!node) return out;
  out.push({
    type: node["Node Type"],
    relation: node["Relation Name"],
    index: node["Index Name"],
    actualRows: node["Actual Rows"],
    rowsRemovedByFilter: node["Rows Removed by Filter"],
    sharedHitBlocks: node["Shared Hit Blocks"],
    sharedReadBlocks: node["Shared Read Blocks"],
  });
  for (const child of node.Plans ?? []) {
    collectPlanNodes(child, out);
  }
  return out;
}

async function runExplain(pool, userId) {
  const { rows } = await pool.query(EXPLAIN_SQL, [userId, "pending", 0, 21]);
  const root = rows[0]["QUERY PLAN"][0];
  const nodes = collectPlanNodes(root.Plan);
  const ordersScan = nodes.find((n) => n.relation === "orders" || n.index?.startsWith("orders_"));
  return {
    executionTimeMs: Number(root["Execution Time"].toFixed(3)),
    planningTimeMs: Number(root["Planning Time"].toFixed(3)),
    ordersScan,
  };
}

async function runK6(baseUrl, token, vus = 10, duration = "5s") {
  const summaryPath = join(tmpdir(), `k6-stage06-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  try {
    // Warm up connection pool and shared_buffers
    for (let i = 0; i < 10; i++) {
      const r = await fetch(`${baseUrl}/api/orders?status=pending&limit=20`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      await r.body?.cancel();
    }
    await execFileAsync(k6Path, [
      "run",
      "--quiet",
      "--no-usage-report",
      "--summary-export",
      summaryPath,
      k6Script,
    ], {
      env: { ...process.env, BASE_URL: baseUrl, TOKEN: token, VUS: String(vus), DURATION: duration },
    });
    const summary = JSON.parse(await readFile(summaryPath, "utf8"));
    const dur = summary.metrics.http_req_duration;
    const reqs = summary.metrics.http_reqs;
    const failed = summary.metrics.http_req_failed;
    return {
      vus,
      duration,
      totalRequests: reqs.count,
      throughputReqPerSec: Number(reqs.rate.toFixed(2)),
      errorRate: Number((failed.value ?? failed.rate ?? 0).toFixed(4)),
      latencyMs: {
        avg: Number(dur.avg.toFixed(2)),
        p50: Number(dur.med.toFixed(2)),
        p95: Number(dur["p(95)"].toFixed(2)),
        max: Number(dur.max.toFixed(2)),
      },
    };
  } finally {
    await rm(summaryPath, { force: true });
  }
}

async function measureWriteOverhead(pool) {
  const start = performance.now();
  await pool.query(`
    INSERT INTO orders (user_id, status)
    SELECT 1 + (g % 500), (ARRAY['pending','paid','cancelled'])[1 + (g % 3)]
    FROM generate_series(1, 2000) AS g
  `);
  const insert2000Ms = Number((performance.now() - start).toFixed(2));
  const { rows: [sizes] } = await pool.query(`
    SELECT pg_relation_size('orders')::bigint AS table_bytes,
           pg_indexes_size('orders')::bigint AS indexes_bytes
  `);
  return {
    insert2000OrdersMs: insert2000Ms,
    tableBytes: Number(sizes.table_bytes),
    indexesBytes: Number(sizes.indexes_bytes),
  };
}

await withConcurrentSchema(async (pool) => {
  const { rows: [{ server_version: postgres }] } = await pool.query("SHOW server_version");
  const { stdout: k6VersionOut } = await execFileAsync(k6Path, ["version"]);
  const k6Version = k6VersionOut.trim().split("\n")[0];

  // Seed 500 users and 50,000 orders + 50,000 order_items
  await pool.query(`
    INSERT INTO users (email)
    SELECT 'bench' || g || '@example.test'
    FROM generate_series(3, 500) AS g
  `);
  await pool.query(`
    WITH inserted AS (
      INSERT INTO orders (user_id, status)
      SELECT 1 + (g % 500), (ARRAY['pending','paid','cancelled'])[1 + (g % 3)]
      FROM generate_series(1, 50000) AS g
      RETURNING id
    )
    INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents)
    SELECT id, 1, 1, 350 FROM inserted
  `);

  const targetUserId = 42;
  const session = await createSession(pool, targetUserId);
  const server = createServer(createApp(pool));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // BEFORE: drop the Stage 06 composite indexes
    await pool.query("DROP INDEX IF EXISTS orders_user_id_id_idx");
    await pool.query("DROP INDEX IF EXISTS orders_user_id_status_id_idx");
    await pool.query("ANALYZE orders; ANALYZE order_items;");

    const beforeExplain = await runExplain(pool, targetUserId);
    const beforeLoad = await runK6(baseUrl, session.token, 10, "5s");
    const beforeWrite = await measureWriteOverhead(pool);

    // AFTER: create the Stage 06 composite indexes
    await pool.query("CREATE INDEX orders_user_id_id_idx ON orders (user_id, id)");
    await pool.query("CREATE INDEX orders_user_id_status_id_idx ON orders (user_id, status, id)");
    await pool.query("ANALYZE orders; ANALYZE order_items;");

    const afterExplain = await runExplain(pool, targetUserId);
    const afterLoad = await runK6(baseUrl, session.token, 10, "5s");
    const afterWrite = await measureWriteOverhead(pool);

    console.log(JSON.stringify({
      date: new Date().toISOString().slice(0, 10),
      node: process.version,
      postgres,
      k6: k6Version,
      dataset: { users: 500, initialOrders: 50001, targetUserId },
      beforeIndex: { explain: beforeExplain, k6: beforeLoad, writeAndStorage: beforeWrite },
      afterIndex: { explain: afterExplain, k6: afterLoad, writeAndStorage: afterWrite },
    }, null, 2));
  } finally {
    server.close();
    await once(server, "close");
  }
}, "06", 20);
