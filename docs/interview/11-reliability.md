# 階段 11 · 可靠性與高可用面試題

1. 呼叫鏈是 `Client → API Gateway → Order Service → Payment Service`，如果每一層都各設「重試 3 次」，最壞情況下 1 筆使用者請求會把 `Payment Service` 的流量放大幾倍？實務上應該在哪一層重試，並如何用 Deadline Propagation 避免下游繼續做已逾時的白工？
2. 為什麼「指數退避」還不夠，還必須加上 **Full Jitter**？畫出 1,000 個 client 同時失敗在固定退避（100ms → 200ms → 400ms）與 Full Jitter 下的時間分布差異。
3. 一個服務的可用性 SLO 訂為 99.9%（30 天允許約 43.2 分鐘錯誤預算），為什麼 SRE 團隊不直接訂 100%？當本月錯誤預算已經耗盡時，團隊應該如何調整發布策略？
4. 若下游 API 沒有冪等性（例如非冪等扣款），逾時（Timeout）時能否自動重試？為什麼？
5. 在多實例（例如 20 台 API server）情境下，本階段的 Circuit Breaker 狀態存在各台記憶體內（per-instance）。這在實務上有什麼優點與缺點？需要把斷路器狀態放進 Redis 共享嗎？
