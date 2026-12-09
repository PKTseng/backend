# 階段 12 · 可觀測性與維運面試題

1. 為什麼我們在 [`src/observability.ts`](../../src/observability.ts) 刻意把 `/api/orders/12345` 正規化成 `route="/api/orders/:id"` 才寫入 Prometheus label？如果不做正規化或把 `user_id`、`request_id` 放進 Prometheus label 會發生什麼災難（High Cardinality Explosion）？
2. 面對 100 萬 QPS 的大型系統，如果 100% 請求都存完整的分散式 Trace 與 Debug Log，儲存成本會爆炸。你如何設計 Head-based Sampling 與 Tail-based Sampling（特別保留所有 5xx 與高延遲請求）？
3. 比較 **Blue/Green Deployment**、**Canary Release（金絲雀發布）** 與 **Rolling Update** 在資源成本、回滾速度與爆炸半徑（blast radius）上的取捨。
4. 說明 **Expand-and-Contract（雙階段 Schema 演進）**：如果要把 `products.price_cents` 改名或拆表，且發布期間新舊版本容器會同時運行並隨時可能回滾，需要拆成哪幾個向後相容步驟？
5. 如何避免「告警疲勞（Alert Fatigue）」？為何 Google SRE 建議以 **SLO Error Budget Burn Rate（多視窗消耗速率）** 取代單純 CPU > 80% 作為呼叫值班工程師的告警條件？
