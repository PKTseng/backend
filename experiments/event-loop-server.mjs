import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import express from "express";
import { createApp } from "../dist/app.js";

if (!process.send) {
  throw new Error("Run this server through npm run experiment:event-loop");
}

const app = express();

app.get("/lab/slow/:mode", async (req, res) => {
  const durationMs = 150;
  const { mode } = req.params;

  if (mode !== "blocking" && mode !== "non-blocking") {
    res.sendStatus(404);
    return;
  }

  // Let the client send its health probe while this handler is active.
  process.send({ mode });

  if (mode === "blocking") {
    const until = performance.now() + durationMs;
    while (performance.now() < until) {
      // Busy-wait deliberately occupies the main JavaScript thread.
    }
  } else {
    await delay(durationMs);
  }

  res.json({ mode });
});

app.use(createApp());

const server = createServer(app);
server.listen(0, "127.0.0.1", () => {
  process.send({ port: server.address().port });
});
