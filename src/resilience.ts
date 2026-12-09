import { performance } from "node:perf_hooks";

export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export class CircuitOpenError extends Error {
  readonly retryAfterMs: number;
  constructor(retryAfterMs: number) {
    super("Circuit breaker is OPEN");
    this.name = "CircuitOpenError";
    this.retryAfterMs = retryAfterMs;
  }
}

export class TimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TimeoutError";
  }
}

export class CircuitBreaker {
  private state: CircuitState = "CLOSED";
  private consecutiveFailures = 0;
  private openedAt = 0;
  private halfOpenProbeInFlight = false;
  readonly failureThreshold: number;
  readonly openDurationMs: number;

  constructor(options?: { failureThreshold?: number; openDurationMs?: number }) {
    this.failureThreshold = options?.failureThreshold ?? 5;
    this.openDurationMs = options?.openDurationMs ?? 500;
  }

  getState(now = performance.now()): CircuitState {
    if (this.state === "OPEN" && now - this.openedAt >= this.openDurationMs) {
      this.state = "HALF_OPEN";
      this.halfOpenProbeInFlight = false;
    }
    return this.state;
  }

  allowRequest(now = performance.now()): { allowed: boolean; retryAfterMs: number } {
    const current = this.getState(now);
    if (current === "CLOSED") return { allowed: true, retryAfterMs: 0 };
    if (current === "OPEN") {
      return { allowed: false, retryAfterMs: Math.max(1, Math.ceil(this.openDurationMs - (now - this.openedAt))) };
    }
    if (this.halfOpenProbeInFlight) {
      return { allowed: false, retryAfterMs: 50 };
    }
    this.halfOpenProbeInFlight = true;
    return { allowed: true, retryAfterMs: 0 };
  }

  recordSuccess() {
    this.consecutiveFailures = 0;
    this.halfOpenProbeInFlight = false;
    this.state = "CLOSED";
  }

  recordFailure(now = performance.now()) {
    this.halfOpenProbeInFlight = false;
    this.consecutiveFailures++;
    if (this.state === "HALF_OPEN" || this.consecutiveFailures >= this.failureThreshold) {
      this.state = "OPEN";
      this.openedAt = now;
    }
  }
}

export class RetryBudget {
  private totalPrimary = 0;
  private totalRetries = 0;
  private readonly maxRetryRatio: number;
  private readonly minRetriesFloor: number;

  constructor(options?: { maxRetryRatio?: number; minRetriesFloor?: number }) {
    this.maxRetryRatio = options?.maxRetryRatio ?? 0.25;
    this.minRetriesFloor = options?.minRetriesFloor ?? 3;
  }

  recordPrimary() {
    this.totalPrimary++;
  }

  tryConsumeRetry(): boolean {
    const allowed = Math.max(this.minRetriesFloor, Math.floor(this.totalPrimary * this.maxRetryRatio));
    if (this.totalRetries >= allowed) return false;
    this.totalRetries++;
    return true;
  }

  stats() {
    return { totalPrimary: this.totalPrimary, totalRetries: this.totalRetries };
  }
}

export type ResilientCallOptions = {
  attemptTimeoutMs?: number;
  overallDeadlineMs?: number;
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  circuitBreaker?: CircuitBreaker;
  retryBudget?: RetryBudget;
  random?: () => number;
};

export type ResilientFetchResult = {
  response: Response;
  attempts: number;
  elapsedMs: number;
};

const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);

