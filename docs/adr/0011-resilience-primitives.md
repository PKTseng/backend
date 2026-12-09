# ADR 0011：以無外部依賴之彈性原語實作 Timeout、Full Jitter、Retry Budget 與 Circuit Breaker

- **狀態**：已採用（階段 11）
- **決策**：在 `src/resilience.ts` 以原生 TypeScript 與 `AbortSignal.timeout` 實作雙層超時、Full Jitter 退避、Retry Budget 與三態 Circuit Breaker，不引入額外第三方套件。
- **理由**：讓學習者直接閱讀每一行狀態轉換與退避公式，避免黑箱套件遮蔽核心原理，且完全無需外部基礎設施即可在隔離本機重現瞬斷、掛死、重試風暴與熔斷復原。
- **取捨**：斷路器狀態為單進程記憶體內（per-instance），多實例部署時各實例獨立感測與復原（在實務上反而不引入中心化狀態單點）。
