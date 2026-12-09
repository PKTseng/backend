# 階段 2 · 約束與關聯查詢實驗

## 先重現問題

~~~powershell
node experiments/stage-02-baseline.mjs
~~~

2026-12-09 本機基準實測接受了 1 筆重複 email、1 筆孤兒訂單及 1 筆負庫存。基準只用本程序內的測試陣列。

## 啟動、驗證與重置

在 Windows 的 PowerShell 7（`pwsh`）用 [安裝腳本](../../scripts/stage-02-install.ps1) 準備固定版本，再用 [資料庫腳本](../../scripts/stage-02-db.ps1) 管理專用叢集。服務地址為 `127.0.0.1:55432`，資料置於本 checkout 的 `.lab/stage-02`。驗證時沿用既有執行政策。

~~~powershell
npm.cmd ci
./scripts/stage-02-install.ps1
./scripts/stage-02-db.ps1 start
npm.cmd run db:migrate
npm.cmd run db:migrate
npm.cmd test
npm.cmd run test:stage-02
npm.cmd run experiment:stage-02
~~~

第二次 migration 使用 PostgreSQL 記錄辨認已套用的檔案。測試及比較在自有 schema 內執行，測完自動 rollback。下列操作重建此 checkout 的實驗 DB，會刪除該 DB 內的手動練習資料。

~~~powershell
./scripts/stage-02-db.ps1 reset
npm.cmd run db:migrate
./scripts/stage-02-db.ps1 stop
~~~

用 `./scripts/stage-02-db.ps1 psql` 進入 SQL prompt，執行 `\dt`、`SELECT version();`、`TABLE schema_migrations;`，最後用 `\q` 離開。要手動查詢 seed，可在剛重置且已完成 migration 的資料庫用 `\i sql/stage-02-seed.sql`，再執行下列查詢。

~~~sql
SELECT o.id, u.email, i.quantity, i.unit_price_cents
FROM orders o
JOIN users u ON u.id = o.user_id
JOIN order_items i ON i.order_id = o.id;
~~~

比較約束前後資料筆數，以及合法訂單是否仍可查詢。這是三類輸入的正確性實驗，效能量測安排在 Stage 6。 [PostgreSQL Error Codes](https://www.postgresql.org/docs/17/errcodes-appendix.html)

## 實測結果

2026-12-09，Windows x64、Node.js 26.13.0、PostgreSQL 17.12。每類一筆故意違規的輸入。

| 檢查項目 | 記憶體基準的錯誤資料數 | PostgreSQL 的錯誤資料數 | SQLSTATE |
| --- | ---: | ---: | --- |
| 重複 email | 1 | 0 | `23505` |
| 孤兒訂單 | 1 | 0 | `23503` |
| 負庫存 | 1 | 0 | `23514` |

10 項 HTTP 整合測試與 3 項 SQL 整合測試通過。兩次 migration 只保留 1 筆 migration 紀錄。JOIN 結果為訂單 1、`MUG-01`、數量 2、總額 700 分。此結果只證明樣本的 schema 行為，無法估計更大資料集的延遲。
