# ADR 0008：以 Multi-stage Docker、Docker Compose 與 Nginx 實作無狀態水平擴展

- **狀態**：已採用（階段 8）
- **決策**：使用 `node:24-alpine` multi-stage `Dockerfile` 封裝單體服務，並透過專案專屬的 `docker-compose.stage-08.yml`（project name `system-design-lab-stage-08`）編排 `postgres:17-alpine`、`redis:8-alpine`、`app-1`、`app-2` 與 `nginx:1.27-alpine`（對外僅綁定 `127.0.0.1:8088`）。
- **理由**：完整呈現無狀態應用、反向代理負載平衡、跨實例共享狀態與實例故障轉移，且以獨立網路與具名 volume 徹底隔離於本機先前階段。
- **取捨**：單機 Docker Compose 不含跨節點自動恢復與 Nginx/PostgreSQL 高可用備援（屬於階段 11 與生產級編排議題）。
