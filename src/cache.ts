import { createClient, type RedisClientType } from "redis";

export const localRedisUrl = "redis://127.0.0.1:56379";

export type CacheStats = {
  hits: number;
  misses: number;
  bypasses: number;
  invalidations: number;
};

export interface ProductCache {
  readonly ttlSeconds: number;
  get(productId: number): Promise<string | null | undefined>;
  set(productId: number, payload: string, ttlSeconds?: number): Promise<void>;
  invalidate(productId: number): Promise<void>;
  stats(): CacheStats;
  resetStats(): void;
  close(): Promise<void>;
}

export async function createRedisProductCache(options?: {
  url?: string;
  namespace?: string;
  ttlSeconds?: number;
}): Promise<ProductCache> {
  const url = options?.url ?? process.env.REDIS_URL ?? localRedisUrl;
  const namespace = options?.namespace ?? "stage07";
  const ttlSeconds = options?.ttlSeconds ?? 30;

  const client: RedisClientType = createClient({
    url,
    socket: { connectTimeout: 3000, reconnectStrategy: (retries) => (retries > 3 ? false : retries * 100) },
  });
  client.on("error", () => {
    // Handled gracefully per-command via fail-open fallback.
  });
  await client.connect();

  const counters: CacheStats = { hits: 0, misses: 0, bypasses: 0, invalidations: 0 };
  const keyFor = (productId: number) => `${namespace}:product:${productId}`;

  return {
    ttlSeconds,
    async get(productId: number) {
      try {
        const value = await client.get(keyFor(productId));
        if (value !== null) {
          counters.hits++;
          return value;
        }
        counters.misses++;
        return null;
      } catch {
        counters.bypasses++;
        return undefined;
      }
    },
    async set(productId: number, payload: string, ttl = ttlSeconds) {
      try {
        await client.set(keyFor(productId), payload, { EX: ttl });
      } catch {
        // Fail-open on cache populate failure.
      }
    },
    async invalidate(productId: number) {
      try {
        await client.del(keyFor(productId));
        counters.invalidations++;
      } catch {
        // Fail-open on cache invalidation failure.
      }
    },
    stats() {
      return { ...counters };
    },
    resetStats() {
      counters.hits = 0;
      counters.misses = 0;
      counters.bypasses = 0;
      counters.invalidations = 0;
    },
    async close() {
      if (client.isOpen) {
        await client.quit();
      }
    },
  };
}
