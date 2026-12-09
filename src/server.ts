import { createServer } from "node:http";
import { createApp } from "./app.js";
import { createRedisProductCache, type ProductCache } from "./cache.js";
import { openDatabase } from "./db.js";
import { createRabbitPublisher, type NotificationPublisher } from "./queue.js";

const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 3012);
const instanceId = process.env.INSTANCE_ID ?? "local";
const version = process.env.APP_VERSION ?? "1.0.0";
const database = openDatabase();

let productCache: ProductCache | undefined;
if (process.env.CACHE_ENABLED !== "false") {
  try {
    productCache = await createRedisProductCache({
      ttlSeconds: Number(process.env.CACHE_TTL_SECONDS ?? 30),
    });
  } catch (error) {
    console.warn(`Redis cache unavailable, continuing in DB-direct mode: ${(error as Error).message}`);
  }
}

let notificationPublisher: NotificationPublisher | undefined;
if (process.env.QUEUE_ENABLED !== "false") {
  try {
    notificationPublisher = await createRabbitPublisher();
  } catch (error) {
    console.warn(`RabbitMQ unavailable, continuing without async notifications: ${(error as Error).message}`);
  }
}

const server = createServer(createApp(database, {
  productCache,
  notificationPublisher,
  version,
  simulateFaultyRelease: process.env.SIMULATE_FAULTY_RELEASE === "true",
}));

database.on("error", (error) => console.error(error.message));

server.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});

server.listen(port, host, () => {
  console.log(
    `HTTP server listening on http://${host}:${port} (instance=${instanceId}, cache=${productCache ? "redis" : "off"}, queue=${notificationPublisher ? "rabbitmq" : "off"})`,
  );
});

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}, draining connections on ${instanceId}...`);
  server.close(async () => {
    await notificationPublisher?.close().catch(() => {});
    await productCache?.close().catch(() => {});
    await database.end().catch(() => {});
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
