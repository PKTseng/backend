import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { openDatabase, localDatabaseUrl } from "../dist/db.js";

const migrationsDir = new URL("../sql/migrations/", import.meta.url);
const sampleData = new URL("../sql/stage-02-seed.sql", import.meta.url);

export async function withLabSchema(run, stage = "02") {
  if (!/^[0-9]{2}$/.test(stage)) {
    throw new Error("Expected a two-digit lab stage");
  }
  const url = new URL(process.env.DATABASE_URL ?? localDatabaseUrl);
  if (!["127.0.0.1", "[::1]"].includes(url.hostname) || url.search) {
    throw new Error(`Stage ${stage} experiments require a loopback DATABASE_URL without query options`);
  }

  const migrationFiles = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
  const pool = openDatabase(url.href);
  try {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const schema = `stage_${stage}_` + randomUUID().replaceAll("-", "");
      await client.query("CREATE SCHEMA " + schema);
      await client.query("SET LOCAL search_path TO " + schema);
      for (const file of migrationFiles) {
        await client.query(await readFile(new URL(file, migrationsDir), "utf8"));
      }
      await client.query(await readFile(sampleData, "utf8"));
      return await run(client);
    } finally {
      try {
        await client.query("ROLLBACK");
      } finally {
        client.release();
      }
    }
  } finally {
    await pool.end();
  }
}

async function tryWrite(client, statement, params) {
  await client.query("SAVEPOINT demo_write");
  try {
    await client.query(statement, params);
    return null;
  } catch (error) {
    await client.query("ROLLBACK TO SAVEPOINT demo_write");
    return error.code;
  } finally {
    await client.query("RELEASE SAVEPOINT demo_write");
  }
}

export async function measureConstraints() {
  return withLabSchema(async (client) => {
    const { rows: [{ server_version: version }] } = await client.query("SHOW server_version");
    const pgErrors = {
      duplicateEmail: await tryWrite(client, "INSERT INTO users (email) VALUES ($1)", ["ada@example.test"]),
      orphanOrder: await tryWrite(client, "INSERT INTO orders (user_id) VALUES ($1)", [9999]),
      negativeInventory: await tryWrite(client, "UPDATE inventory SET available = $1", [-1]),
    };
    const { rows: [invalidRows] } = await client.query(
      "SELECT (SELECT count(*) - count(DISTINCT email) FROM users)::int AS \"duplicateRows\", " +
      "(SELECT count(*) FROM orders o LEFT JOIN users u ON u.id = o.user_id WHERE u.id IS NULL)::int AS \"orphanOrders\", " +
      "(SELECT count(*) FROM inventory WHERE available < 0)::int AS \"negativeInventoryRows\"",
    );
    return { version, pgErrors, invalidRows };
  });
}
