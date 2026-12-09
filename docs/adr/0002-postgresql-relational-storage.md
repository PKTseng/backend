# ADR 0002 · 以 PostgreSQL 約束共享資料

狀態：採用（階段 2）

多個 client 需要共享商品與訂單。將資料關聯及跨 writer 一致需要的基本約束寫進 PostgreSQL migration。使用 pg 管理連線並直接送出參數化 SQL。相對記憶體，DB 提供程序重啟後可用的資料與統一的約束，代價是管理連線、schema 版本及叢集。SQLite 可降低維運成本，PostgreSQL 更貼合本路線的多連線交易與之後的併發實驗。ORM 可待理解 SQL 後重新評估。

原生 Windows PostgreSQL 使用專用 loopback 地址、port 及資料目錄。單次驗證使用 transaction 中的獨立 schema。 [架構](../architecture/02-postgresql.md) · [實驗](../experiments/02-postgresql.md)
