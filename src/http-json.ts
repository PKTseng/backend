import express, { type RequestHandler } from "express";

export const requireJson: RequestHandler = (req, res, next) => {
  // A request with no body reaches the handler's required-field check.
  if (req.is("application/json") === false) {
    res.status(415).json({ error: "unsupported_media_type" });
    return;
  }
  next();
};

export const parseJsonBody = express.json({ limit: "16kb", inflate: false });
