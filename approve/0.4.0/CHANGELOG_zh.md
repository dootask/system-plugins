## 变更
- 后端重构为轻量 Go 单二进制服务（纯 Go SQLite + WAL、Excelize 导出、流式 ZIP 备份还原与旧 MySQL 数据迁移），100% 兼容存量数据库、API 契约与审批流状态机
- 前端由 TanStack Start / Nitro SSR 切换为纯 Vite SPA，支持预压缩 `.br` / `.gz` 静态资源协商与不可变缓存
- 大幅降低 Docker 镜像体积与常驻内存占用

## 安全
- 全局收紧所有受保护 `/api/*` 接口严格 401 鉴权，管理接口严格返回 403
- 静态托管拦截路径穿越并对缺失静态资源返回 404/400 及 `Cache-Control: no-store`
