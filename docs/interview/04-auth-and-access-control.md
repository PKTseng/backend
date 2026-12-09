# 階段 4 · 身分與存取控制面試題

1. 密碼使用 `scrypt` 雜湊，為何 session token 在資料庫卻只用 `SHA-256` 雜湊而不用 `scrypt`？兩者的威脅模型與熵值（entropy）差異為何？
2. `GET /api/orders/:id` 對不存在的訂單回 `404`、對他人的訂單回 `403`。這兩種回應組合在安全上是否會洩漏「某個訂單 ID 存在」？實務上何時該把他人資源也偽裝成 `404`？
3. 比較 Server-side Opaque Session（存 DB/Redis）與 Stateless JWT 在「員工離職立即強制登出」、「橫向擴展多台 API server」與「尖峰讀取延遲」三個維度的取捨。
4. 若將 session token 改放瀏覽器 Cookie（取代 `Authorization: Bearer`），你需要搭配哪些 Cookie 屬性（`HttpOnly`、`Secure`、`SameSite`）？又會引入哪一種本階段 Bearer token 較不易遇到的攻擊（提示：CSRF）？
5. 在 `POST /api/auth/login` 裡，若某個 email 不存在就直接秒回 `401`，不跑 `scrypt`，攻擊者能觀察到什麼現象？