export async function fetchWithResilience(
  url: string,
  init: RequestInit = {},
  options: ResilientCallOptions = {},
): Promise<ResilientFetchResult> {
  const attemptTimeoutMs = options.attemptTimeoutMs ?? 150;
  const overallDeadlineMs = options.overallDeadlineMs ?? 450;
  const maxRetries = options.maxRetries ?? 2;
  const baseDelayMs = options.baseDelayMs ?? 25;
  const maxDelayMs = options.maxDelayMs ?? 200;
  const rand = options.random ?? Math.random;
  const start = performance.now();

  if (options.circuitBreaker) {
    const gate = options.circuitBreaker.allowRequest(start);
    if (!gate.allowed) {
      throw new CircuitOpenError(gate.retryAfterMs);
    }
  }

  options.retryBudget?.recordPrimary();

  let attempts = 0;
  let lastError: unknown;

  for (let retry = 0; retry <= maxRetries; retry++) {
    const elapsed = performance.now() - start;
    const remaining = overallDeadlineMs - elapsed;
    if (remaining <= 5) {
      options.circuitBreaker?.recordFailure();
      throw new TimeoutError(`Overall deadline of ${overallDeadlineMs}ms exceeded`);
    }

    const perAttemptMs = Math.min(attemptTimeoutMs, Math.floor(remaining));
    attempts++;

    try {
      const response = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(perAttemptMs),
      });

      if (response.ok || !RETRYABLE_STATUSES.has(response.status)) {
        // 2xx or non-retryable 4xx means the upstream itself responded deterministically.
        options.circuitBreaker?.recordSuccess();
        return { response, attempts, elapsedMs: Number((performance.now() - start).toFixed(2)) };
      }

      await response.body?.cancel();
      lastError = new Error(`Upstream returned retryable status ${response.status}`);
    } catch (error) {
      lastError = error;
    }

    // Decide whether we can retry
    if (retry >= maxRetries) break;
    if (options.retryBudget && !options.retryBudget.tryConsumeRetry()) break;

    // AWS Full Jitter backoff: random(0, min(maxDelayMs, baseDelayMs * 2^retry))
    const ceiling = Math.min(maxDelayMs, baseDelayMs * 2 ** retry);
    const delayMs = Math.floor(rand() * ceiling);
    const remainingAfter = overallDeadlineMs - (performance.now() - start);
    if (delayMs >= remainingAfter - 5) break;
    if (delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  options.circuitBreaker?.recordFailure();
  throw lastError instanceof Error ? lastError : new Error("Resilient fetch failed");
}

export type QuoteResult = {
  productId: number;
  shippingCents: number;
  source: "upstream" | "fallback";
  attempts: number;
  circuitState: CircuitState;
};

export interface ShippingQuoteClient {
  getQuote(productId: number): Promise<QuoteResult>;
  circuitState(): CircuitState;
}

export function createResilientQuoteClient(
  upstreamBaseUrl: string,
  options?: ResilientCallOptions & { fallbackShippingCents?: number },
): ShippingQuoteClient {
  const breaker = options?.circuitBreaker ?? new CircuitBreaker({ failureThreshold: 4, openDurationMs: 500 });
  const budget = options?.retryBudget ?? new RetryBudget({ maxRetryRatio: 0.25, minRetriesFloor: 4 });
  const fallbackShippingCents = options?.fallbackShippingCents;

  return {
    circuitState: () => breaker.getState(),
    async getQuote(productId: number): Promise<QuoteResult> {
      try {
        const { response, attempts } = await fetchWithResilience(
          `${upstreamBaseUrl}/quote?productId=${productId}`,
          {},
          { ...options, circuitBreaker: breaker, retryBudget: budget },
        );
        if (!response.ok) {
          throw new Error(`Quote upstream returned ${response.status}`);
        }
        const data = (await response.json()) as { shippingCents: number };
        return {
          productId,
          shippingCents: data.shippingCents,
          source: "upstream",
          attempts,
          circuitState: breaker.getState(),
        };
      } catch (error) {
        if (fallbackShippingCents !== undefined) {
          return {
            productId,
            shippingCents: fallbackShippingCents,
            source: "fallback",
            attempts: error instanceof CircuitOpenError ? 0 : (options?.maxRetries ?? 2) + 1,
            circuitState: breaker.getState(),
          };
        }
        throw error;
      }
    },
  };
}
