# 階段 11 · 可靠性與高可用（Timeout、Retry + Jitter、Retry Budget、Circuit Breaker 與 SLO）

> 這份講義已併入本階段的架構、實驗、面試題與技術決策，從頭讀到尾即可。內文程式碼摘自 `stage-11`，「…」代表省略的部分。程式檔連結開啟的是 `main` 最終版，只在想看完整檔案時才需要點。

讀完 [階段 10](10-outbox.md) 後，分散式寫入已具最終一致性，但在真實環境中，下游依賴（如運費試算、金流或庫存服務）不只會直接報錯，更常發生 **部分瞬斷（Brownout）**、**慢回應掛死（Hang）** 與 **重試風暴（Retry Storm）**。如果沒有 timeout，慢依賴會把連線池與事件迴圈拖垮；如果盲目固定重試，故障期間反而把流量放大 3–5 倍徹底壓垮下游。本階段在 [`src/resilience.ts`](../../src/resilience.ts) 實作雙層超時、AWS Full Jitter 指數退避、Retry Budget 與 Circuit Breaker，並以 SLI/SLO 量化改善效果。

| 術語 | 在此階段的用途 |
| --- | --- |
| Per-Attempt Timeout & Overall Deadline | 同時限制單次呼叫上限（`attemptTimeoutMs`）與整筆請求總預算（`overallDeadlineMs`），避免多次重試累加撐爆上限。 |
| Exponential Backoff + Full Jitter | 退避時間取 `random(0, min(maxDelay, base * 2^retry))`，打散所有 client 的重試波峰（消除同步驚群）。 |
| Retry Budget | 將重試總量限制在總流量的固定比例（如 20%），瞬斷時允許重試自癒，全面大故障時自動煞車防止重試風暴。 |
| Circuit Breaker（斷路器） | `CLOSED → OPEN → HALF_OPEN` 狀態機；連續失敗達門檻後熔斷快速失敗（< 1 ms），冷卻後放行單筆探測請求自動復原。 |
| SLI / SLO / Error Budget | Service Level Indicator（實測成功率／p95）、Service Level Objective（如 99.0% 可用性）與剩餘錯誤預算。 |

## 需求與架構

- **功能需求**：新增 `GET /api/products/:id/quote` 串接彈性運費報價客戶端（`src/resilience.ts`），支援單次與整體超時、Full Jitter 指數退避重試、Retry Budget、Circuit Breaker 與選用靜態降級（fallback）。
- **非功能需求**：本機 HTTP 入口 `127.0.0.1:3011`；瞬斷（33% 503）下滿足 `99%` 可用性 SLO；下游掛死時請求總時間嚴格受限於 overall deadline；下游完全故障時斷路器自動熔斷降低下游重試風暴 > 85%，並在下游復原後自動切回 `CLOSED`。

```mermaid
stateDiagram-v2
    [*] --> CLOSED
    CLOSED --> OPEN: 連續失敗 >= failureThreshold
    OPEN --> HALF_OPEN: 冷卻時間 >= openDurationMs
    HALF_OPEN --> CLOSED: 單筆探測成功 (2xx/4xx)
    HALF_OPEN --> OPEN: 探測失敗或逾時
```

## 技術原理與程式碼

### 1. 只重試暫時性錯誤

- 僅對網路異常、Timeout 與 HTTP `429`/`502`/`503`/`504` 重試；對 `400`/`401`/`403`/`404` 立即停止（1 次嘗試即回傳），避免浪費配額。

**[`src/resilience.ts`](../../src/resilience.ts)**：雙層超時、Full Jitter 退避與可重試狀態碼判斷，逾時由 `AbortSignal.timeout` 控制。

```ts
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
```

### 2. 為何「重試」必須搭配「Retry Budget + Circuit Breaker」？

- 在 33% 瞬斷（brownout）情境下，有限重試可將成功率拉回 100% 並達成 99% SLO。
- 但在 100% 硬故障（hard outage）下，無保護的 3 次重試會把 25 筆請求變成 **100 筆下游請求（4× 流量放大）**！加上 Circuit Breaker 與 Retry Budget 後，連續失敗 4 次即開啟斷路器，後續請求在 1 ms 內快速失敗（回 `503` + `Retry-After`），將下游負載直接砍掉 **> 90%**，讓下游得以喘息復原。

**[`src/resilience.ts`](../../src/resilience.ts)**：依主要請求量的比例限制重試次數。

```ts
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
```

**[`src/resilience.ts`](../../src/resilience.ts)**：把斷路器與重試預算組成運費報價客戶端，並支援選用的降級值。

