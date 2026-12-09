import { Router } from "express";
import { createAuthRouter, getAuthUser, requireAuth } from "./auth.js";
import type { ProductCache } from "./cache.js";
import type { NotificationPublisher } from "./queue.js";
import {
  cancelOrder,
  createSingleItemOrder,
  getOrder,
  getProduct,
  listProducts,
  listUserOrders,
  updateProductPrice,
  type CatalogDatabase,
  type OrderStatus,
} from "./catalog.js";
import { parseJsonBody, requireJson } from "./http-json.js";
import { DEFAULT_PRODUCT_LIMIT, MAX_PRODUCT_LIMIT, MAX_SQL_INTEGER } from "./openapi.js";
import { requestOrderPayment } from "./outbox.js";
import { CircuitOpenError, type ShippingQuoteClient } from "./resilience.js";

function parseInteger(value: unknown, minimum: number, maximum: number) {
  if (typeof value !== "string" || !/^[0-9]+$/.test(value)) return undefined;
  const number = Number(value);
  return number >= minimum && number <= maximum ? number : undefined;
}

function isPositiveSqlInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= MAX_SQL_INTEGER;
}

function isNonnegativeSqlInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_SQL_INTEGER;
}

type AuthenticatedCreateOrder = { productId: number; quantity: number };

function isAuthenticatedCreateOrder(value: unknown): value is AuthenticatedCreateOrder {
  if (typeof value !== "object" || value === null || Object.keys(value).length !== 2) return false;
  const order = value as Partial<Record<keyof AuthenticatedCreateOrder, unknown>>;
  return isPositiveSqlInteger(order.productId) && isPositiveSqlInteger(order.quantity);
}

function parsePriceUpdate(value: unknown): number | undefined {
  if (typeof value !== "object" || value === null || Object.keys(value).length !== 1) return undefined;
  const candidate = value as { priceCents?: unknown };
  return isNonnegativeSqlInteger(candidate.priceCents) ? candidate.priceCents : undefined;
}

export type ApiOptions = {
  productCache?: ProductCache;
  notificationPublisher?: NotificationPublisher;
  quoteClient?: ShippingQuoteClient;
  // Local-lab-only synchronous baseline hook to demonstrate blocking notification latency.
  syncNotificationHandler?: (orderId: number, userId: number) => Promise<void>;
};

export function createApiRouter(database: CatalogDatabase, options: ApiOptions = {}) {
  const router = Router();
  const authenticate = requireAuth(database);
  const { productCache, notificationPublisher, quoteClient, syncNotificationHandler } = options;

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

  router.get("/products/:id", async (req, res) => {
    const id = parseInteger(req.params.id, 1, MAX_SQL_INTEGER);
    if (id === undefined) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }

    if (productCache) {
      const cached = await productCache.get(id);
      if (typeof cached === "string") {
        res.setHeader("X-Cache", "HIT");
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.send(cached);
        return;
      }
      const product = await getProduct(database, id);
      if (!product) {
        res.setHeader("X-Cache", cached === undefined ? "BYPASS" : "MISS");
        res.status(404).json({ error: "not_found" });
        return;
      }
      const serialized = JSON.stringify(product);
      if (cached === null) {
        await productCache.set(id, serialized);
        res.setHeader("X-Cache", "MISS");
      } else {
        res.setHeader("X-Cache", "BYPASS");
      }
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.send(serialized);
      return;
    }

    res.setHeader("X-Cache", "BYPASS");
    const product = await getProduct(database, id);
    if (!product) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.json(product);
  });

  router.get("/products/:id/quote", async (req, res) => {
    const id = parseInteger(req.params.id, 1, MAX_SQL_INTEGER);
    if (id === undefined) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    if (!quoteClient) {
      res.json({ productId: id, shippingCents: 500, source: "fallback", attempts: 0, circuitState: "CLOSED" });
      return;
    }
    try {
      const quote = await quoteClient.getQuote(id);
      res.json(quote);
    } catch (error) {
      if (error instanceof CircuitOpenError) {
        res.setHeader("Retry-After", String(Math.max(1, Math.ceil(error.retryAfterMs / 1000))));
        res.status(503).json({ error: "upstream_circuit_open" });
        return;
      }
      res.status(503).json({ error: "upstream_unavailable" });
    }
  });

  router.patch("/products/:id", authenticate, requireJson, parseJsonBody, async (req, res) => {
    const id = parseInteger(req.params.id, 1, MAX_SQL_INTEGER);
    const priceCents = parsePriceUpdate(req.body);
    if (id === undefined || priceCents === undefined) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    const updated = await updateProductPrice(database, id, priceCents);
    if (!updated) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    if (productCache) {
      await productCache.invalidate(id);
    }
    res.json(updated);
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
    const rawKey = req.headers["idempotency-key"];
    let idempotencyKey: string | undefined;
    if (rawKey !== undefined) {
      if (typeof rawKey !== "string" || rawKey.trim().length < 1 || rawKey.trim().length > 128) {
        res.status(400).json({ error: "invalid_request" });
        return;
      }
      idempotencyKey = rawKey.trim();
    }

    const authUser = getAuthUser(res);
    const result = await createSingleItemOrder(database, {
      userId: authUser.id,
      productId: input.productId,
      quantity: input.quantity,
      idempotencyKey,
    });
    if (result.outcome === "not_found") {
      res.status(404).json({ error: "not_found" });
      return;
    }
    if (result.outcome === "insufficient_inventory") {
      res.status(409).json({ error: "insufficient_inventory" });
      return;
    }
    if (result.replayed) {
      res.setHeader("X-Idempotent-Replay", "true");
      res.location(`/api/orders/${result.order.id}`).status(201).json(result.order);
      return;
    }
    if (productCache) {
      await productCache.invalidate(input.productId);
    }
    if (syncNotificationHandler) {
      await syncNotificationHandler(result.order.id, authUser.id);
    } else if (notificationPublisher) {
      await notificationPublisher.publishOrderCreated({
        eventId: `order-created:${result.order.id}`,
        orderId: result.order.id,
        userId: authUser.id,
        createdAt: new Date().toISOString(),
      });
    }
    res.location(`/api/orders/${result.order.id}`).status(201).json(result.order);
  });

  router.post("/orders/:id/pay", authenticate, async (req, res) => {
    const id = parseInteger(req.params.id, 1, MAX_SQL_INTEGER);
    if (id === undefined) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    const simulateFailure = req.query.simulateFailure === "true";
    const authUser = getAuthUser(res);
    const result = await requestOrderPayment(database, id, authUser.id, simulateFailure);
    if (result.outcome === "not_found") {
      res.status(404).json({ error: "not_found" });
      return;
    }
    if (result.outcome === "forbidden") {
      res.status(403).json({ error: "forbidden" });
      return;
    }
    if (result.outcome === "not_payable") {
      res.status(409).json({ error: "order_not_payable" });
      return;
    }
    res.status(202).json({
      orderId: result.orderId,
      eventId: result.eventId,
      amountCents: result.amountCents,
      status: "payment_pending",
    });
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
    if (productCache) {
      await Promise.all(result.order.items.map((item) => productCache.invalidate(item.productId)));
    }
    res.json(result.order);
  });

  return router;
}
