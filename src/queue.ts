import amqp, { type ChannelModel, type ConfirmChannel, type ConsumeMessage } from "amqplib";
import type { Database } from "./db.js";

export const localRabbitUrl = "amqp://lab:local-lab-only@127.0.0.1:5679";
export const DEFAULT_NOTIFICATION_QUEUE = "order.notifications";

export type OrderCreatedEvent = {
  eventId: string;
  orderId: number;
  userId: number;
  createdAt: string;
};

export interface NotificationPublisher {
  publishOrderCreated(event: OrderCreatedEvent): Promise<void>;
  close(): Promise<void>;
}

export async function createRabbitPublisher(options?: {
  url?: string;
  queue?: string;
}): Promise<NotificationPublisher> {
  const url = options?.url ?? process.env.RABBITMQ_URL ?? localRabbitUrl;
  const queue = options?.queue ?? DEFAULT_NOTIFICATION_QUEUE;

  const connection: ChannelModel = await amqp.connect(url);
  const channel: ConfirmChannel = await connection.createConfirmChannel();
  await channel.assertQueue(queue, { durable: true });

  return {
    async publishOrderCreated(event: OrderCreatedEvent) {
      const payload = Buffer.from(JSON.stringify(event), "utf8");
      await new Promise<void>((resolve, reject) => {
        channel.sendToQueue(
          queue,
          payload,
          { persistent: true, contentType: "application/json", messageId: event.eventId },
          (error) => {
            if (error) reject(error);
            else resolve();
          },
        );
      });
    },
    async close() {
      await channel.close().catch(() => {});
      await connection.close().catch(() => {});
    },
  };
}

export type WorkerStats = {
  deliveries: number;
  redeliveries: number;
  processedNew: number;
  deduplicated: number;
  providerCalls: number;
};

export type NotificationWorkerOptions = {
  url?: string;
  queue?: string;
  simulatedDelayMs?: number;
  onDelivery?: (event: OrderCreatedEvent, info: { redelivered: boolean; deduplicated: boolean }) => void;
  // Local-lab-only fault hook: simulates process crash after side effect & DB write but BEFORE channel.ack().
  crashBeforeAckPredicate?: (event: OrderCreatedEvent, deliveryIndex: number) => boolean;
};

export async function startNotificationWorker(database: Database, options: NotificationWorkerOptions = {}) {
  const url = options.url ?? process.env.RABBITMQ_URL ?? localRabbitUrl;
  const queue = options.queue ?? DEFAULT_NOTIFICATION_QUEUE;
  const simulatedDelayMs = options.simulatedDelayMs ?? 15;

  const connection: ChannelModel = await amqp.connect(url);
  const channel = await connection.createChannel();
  await channel.assertQueue(queue, { durable: true });
  await channel.prefetch(1);

  const stats: WorkerStats = {
    deliveries: 0,
    redeliveries: 0,
    processedNew: 0,
    deduplicated: 0,
    providerCalls: 0,
  };

  let closed = false;
  let consumerTag: string | undefined;

  const handleMessage = async (msg: ConsumeMessage | null) => {
    if (!msg || closed) return;
    stats.deliveries++;
    if (msg.fields.redelivered) stats.redeliveries++;

    const event = JSON.parse(msg.content.toString("utf8")) as OrderCreatedEvent;

    try {
      // Idempotent deduplication via PRIMARY KEY (event_id)
      const { rowCount } = await database.query(
        `INSERT INTO notifications (event_id, order_id, user_id, channel, status)
         VALUES ($1, $2, $3, 'email', 'sent')
         ON CONFLICT (event_id) DO NOTHING`,
        [event.eventId, event.orderId, event.userId],
      );

      const deduplicated = rowCount === 0;
      if (deduplicated) {
        stats.deduplicated++;
      } else {
        if (simulatedDelayMs > 0) {
          await new Promise((r) => setTimeout(r, simulatedDelayMs));
        }
        stats.providerCalls++;
        stats.processedNew++;
      }

      options.onDelivery?.(event, { redelivered: msg.fields.redelivered, deduplicated });

      if (options.crashBeforeAckPredicate?.(event, stats.deliveries)) {
        // Simulate abrupt worker crash before ACK: close connection so broker requeues immediately.
        closed = true;
        await connection.close().catch(() => {});
        return;
      }

      if (!closed) {
        channel.ack(msg);
      }
    } catch {
      if (!closed) {
        channel.nack(msg, false, true);
      }
    }
  };

  const started = await channel.consume(queue, (msg) => void handleMessage(msg), { noAck: false });
  consumerTag = started.consumerTag;

  return {
    stats: () => ({ ...stats }),
    async stop() {
      closed = true;
      if (consumerTag) {
        await channel.cancel(consumerTag).catch(() => {});
      }
      await channel.close().catch(() => {});
      await connection.close().catch(() => {});
    },
  };
}