```ts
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
```

**[`src/api.ts`](../../src/api.ts)**：呼叫彈性客戶端，並在熔斷開啟時回傳 `503` 與 `Retry-After`。

```ts
router.get("/products/:id/quote", async (req, res) => {
  const id = parseInteger(req.params.id, 1, MAX_SQL_INTEGER);
  if (id === undefined) {
    res.status(400).json({ error: "invalid_request" });
    return;
  }
  if (!quoteClient) {
    res.json({ productId: id, shippingCents: 500, source: "fallback", attempts: 0, circuitState: "CLOSED" });
    return;
  }
  try {
    const quote = await quoteClient.getQuote(id);
    res.json(quote);
  } catch (error) {
    if (error instanceof CircuitOpenError) {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil(error.retryAfterMs / 1000))));
      res.status(503).json({ error: "upstream_circuit_open" });
      return;
    }
    res.status(503).json({ error: "upstream_unavailable" });
  }
});
```

### 3. 半開自動復原（`HALF_OPEN`）

- 冷卻時間（`openDurationMs`）一過，斷路器僅放行 **1 筆** 探測請求（其餘併發仍擋在門外）；一旦探測成功立即切回 `CLOSED` 恢復正常流量。

**[`src/resilience.ts`](../../src/resilience.ts)**：三態斷路器狀態機。

```ts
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
```

## 動手做實驗

使用 [階段 checkout](../stage-operations.md) 選擇 `stage-11`。本階段在隔離的本機 loopback 上啟動可控故障注入服務（支援 `brownout`、`hard_down`、`hang` 與 `healthy` 四種模式），以相同請求數與故障條件對照「基準做法」與「階段 11 彈性層」的成功率、下游嘗試次數、最長延遲與自動復原時間。

### 先預測

先預測：
1. 下游每 3 筆回 1 次 `503`（33% 瞬斷），共發 30 筆請求：無重試 vs 有限退避重試，哪邊能達成 `99%` 可用性 SLO？
2. 下游完全故障（100% `503`），共發 25 筆請求：盲目重試 3 次 vs Circuit Breaker（門檻 4）+ Retry Budget，下游各自會承受幾次請求？
3. 下游掛死 600 ms，無 timeout 與設定 100 ms timeout 的最長回應時間差距多少？

### 啟動與驗證

```powershell
npm.cmd ci
npm.cmd run test:stage-11
npm.cmd run experiment:stage-11
```

本實驗不依賴外部常駐服務，測試與實驗結束時自動關閉臨時 loopback server；正式服務入口隔離於 `127.0.0.1:3011`。

### 實測結果

2026-12-09，Windows x64、Node.js `v26.13.0`。

| 故障情境 | 基準做法 | 階段 11（Timeout + Full Jitter + Retry Budget + Circuit Breaker） | 改善效果 |
| --- | --- | --- | --- |
| **情境 1**：33% 暫時性 503（30 筆，SLO ≥ 99%） | 成功率 **66.67%**（未達 SLO），p95 `3.30 ms`，下游 `30` 次 | 成功率 **100.00%**（達成 SLO），p95 `27.06 ms`，下游 `45` 次 | 成功率 +33.33%（以可控 p95 換取 SLO 達標） |
| **情境 2**：100% 硬故障（25 筆，防重試風暴） | 盲目 3 次重試 → 下游承受 **100 次**（**4.00× 放大**） | 21 筆 `OPEN` 快速失敗，下游僅承受 **7 次**（`0.28×`），p95 `15.13 ms` | **下游故障負載減少 93.0%**；復原後自動切回 `CLOSED` |
| **情境 3**：下游掛死 600 ms（5 筆） | 無 timeout → 最長等待 **613.8 ms** | 100 ms per-attempt timeout → 最長 **108.9 ms** | 最壞延遲上限收斂 **5.6×** |

自動化測試：`test:stage-11`（5/5）全數通過。限制：本實驗為單進程 client 針對本機模擬下游之決定性壓測；實際多實例環境下需搭配監控（階段 12）觀察各實例斷路器開啟比例與錯誤預算燃燒率（burn rate）。

## 替代方案與取捨

