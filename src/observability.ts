import { randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { Request, RequestHandler, Response } from "express";

export type SpanRecord = {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  service: string;
  version: string;
  startTimeIso: string;
  durationMs: number;
  status: "OK" | "ERROR";
  attributes: Record<string, string | number | boolean>;
};

export type StructuredLogRecord = {
  timestamp: string;
  level: "info" | "warn" | "error";
  service: string;
  version: string;
  instanceId: string;
  requestId: string;
  traceId: string;
  spanId: string;
  method: string;
  route: string;
  status: number;
  durationMs: number;
  error?: string;
};

const HISTOGRAM_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5];

function parseTraceparent(header: string | undefined): { traceId: string; parentSpanId: string } | undefined {
  if (!header) return undefined;
  const match = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/.exec(header.trim());
  if (!match) return undefined;
  return { traceId: match[1], parentSpanId: match[2] };
}

function normalizeRoute(req: Request): string {
  const path = req.path;
  if (path.startsWith("/api/orders/") && path.endsWith("/cancel")) return "/api/orders/:id/cancel";
  if (path.startsWith("/api/orders/") && path.endsWith("/pay")) return "/api/orders/:id/pay";
  if (path.startsWith("/api/orders/")) return "/api/orders/:id";
  if (path.startsWith("/api/products/") && path.endsWith("/quote")) return "/api/products/:id/quote";
  if (path.startsWith("/api/products/")) return "/api/products/:id";
  return path;
}

function escapeLabel(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n");
}

export class ObservabilityRegistry {
  readonly service: string;
  readonly version: string;
  readonly instanceId: string;
  private readonly logSink?: (entry: StructuredLogRecord) => void;
  private readonly requestCounts = new Map<string, number>();
  private readonly durationBuckets = new Map<string, { counts: number[]; sum: number; count: number }>();
  private readonly spans: SpanRecord[] = [];
  private readonly logs: StructuredLogRecord[] = [];
  private readonly maxRingSize: number;

  constructor(options?: {
    service?: string;
    version?: string;
    instanceId?: string;
    maxRingSize?: number;
    logSink?: (entry: StructuredLogRecord) => void;
  }) {
    this.service = options?.service ?? "system-design-lab";
    this.version = options?.version ?? process.env.APP_VERSION ?? "1.0.0";
    this.instanceId = options?.instanceId ?? process.env.INSTANCE_ID ?? "local";
    this.maxRingSize = options?.maxRingSize ?? 200;
    this.logSink = options?.logSink;
  }

