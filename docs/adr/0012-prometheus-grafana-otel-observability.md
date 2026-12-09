# ADR 0012：以 Prometheus 0.0.4、W3C Trace Context 與聲明式 Grafana 建構三支柱可觀測性

- **狀態**：已採用（階段 12）
- **決策**：在 `src/observability.ts` 實作低基數 Prometheus 0.0.4 指標（Counter/Histogram/Gauge）、W3C `traceparent` 分散式追蹤與結構化 JSON 日誌；於 WSL2 Alpine 隔離執行真實 Prometheus 3.13.5（含 PromQL 告警規則）與 Grafana 12.4.14（自動掛載資料源與 RED Dashboard）。
- **理由**：完整對接業界標準（Prometheus / OpenTelemetry W3C Trace Context / Grafana Provisioning），不需託管帳號即可於本機端到端重現「抓取 → 告警 → 三支柱定位 → 回滾驗證」。
- **取捨**：本機實驗將 Span 與 Log 存於有限環形緩衝（ring buffer）供 `/debug/*` 查詢；正式環境應改以 OTLP Exporter 串接 OpenTelemetry Collector、Tempo 與 Loki。
