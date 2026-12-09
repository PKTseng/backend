import { openDatabase } from "./db.js";
import { startNotificationWorker } from "./queue.js";

const database = openDatabase();
const simulatedDelayMs = Number(process.env.NOTIFICATION_DELAY_MS ?? 50);

const worker = await startNotificationWorker(database, {
  simulatedDelayMs,
  onDelivery(event, info) {
    console.log(
      `[worker] event=${event.eventId} order=${event.orderId} redelivered=${info.redelivered} deduplicated=${info.deduplicated}`,
    );
  },
});

console.log(`Notification worker started (PID ${process.pid}, delay=${simulatedDelayMs}ms)`);

async function shutdown(signal: string) {
  console.log(`Worker received ${signal}, stopping...`);
  await worker.stop();
  await database.end();
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
