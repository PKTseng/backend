# 階段 11 · 可靠性與高可用（Timeout、Retry + Jitter、Retry Budget、Circuit Breaker 與 SLO）

## 本階段搭配檔案

完整閱讀順序見 [學習指南](../learning-guide.md)。

**搭配文件**
- 架構：[11-reliability.md](../architecture/11-reliability.md)
- 實驗：[11-reliability.md](../experiments/11-reliability.md)
- 面試題：[11-reliability.md](../interview/11-reliability.md)
- ADR：[0011-resilience-primitives.md](../adr/0011-resilience-primitives.md)

**對照程式碼**（建議於 `stage-11` 檢視）
- [`src/resilience.ts`](../../src/resilience.ts)：`CircuitBreaker`、`RetryBudget`、`fetchWithResilience`、`createResilientQuoteClient`
- [`src/api.ts`](../../src/api.ts)：`GET /products/:id/quote`

---

讀完 [階段 10](10-outbox.md) 後，分散式寫入已具最終一致性，但在真實環境中，下游依賴（如運費試算、金流或庫存服務）不只會直接報錯，更常發生 **部分瞬斷（Brownout）**、**慢回應掛死（Hang）** 與 **重試風暴（Retry Storm）**。如果沒有 timeout，慢依賴會把連線池與事件迴圈拖垮；如果盲目固定重試，故障期間反而把流量放大 3–5 倍徹底壓垮下游。本階段在 [`src/resilience.ts`](../../src/resilience.ts) 實作雙層超時、AWS Full Jitter 指數退避、Retry Budget 與 Circuit Breaker，並以 SLI/SLO 量化改善效果。

| 術語 | 在此階段的用途 |
| --- | --- |
| Per-Attempt Timeout & Overall Deadline | 同時限制單次呼叫上限（`attemptTimeoutMs`）與整筆請求總預算（`overallDeadlineMs`），避免多次重試累加撐爆上限。 |
| Exponential Backoff + Full Jitter | 退避時間取 `random(0, min(maxDelay, base * 2^retry))`，打散所有 client 的重試波峰（消除同步驚群）。 |
| Retry Budget | 將重試總量限制在總流量的固定比例（如 20%），瞬斷時允許重試自癒，全面大故障時自動煞車防止重試風暴。 |
| Circuit Breaker（斷路器） | `CLOSED → OPEN → HALF_OPEN` 狀態機；連續失敗達門檻後熔斷快速失敗（< 1 ms），冷卻後放行單筆探測請求自動復原。 |
| SLI / SLO / Error Budget | Service Level Indicator（實測成功率／p95）、Service Level Objective（如 99.0% 可用性）與剩餘錯誤預算。 |

## 技術原理與選擇理由

1. **只重試暫時性錯誤（[`src/resilience.ts`](../../src/resilience.ts)）**：
   - 僅對網路異常、Timeout 與 HTTP `429`/`502`/`503`/`504` 重試；對 `400`/`401`/`403`/`404` 立即停止（1 次嘗試即回傳），避免浪費配額。
2. **為何「重試」必須搭配「Retry Budget + Circuit Breaker」？**
   - 在 33% 瞬斷（brownout）情境下，有限重試可將成功率拉回 100% 並達成 99% SLO。
   - 但在 100% 硬故障（hard outage）下，無保護的 3 次重試會把 25 筆請求變成 **100 筆下游請求（4× 流量放大）**！加上 Circuit Breaker 與 Retry Budget 後，連續失敗 4 次即開啟斷路器，後續請求在 1 ms 內快速失敗（回 `503` + `Retry-After`），將下游負載直接砍掉 **> 90%**，讓下游得以喘息復原。
3. **半開自動復原（`HALF_OPEN`）**：
   - 冷卻時間（`openDurationMs`）一過，斷路器僅放行 **1 筆** 探測請求（其餘併發仍擋在門外）；一旦探測成功立即切回 `CLOSED` 恢復正常流量。

## 替代方案與 Architecture Trade-offs

| 方案 | 優點 | 缺點與風險 | 適用時機 |
| --- | --- | --- | --- |
| **本階段：應用層 `src/resilience.ts`（Timeout + Jitter + Budget + Breaker）** | 精細掌握業務語義（區分冪等與否、降級 fallback 值）、零外部依賴。 | 多語言微服務時每種語言都需維持一致實作。 | 單體或同語言後端服務呼叫關鍵外部 API。 |
| Service Mesh（Envoy / Istio） | 跨語言統一管理 timeout、outlier detection、circuit breaking 與 mTLS。 | 引入 sidecar 延遲與極高的維運複雜度；無法理解應用層業務 fallback。 | 大規模多語言 Kubernetes 微服務叢集。 |
| Hedged Requests（備援平行送出） | 顯著壓低 p99 尾延遲（對慢請求送第二份取先回者）。 | 僅適用嚴格唯讀／冪等操作，且在系統過載時會雪上加霜。 | 對尾延遲極度敏感的搜尋與讀取服務（須搭配嚴格 budget）。 |
| Static Fallback / Degraded Mode | 下游掛掉時仍回傳預設運費或快取舊值，保住核心結帳流程。 | 使用者看到的資訊暫時不精準，必須清楚標示與監控降級比例。 | 非關鍵輔助依賴（推薦、運費預估、個人化橫幅）。 |

## 學習檢核

- [ ] 比較 33% 瞬斷時「不重試」與「有限退避重試」的成功率與是否達成 `99%` SLO。
- [ ] 比較硬故障時「盲目重試 3 次」與「Circuit Breaker + Retry Budget」的下游總嘗試次數（amplification factor）與 p95 延遲。
- [ ] 追蹤斷路器從 `CLOSED → OPEN → HALF_OPEN → CLOSED` 的完整狀態轉換，說明為何 `HALF_OPEN` 只放行單一探測請求。
- [ ] 解釋若把 timeout 設成 600 ms 的下游掛死請求不設上限，會如何透過 Node.js 連線與記憶體耗盡拖垮整個 API。

依 [階段 11 實驗](../experiments/11-reliability.md) 實測驗證，並回答 [階段 11 面試題](../interview/11-reliability.md)。

**參考來源**：[AWS Builders' Library: Timeouts, Retries, and Backoff with Jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/) · [Google SRE Book: Service Level Objectives](https://sre.google/sre-book/service-level-objectives/)