| 方案 | 優點 | 缺點與風險 | 適用時機 |
| --- | --- | --- | --- |
| **本階段：應用層 `src/resilience.ts`（Timeout + Jitter + Budget + Breaker）** | 精細掌握業務語義（區分冪等與否、降級 fallback 值）、零外部依賴。 | 多語言微服務時每種語言都需維持一致實作。 | 單體或同語言後端服務呼叫關鍵外部 API。 |
| Service Mesh（Envoy / Istio） | 跨語言統一管理 timeout、outlier detection、circuit breaking 與 mTLS。 | 引入 sidecar 延遲與極高的維運複雜度；無法理解應用層業務 fallback。 | 大規模多語言 Kubernetes 微服務叢集。 |
| Hedged Requests（備援平行送出） | 顯著壓低 p99 尾延遲（對慢請求送第二份取先回者）。 | 僅適用嚴格唯讀／冪等操作，且在系統過載時會雪上加霜。 | 對尾延遲極度敏感的搜尋與讀取服務（須搭配嚴格 budget）。 |
| Static Fallback / Degraded Mode | 下游掛掉時仍回傳預設運費或快取舊值，保住核心結帳流程。 | 使用者看到的資訊暫時不精準，必須清楚標示與監控降級比例。 | 非關鍵輔助依賴（推薦、運費預估、個人化橫幅）。 |

### 技術決策紀錄（ADR 0011）

- **狀態**：已採用（階段 11）
- **決策**：在 `src/resilience.ts` 以原生 TypeScript 與 `AbortSignal.timeout` 實作雙層超時、Full Jitter 退避、Retry Budget 與三態 Circuit Breaker，不引入額外第三方套件。
- **理由**：讓學習者直接閱讀每一行狀態轉換與退避公式，避免黑箱套件遮蔽核心原理，且完全無需外部基礎設施即可在隔離本機重現瞬斷、掛死、重試風暴與熔斷復原。
- **取捨**：斷路器狀態為單進程記憶體內（per-instance），多實例部署時各實例獨立感測與復原（在實務上反而不引入中心化狀態單點）。

## 面試題

1. 呼叫鏈是 `Client → API Gateway → Order Service → Payment Service`，如果每一層都各設「重試 3 次」，最壞情況下 1 筆使用者請求會把 `Payment Service` 的流量放大幾倍？實務上應該在哪一層重試，並如何用 Deadline Propagation 避免下游繼續做已逾時的白工？
2. 為什麼「指數退避」還不夠，還必須加上 **Full Jitter**？畫出 1,000 個 client 同時失敗在固定退避（100ms → 200ms → 400ms）與 Full Jitter 下的時間分布差異。
3. 一個服務的可用性 SLO 訂為 99.9%（30 天允許約 43.2 分鐘錯誤預算），為什麼 SRE 團隊不直接訂 100%？當本月錯誤預算已經耗盡時，團隊應該如何調整發布策略？
4. 若下游 API 沒有冪等性（例如非冪等扣款），逾時（Timeout）時能否自動重試？為什麼？
5. 在多實例（例如 20 台 API server）情境下，本階段的 Circuit Breaker 狀態存在各台記憶體內（per-instance）。這在實務上有什麼優點與缺點？需要把斷路器狀態放進 Redis 共享嗎？

## 學習檢核

- [ ] 比較 33% 瞬斷時「不重試」與「有限退避重試」的成功率與是否達成 `99%` SLO。
- [ ] 比較硬故障時「盲目重試 3 次」與「Circuit Breaker + Retry Budget」的下游總嘗試次數（amplification factor）與 p95 延遲。
- [ ] 追蹤斷路器從 `CLOSED → OPEN → HALF_OPEN → CLOSED` 的完整狀態轉換，說明為何 `HALF_OPEN` 只放行單一探測請求。
- [ ] 解釋若把 timeout 設成 600 ms 的下游掛死請求不設上限，會如何透過 Node.js 連線與記憶體耗盡拖垮整個 API。

## 原始檔案

想自己改程式或看完整內容時再開，建議在 `stage-11` 的 worktree 檢視。

- [`src/resilience.ts`](../../src/resilience.ts)：`CircuitBreaker`、`RetryBudget`、`fetchWithResilience`、`createResilientQuoteClient`
- [`src/api.ts`](../../src/api.ts)：`GET /products/:id/quote`

關鍵檔案：[`src/resilience.ts`](../../src/resilience.ts)、[`src/api.ts`](../../src/api.ts)、[`experiments/stage-11-reliability.mjs`](../../experiments/stage-11-reliability.mjs)、[`test/stage-11-reliability.test.mjs`](../../test/stage-11-reliability.test.mjs)。

**參考來源**：[AWS Builders' Library: Timeouts, Retries, and Backoff with Jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/) · [Google SRE Book: Service Level Objectives](https://sre.google/sre-book/service-level-objectives/)
