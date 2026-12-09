# 階段 8 · 容器與水平擴展面試題

1. 我們的 Nginx 設定了 `proxy_next_upstream error timeout http_502 http_503`。若上游回傳超時的是 `POST /api/orders`（非冪等寫入請求），自動重試另一台實例會引發什麼災難？Nginx 預設如何處理非冪等方法？
2. 水平擴展把應用層變成 2 台以上後，系統剩下的單點故障（SPOF）有哪些？擴展 Nginx 與擴展 PostgreSQL 各自有哪些架構選項？
3. `/health`（liveness）與 `/ready`（readiness）為什麼要分開設計？如果把資料庫連線檢查放進 liveness probe，資料庫短暫抖動 5 秒時會觸發什麼雪崩效應？
4. HTTP/1.1 Keep-Alive 與 gRPC（HTTP/2 長連線）在 L4 負載平衡器後面為何常出現流量分配極度不均？L7 代理如何解決？
5. 執行滾動更新（Rolling Update）時，容器收到 `SIGTERM` 但負載平衡器還沒把該節點移出流量池，這段時間窗（通常 1–5 秒）內進來的請求要怎麼避免出現 `502`？
