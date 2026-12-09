# ADR 0007：導入官方 `redis` 客戶端與 Redis 8.8.1 實作商品 Cache-Aside

- **狀態**：已採用（階段 7）
- **新依賴理由**：導入官方 `redis`（node-redis）npm 套件（僅新增 6 個套件、0 已知漏洞），用於與真實 Redis 8.8.1（WSL2 Alpine 隔離實例 `127.0.0.1:56379`）進行 RESP 通訊、連線超時與自動重連管理。
- **替代方案**：`ioredis`（功能完整但較重）；手寫原生 TCP RESP2 parser（零依賴但容易忽略重連、pipeline 與邊界協定處理）。
- **風險與緩解**：快取可能與 DB 短暫不同步或 Redis 斷線；透過「先寫 DB 後 `DEL`」、有限 TTL 與 Fail-Open 降級保護主服務可用性。
