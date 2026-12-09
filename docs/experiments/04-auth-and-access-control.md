# 階段 4 · 身分與存取控制實驗

使用 [階段 checkout](../stage-operations.md) 選擇 `stage-04`。正式 HTTP 入口隔離在 `127.0.0.1:3004`，測試與實驗建立隨機 `stage_04_*` schema 並於結束時 `ROLLBACK`，不影響手動練習資料。

## 啟動與驗證

```powershell
npm.cmd ci
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-install.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-db.ps1 start
npm.cmd run db:migrate
npm.cmd test
npm.cmd run test:stage-02
npm.cmd run test:stage-04
npm.cmd run experiment:stage-04
```

先預測：對同一份含 `ada@example.test`（訂單 1）與 `bob@example.test` 的隔離資料，匿名讀訂單 1、匿名冒充 `userId: 1` 下單、以及 `bob` 讀訂單 1，在基準版與階段 4 各會回傳什麼狀態碼？執行 `npm.cmd run experiment:stage-04` 核對前後差異。

手動操作時，啟動服務並練習註冊、登入、受保護讀寫與登出：

```powershell
npm.cmd start
```

另開終端操作 `127.0.0.1:3004`：

```powershell
'{"email":"lab1@example.test","password":"LabPassword1!"}' | curl.exe -i http://127.0.0.1:3004/api/auth/register -H 'Content-Type: application/json' --data-binary '@-'
$login = '{"email":"lab1@example.test","password":"LabPassword1!"}' | curl.exe -s http://127.0.0.1:3004/api/auth/login -H 'Content-Type: application/json' --data-binary '@-' | ConvertFrom-Json
curl.exe -i http://127.0.0.1:3004/api/auth/me -H "Authorization: Bearer $($login.token)"
curl.exe -i -X POST http://127.0.0.1:3004/api/auth/logout -H "Authorization: Bearer $($login.token)"
curl.exe -i http://127.0.0.1:3004/api/auth/me -H "Authorization: Bearer $($login.token)"
```

停止與重置方式：在 HTTP 終端按 `Ctrl+C`，必要時重設本 checkout 資料庫：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-db.ps1 reset
npm.cmd run db:migrate
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stage-02-db.ps1 stop
```

## 實測結果

2026-12-09，Windows x64、Node.js `v26.13.0`、PostgreSQL `17.12`。前後使用相同隔離資料（`ada` 擁有訂單 1、`bob` 無訂單）與相同請求樣本（每類 1 筆）。

| 情境 | 基準（無認證／無所有權檢查） | 階段 4（`scrypt` + Opaque Session + 所有權檢查） |
| --- | ---: | ---: |
| 匿名 `GET /api/orders/1` | 200（資料外洩） | 401 (`unauthorized`) |
| 匿名 `POST /api/orders` 冒充 `userId: 1` | 201（寫入偽造訂單，總訂單數變 2） | 401 (`unauthorized`) |
| `bob` 讀取 `ada` 的 `GET /api/orders/1` | 200（IDOR 越權讀取） | 403 (`forbidden`) |
| `ada` 讀取自己的 `GET /api/orders/1` | — | 200 |
| `bob` 以本人身分 `POST /api/orders` | — | 201（`userId: 2`） |
| `bob` 登出後重送同 token 呼叫 `/api/auth/me` | — | 204 → 401（立即撤銷） |

自動化測試結果：`npm test`（10/10）、`test:stage-02`（3/3）、`test:stage-04`（6/6）全數通過。限制：樣本驗證功能與邊界行為，未量測高併發登入下 `scrypt` 的 CPU 吞吐量上限；本機 HTTP 未啟用 TLS（正式環境必須以 HTTPS 傳輸 Bearer token）。
