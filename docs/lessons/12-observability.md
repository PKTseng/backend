# 階段 12 · 可觀測性與維運（Metrics、Logs、Traces、Prometheus、Grafana 與回滾）

> 這份講義已併入本階段的架構、實驗、面試題與技術決策，從頭讀到尾即可。內文程式碼摘自 `stage-12`，「…」代表省略的部分。程式檔連結開啟的是 `main` 最終版，只在想看完整檔案時才需要點。

讀完 [階段 11](11-reliability.md) 後，系統已具備面對故障的彈性防護，但在正式維運中，如果只能看到客戶端回報「剛才壞掉了（HTTP 500）」，工程師仍無法在幾十秒內判斷：**影響多大（Metrics）？哪個元件與版本出錯（Traces）？那一筆請求的詳細脈絡是什麼（Structured Logs）？** 本階段實作 **Observability 三支柱**（Prometheus RED Metrics、W3C OpenTelemetry Trace Context 與結構化 JSON Logs），串接本機真實 **Prometheus 3.13.5**、**Alert Rules** 與 **Grafana 12.4.14** 儀表板，並實際演練「部署缺陷版本 → 告警觸發 → 三支柱定位 → 自動回滾驗證」。

| 術語 | 在此階段的用途 |
| --- | --- |
| RED Method | **Rate**（請求率）、**Errors**（5xx 錯誤率）、**Duration**（延遲直方圖 `p95`），構成服務健康核心儀表板。 |
| Prometheus Exposition Format (`0.0.4`) | `/metrics` 端點輸出 Counter（`http_requests_total`）、Histogram（`http_request_duration_seconds_bucket`）與 Gauge（`app_build_info`）。 |
| W3C Trace Context (`traceparent`) | OpenTelemetry 標準跨服務追蹤標頭 `00-<32hex traceId>-<16hex spanId>-01`，把前端、代理與後端串成單一 Trace。 |
| Structured Logging | 單行 JSON 日誌，強制攜帶 `requestId`、`traceId`、`spanId`、`version`、`route`、`status`、`durationMs`。 |
| Alerting Rule (`alerts.yml`) | Prometheus 週期評估 PromQL（如 `5xx 比例 > 5%`），自動從 `inactive → pending → firing` 觸發告警。 |
| Blue/Green Deployment & Rollback | 並存 `v1.0.0`（穩態）與 `v1.1.0`（新版本），驗證失敗時切換流量指標秒級回滾。 |

## 需求與架構

- **功能需求**：提供 `GET /metrics`（Prometheus 0.0.4 格式）、`GET /version`、W3C `traceparent` 傳遞與本機偵錯查詢（`/debug/traces`、`/debug/logs`）；整合真實 Prometheus 3.13.5（含 `alerts.yml`）、Grafana 12.4.14（自動掛載 Prometheus 資料源與 RED Dashboard）與 Blue/Green 版本切換回滾演練。
- **非功能需求**：本機服務隔離於 `127.0.0.1:3012`、Prometheus 於 `127.0.0.1:9090`、Grafana 於 `127.0.0.1:3030`；所有指標標籤維持低基數（route 經正規化為 `:id`）；缺陷版本發布後能在秒級內由告警偵測並完成自動回滾驗證。

```mermaid
flowchart LR
    Client["Client (帶 traceparent)"] --> Router["Local Blue/Green Router (:3012)"]
    Router -->|正常流量| V1["v1.0.0 (Healthy)"]
    Router -.->|灰度/缺陷演練| V2["v1.1.0-bad (500 Fault)"]
    V1 --> Metrics["/metrics + JSON Logs + OTel Spans"]
    V2 --> Metrics
    Prom["Prometheus 3.13.5 (:9090)\nscrape 1s + alerts.yml"] -->|Pull /metrics| Router
    Prom -->|HighHttp5xxErrorRate| Ops["驗證閘門 / 自動回滾至 v1.0.0"]
    Graf["Grafana 12.4.14 (:3030)\nProvisioned RED Dashboard"] -->|PromQL Query| Prom
```

