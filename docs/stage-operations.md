# 階段環境操作

從 [進度](progress.md) 選已驗收的階段並開獨立 checkout。各階段的文件會列出工具版本、啟動依賴、範例資料、驗證、停止及重置命令。原始階段的程式碼與環境設定可在對應的 Git commit 取得。

## 選擇版本與開啟 checkout

在主要專案的 Git repository 內執行以下 PowerShell 命令。修改 `$labStage` 選擇階段。範例會在專案旁建立新資料夾。若資料夾已存在，請選不同目錄，或用 `git -C <資料夾> rev-parse HEAD` 核對後重用。

```powershell
$labStage = '01'
$labSource = git rev-parse --show-toplevel
if ($LASTEXITCODE -ne 0) { throw '在 System Design Lab repository 內執行。' }
$labRef = "refs/tags/stage-$labStage"
git -C $labSource tag --list 'stage-*'
$labCommit = git -C $labSource rev-parse --verify --quiet "$labRef^{commit}"
if ($LASTEXITCODE -ne 0) {
    if ($labStage -ne '01') { throw "找不到驗收 tag stage-$labStage，請查看進度。" }
    $labCommit = git -C $labSource rev-parse --verify '4e64b18^{commit}'
    if ($LASTEXITCODE -ne 0) { throw '找不到第一階段歷史 commit。' }
    $labRef = 'HEAD'
}

$labCheckout = Join-Path (Split-Path -Parent $labSource) "system-design-lab-stage-$labStage"
if (Test-Path -LiteralPath $labCheckout) { throw "資料夾已存在：$labCheckout" }
$labBundle = Join-Path ([System.IO.Path]::GetTempPath()) "system-design-lab-$([guid]::NewGuid()).bundle"
try {
    git -C $labSource bundle create "$labBundle" "$labRef"
    if ($LASTEXITCODE -ne 0) { throw '無法封裝階段版本。' }
    git init --quiet "$labCheckout"
    if ($LASTEXITCODE -ne 0) { throw '無法建立階段 repository。' }
    git -C $labCheckout fetch --quiet "$labBundle" "$labRef"
    if ($LASTEXITCODE -ne 0) { throw '無法讀取階段版本。' }
    git -C $labCheckout switch --detach "$labCommit"
    if ($LASTEXITCODE -ne 0) { throw '階段 checkout 失敗。' }
} finally {
    if (Test-Path -LiteralPath $labBundle) { Remove-Item -LiteralPath $labBundle }
}
Set-Location -LiteralPath $labCheckout
git log -1 --oneline
```

此操作用 Git bundle 離線複製階段版本，並固定在該 commit。第 1 階段可從原始 commit `4e64b18` 取得。主要 repository 的 [進度](progress.md) 記錄目前實作及學習檢核，歷史 checkout 內的文件反映當時內容。 [Git Bundle](https://git-scm.com/docs/git-bundle)

## 啟動、停止、重置與切換

1. **啟動**：在階段 checkout 的終端確認 `git log -1 --oneline`。依該階段文件啟動本機依賴、套用 migration、載入範例資料，再啟動應用。記下 loopback port、資料路徑及程序或 Compose project 名稱。
2. **驗證**：先跑該階段的 smoke check，再執行自動化測試與實驗。比對預期輸出及實測條件。實驗 harness 啟動的服務使用自己的暫時資源。
3. **停止**：完成實驗後，停止 workload 和該階段的 worker、應用、代理及依賴服務。前景程序用 `Ctrl+C`，Compose 環境依階段文件指定的 project 停止。檢查該階段的 listener 或容器已停止。
4. **重置**：先保留想重看的輸出和實驗筆記。確認目標為該階段的本機實驗資料，依階段文件重建專用資料庫、快取 key、佇列或具名 volume，再載入相同 seed。用不同的實驗資料目錄可保留上一輪結果。
5. **切換**：停止目前環境並驗證資源釋放，進到下一階段的 checkout，依新階段文件啟動。每份 checkout 使用自己的 `node_modules`、build 輸出、環境設定和實驗資料。若要同時啟動兩個環境，所有對外 port、資料庫、快取、佇列及 volume 都需要分開。

Compose 階段啟停應使用同一個明確的 project name，範例為 `system-design-lab-stage-08`。重置前應依階段文件核對具名 volume，Compose 的 `down --volumes` 會刪除該 project 的具名及匿名 volume。 [Docker Compose Project Name](https://docs.docker.com/compose/how-tos/project-name/) · [Compose Down](https://docs.docker.com/reference/cli/docker/compose/down/)

## 第 1 階段可執行範例

在第 1 階段 checkout 執行。需要 Node.js 24 以上與 npm。

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd start
```

在另一個終端執行 HTTP 驗證。

```powershell
curl.exe --max-time 2 -i http://127.0.0.1:3000/health
```

預期 `200` 和 `{"status":"ok"}`。測試和 Event Loop 實驗各自使用臨時 port，可在階段 checkout 執行 `npm.cmd test` 與 `npm.cmd run experiment:event-loop`。完整過程見 [階段 1 實驗](lessons/01-http-node-express.md#動手做實驗)。

停止時在 server 終端按 `Ctrl+C`，再跑一次相同的 curl，預期 exit code `7`。這個階段的 HTTP 服務使用程序內狀態，重新啟動即可重置。若需重裝相依套件或重建產物，在這份 checkout 跑 `npm.cmd ci` 和 `npm.cmd run build`。

## 各階段的隔離範圍

後續各階段的環境與命令以驗收版本的操作文件為準。下表是啟停、重置及切換時需辨識的資源。

| 階段 | 資源與重置範圍 |
| --- | --- |
| 01 | 主 HTTP 程序 `127.0.0.1:3000`，測試與實驗使用各自的臨時 listener。 |
| 02 | PostgreSQL 實驗資料庫、migration、seed 及暫時的 SQL session。 |
| 03 | HTTP listener、API 測試資料與專用資料庫。 |
| 04 | 測試帳號、會話或 token 及專用訂單資料。 |
| 05 | 併發用 SQL session、庫存起始資料和交易狀態。 |
| 06 | 查詢資料集、索引版本、暖身狀態及負載程序。 |
| 07 | Redis 專用實例或命名空間、商品資料及 cold/warm cache。 |
| 08 | Compose project、proxy 與應用實例、對外 port、網路及具名 volume。 |
| 09 | 上述拓撲的階段專屬副本、RabbitMQ 測試環境、佇列及 worker。 |
| 10 | 模擬付款、outbox 表、事件佇列及 consumer 去重資料。 |
| 11 | 本機拓撲、故障注入程序、負載程序、依賴復原與 SLO 實驗資料。 |
| 12 | 本機部署、映像版本、Prometheus、Grafana、OpenTelemetry 及演練資料。 |
