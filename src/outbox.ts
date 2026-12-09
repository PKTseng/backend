import amqp, { type ChannelModel, type ConfirmChannel, type ConsumeMessage } from "amqplib";
import { withTransaction, type Database } from "./db.js";
import { localRabbitUrl } from "./queue.js";

export const DEFAULT_PAYMENT_QUEUE = "order.payments";

export type PaymentRequestedPayload = {
  eventId: string;
  orderId: number;
  userId: number;
  amountCents: number;
  simulateFailure: boolean;
};

export type RequestPaymentResult =
  | { outcome: "accepted"; orderId: number; eventId: string; amountCents: number }
  | { outcome: "not_found" }
  | { outcome: "forbidden" }
  | { outcome: "not_payable" };

export async function requestOrderPayment(
  database: Database,
  orderId: number,
  userId: number,
  simulateFailure = false,
): Promise<RequestPaymentResult> {
  return withTransaction(database, async (tx) => {
    const { rows: locked } = await tx.query<{ id: number; userId: number; status: string }>(
      `SELECT id, user_id AS "userId", status FROM orders WHERE id = $1 FOR UPDATE`,
      [orderId],
    );
    const order = locked[0];
    if (!order) return { outcome: "not_found" };
    if (order.userId !== userId) return { outcome: "forbidden" };
    if (order.status !== "pending") return { outcome: "not_payable" };

    const { rows: [totals] } = await tx.query<{ amountCents: number }>(
      `SELECT COALESCE(sum(quantity * unit_price_cents), 0)::int AS "amountCents"
       FROM order_items WHERE order_id = $1`,
      [orderId],
    );

    const eventId = `payment-requested:${orderId}`;
    const payload: PaymentRequestedPayload = {
      eventId,
      orderId,
      userId,
      amountCents: totals.amountCents,
      simulateFailure,
    };

    await tx.query(
      `INSERT INTO outbox_events (event_id, aggregate_id, event_type, payload)
       VALUES ($1, $2, 'payment.requested', $3::jsonb)
       ON CONFLICT (event_id) DO NOTHING`,
      [eventId, orderId, JSON.stringify(payload)],
    );

    return { outcome: "accepted", orderId, eventId, amountCents: totals.amountCents };
  });
}

export async function relayOutboxBatch(
  database: Database,
  options?: {
    url?: string;
    queue?: string;
    batchSize?: number;
    // Local-lab-only fault hook: simulates relay crash after broker publish BEFORE marking published_at.
    crashBeforeMarkPublished?: boolean;
  },
): Promise<{ relayed: number; crashedBeforeMark: boolean }> {
  const url = options?.url ?? process.env.RABBITMQ_URL ?? localRabbitUrl;
  const queue = options?.queue ?? DEFAULT_PAYMENT_QUEUE;
  const batchSize = options?.batchSize ?? 20;

  const connection: ChannelModel = await amqp.connect(url);
  const channel: ConfirmChannel = await connection.createConfirmChannel();
  await channel.assertQueue(queue, { durable: true });

  let relayed = 0;
  let crashedBeforeMark = false;
  try {
    await withTransaction(database, async (tx) => {
      const { rows } = await tx.query<{ id: string; eventId: string; payload: PaymentRequestedPayload }>(
        `SELECT id, event_id AS "eventId", payload
         FROM outbox_events
         WHERE published_at IS NULL
         ORDER BY id
         LIMIT $1
         FOR UPDATE SKIP LOCKED`,
        [batchSize],
      );

      for (const row of rows) {
        const buffer = Buffer.from(JSON.stringify(row.payload), "utf8");
        await new Promise<void>((resolve, reject) => {
          channel.sendToQueue(
            queue,
            buffer,
            { persistent: true, contentType: "application/json", messageId: row.eventId },
            (err) => (err ? reject(err) : resolve()),
          );
        });
        relayed++;

        if (options?.crashBeforeMarkPublished) {
          crashedBeforeMark = true;
          throw new Error("SIMULATED_RELAY_CRASH_AFTER_PUBLISH");
        }

        await tx.query(
          `UPDATE outbox_events SET published_at = now(), attempts = attempts + 1 WHERE id = $1`,
          [row.id],
        );
      }
    });
  } catch (error) {
    if (!(error instanceof Error && error.message === "SIMULATED_RELAY_CRASH_AFTER_PUBLISH")) {
      throw error;
    }
  } finally {
    await channel.close().catch(() => {});
    await connection.close().catch(() => {});
  }

  return { relayed, crashedBeforeMark };
}

