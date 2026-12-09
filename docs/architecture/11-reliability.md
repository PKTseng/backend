# 階段 11 · 可靠性與高可用架構

## 功能與非功能需求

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

關鍵檔案：[`src/resilience.ts`](../../src/resilience.ts)、[`src/api.ts`](../../src/api.ts)、[`experiments/stage-11-reliability.mjs`](../../experiments/stage-11-reliability.mjs)、[`test/stage-11-reliability.test.mjs`](../../test/stage-11-reliability.test.mjs)。
