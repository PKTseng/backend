import { Router } from "express";
import { createSingleItemOrder, getOrder, listProducts, type CatalogDatabase, type CreateOrder } from "./catalog.js";
import { parseJsonBody, requireJson } from "./http-json.js";
import { DEFAULT_PRODUCT_LIMIT, MAX_PRODUCT_LIMIT, MAX_SQL_INTEGER } from "./openapi.js";

function parseInteger(value: unknown, minimum: number, maximum: number) {
  if (typeof value !== "string" || !/^[0-9]+$/.test(value)) return undefined;
  const number = Number(value);
  return number >= minimum && number <= maximum ? number : undefined;
}

function isPositiveSqlInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= MAX_SQL_INTEGER;
}

function isCreateOrder(value: unknown): value is CreateOrder {
  if (typeof value !== "object" || value === null || Object.keys(value).length !== 3) return false;
  const order = value as Partial<Record<keyof CreateOrder, unknown>>;
  return isPositiveSqlInteger(order.userId) && isPositiveSqlInteger(order.productId) && isPositiveSqlInteger(order.quantity);
}

export function createApiRouter(database: CatalogDatabase) {
  const router = Router();

  router.get("/products", async (req, res) => {
    const limit = parseInteger(req.query.limit ?? String(DEFAULT_PRODUCT_LIMIT), 1, MAX_PRODUCT_LIMIT);
    const afterId = parseInteger(req.query.afterId ?? "0", 0, MAX_SQL_INTEGER);
    if (limit === undefined || afterId === undefined) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    res.json(await listProducts(database, afterId, limit));
  });

  router.get("/orders/:id", async (req, res) => {
    const id = parseInteger(req.params.id, 1, MAX_SQL_INTEGER);
    if (id === undefined) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    const order = await getOrder(database, id);
    if (!order) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.json(order);
  });

  router.post("/orders", requireJson, parseJsonBody, async (req, res) => {
    const input: unknown = req.body;
    if (!isCreateOrder(input)) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    const order = await createSingleItemOrder(database, input);
    if (!order) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.location(`/api/orders/${order.id}`).status(201).json(order);
  });

  return router;
}
