# 階段 3 · API 與 OpenAPI

## 本階段搭配檔案

完整閱讀順序見 [學習指南](../learning-guide.md)。

**搭配文件**
- 架構：[03-api-and-openapi.md](../architecture/03-api-and-openapi.md)
- 實驗：[03-api-and-openapi.md](../experiments/03-api-and-openapi.md)
- 面試題：[03-api-and-openapi.md](../interview/03-api-and-openapi.md)
- ADR：本階段無獨立文件（取捨見本篇下方）

**對照程式碼**（建議於 `stage-03` 檢視）
- [`src/openapi.ts`](../../src/openapi.ts)：`openApi`、`DEFAULT_PRODUCT_LIMIT`、`MAX_PRODUCT_LIMIT`、`MAX_SQL_INTEGER`
- [`src/api.ts`](../../src/api.ts)：`createApiRouter`、`GET /products`、`GET /orders/:id`、`POST /orders`
- [`src/catalog.ts`](../../src/catalog.ts)：`listProducts`、`getOrder`、`createSingleItemOrder`

---

讀完 [階段 2](02-postgresql.md) 後，先確認你能用 SQL 查出商品、庫存、訂單與明細，也能說明外鍵和參數化查詢的用途。本階段把這些查詢接進 Express，並用可取得的 OpenAPI 3.1 文件描述 HTTP 契約。

| 術語 | 在此階段的用途 |
| --- | --- |
| API 契約 | 客戶端可依賴的 method、URL、欄位、狀態碼及錯誤格式。 |
| Keyset pagination | 用上一頁最後的 `id` 作 cursor，查詢 `id > afterId`。 |
| 價格快照 | 建立訂單時將商品單價複製到明細，之後商品改價仍可讀到成交時的單價。 |
| 原子性 | 訂單和明細一起寫入成功，寫入失敗時兩筆資料一起回滾。 |

[路由層](../../src/api.ts) 驗證 URL 參數和 JSON body。`limit` 預設 20、至多 100，`afterId` 預設 0。訂單建立只接受三個正整數欄位 `userId`、`productId`、`quantity`，並把數值範圍限制在 PostgreSQL `integer` 內。JSON 最大 16 KiB。Express 5 會把 async handler 的 rejected Promise 交給錯誤 middleware。 [Express 錯誤處理](https://expressjs.com/en/guide/error-handling/)

[資料查詢層](../../src/catalog.ts) 使用 `id > $1 ORDER BY id LIMIT $2`。多讀一列能辨認下一頁是否存在，回給客戶端的資料仍最多 `limit` 筆。寫入使用同一個 SQL statement，第一個 `INSERT` 透過 `RETURNING` 把訂單 ID 傳給明細的 `INSERT`。輸入值透過 `$1`、`$2`、`$3` 傳入。 [PostgreSQL WITH Queries](https://www.postgresql.org/docs/17/queries-with.html#QUERIES-WITH-MODIFYING) · [node-postgres 參數化查詢](https://node-postgres.com/features/queries#parameterized-query)

[OpenAPI 文件](../../src/openapi.ts) 透過 `GET /openapi.json` 提供。`paths` 描述操作，`components.schemas` 集中定義商品分頁、訂單、明細和建立訂單 body。新增或修改欄位時，整合測試會把實際回傳的狀態碼和 JSON 結構對照文件。 [OpenAPI 3.1.1](https://spec.openapis.org/oas/v3.1.1.html)

## 取捨

- `OFFSET` 容易實作頁碼跳轉。以 ID 為 cursor 可直接延續上一頁，但無法直接跳第 N 頁，且各頁可能看見不同時間提交的資料。
- 單一 SQL statement 將寫入原子性留給 PostgreSQL，兩筆寫入共用同一個 statement。跨多個 statement 的 transaction 能承載更複雜的業務流程，也需要管理連線、鎖與 rollback。
- 本階段用手寫驗證和 OpenAPI。共用分頁界限並用測試檢查樣本可控制契約漂移。功能擴張時可評估以 schema 產生驗證器和 OpenAPI 所增加的建置與相依成本。

## 學習檢核

- [ ] 用 `limit=1` 分別請求兩頁，解釋最後一頁為何回傳 `nextAfterId: null`。
- [ ] 從 `201` 的 `Location` 讀回訂單，指出單價和 `quantity` 分別來自哪裡。
- [ ] 在 `/openapi.json` 找到 `POST /api/orders` 的 `400` 與 `415`，各送一個請求重現。
- [ ] 解釋為何明細寫入失敗後，查不到新增的訂單表頭。

依照 [階段 3 實驗](../experiments/03-api-and-openapi.md) 驗證後，回答 [面試題](../interview/03-api-and-openapi.md)。
