# ADR 0004：使用 Node.js `scrypt` 與 PostgreSQL Opaque Session

- **狀態**：已採用（階段 4）
- **決策**：使用 Node.js 內建 `crypto.scrypt` + `timingSafeEqual` 儲存與驗證密碼；使用 256-bit 隨機 opaque bearer token 並在 PostgreSQL `sessions` 表儲存其 `SHA-256` 雜湊。
- **理由**：不增加第三方依賴與原生編譯風險；支援登出立即撤銷；資料庫外洩時無法直接還原有效 session token；多實例水平擴展（階段 8）無需改變 session 模型。
- **取捨**：每次受保護請求增加一次主鍵索引查詢；後續可在階段 7 以 Redis 快取 session 或於高讀取場景切換短效 JWT + Refresh Token。
