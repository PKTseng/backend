# 階段 12 · 可觀測性與維運（Metrics、Logs、Traces、Prometheus、Grafana 與回滾）

## 本階段搭配檔案

完整閱讀順序見 [學習指南](../learning-guide.md)。

**搭配文件**
- 架構：[12-observability.md](../architecture/12-observability.md)
- 實驗：[12-observability.md](../experiments/12-observability.md)
- 面試題：[12-observability.md](../interview/12-observability.md)
- ADR：[0012-prometheus-grafana-otel-observability.md](../adr/0012-prometheus-grafana-otel-observability.md)

**對照程式碼**（建議於 `stage-12` 檢視）
- [`src/observability.ts`](../../src/observability.ts)：`ObservabilityRegistry`、`middleware`、`getSpans`、`getLogs`、`renderPrometheusMetrics`、`parseTraceparent`、`normalizeRoute`
- [`src/app.ts`](../../src/app.ts)：`GET /metrics`、`GET /version`、`GET /debug/traces`、`GET /debug/logs`
- [`ops/prometheus/prometheus.yml`](../../ops/prometheus/prometheus.yml)：`scrape_configs`
- [`ops/prometheus/alerts.yml`](../../ops/prometheus/alerts.yml)：`HighHttp5xxErrorRate`、`HighHttpP95Latency`
- [`ops/grafana/dashboards/system-design-lab.json`](../../ops/grafana/dashboards/system-design-lab.json)：RED 與版本面板

---

讀完 [階段 11](11-reliability.md) 後，系統已具備面對故障的彈性防護，但在正式維運中，如果只能看到客戶端回報「剛才壞掉了（HTTP 500）」，工程師仍無法在幾十秒內判斷：**影響多大（Metrics）？哪個元件與版本出錯（Traces）？那一筆請求的詳細脈絡是什麼（Structured Logs）？** 本階段實作 **Observability 三支柱**（Prometheus RED Metrics、W3C OpenTelemetry Trace Context 與結構化 JSON Logs），串接本機真實 **Prometheus 3.13.5**、**Alert Rules** 與 **Grafana 12.4.14** 儀表板，並實際演練「部署缺陷版本 → 告警觸發 → 三支柱定位 → 自動回滾驗證」。

| 術語 | 在此階段的用途 |
| --- | --- |
| RED Method | **Rate**（請求率）、**Errors**（5xx 錯誤率）、**Duration**（延遲直方圖 `p95`），構成服務健康核心儀表板。 |
| Prometheus Exposition Format (`0.0.4`) | `/metrics` 端點輸出 Counter（`http_requests_total`）、Histogram（`http_request_duration_seconds_bucket`）與 Gauge（`app_build_info`）。 |
| W3C Trace Context (`traceparent`) | OpenTelemetry 標準跨服務追蹤標頭 `00-<32hex traceId>-<16hex spanId>-01`，把前端、代理與後端串成單一 Trace。 |
| Structured Logging | 單行 JSON 日誌，強制攜帶 `requestId`、`traceId`、`spanId`、`version`、`route`、`status`、`durationMs`。 |
| Alerting Rule (`alerts.yml`) | Prometheus 週期評估 PromQL（如 `5xx 比例 > 5%`），自動從 `inactive → pending → firing` 觸發告警。 |
| Blue/Green Deployment & Rollback | 並存 `v1.0.0`（穩態）與 `v1.1.0`（新版本），驗證失敗時切換流量指標秒級回滾。 |

## 技術原理與選擇理由

