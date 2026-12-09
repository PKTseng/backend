import { randomUUID } from "node:crypto";
import express, { type ErrorRequestHandler } from "express";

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

export function createApp() {
  const app = express();

  app.use((_req, res, next) => {
    res.setHeader("X-Request-Id", randomUUID());
    next();
  });

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.post(
    "/echo",
    (req, res, next) => {
      // A request with no body reaches the required-message check below.
      if (req.is("application/json") === false) {
        res.status(415).json({ error: "unsupported_media_type" });
        return;
      }

      next();
    },
    express.json({ limit: "16kb", inflate: false }),
    (req, res) => {
      const message: unknown = req.body?.message;
      if (typeof message !== "string") {
        res.status(400).json({ error: "invalid_message" });
        return;
      }

      res.json({ message });
    },
  );

  app.use((_req, res) => {
    res.status(404).json({ error: "not_found" });
  });

  app.use(handleError);

  return app;
}
