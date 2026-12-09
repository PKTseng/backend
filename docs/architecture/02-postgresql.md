# 階段 2 · PostgreSQL 資料模型

| 類別 | 驗收 |
| --- | --- |
| 功能 | 原生 SQL 建立使用者、商品、庫存、訂單與訂單明細。 |
| 功能 | Database 拒絕重複 email、孤兒訂單與負庫存，仍可用 JOIN 查詢合法訂單。 |
| 非功能 | 保留既有 HTTP 契約。用 pg 連線池送出帶參數查詢。 |
| 非功能 | 實驗限制 loopback，別名 schema 在結束後 rollback，獨立本機資料庫可重置。 |
| 發布 | 既有 HTTP 測試、SQL 整合測試、migration 重跑與實驗皆須實際成功。 |

~~~mermaid
erDiagram
    USERS ||--o{ ORDERS : places
    ORDERS ||--o{ ORDER_ITEMS : contains
    PRODUCTS ||--o{ ORDER_ITEMS : snapshots
    PRODUCTS ||--o| INVENTORY : tracks
~~~

~~~mermaid
sequenceDiagram
    participant C as HTTP client
    participant E as Express
    participant D as SQL lab
    participant P as pg connection pool
    participant DB as PostgreSQL
    C->>E: GET /health
    E-->>C: 200 JSON
    D->>P: 測試取出 client，套用 schema 與 fixture
    P->>DB: 透過 TCP 連到 loopback
    D->>P: SQL 與參數分開傳入
    P->>DB: 執行 WHERE / JOIN 或寫入
    DB-->>D: rows 或 SQLSTATE
    D->>DB: ROLLBACK 並歸還 client
~~~

Stage 2 的資料路徑由 SQL 實驗與測試直接走 pg。HTTP 與資料庫之間的路由及應用邏輯留給 Stage 3。 [node-postgres Pooling](https://node-postgres.com/features/pooling)