## 技術原理與程式碼

### 1. 三支柱如何聯動定位故障？

- **Metrics（看全貌與觸發告警）**：Prometheus 每秒抓取 `/metrics`，當 `v1.1.0-bad` 上線導致 `status_class="5xx"` 飆升，PromQL 告警 `HighHttp5xxErrorRate` 立刻觸發，同時 `app_build_info{version="1.1.0-bad"}` 標示出正處於新版本。
- **Traces（找根因元件與耗時）**：客戶端或閘道回應帶回 `X-Trace-Id` 與 `traceparent`，直接反查對應 Span 可見 `status: "ERROR"`、`http.route: "/api/products"`、`http.status_code: 500` 與實際耗時。
- **Structured Logs（看單筆細節）**：以同一個 `X-Request-Id` / `X-Trace-Id` 篩出 `level: "error"` 紀錄，確認精確版本 `1.1.0-bad` 與實例 `release-v2`。

**[`src/observability.ts`](../../src/observability.ts)**：解析 `traceparent`，以及避免高基數的路由正規化。

```ts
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
```

**[`src/observability.ts`](../../src/observability.ts)**：同一個 middleware 產生指標、Span 與結構化日誌，共用 `traceId` 與 `requestId`。

```ts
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
```

**[`src/observability.ts`](../../src/observability.ts)**：輸出 Prometheus 0.0.4 格式。

```ts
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
```

**[`src/app.ts`](../../src/app.ts)**：掛載可觀測性 middleware 與本機指標／追蹤／日誌端點，最後一段是演練用的故障版本開關。

```ts
app.use((_req, res, next) => {
  res.setHeader("X-Request-Id", randomUUID());
  res.setHeader("X-Instance-Id", instanceId);
  next();
});

app.use(observability.middleware());

app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.get("/version", (_req, res) => {
  res.json({ service: observability.service, version, instanceId });
});

app.get("/metrics", (_req, res) => {
  res.setHeader("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
  res.send(observability.renderPrometheusMetrics());
});

app.get("/debug/traces", (req, res) => {
  const traceId = typeof req.query.traceId === "string" ? req.query.traceId : undefined;
  res.json({ spans: observability.getSpans(traceId) });
});

app.get("/debug/logs", (req, res) => {
  const traceId = typeof req.query.traceId === "string" ? req.query.traceId : undefined;
  const requestId = typeof req.query.requestId === "string" ? req.query.requestId : undefined;
  res.json({ logs: observability.getLogs({ traceId, requestId }) });
});

if (options.simulateFaultyRelease) {
  app.use("/api/products", (_req, res) => {
    res.status(500).json({ error: "simulated_release_regression", version });
  });
}
```

### 2. Prometheus + Grafana 聲明式配置

- 透過 [`ops/prometheus/prometheus.yml`](../../ops/prometheus/prometheus.yml) 與 [`ops/prometheus/alerts.yml`](../../ops/prometheus/alerts.yml) 版本控管抓取與告警規則。
- 透過 [`ops/grafana/provisioning/`](../../ops/grafana/provisioning/datasources/prometheus.yml) 與 [`ops/grafana/dashboards/system-design-lab.json`](../../ops/grafana/dashboards/system-design-lab.json) 做到「Dashboard as Code」，重啟或重置後不需手動點介面即自動掛載資料源與 RED 面板。

**[`ops/prometheus/prometheus.yml`](../../ops/prometheus/prometheus.yml)**：Prometheus 每秒抓取 `127.0.0.1:3012/metrics`，並載入告警規則。

```yaml
global:
  scrape_interval: 1s
  evaluation_interval: 1s

rule_files:
  - alerts.yml

scrape_configs:
  - job_name: system-design-lab
    static_configs:
      - targets: ["127.0.0.1:3012"]
```

**[`ops/prometheus/alerts.yml`](../../ops/prometheus/alerts.yml)**：以 PromQL 定義 5xx 錯誤率與 p95 延遲告警門檻。

