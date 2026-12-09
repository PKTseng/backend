import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { localDatabaseUrl, openDatabase } from "../dist/db.js";
import { hashPassword } from "../dist/auth.js";

const migrationsDir = new URL("../sql/migrations/", import.meta.url);
const sampleData = new URL("../sql/stage-02-seed.sql", import.meta.url);

export const STAGE05_ADA = { email: "ada@example.test", password: "AdaLabPassword1!" };
export const STAGE05_BOB = { email: "bob@example.test", password: "BobLabPassword2!" };

export async function withConcurrentSchema(run, stage = "05", poolMax = 16) {
  const url = new URL(process.env.DATABASE_URL ?? localDatabaseUrl);
  if (!["127.0.0.1", "[::1]"].includes(url.hostname) || url.search) {
    throw new Error(`Stage ${stage} requires a loopback DATABASE_URL without query options`);
  }
  const schema = `stage_${stage}_` + randomUUID().replaceAll("-", "");
  const adminPool = openDatabase(url.href, { max: 2 });
  let labPool;
  try {
    await adminPool.query(`CREATE SCHEMA ${schema}`);
    labPool = openDatabase(url.href, { max: poolMax, searchPath: schema });
    const migrationFiles = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
    for (const file of migrationFiles) {
      await labPool.query(await readFile(new URL(file, migrationsDir), "utf8"));
    }
    await labPool.query(await readFile(sampleData, "utf8"));
    const adaHash = await hashPassword(STAGE05_ADA.password);
    const bobHash = await hashPassword(STAGE05_BOB.password);
    await labPool.query("UPDATE users SET password_hash = $1 WHERE id = 1", [adaHash]);
    await labPool.query("INSERT INTO users (email, password_hash) VALUES ($1, $2)", [STAGE05_BOB.email, bobHash]);
    return await run(labPool, schema);
  } finally {
    if (labPool) await labPool.end();
    await adminPool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await adminPool.end();
  }
}

// Local-only naive read-then-write baseline demonstrating Lost Update and Overselling.
async function naiveReadCheckWriteOrder(pool, userId, productId, quantity, barrier) {
  const { rows: [stock] } = await pool.query("SELECT available FROM inventory WHERE product_id = $1", [productId]);
  if (!stock || stock.available < quantity) {
    return { status: 409, reason: "insufficient_inventory" };
  }
  // Synchronize both sessions right after reading the stale stock value to make the race deterministic.
  await barrier();
  const nextAvailable = stock.available - quantity;
  await pool.query("UPDATE inventory SET available = $1 WHERE product_id = $2", [nextAvailable, productId]);
  const { rows: [order] } = await pool.query("INSERT INTO orders (user_id) VALUES ($1) RETURNING id", [userId]);
  await pool.query(
    "INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents) VALUES ($1, $2, $3, 350)",
    [order.id, productId, quantity],
  );
  return { status: 201, orderId: order.id };
}

function createBarrier(parties) {
  let arrived = 0;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  return () => {
    arrived++;
    if (arrived >= parties) release();
    return gate;
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await withConcurrentSchema(async (pool) => {
    const { rows: [{ server_version: postgres }] } = await pool.query("SHOW server_version");
    const barrier = createBarrier(2);
    const results = await Promise.all([
      naiveReadCheckWriteOrder(pool, 1, 1, 7, barrier),
      naiveReadCheckWriteOrder(pool, 2, 1, 7, barrier),
    ]);
    const { rows: [state] } = await pool.query(`
      SELECT
        (SELECT available FROM inventory WHERE product_id = 1) AS remaining_inventory,
        (SELECT count(*)::int FROM orders WHERE id > 1) AS created_orders,
        (SELECT COALESCE(sum(quantity), 0)::int FROM order_items WHERE order_id > 1) AS total_sold_qty
    `);
    console.log(JSON.stringify({
      scenario: "stage-05-baseline-naive-read-modify-write",
      node: process.version,
      postgres,
      initialInventory: 10,
      concurrentRequests: "2 sessions x qty 7",
      statuses: results.map((r) => r.status),
      state,
      oversoldUnits: Math.max(0, state.total_sold_qty - 10),
    }, null, 2));
  });
}
