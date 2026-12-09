# 學習進度與檢核

| 階段 | 實作狀態 | 理解確認 |
| --- | --- | --- |
| 1．HTTP、Node.js、Express | 2026-12-09 實作與測試完成，10 項整合測試通過，完成三項本機實驗。 | 待學習者操作與回答。 |
| 2–12 | 目前為路線規劃。 | 依階段順序確認。 |

## 階段 1 操作檢核

- [ ] 能啟動服務並送出 GET 與 POST，指出 request 的 method、path、headers、body，以及 response 的 status、headers、body。
- [ ] 能重現錯誤 JSON、404、連線失敗及 `EADDRINUSE`，解釋各自發生在哪一層。
- [ ] 能執行 `npm.cmd test` 並說明一個案例檢查的行為。
- [ ] 能重跑 Event Loop 實驗並記下兩組 `/health` p95，說明為何慢請求本身仍約 150 ms。

## 理解測驗

1. `curl.exe -6` 打 `localhost:3000` 連不上，`curl.exe -4` 卻得到 `200`。從名稱解析和 bind address 解釋。
2. 一個 Express middleware 執行後既沒有呼叫 `next()` 也沒有送回應，client 會觀察到什麼？把 middleware 放到 router 後面會影響哪些回應？
3. 為什麼宣告 `async` 後仍可卡住 `/health`？用自己的兩筆 p95 數字說明哪段工作佔住共同的 thread。
4. 有了 TypeScript，為什麼 `POST /echo` 仍要做 `typeof` 檢查？請舉一個 curl 可傳的反例。

建議將觀察到的輸出和自己的因果解釋一起回覆。確認本階段理解並收到你的授權後，才開始 [下一階段](roadmap.md)。
