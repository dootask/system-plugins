# approve 插件 — 给 AI 的项目说明

DooTask 审批中心，appid `approve`，跑在主程序 iframe 里。**当前架构（0.4.0 起）为 Go 单二进制后端 + 纯 Vite SPA 前端**：Go（`modernc.org/sqlite` WAL + `excelize` + `archive/zip` + `go-sql-driver/mysql`）+ React 19 + TanStack Router（纯客户端 SPA）+ Tailwind v4 + shadcn/ui（`radix-ui`）。

## 先读本地，别联网
查 DooTask API / 约定 / 主程序行为时**读本地源码，不要上网搜**：
- 主程序：`/home/coder/workspaces/dootask`
- `@dootask/tools`（前端库 + 各 SDK）：`/home/coder/workspaces/dootask-tools`

## 命令（都在 `approve/src/` 下跑）
- 后端运行：`APPROVE_DATA_DIR=/tmp/x APPROVE_ADMIN_USER_IDS=1 PORT=3000 STATIC_DIR=./dist go run ./cmd/server`
- 后端测试：`go test -race ./...`
- 前端开发：`pnpm dev`（端口 5173，代理 `/apps/approve/api` 到 `:3000`）
- 前端构建：`pnpm build`（纯 Vite SPA，自动预生成 `.br` / `.gz` 静态产物到 `dist/`）
- 类型检查：`npx tsc --noEmit`
- 前端测试：`pnpm test`（vitest）
- 改前端路由文件后重生成路由树：`pnpm generate-routes`（`tsr generate`，生成 `src/routeTree.gen.ts`）
- 构建镜像 / 发版：用 `release-plugin` 技能（镜像 `dootask/approve`，`.build.yml` 指 context=src）

## 目录结构（`approve/src/`）
- Go 后端：`cmd/server/main.go` + `internal/{api,auth,backup,categories,config,db,dootask,download,engine,export,form,i18n,migrate,model,notify,repo,seed,static,uploads}/`
- 前端源码：`index.html` + `src/{main.tsx,router.tsx,routes/,components/,lib/}`（导入别名 `#/` = `src/`）
- 版本目录（如 `approve/0.4.0/`）：`config.yml`（窗口入口、permissions、require_version）、`docker-compose.yml`、`nginx.conf`、`openapi.yaml`、CHANGELOG

## basePath / nginx / 静态缓存
- Vite `base: '/apps/approve/'` + TanStack Router `basepath: '/apps/approve'`。
- `nginx.conf` 将 `/apps/approve/assets/` 剥前缀转发到容器根 `/assets/`，`/apps/approve/` 原样转发；Go `internal/static` 同时兼容 `/assets/*` 与 `/apps/approve/assets/*`。
- 静态资源支持 `.br`/`.gz` 预压缩协商与 `Vary: Accept-Encoding`：`/assets/*` 设 `public, max-age=31536000, immutable`，HTML/SPA 回退设 `no-cache`，缺失静态资源返回 404 + `no-store`，路径穿越返回 400 + `no-store`。

## 审批引擎（迁移续跑硬约束）
- 发起时把流程树 `flow_nodes` **展开成线性 `NodeInfo[]`** 存 `proc_inst.node_sequence`；运行期只读这个序列，指针 `cur_node_seq_idx` = 数组索引。
- **条件分支（route）在展开时按 `formData` 求值定死**，不在运行期动态求值。
- 会签靠 `proc_task.pending_count` 递减（==0 且无拒绝即通过）；抄送/发起人自审/前序已审过节点自动跳过。
- `settype:'leader'`（部门主管）节点 `directorLevel=N` 展开成 `1..N` 共 N 个审批节点（nodeId 拼 `-1`/`-2`…）。

## 鉴权红线
- 除健康检查（`/api/ping`、`/apps/approve/api/ping`）及高熵随机 UUID 下载（`/api/downloads/:id`、`/api/uploads/:name`）外，所有 `/apps/approve/api/*` 接口均强制校验 `Authorization: Bearer <应用令牌>` 并向主程序 `/api/users/info` 反查真实身份，无凭据或无效凭据严格返回 401；管理接口严格返回 403。
- 管理员 = 配置 `APPROVE_ADMIN_USER_IDS` 时按名单判定，留空时回退 DooTask 系统管理员（`identity` 含 `admin`）。
