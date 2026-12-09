import { Router } from "express";
import { createAuthRouter, getAuthUser, requireAuth } from "./auth.js";
import {
  cancelOrder,
  createSingleItemOrder,
  getOrder,
  listProducts,
  listUserOrders,
  type CatalogDatabase,
  type OrderStatus,
} from "./catalog.js";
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

type AuthenticatedCreateOrder = { productId: number; quantity: number };

function isAuthenticatedCreateOrder(value: unknown): value is AuthenticatedCreateOrder {
  if (typeof value !== "object" || value === null || Object.keys(value).length !== 2) return false;
  const order = value as Partial<Record<keyof AuthenticatedCreateOrder, unknown>>;
  return isPositiveSqlInteger(order.productId) && isPositiveSqlInteger(order.quantity);
}

export function createApiRouter(database: CatalogDatabase) {
  const router = Router();
  const authenticate = requireAuth(database);

  router.use("/auth", createAuthRouter(database));

  router.get("/products", async (req, res) => {
    const limit = parseInteger(req.query.limit ?? String(DEFAULT_PRODUCT_LIMIT), 1, MAX_PRODUCT_LIMIT);
    const afterId = parseInteger(req.query.afterId ?? "0", 0, MAX_SQL_INTEGER);
    if (limit === undefined || afterId === undefined) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    res.json(await listProducts(database, afterId, limit));
  });

  router.get("/orders", authenticate, async (req, res) => {
    const limit = parseInteger(req.query.limit ?? String(DEFAULT_PRODUCT_LIMIT), 1, MAX_PRODUCT_LIMIT);
    const afterId = parseInteger(req.query.afterId ?? "0", 0, MAX_SQL_INTEGER);
    const rawStatus = req.query.status;
    let status: OrderStatus | undefined;
    if (rawStatus !== undefined) {
      if (rawStatus === "pending" || rawStatus === "paid" || rawStatus === "cancelled") {
        status = rawStatus;
      } else {
        res.status(400).json({ error: "invalid_request" });
        return;
      }
    }
    if (limit === undefined || afterId === undefined) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    const authUser = getAuthUser(res);
    res.json(await listUserOrders(database, authUser.id, afterId, limit, status));
  });

  router.get("/orders/:id", authenticate, async (req, res) => {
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
    const authUser = getAuthUser(res);
    if (order.userId !== authUser.id) {
      res.status(403).json({ error: "forbidden" });
      return;
    }
    res.json(order);
  });

  router.post("/orders", authenticate, requireJson, parseJsonBody, async (req, res) => {
    const input: unknown = req.body;
    if (!isAuthenticatedCreateOrder(input)) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    const authUser = getAuthUser(res);
    const result = await createSingleItemOrder(database, {
      userId: authUser.id,
      productId: input.productId,
      quantity: input.quantity,
    });
    if (result.outcome === "not_found") {
      res.status(404).json({ error: "not_found" });
      return;
    }
    if (result.outcome === "insufficient_inventory") {
      res.status(409).json({ error: "insufficient_inventory" });
      return;
    }
    res.location(`/api/orders/${result.order.id}`).status(201).json(result.order);
  });

  router.post("/orders/:id/cancel", authenticate, async (req, res) => {
    const id = parseInteger(req.params.id, 1, MAX_SQL_INTEGER);
    if (id === undefined) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    const authUser = getAuthUser(res);
    const result = await cancelOrder(database, id, authUser.id);
    if (result.outcome === "not_found") {
      res.status(404).json({ error: "not_found" });
      return;
    }
    if (result.outcome === "forbidden") {
      res.status(403).json({ error: "forbidden" });
      return;
    }
    if (result.outcome === "not_cancellable") {
      res.status(409).json({ error: "order_not_cancellable" });
      return;
    }
    res.json(result.order);
  });

  return router;
}
