import assert from "node:assert/strict";
import { test } from "node:test";
import { postOrder, withStage03Api } from "../experiments/stage-03-api.mjs";

const createOrder = { userId: 1, productId: 1, quantity: 2 };
const seededOrder = {
  id: 1,
  userId: 1,
  status: "pending",
  items: [{ productId: 1, quantity: 2, unitPriceCents: 350 }],
};

test("product IDs provide stable pages and a null end cursor", async () => {
  await withStage03Api(async (baseUrl) => {
    const first = await fetch(`${baseUrl}/api/products?limit=1`);
    assert.equal(first.status, 200);
    const page = await first.json();
    assert.deepEqual(page, {
      items: [{ id: 1, sku: "MUG-01", name: "Lab Mug", priceCents: 350, available: 10 }],
      nextAfterId: 1,
    });
    const second = await fetch(`${baseUrl}/api/products?limit=1&afterId=${page.nextAfterId}`);
    assert.equal(second.status, 200);
    assert.deepEqual(await second.json(), {
      items: [{ id: 2, sku: "NOTE-01", name: "Lab Notebook", priceCents: 150, available: 0 }],
      nextAfterId: null,
    });
    const empty = await fetch(`${baseUrl}/api/products?afterId=2`);
    assert.deepEqual(await empty.json(), { items: [], nextAfterId: null });
  });
});

test("malformed and oversized pagination or order IDs return 400", async () => {
  await withStage03Api(async (baseUrl) => {
    for (const path of [
      "/api/products?limit=0", "/api/products?limit=101", "/api/products?limit=1.5",
      "/api/products?limit=1&limit=2", "/api/products?afterId=2147483648",
      "/api/orders/0", "/api/orders/2147483648", "/api/orders/abc",
    ]) {
      const response = await fetch(baseUrl + path);
      assert.equal(response.status, 400, path);
      assert.deepEqual(await response.json(), { error: "invalid_request" });
    }
  });
});

test("order lookup returns the saved price and 404 for an unknown ID", async () => {
  await withStage03Api(async (baseUrl, database) => {
    await database.query("UPDATE products SET price_cents = 400 WHERE id = 1");
    const present = await fetch(`${baseUrl}/api/orders/1`);
    assert.equal(present.status, 200);
    assert.deepEqual(await present.json(), seededOrder);
    const missing = await fetch(`${baseUrl}/api/orders/99`);
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: "not_found" });
  });
});

test("order creation returns a Location, snapshots the price, and leaves inventory at its initial value", async () => {
  await withStage03Api(async (baseUrl, database) => {
    await database.query("UPDATE products SET price_cents = 400 WHERE id = 1");
    const response = await postOrder(baseUrl, JSON.stringify(createOrder));
    assert.equal(response.status, 201);
    assert.equal(response.headers.get("location"), "/api/orders/2");
    const order = { ...seededOrder, id: 2, items: [{ ...seededOrder.items[0], unitPriceCents: 400 }] };
    assert.deepEqual(await response.json(), order);
    const saved = await fetch(baseUrl + response.headers.get("location"));
    assert.deepEqual(await saved.json(), order);
    const { rows: [inventory] } = await database.query("SELECT available FROM inventory WHERE product_id = 1");
    assert.equal(inventory.available, 10);
  });
});

test("invalid bodies and missing references leave the seed as the only order", async () => {
  await withStage03Api(async (baseUrl, database) => {
    for (const [body, type, status, error] of [
      ["{", "application/json", 400, "invalid_request"],
      [JSON.stringify({ ...createOrder, quantity: "2" }), "application/json", 400, "invalid_request"],
      [JSON.stringify({ ...createOrder, quantity: 2147483648 }), "application/json", 400, "invalid_request"],
      [JSON.stringify({ ...createOrder, unitPriceCents: 1 }), "application/json", 400, "invalid_request"],
      [JSON.stringify({ ...createOrder, userId: 99 }), "application/json", 404, "not_found"],
      [JSON.stringify({ ...createOrder, productId: 99 }), "application/json", 404, "not_found"],
      [JSON.stringify(createOrder), "text/plain", 415, "unsupported_media_type"],
      [" " + " ".repeat(17 * 1024), "application/json", 413, "payload_too_large"],
    ]) {
      const response = await postOrder(baseUrl, body, type);
      assert.equal(response.status, status, body.slice(0, 90));
      assert.deepEqual(await response.json(), { error });
    }
    const { rows: [state] } = await database.query(`
      SELECT (SELECT count(*) FROM orders)::int AS orders,
             (SELECT count(*) FROM order_items)::int AS items
    `);
    assert.deepEqual(state, { orders: 1, items: 1 });
  });
});