1. **三支柱如何聯動定位故障？（[`src/observability.ts`](../../src/observability.ts)）**：
   - **Metrics（看全貌與觸發告警）**：Prometheus 每秒抓取 `/metrics`，當 `v1.1.0-bad` 上線導致 `status_class="5xx"` 飆升，PromQL 告警 `HighHttp5xxErrorRate` 立刻觸發，同時 `app_build_info{version="1.1.0-bad"}` 標示出正處於新版本。
   - **Traces（找根因元件與耗時）**：客戶端或閘道回應帶回 `X-Trace-Id` 與 `traceparent`，直接反查對應 Span 可見 `status: "ERROR"`、`http.route: "/api/products"`、`http.status_code: 500` 與實際耗時。
   - **Structured Logs（看單筆細節）**：以同一個 `X-Request-Id` / `X-Trace-Id` 篩出 `level: "error"` 紀錄，確認精確版本 `1.1.0-bad` 與實例 `release-v2`。
2. **Prometheus + Grafana 聲明式配置（`ops/`）**：
   - 透過 [`ops/prometheus/prometheus.yml`](../../ops/prometheus/prometheus.yml) 與 [`ops/prometheus/alerts.yml`](../../ops/prometheus/alerts.yml) 版本控管抓取與告警規則。
   - 透過 [`ops/grafana/provisioning/`](../../ops/grafana/provisioning/datasources/prometheus.yml) 與 [`ops/grafana/dashboards/system-design-lab.json`](../../ops/grafana/dashboards/system-design-lab.json) 做到「Dashboard as Code」，重啟或重置後不需手動點介面即自動掛載資料源與 RED 面板。
3. **可回滾部署的資料庫前提（Expand-and-Contract）**：
   - 應用層切換流量只需數毫秒，但前提是新舊版本共用 PostgreSQL 時，Schema 變更必須向後相容（先新增欄位/表 Expand → 部署新版 → 驗證穩定後再於未來版本移除舊欄位 Contract），切勿在單一發布中直接 `DROP COLUMN` 導致回滾失敗。

## 替代方案與 Architecture Trade-offs

| 方案 | 優點 | 缺點與風險 | 適用時機 |
| --- | --- | --- | --- |
| **本階段：Pull Metrics (Prometheus) + W3C OTel Trace + Grafana** | 開放標準、無廠商鎖定、低侵入且 Grafana 生態成熟。 | Prometheus 本機 TSDB 單機容量有限；長期跨叢集儲存需 Thanos / Mimir / VictoriaMetrics。 | 絕大多數雲原生與自架後端系統。 |
| OpenTelemetry Collector + Tempo/Jaeger + Loki | 統一 OTLP 管線收齊 Metrics/Logs/Traces，與應用完全解耦。 | 需額外維運 Collector 與三個後端儲存系統。 | 中大型多服務正式環境。 |
| 託管 APM（Datadog / New Relic / Cloud Trace） | 開箱即用、自動關聯與低維運人力成本。 | 高流量下按資料量／高基數標籤計費成本極高。 | 人力精簡、重視快速上線且預算充足之商業團隊。 |

## 學習檢核

- [ ] 啟動 Prometheus（`9090`）與 Grafana（`3030`），在 `/metrics` 找出 `http_requests_total` 與 `http_request_duration_seconds_bucket`，說明為何不能把 `user_id` 放進 Prometheus label（高基數爆炸）。
- [ ] 送出帶自訂 `traceparent` 標頭的請求，確認回應的 `X-Trace-Id`、`/debug/traces` 與 `/debug/logs` 共用同一個 32-hex `traceId`。
- [ ] 解釋本階段如何從 `HighHttp5xxErrorRate` 告警判斷應回滾 `v1.1.0-bad` 回 `v1.0.0`，並說明為何不能在同一次部署直接刪除舊版仍在讀的資料表欄位。

依 [階段 12 實驗](../experiments/12-observability.md) 實測驗證，並回答 [階段 12 面試題](../interview/12-observability.md)。

**參考來源**：[Prometheus Metric Types](https://prometheus.io/docs/concepts/metric_types/) · [OpenTelemetry Signals](https://opentelemetry.io/docs/concepts/signals/) · [W3C Trace Context](https://www.w3.org/TR/trace-context/)
