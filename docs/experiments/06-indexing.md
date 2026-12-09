# 階段 6 · 效能與索引實驗

使用 [階段 checkout](../stage-operations.md) 選擇 `stage-06`。本階段在隔離 schema 中建立 **500 名使用者、50,001 筆訂單與對應明細**，固定資料集、暖身 10 次與相同 `k6` 負載（10 VUs、5 秒），在同一個實驗程序內量測「建立複合索引前」與「建立複合索引後」的 `EXPLAIN (ANALYZE, BUFFERS)`、`k6` 延遲／吞吐量／錯誤率，以及批次寫入耗時與索引磁碟空間。

## 啟動與驗證

```powershell
npm.cmd ci
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-install.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-06-install-k6.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-db.ps1 start
npm.cmd run db:migrate
npm.cmd test
npm.cmd run test:stage-02
npm.cmd run test:stage-04
npm.cmd run test:stage-05
npm.cmd run test:stage-06
npm.cmd run experiment:stage-06
```

先預測：在 50,001 筆訂單中查詢特定使用者前 20 筆 `pending` 訂單，加上 `(user_id, status, id)` 複合索引後：
1. `EXPLAIN` 節點會從什麼變成什麼？過濾掉的無關列數會怎麼變化？
2. `k6` 的 p95 延遲與每秒請求數大約會改善幾倍？
3. 批次 `INSERT` 2,000 筆訂單的時間與 `pg_indexes_size('orders')` 會上升還是下降？

結束實驗時按 `Ctrl+C` 停止手動 HTTP 服務（預設 `127.0.0.1:3006`），並執行 `scripts/stage-02-db.ps1 stop` 關閉 PostgreSQL。實驗建立的 `stage_06_*` schema 會在腳本結束時自動 `DROP SCHEMA ... CASCADE`。

## 實測結果

2026-12-09，Windows x64、Node.js `v26.13.0`、PostgreSQL `17.12`、`k6 v2.4.0`（windows/amd64）。資料集：500 名使用者、50,001 筆初始訂單、`targetUserId = 42`；負載：10 VUs 持續 5 秒打 `GET /api/orders?status=pending&limit=20`。

| 指標 | 索引前（僅主鍵 `id`） | 索引後（`(user_id, id)` + `(user_id, status, id)`） | 變化 |
| --- | ---: | ---: | --- |
| `EXPLAIN` 掃描節點 | `Seq Scan` (`orders`) | `Index Only Scan` (`orders_user_id_status_id_idx`) | 免全表掃描與排序 |
| 過濾丟棄列數 (`Rows Removed`) | 49,968 | 0（僅讀 21 列） | -100% |
| `Shared Hit + Read Blocks` | 1 + 335 = 336 | 0 + 24 = 24 | -92.9% |
| SQL `Execution Time` | 6.917 ms | 0.655 ms | **10.6× 更快** |
| `k6` 總請求數（5 秒） | 3,911 | 11,480 | **2.94× 請求量** |
| `k6` 吞吐量 (`http_reqs`) | 781.39 req/s | 2,295.23 req/s | **+193.7%** |
| `k6` `p50` 延遲 | 10.12 ms | 3.82 ms | -62.3% |
| `k6` `p95` 延遲 | 21.98 ms | 6.95 ms | **3.16× 更低** |
| `k6` `max` 延遲 | 384.94 ms | 31.30 ms | -91.9% |
| `k6` 錯誤率 (`http_req_failed`) | 0.00% | 0.00% | 皆無錯誤 |
| 寫入 2,000 筆訂單耗時 | 28.16 ms | 38.48 ms | **+36.6% 寫入成本** |
| `pg_indexes_size('orders')` | 1,179,648 B（1.13 MiB） | 4,243,456 B（4.05 MiB） | **+2.92 MiB（3.6×）** |

自動化測試：`npm test`（10/10）、`test:stage-02`（3/3）、`test:stage-04`（6/6）、`test:stage-05`（5/5）、`test:stage-06`（2/2）全數通過。限制：壓測與資料庫同處單一 Windows loopback 主機，不含真實網路 RTT，且 50k 資料完全落於記憶體快取內；高並發寫入與超大表（超出 RAM）下，索引維護與磁碟 I/O 成本會更顯著。