```yaml
groups:
  - name: system-design-lab-alerts
    rules:
      - alert: HighHttp5xxErrorRate
        expr: |
          (
            sum(http_requests_total{status_class="5xx"})
            /
            clamp_min(sum(http_requests_total), 1)
          ) > 0.05
        for: 1s
        labels:
          severity: critical
        annotations:
          summary: "HTTP 5xx error rate exceeded 5%"
          description: "Inspect structured logs and traces using X-Request-Id / X-Trace-Id."

      - alert: HighHttpP95Latency
        expr: |
          histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket[1m]))) > 0.25
        for: 5s
        labels:
          severity: warning
        annotations:
          summary: "HTTP p95 latency exceeded 250ms"
```

**[`ops/grafana/dashboards/system-design-lab.json`](../../ops/grafana/dashboards/system-design-lab.json)**：Dashboard as Code：請求率、5xx 比例、p95 與版本資訊四個面板。

```json
{
  "uid": "system-design-lab-red",
  "title": "System Design Lab - RED & Release Overview",
  "schemaVersion": 39,
  "version": 1,
  "refresh": "5s",
  "panels": [
    {
      "id": 1,
      "type": "timeseries",
      "title": "HTTP Requests Rate (req/s)",
      "gridPos": { "x": 0, "y": 0, "w": 12, "h": 8 },
      "targets": [{ "expr": "sum by (status_class) (rate(http_requests_total[1m]))" }]
    },
    {
      "id": 2,
      "type": "stat",
      "title": "HTTP 5xx Error Ratio",
      "gridPos": { "x": 12, "y": 0, "w": 12, "h": 8 },
      "targets": [{ "expr": "sum(http_requests_total{status_class=\"5xx\"}) / clamp_min(sum(http_requests_total), 1)" }]
    },
    {
      "id": 3,
      "type": "timeseries",
      "title": "HTTP Latency p95 (seconds)",
      "gridPos": { "x": 0, "y": 8, "w": 12, "h": 8 },
      "targets": [{ "expr": "histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket[1m])))" }]
    },
    {
      "id": 4,
      "type": "table",
      "title": "Active Release Build Info",
      "gridPos": { "x": 12, "y": 8, "w": 12, "h": 8 },
      "targets": [{ "expr": "app_build_info" }]
    }
  ]
}
```

### 3. 可回滾部署的資料庫前提（Expand-and-Contract）

- 應用層切換流量只需數毫秒，但前提是新舊版本共用 PostgreSQL 時，Schema 變更必須向後相容（先新增欄位/表 Expand → 部署新版 → 驗證穩定後再於未來版本移除舊欄位 Contract），切勿在單一發布中直接 `DROP COLUMN` 導致回滾失敗。

## 動手做實驗

使用 [階段 checkout](../stage-operations.md) 選擇 `stage-12`。本階段於 WSL2 Alpine 啟動隔離的真實 **Prometheus 3.13.5**（`127.0.0.1:9090`）與 **Grafana 12.4.14**（`127.0.0.1:3030`，預設本機帳號 `admin`/`admin`），透過聲明式設定自動掛載資料源、告警規則（`ops/prometheus/alerts.yml`）與 RED Dashboard（`ops/grafana/dashboards/system-design-lab.json`），並演練版本部署、告警偵測、三支柱關聯定位與自動回滾。

### 先預測

先預測：
1. 上線故意回傳 `500` 的 `v1.1.0-bad` 後，Prometheus 會在幾秒內抓到 5xx 計數並讓 `HighHttp5xxErrorRate` 告警進入 `pending`/`firing`？
2. 拿到失敗回應的 `X-Request-Id` 與 `X-Trace-Id` 後，能在 `/debug/traces` 與 `/debug/logs` 對應到什麼欄位？
3. 將路由切回 `v1.0.0` 後，驗證 10 次請求恢復 `200` 需要多久？

### 啟動與驗證

```powershell
npm.cmd ci
npm.cmd run test:stage-12
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-12-observability.ps1 start
```

