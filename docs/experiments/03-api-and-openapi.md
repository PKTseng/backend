# 階段 3 · API 契約實驗

使用 [階段 checkout](../stage-operations.md) 選擇 `stage-03`，在自己的 checkout 啟動工作區內的 PostgreSQL。Stage 03 正式 HTTP 使用 `127.0.0.1:3003`，測試取得臨時 HTTP port 並建立隨機命名的 `stage_03_*` schema。依賴仍使用本 checkout 的 `.lab/stage-02` 與 `127.0.0.1:55432`。切換 checkout 前先停止上一個 PostgreSQL，讓資料目錄各自獨立。

## 啟動與驗證

```powershell
npm.cmd ci
./scripts/stage-02-install.ps1
./scripts/stage-02-db.ps1 start
npm.cmd run db:migrate
npm.cmd test
npm.cmd run test:stage-02
npm.cmd run test:stage-03
npm.cmd run experiment:stage-03
```

先預測有效 POST、缺少欄位 POST 和讀取 OpenAPI 的狀態碼，再執行比較器。每次會載入兩筆商品、一筆庫存以及一組訂單與明細，依序發送五個 HTTP 請求，最後讀取訂單、明細及庫存數。完成後關 listener 並 rollback，重跑會取得全新 fixture。另有整合測試在測試 schema 加入拒絕數量 `3` 的約束，觀察明細出錯後訂單表頭仍維持一筆。

手動操作時，在剛完成 migration 且為空的實驗 DB 載入 seed 一次，再啟動服務。`/health` 和 `/openapi.json` 可在空 schema 中檢查，seed 供產品及訂單練習使用。

```powershell
./scripts/stage-02-db.ps1 psql -f sql/stage-02-seed.sql
npm.cmd start
```

另開終端取得商品、讀取訂單並新增訂單，觀察 `201` 回應裡的 `Location`。

```powershell
curl.exe -i 'http://127.0.0.1:3003/api/products?limit=1'
curl.exe -i http://127.0.0.1:3003/api/orders/1
'{"userId":1,"productId":1,"quantity":2}' | curl.exe -i http://127.0.0.1:3003/api/orders -H 'Content-Type: application/json' --data-binary '@-'
'{"quantity":0}' | curl.exe -i http://127.0.0.1:3003/api/orders -H 'Content-Type: application/json' --data-binary '@-'
curl.exe -i http://127.0.0.1:3003/openapi.json
```

歷史基準可在 `stage-02` checkout 啟動 HTTP 後，把相同五個請求改打 `127.0.0.1:3000`。要重置手動測試資料，先按 `Ctrl+C` 停止 HTTP，執行以下指令。`reset` 會重建本 checkout 的 `system_design_lab` 並刪除手動練習資料。只要結束本輪實驗時，執行 `stop` 即可保留資料。

```powershell
./scripts/stage-02-db.ps1 reset
npm.cmd run db:migrate
./scripts/stage-02-db.ps1 stop
```

## 實測結果

2026-12-09，Windows x64、Node.js 26.13.0、PostgreSQL 17.12。實作前後用同一比較器、初始資料和 loopback 請求。每列是一個請求樣本。

| HTTP 請求 | 階段 2 基準 | 階段 3 |
| --- | ---: | ---: |
| `GET /api/products?limit=1` | 404 | 200 |
| `GET /api/orders/1` | 404 | 200 |
| `POST /api/orders` 有效 JSON | 404 | 201 |
| `POST /api/orders` 缺少欄位 | 404 | 400 |
| `GET /openapi.json` | 404 | 200 |

基準結束時訂單／明細各 1 筆，階段 3 各 2 筆。兩輪中 `MUG-01` 庫存都是 10。`npm test` 的 10 項、`test:stage-02` 的 3 項及 `test:stage-03` 的 7 項測試全數通過。透過正常程式入口另驗證 `3003` 的 `/health` 和 `/api/products?limit=1` 回 `200`，當時預設 schema 尚無 seed，商品清單為空。樣本用於驗證狀態碼、回應契約、寫入及回滾，未量測流量或延遲。
