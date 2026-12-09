# 階段 8 · 容器與水平擴展實驗

使用 [階段 checkout](../stage-operations.md) 選擇 `stage-08`。本階段以專屬 Compose project `system-design-lab-stage-08` 在隔離網路中啟動 6 個容器（`postgres`、`redis`、`migrate`、`app-1`、`app-2`、`nginx`），僅對本機暴露 `127.0.0.1:8088`，持久資料隔離在具名 volume `stage08_pgdata`。

## 啟動、驗證、停止與重置

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-08-compose.ps1 up
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-08-compose.ps1 seed
npm.cmd run test:stage-08
npm.cmd run experiment:stage-08
```

先預測：
1. 經由 Nginx `127.0.0.1:8088` 發送 40 次請求，`app-1` 與 `app-2` 的請求分布比例為何？
2. 在 `app-2` 建立帳號、登入並下單，之後落在 `app-1` 的請求能讀取同一筆訂單並命中 Redis 快取嗎？
3. 在持續流量下停止 `app-2`（雙實例剩 1 台）與再停止 `app-1`（單實例剩 0 台），兩者的錯誤率差異為何？

停止（保留 volume）與徹底重置（刪除 `stage08_pgdata` volume）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-08-compose.ps1 down
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-08-compose.ps1 reset
```

## 實測結果

2026-12-09，Windows x64 + WSL2 Alpine Docker Engine `29.10.1`、Docker Compose `v5.8.1`、Node.js `24-alpine`（容器內）／`v26.13.0`（客戶端）、`nginx:1.27-alpine`、`postgres:17-alpine`、`redis:8-alpine`。

| 實驗項目 | 觀測結果 |
| --- | --- |
| 雙實例 Round-Robin（40 次 `GET /health`） | `app-1`: **20**、`app-2`: **20**（精準 50/50 均分） |
| 跨實例認證與訂單讀取（`app-2` 建單後 16 次讀） | `app-1`: **8**、`app-2`: **8**，錯誤數 **0** |
| 跨實例共享 Redis 快取（10 次 `GET /api/products/1`） | `app-2:MISS`: **1**，`app-1:HIT`: **5**，`app-2:HIT`: **4** |
| 雙實例故障轉移（流量中停止 `app-2`，40 次請求） | 成功 **40**、失敗 **0**（**錯誤率 0.00%**，`app-1`: 31 / `app-2`: 9）；停止後 10 次請求 100% 導向 `app-1` |
| 單實例基準故障（停止最後一台 `app-1`，10 次請求） | `502` × 8、`504` × 2（**錯誤率 100.00%**） |
| 雙實例重啟復原 | 總復原耗時 **8,752 ms**（含容器啟動、`/ready` 與 Nginx `fail_timeout=3s`），20 次請求恢復 `app-1`: **10**、`app-2`: **10** |

自動化測試：`test:stage-08`（2/2）全數通過。限制：實驗中的 `GET /health` 屬於冪等讀取，Nginx `proxy_next_upstream` 可安全重試；對於非冪等 `POST` 請求，Nginx 預設不會在送出後重試，實例中斷時該筆正在進行的寫入仍可能回錯（將於階段 10 透過冪等鍵與 Outbox 補強）。