執行端到端實驗（於 WSL2 啟動本機 Blue/Green Router `127.0.0.1:3012` 供 Prometheus 抓取，演練部署 `v1.1.0-bad` → 告警 → 三支柱定位 → 回滾 `v1.0.0`）：

```powershell
$wslRoot = (wsl -d system-design-lab -- wslpath -a ((Get-Location).Path -replace '\\', '/')).Trim()
wsl -d system-design-lab -- sh -c "cd '$wslRoot' && node experiments/stage-12-observability.mjs"
```

### 停止與重置

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-12-observability.ps1 stop
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-12-observability.ps1 reset
```

### 實測結果

2026-12-09，Windows x64 + WSL2 Alpine、Node.js `v26.13.1`、Prometheus `3.13.5`、Grafana `12.4.14`。

| 驗證項目 | 基準（無可觀測性） | 階段 12（Prometheus + Grafana + W3C Trace + JSON Logs） |
| --- | --- | --- |
| Prometheus 抓取目標 (`up{job="system-design-lab"}`) | 無指標 | **`up = 1`**（413 ms 就緒，精準回報 `10` 筆 5xx） |
| Grafana 儀表板與資料源 | 無儀表板 | `v12.4.14` (`database: ok`)，自動掛載 `Prometheus` 資料源與 `System Design Lab - RED & Release Overview` |
| 缺陷版本 `v1.1.0-bad` 故障定位 | 僅見 `HTTP 500`；`0` 指標、`0` Trace、`0` 關聯日誌 | `HighHttp5xxErrorRate` 於 **1,213 ms** 觸發；同組 `X-Request-Id` / `X-Trace-Id` 定位 `Span status = ERROR` 與 `Log level = error`（總定位耗時 **1,236 ms**） |
| 版本回滾驗證 (`v1.1.0-bad` → `v1.0.0`) | 無自動化閘門 | 切回 `v1.0.0` 後 10/10 請求回復 `200 OK`，驗證耗時 **20 ms** |

自動化測試：`test:stage-12`（3/3）全數通過。限制：實驗中以本機進程模擬 Blue/Green 切換並使用記憶體環形緩衝存放 Trace/Log；正式叢集環境應改以 OTLP Exporter 串接 OpenTelemetry Collector、Tempo/Jaeger 與 Loki，並於資料庫層遵守 Expand-and-Contract 向後相容遷移原則。

## 替代方案與取捨

| 方案 | 優點 | 缺點與風險 | 適用時機 |
| --- | --- | --- | --- |
| **本階段：Pull Metrics (Prometheus) + W3C OTel Trace + Grafana** | 開放標準、無廠商鎖定、低侵入且 Grafana 生態成熟。 | Prometheus 本機 TSDB 單機容量有限；長期跨叢集儲存需 Thanos / Mimir / VictoriaMetrics。 | 絕大多數雲原生與自架後端系統。 |
| OpenTelemetry Collector + Tempo/Jaeger + Loki | 統一 OTLP 管線收齊 Metrics/Logs/Traces，與應用完全解耦。 | 需額外維運 Collector 與三個後端儲存系統。 | 中大型多服務正式環境。 |
| 託管 APM（Datadog / New Relic / Cloud Trace） | 開箱即用、自動關聯與低維運人力成本。 | 高流量下按資料量／高基數標籤計費成本極高。 | 人力精簡、重視快速上線且預算充足之商業團隊。 |

### 技術決策紀錄（ADR 0012）

- **狀態**：已採用（階段 12）
- **決策**：在 `src/observability.ts` 實作低基數 Prometheus 0.0.4 指標（Counter/Histogram/Gauge）、W3C `traceparent` 分散式追蹤與結構化 JSON 日誌；於 WSL2 Alpine 隔離執行真實 Prometheus 3.13.5（含 PromQL 告警規則）與 Grafana 12.4.14（自動掛載資料源與 RED Dashboard）。
- **理由**：完整對接業界標準（Prometheus / OpenTelemetry W3C Trace Context / Grafana Provisioning），不需託管帳號即可於本機端到端重現「抓取 → 告警 → 三支柱定位 → 回滾驗證」。
- **取捨**：本機實驗將 Span 與 Log 存於有限環形緩衝（ring buffer）供 `/debug/*` 查詢；正式環境應改以 OTLP Exporter 串接 OpenTelemetry Collector、Tempo 與 Loki。

## 面試題

1. 為什麼我們在 [`src/observability.ts`](../../src/observability.ts) 刻意把 `/api/orders/12345` 正規化成 `route="/api/orders/:id"` 才寫入 Prometheus label？如果不做正規化或把 `user_id`、`request_id` 放進 Prometheus label 會發生什麼災難（High Cardinality Explosion）？
2. 面對 100 萬 QPS 的大型系統，如果 100% 請求都存完整的分散式 Trace 與 Debug Log，儲存成本會爆炸。你如何設計 Head-based Sampling 與 Tail-based Sampling（特別保留所有 5xx 與高延遲請求）？
3. 比較 **Blue/Green Deployment**、**Canary Release（金絲雀發布）** 與 **Rolling Update** 在資源成本、回滾速度與爆炸半徑（blast radius）上的取捨。
4. 說明 **Expand-and-Contract（雙階段 Schema 演進）**：如果要把 `products.price_cents` 改名或拆表，且發布期間新舊版本容器會同時運行並隨時可能回滾，需要拆成哪幾個向後相容步驟？
5. 如何避免「告警疲勞（Alert Fatigue）」？為何 Google SRE 建議以 **SLO Error Budget Burn Rate（多視窗消耗速率）** 取代單純 CPU > 80% 作為呼叫值班工程師的告警條件？

## 學習檢核

- [ ] 啟動 Prometheus（`9090`）與 Grafana（`3030`），在 `/metrics` 找出 `http_requests_total` 與 `http_request_duration_seconds_bucket`，說明為何不能把 `user_id` 放進 Prometheus label（高基數爆炸）。
- [ ] 送出帶自訂 `traceparent` 標頭的請求，確認回應的 `X-Trace-Id`、`/debug/traces` 與 `/debug/logs` 共用同一個 32-hex `traceId`。
- [ ] 解釋本階段如何從 `HighHttp5xxErrorRate` 告警判斷應回滾 `v1.1.0-bad` 回 `v1.0.0`，並說明為何不能在同一次部署直接刪除舊版仍在讀的資料表欄位。

## 原始檔案

想自己改程式或看完整內容時再開，建議在 `stage-12` 的 worktree 檢視。

- [`src/observability.ts`](../../src/observability.ts)：`ObservabilityRegistry`、`middleware`、`getSpans`、`getLogs`、`renderPrometheusMetrics`、`parseTraceparent`、`normalizeRoute`
- [`src/app.ts`](../../src/app.ts)：`GET /metrics`、`GET /version`、`GET /debug/traces`、`GET /debug/logs`
- [`ops/prometheus/prometheus.yml`](../../ops/prometheus/prometheus.yml)：`scrape_configs`
- [`ops/prometheus/alerts.yml`](../../ops/prometheus/alerts.yml)：`HighHttp5xxErrorRate`、`HighHttpP95Latency`
- [`ops/grafana/dashboards/system-design-lab.json`](../../ops/grafana/dashboards/system-design-lab.json)：RED 與版本面板

關鍵檔案：[`src/observability.ts`](../../src/observability.ts)、[`ops/prometheus/prometheus.yml`](../../ops/prometheus/prometheus.yml)、[`ops/prometheus/alerts.yml`](../../ops/prometheus/alerts.yml)、[`ops/grafana/dashboards/system-design-lab.json`](../../ops/grafana/dashboards/system-design-lab.json)、[`scripts/stage-12-observability.ps1`](../../scripts/stage-12-observability.ps1)。

**參考來源**：[Prometheus Metric Types](https://prometheus.io/docs/concepts/metric_types/) · [OpenTelemetry Signals](https://opentelemetry.io/docs/concepts/signals/) · [W3C Trace Context](https://www.w3.org/TR/trace-context/)
