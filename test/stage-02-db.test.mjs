import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { measureConstraints, withLabSchema } from "../experiments/stage-02-db.mjs";

test("PostgreSQL rejects three invalid writes and preserves the valid rows", async () => {
  const result = await measureConstraints();

  assert.deepEqual(result.pgErrors, {
    duplicateEmail: "23505",
    orphanOrder: "23503",
    negativeInventory: "23514",
  });
  assert.deepEqual(result.invalidRows, {
    duplicateRows: 0,
    orphanOrders: 0,
    negativeInventoryRows: 0,
  });
});

test("SQL JOIN reads the order, user and product from the seed", async () => {
  const row = await withLabSchema(async (client) => {
    const sql = await readFile(new URL("../sql/stage-02-order-summary.sql", import.meta.url), "utf8");
    const result = await client.query(sql, [1]);
    return result.rows[0];
  });

  assert.deepEqual(row, {
    order_id: 1,
    email: "ada@example.test",
    sku: "MUG-01",
    quantity: 2,
    line_total_cents: 700,
  });
});

test("query parameters are data even when a value contains SQL punctuation", async () => {
  const rowCount = await withLabSchema(async (client) => {
    const result = await client.query("SELECT id FROM users WHERE email = $1", ["Ada's inbox"]);
    return result.rowCount;
  });

  assert.equal(rowCount, 0);
});
