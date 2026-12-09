# 階段 5 · 併發與資料一致性實驗

使用 [階段 checkout](../stage-operations.md) 選擇 `stage-05`。正式 HTTP 服務隔離於 `127.0.0.1:3005`。由於併發鎖與隔離實驗必須透過**多條真實 PostgreSQL 連線**同時執行，本階段測試與實驗會建立獨立的 `stage_05_*` schema（設定 `Pool` 連線層級 `options: -c search_path=...`），結束後以 `DROP SCHEMA ... CASCADE` 完整清除。

## 啟動與驗證

```powershell
npm.cmd ci
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-install.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-db.ps1 start
npm.cmd run db:migrate
npm.cmd test
npm.cmd run test:stage-02
npm.cmd run test:stage-04
npm.cmd run test:stage-05
npm.cmd run experiment:stage-05
```

先預測：商品初始庫存 `10`，兩個併發請求同時購買 `7` 件：
1. 基準（應用層先 `SELECT` 再 `UPDATE`）：兩邊各回什麼狀態碼？剩餘庫存與總賣出件數各是多少？
2. 階段 5（單一交易內條件式原子 `UPDATE`）：兩邊各回什麼狀態碼？剩餘庫存與總賣出件數各是多少？
3. 對同一筆已建立訂單同時送出兩個 `POST /api/orders/:id/cancel`，庫存會被補回 1 次還是 2 次？

手動啟動與重設指令與階段 4 相同，HTTP 入口改為 `127.0.0.1:3005`，按 `Ctrl+C` 停止 HTTP，以 `scripts/stage-02-db.ps1 stop` 停止本機 PostgreSQL。

## 實測結果

2026-12-09，Windows x64、Node.js `v26.13.0`、PostgreSQL `17.12`。每組實驗皆以初始庫存 `10` 之獨立 schema 與多連線 `pg.Pool`（`max=20`）執行。

| 實驗情境 | 基準（Read-Modify-Write） | 階段 5（Transaction + Conditional `UPDATE` / `FOR UPDATE`） |
| --- | --- | --- |
| 2 併發下單 × 數量 7（庫存 10） | `[201, 201]`，賣出 14 件，剩餘 3（**超賣 4 件**） | `[201, 409]`，賣出 7 件，剩餘 3（**超賣 0 件**） |
| 2 併發取消同一筆 7 件訂單 | — | `[200, 409]`，庫存精準復原為 `10`（無重複補庫存） |
| 10 併發下單 × 數量 2（庫存 10） | — | `201` × 5、`409` × 5，剩餘庫存 `0` |
| 扣庫存後明細約束失敗 | — | HTTP `500`，整筆交易 `ROLLBACK`，庫存維持 `10`、新增訂單 `0` |
| `SERIALIZABLE` 雙寫衝突 | — | `withTransaction` 自動重試 `40001`，兩筆扣減皆正確落地（10 → 8） |

自動化測試結果：`npm test`（10/10）、`test:stage-02`（3/3）、`test:stage-04`（6/6）、`test:stage-05`（5/5）全數通過。限制：基準使用 barrier 決定性重現 Lost Update 視窗；單機單品熱點鎖競爭下的高 QPS 尾延遲（p95/p99）將於階段 6 透過壓測工具進一步量測。