  middleware(): RequestHandler {
    return (req: Request, res: Response, next) => {
      const start = performance.now();
      const startIso = new Date().toISOString();
      const incoming = parseTraceparent(
        typeof req.headers.traceparent === "string" ? req.headers.traceparent : undefined,
      );
      const traceId = incoming?.traceId ?? randomBytes(16).toString("hex");
      const parentSpanId = incoming?.parentSpanId ?? null;
      const spanId = randomBytes(8).toString("hex");
      const traceparent = `00-${traceId}-${spanId}-01`;

      res.setHeader("traceparent", traceparent);
      res.setHeader("X-Trace-Id", traceId);
      res.setHeader("X-App-Version", this.version);
      res.locals.traceContext = { traceId, spanId, parentSpanId, traceparent };

      res.on("finish", () => {
        const route = normalizeRoute(req);
        if (route === "/metrics") return;

        const durationMs = Number((performance.now() - start).toFixed(2));
        const durationSec = durationMs / 1000;
        const status = res.statusCode;
        const statusClass = `${Math.floor(status / 100)}xx`;
        const method = req.method;

        const countKey = `${method}|${route}|${status}|${statusClass}`;
        this.requestCounts.set(countKey, (this.requestCounts.get(countKey) ?? 0) + 1);

        const histKey = `${method}|${route}`;
        let hist = this.durationBuckets.get(histKey);
        if (!hist) {
          hist = { counts: new Array<number>(HISTOGRAM_BUCKETS.length).fill(0), sum: 0, count: 0 };
          this.durationBuckets.set(histKey, hist);
        }
        hist.sum += durationSec;
        hist.count += 1;
        for (let i = 0; i < HISTOGRAM_BUCKETS.length; i++) {
          if (durationSec <= HISTOGRAM_BUCKETS[i]) hist.counts[i]++;
        }

        const requestId = String(res.getHeader("X-Request-Id") ?? "");
        const span: SpanRecord = {
          traceId,
          spanId,
          parentSpanId,
          name: `${method} ${route}`,
          service: this.service,
          version: this.version,
          startTimeIso: startIso,
          durationMs,
          status: status >= 500 ? "ERROR" : "OK",
          attributes: {
            "http.method": method,
            "http.route": route,
            "http.status_code": status,
            "service.instance.id": this.instanceId,
            "app.request_id": requestId,
          },
        };
        this.spans.push(span);
        if (this.spans.length > this.maxRingSize) this.spans.shift();

        const logEntry: StructuredLogRecord = {
          timestamp: new Date().toISOString(),
          level: status >= 500 ? "error" : status >= 400 ? "warn" : "info",
          service: this.service,
          version: this.version,
          instanceId: this.instanceId,
          requestId,
          traceId,
          spanId,
          method,
          route,
          status,
          durationMs,
        };
        this.logs.push(logEntry);
        if (this.logs.length > this.maxRingSize) this.logs.shift();
        this.logSink?.(logEntry);
      });

      next();
    };
  }

  getSpans(traceId?: string): SpanRecord[] {
    if (!traceId) return [...this.spans];
    return this.spans.filter((s) => s.traceId === traceId);
  }

  getLogs(filter?: { traceId?: string; requestId?: string }): StructuredLogRecord[] {
    return this.logs.filter((entry) => {
      if (filter?.traceId && entry.traceId !== filter.traceId) return false;
      if (filter?.requestId && entry.requestId !== filter.requestId) return false;
      return true;
    });
  }

  renderPrometheusMetrics(): string {
    const lines: string[] = [
      "# HELP app_build_info Build and release version metadata for this instance.",
      "# TYPE app_build_info gauge",
      `app_build_info{service="${escapeLabel(this.service)}",version="${escapeLabel(this.version)}",instance="${escapeLabel(this.instanceId)}"} 1`,
      "# HELP http_requests_total Total HTTP requests handled by method, route, status, and status_class.",
      "# TYPE http_requests_total counter",
    ];

    for (const [key, count] of this.requestCounts.entries()) {
      const [method, route, status, statusClass] = key.split("|");
      lines.push(
        `http_requests_total{method="${escapeLabel(method)}",route="${escapeLabel(route)}",status="${status}",status_class="${statusClass}",version="${escapeLabel(this.version)}"} ${count}`,
      );
    }

    lines.push(
      "# HELP http_request_duration_seconds HTTP request latency histogram in seconds.",
      "# TYPE http_request_duration_seconds histogram",
    );

    for (const [key, hist] of this.durationBuckets.entries()) {
      const [method, route] = key.split("|");
      const baseLabels = `method="${escapeLabel(method)}",route="${escapeLabel(route)}"`;
      for (let i = 0; i < HISTOGRAM_BUCKETS.length; i++) {
        lines.push(`http_request_duration_seconds_bucket{${baseLabels},le="${HISTOGRAM_BUCKETS[i]}"} ${hist.counts[i]}`);
      }
      lines.push(`http_request_duration_seconds_bucket{${baseLabels},le="+Inf"} ${hist.count}`);
      lines.push(`http_request_duration_seconds_sum{${baseLabels}} ${hist.sum.toFixed(6)}`);
      lines.push(`http_request_duration_seconds_count{${baseLabels}} ${hist.count}`);
    }

    return lines.join("\n") + "\n";
  }
}