test("an item write failure leaves no order header", async () => {
  await withStage03Api(async (baseUrl, database) => {
    await database.query("ALTER TABLE order_items ADD CHECK (quantity <> 3)");
    await database.query("SAVEPOINT before_request");
    const response = await postOrder(baseUrl, JSON.stringify({ ...createOrder, quantity: 3 }));
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: "internal_error" });
    await database.query("ROLLBACK TO SAVEPOINT before_request");
    const { rows: [state] } = await database.query(`
      SELECT (SELECT count(*) FROM orders)::int AS orders,
             (SELECT count(*) FROM order_items)::int AS items
    `);
    assert.deepEqual(state, { orders: 1, items: 1 });
  });
});

function assertSchema(value, schema, spec) {
  if (schema.$ref) {
    assert.match(schema.$ref, /^#\/components\/schemas\//);
    assertSchema(value, spec.components.schemas[schema.$ref.split("/").at(-1)], spec);
    return;
  }
  const type = value === null ? "null" : Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value;
  assert.ok([schema.type].flat().includes(type), `Unexpected schema type ${type}`);
  if (schema.enum) assert.ok(schema.enum.includes(value));
  if (type === "integer") {
    assert.ok(value >= (schema.minimum ?? -Infinity));
    assert.ok(value <= (schema.maximum ?? Infinity));
  }
  if (type === "object") {
    for (const key of schema.required) assert.ok(Object.hasOwn(value, key));
    if (schema.additionalProperties === false) {
      assert.ok(Object.keys(value).every((key) => Object.hasOwn(schema.properties, key)));
    }
    for (const [key, child] of Object.entries(schema.properties)) {
      if (Object.hasOwn(value, key)) assertSchema(value[key], child, spec);
    }
  }
  if (type === "array") {
    for (const child of value) assertSchema(child, schema.items, spec);
  }
}

test("served OpenAPI declares observed HTTP statuses and JSON shapes", async () => {
  await withStage03Api(async (baseUrl) => {
    const document = await fetch(`${baseUrl}/openapi.json`);
    assert.equal(document.status, 200);
    const spec = await document.json();
    assert.match(spec.openapi, /^3\.1\./);
    const paths = spec.paths;
    assertSchema(createOrder, paths["/api/orders"].post.requestBody.content["application/json"].schema, spec);
    for (const [path, method, response, status] of [
      ["/api/products", "get", await fetch(`${baseUrl}/api/products?limit=1`), 200],
      ["/api/products", "get", await fetch(`${baseUrl}/api/products`), 200],
      ["/api/products", "get", await fetch(`${baseUrl}/api/products?limit=0`), 400],
      ["/api/orders/{id}", "get", await fetch(`${baseUrl}/api/orders/1`), 200],
      ["/api/orders/{id}", "get", await fetch(`${baseUrl}/api/orders/99`), 404],
      ["/api/orders", "post", await postOrder(baseUrl, JSON.stringify(createOrder)), 201],
      ["/api/orders", "post", await postOrder(baseUrl, "{"), 400],
    ]) {
      assert.equal(response.status, status);
      const documented = paths[path][method].responses[status];
      assert.ok(documented, `Missing OpenAPI response for ${method} ${path} ${status}`);
      if (status === 201) assert.ok(documented.headers.Location && response.headers.has("location"));
      assertSchema(await response.json(), documented.content["application/json"].schema, spec);
    }
  });
});
