import { readdir, readFile } from "node:fs/promises";
import { openDatabase } from "../dist/db.js";

const migrationsDirectory = new URL("../sql/migrations/", import.meta.url);
const filenames = (await readdir(migrationsDirectory)).filter((file) => file.endsWith(".sql")).sort();
const pool = openDatabase();

try {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Serialize concurrent migration attempts against the same database.
    await client.query("SELECT pg_advisory_xact_lock(3621802)");
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (filename text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    for (const filename of filenames) {
      const { rowCount } = await client.query("SELECT filename FROM schema_migrations WHERE filename = $1", [filename]);
      if (rowCount) continue;

      const sql = await readFile(new URL(filename, migrationsDirectory), "utf8");
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [filename]);
      console.log("Applied " + filename);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
} finally {
  await pool.end();
}