export type PaymentConsumerStats = {
  deliveries: number;
  succeeded: number;
  compensated: number;
  deduplicated: number;
};

export async function startPaymentConsumer(
  database: Database,
  options?: {
    url?: string;
    queue?: string;
    onProcessed?: (event: PaymentRequestedPayload, result: "succeeded" | "compensated" | "deduplicated") => void;
  },
) {
  const url = options?.url ?? process.env.RABBITMQ_URL ?? localRabbitUrl;
  const queue = options?.queue ?? DEFAULT_PAYMENT_QUEUE;

  const connection: ChannelModel = await amqp.connect(url);
  const channel = await connection.createChannel();
  await channel.assertQueue(queue, { durable: true });
  await channel.prefetch(1);

  const stats: PaymentConsumerStats = { deliveries: 0, succeeded: 0, compensated: 0, deduplicated: 0 };
  let closed = false;
  let consumerTag: string | undefined;

  const handleMessage = async (msg: ConsumeMessage | null) => {
    if (!msg || closed) return;
    stats.deliveries++;
    const payload = JSON.parse(msg.content.toString("utf8")) as PaymentRequestedPayload;

    try {
      const outcome = await withTransaction(database, async (tx) => {
        const paymentStatus = payload.simulateFailure ? "failed" : "succeeded";
        const { rowCount } = await tx.query(
          `INSERT INTO payments (event_id, order_id, amount_cents, status)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (event_id) DO NOTHING`,
          [payload.eventId, payload.orderId, payload.amountCents, paymentStatus],
        );
        if (rowCount === 0) {
          return "deduplicated" as const;
        }

        const { rows: [order] } = await tx.query<{ status: string }>(
          `SELECT status FROM orders WHERE id = $1 FOR UPDATE`,
          [payload.orderId],
        );
        if (!order || order.status !== "pending") {
          return "deduplicated" as const;
        }

        if (payload.simulateFailure) {
          // Saga Compensation: mark order cancelled and restore reserved inventory.
          await tx.query(`UPDATE orders SET status = 'cancelled' WHERE id = $1`, [payload.orderId]);
          const { rows: items } = await tx.query<{ productId: number; quantity: number }>(
            `SELECT product_id AS "productId", quantity FROM order_items WHERE order_id = $1 ORDER BY product_id`,
            [payload.orderId],
          );
          for (const item of items) {
            await tx.query(
              `UPDATE inventory SET available = available + $2 WHERE product_id = $1`,
              [item.productId, item.quantity],
            );
          }
          return "compensated" as const;
        }

        await tx.query(`UPDATE orders SET status = 'paid' WHERE id = $1`, [payload.orderId]);
        return "succeeded" as const;
      });

      if (outcome === "deduplicated") stats.deduplicated++;
      else if (outcome === "compensated") stats.compensated++;
      else stats.succeeded++;

      options?.onProcessed?.(payload, outcome);
      if (!closed) channel.ack(msg);
    } catch {
      if (!closed) channel.nack(msg, false, true);
    }
  };

  const started = await channel.consume(queue, (msg) => void handleMessage(msg), { noAck: false });
  consumerTag = started.consumerTag;

  return {
    stats: () => ({ ...stats }),
    async stop() {
      closed = true;
      if (consumerTag) await channel.cancel(consumerTag).catch(() => {});
      await channel.close().catch(() => {});
      await connection.close().catch(() => {});
    },
  };
}
