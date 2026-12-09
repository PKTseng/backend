# 階段 12 · 可觀測性與維運架構

## 功能與非功能需求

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

關鍵檔案：[`src/observability.ts`](../../src/observability.ts)、[`ops/prometheus/prometheus.yml`](../../ops/prometheus/prometheus.yml)、[`ops/prometheus/alerts.yml`](../../ops/prometheus/alerts.yml)、[`ops/grafana/dashboards/system-design-lab.json`](../../ops/grafana/dashboards/system-design-lab.json)、[`scripts/stage-12-observability.ps1`](../../scripts/stage-12-observability.ps1)。
