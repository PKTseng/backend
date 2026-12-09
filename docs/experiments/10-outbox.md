# 階段 10 · 分散式一致性實驗

使用 [階段 checkout](../stage-operations.md) 選擇 `stage-10`。沿用本機隔離的 PostgreSQL 17.12（`127.0.0.1:55432`）與 WSL2 Alpine RabbitMQ 4.4.1（`127.0.0.1:5679`），HTTP 入口隔離於 `127.0.0.1:3010`。

## 啟動、驗證、停止與重置

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-db.ps1 start
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-09-rabbit.ps1 start
npm.cmd run db:migrate
npm.cmd run test:stage-10
npm.cmd run experiment:stage-10
```

先預測：
1. 連續發送 3 次帶相同 `Idempotency-Key` 的 `POST /api/orders`（每次買 3 件，初始庫存 20），最終會建立幾筆訂單、剩餘多少庫存？
2. 若在 DB Commit 與送訊息之間崩潰，直接發布（Dual Write）與 Transactional Outbox 的訂單最終狀態分別是什麼？
3. 模擬付款失敗時，庫存會不會自動從預扣狀態歸還？

停止與重置：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-09-rabbit.ps1 reset
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-db.ps1 stop
```

## 實測結果

2026-12-09，Windows x64、Node.js `v26.13.0`、PostgreSQL `17.12`、RabbitMQ `4.4.1`（WSL2 Alpine `127.0.0.1:5679`）。

| 實驗情境 | 基準（Dual Write / 無冪等） | 階段 10（`Idempotency-Key` + Transactional Outbox + Saga） |
| --- | --- | --- |
| 3 次重送相同 `POST /api/orders`（qty 3，庫存 20） | 無冪等保護會重複建單與扣庫存 | 全回 `201` 同訂單 ID（第 2–3 次 `X-Idempotent-Replay: true`），庫存精準扣一次剩 **17** |
| DB Commit 後、Publish 前崩潰 | 訂單永遠卡在 `pending`，`payments = 0`（**事件遺失**） | `outbox_events` 保留 1 筆未發布列；Relay 補送後訂單結算 `paid`、`payments = 1`，最終一致視窗 **309 ms** |
| Relay 發布後、更新 `published_at` 前崩潰 | — | 重送 2 次投遞，Consumer `deduplicated = 1`，僅結算 1 次 |
| 模擬付款失敗（Order 5，預扣 4 件） | — | 庫存 `13 → 9 → 13` 精準補償復原，`order.status = cancelled`、`payment.status = failed` |

自動化測試：`test:stage-10`（3/3）全數通過。限制：本實驗之付款處理器為本機模擬，真實第三方金流若發生網路逾時無回應，仍需搭配對帳作業（reconciliation）與查詢交易狀態 API 才能確定最終扣款結果。
