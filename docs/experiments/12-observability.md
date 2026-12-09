# 階段 12 · 可觀測性與維運實驗

使用 [階段 checkout](../stage-operations.md) 選擇 `stage-12`。本階段於 WSL2 Alpine 啟動隔離的真實 **Prometheus 3.13.5**（`127.0.0.1:9090`）與 **Grafana 12.4.14**（`127.0.0.1:3030`，預設本機帳號 `admin`/`admin`），透過聲明式設定自動掛載資料源、告警規則（`ops/prometheus/alerts.yml`）與 RED Dashboard（`ops/grafana/dashboards/system-design-lab.json`），並演練版本部署、告警偵測、三支柱關聯定位與自動回滾。

## 啟動、驗證、停止與重置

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

先預測：
1. 上線故意回傳 `500` 的 `v1.1.0-bad` 後，Prometheus 會在幾秒內抓到 5xx 計數並讓 `HighHttp5xxErrorRate` 告警進入 `pending`/`firing`？
2. 拿到失敗回應的 `X-Request-Id` 與 `X-Trace-Id` 後，能在 `/debug/traces` 與 `/debug/logs` 對應到什麼欄位？
3. 將路由切回 `v1.0.0` 後，驗證 10 次請求恢復 `200` 需要多久？

停止與重置：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-12-observability.ps1 stop
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-12-observability.ps1 reset
```

## 實測結果

2026-12-09，Windows x64 + WSL2 Alpine、Node.js `v26.13.1`、Prometheus `3.13.5`、Grafana `12.4.14`。

| 驗證項目 | 基準（無可觀測性） | 階段 12（Prometheus + Grafana + W3C Trace + JSON Logs） |
| --- | --- | --- |
| Prometheus 抓取目標 (`up{job="system-design-lab"}`) | 無指標 | **`up = 1`**（413 ms 就緒，精準回報 `10` 筆 5xx） |
| Grafana 儀表板與資料源 | 無儀表板 | `v12.4.14` (`database: ok`)，自動掛載 `Prometheus` 資料源與 `System Design Lab - RED & Release Overview` |
| 缺陷版本 `v1.1.0-bad` 故障定位 | 僅見 `HTTP 500`；`0` 指標、`0` Trace、`0` 關聯日誌 | `HighHttp5xxErrorRate` 於 **1,213 ms** 觸發；同組 `X-Request-Id` / `X-Trace-Id` 定位 `Span status = ERROR` 與 `Log level = error`（總定位耗時 **1,236 ms**） |
| 版本回滾驗證 (`v1.1.0-bad` → `v1.0.0`) | 無自動化閘門 | 切回 `v1.0.0` 後 10/10 請求回復 `200 OK`，驗證耗時 **20 ms** |

自動化測試：`test:stage-12`（3/3）全數通過。限制：實驗中以本機進程模擬 Blue/Green 切換並使用記憶體環形緩衝存放 Trace/Log；正式叢集環境應改以 OTLP Exporter 串接 OpenTelemetry Collector、Tempo/Jaeger 與 Loki，並於資料庫層遵守 Expand-and-Contract 向後相容遷移原則。
