import { randomUUID } from "node:crypto";
import express, { type ErrorRequestHandler } from "express";
import { createApiRouter, type ApiOptions } from "./api.js";
import type { CatalogDatabase } from "./catalog.js";
import { parseJsonBody, requireJson } from "./http-json.js";
import { ObservabilityRegistry } from "./observability.js";
import { openApi } from "./openapi.js";

const handleError: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  const status = error instanceof Error && "status" in error ? error.status : 500;

  switch (status) {
    case 400:
      res.status(400).json({ error: "invalid_request" });
      break;
    case 413:
      res.status(413).json({ error: "payload_too_large" });
      break;
    case 415:
      res.status(415).json({ error: "unsupported_media_type" });
      break;
    default:
      res.status(500).json({ error: "internal_error" });
  }
};

export type AppOptions = ApiOptions & {
  observability?: ObservabilityRegistry;
  version?: string;
  // Local-lab-only flag to simulate a buggy release during deployment & rollback drills.
  simulateFaultyRelease?: boolean;
};

export function createApp(database?: CatalogDatabase, options: AppOptions = {}) {
  const app = express();
  const version = options.version ?? process.env.APP_VERSION ?? "1.0.0";
  const instanceId = options.observability?.instanceId ?? process.env.INSTANCE_ID ?? "local";
  const observability = options.observability ?? new ObservabilityRegistry({ version, instanceId });

  app.use((_req, res, next) => {
    res.setHeader("X-Request-Id", randomUUID());
    res.setHeader("X-Instance-Id", instanceId);
    next();
  });

  app.use(observability.middleware());

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.get("/version", (_req, res) => {
    res.json({ service: observability.service, version, instanceId });
  });

  app.get("/metrics", (_req, res) => {
    res.setHeader("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
    res.send(observability.renderPrometheusMetrics());
  });

  app.get("/debug/traces", (req, res) => {
    const traceId = typeof req.query.traceId === "string" ? req.query.traceId : undefined;
    res.json({ spans: observability.getSpans(traceId) });
  });

  app.get("/debug/logs", (req, res) => {
    const traceId = typeof req.query.traceId === "string" ? req.query.traceId : undefined;
    const requestId = typeof req.query.requestId === "string" ? req.query.requestId : undefined;
    res.json({ logs: observability.getLogs({ traceId, requestId }) });
  });

  if (options.simulateFaultyRelease) {
    app.use("/api/products", (_req, res) => {
      res.status(500).json({ error: "simulated_release_regression", version });
    });
  }

  app.get("/ready", async (_req, res) => {
    if (!database) {
      res.json({ status: "ready", instanceId });
      return;
    }
    try {
      await database.query("SELECT 1");
      res.json({ status: "ready", instanceId });
    } catch {
      res.status(503).json({ status: "not_ready", instanceId });
    }
  });

  app.post(
    "/echo",
    requireJson,
    parseJsonBody,
    (req, res) => {
      const message: unknown = req.body?.message;
      if (typeof message !== "string") {
        res.status(400).json({ error: "invalid_message" });
        return;
      }

      res.json({ message });
    },
  );

  if (database) {
    app.use("/api", createApiRouter(database, options));
    app.get("/openapi.json", (_req, res) => res.json(openApi));
  }

  app.use((_req, res) => {
    res.status(404).json({ error: "not_found" });
  });

  app.use(handleError);

  return app;
}
