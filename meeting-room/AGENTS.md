# 会议室（meeting-room）— DooTask 官方插件

极简高效的会议室预订与会议纪要沉淀官方系统插件，支持桌面端横向时间轴、移动端房间卡片与迷你时间条、防并发冲突预订、周期重复预订、提前结束、可选防占坑自动释放、免登录门口平板屏，以及网页录音边录边存（含跨页常驻悬浮条）、本地音频上传回放、后台切片异步语音转写、手写会议记录、一键唤起主程序 AI 助手生成结构化纪要并闭环回写、行动项一键转任务与机器人分享纪要。appid `meeting-room`，MoonBit 1.0 Native 单二进制后端（SQLite WAL）+ React 19 + Vite SPA + Tailwind v4 + shadcn/ui（`radix-ui`）+ 精简纯音频 `ffmpeg`/`ffprobe` 单镜像全栈，遵循 DooTask 应用协议 v2（要求主程序 `>= 1.12.0`，`@dootask/tools` 3.x）。产品与技术契约见 `DESIGN_PLAN.md`。

## 本地参考：先读本地，别联网

查 DooTask API / 约定 / 主程序行为时优先读本机源码，**别上网搜 DooTask**（线上文档会过时/不准）。下表代表词（`ref:xxx`）按「**本地路径存在就读 → 否则 `git clone --depth=1 https://github.com/<在线仓库> ${DOOTASK_REFS:-/tmp/dootask-refs}/<repo>` 后读 → 私有/拿不到则就现有信息谨慎处理**」获取：

| 代表词 | 用途 | 本机本地路径 | 在线仓库（clone 源） |
| --- | --- | --- | --- |
| `ref:dootask` | 主程序源码（含 `docs/microapp-window/contract.md`、`ui-checklist.md`） | `/home/coder/workspaces/dootask` | `kuaifan/dootask`（公开） |
| `ref:tools` | `@dootask/tools` 3.x 前端库 + Go/Node/Python SDK | `/home/coder/workspaces/dootask-tools` | `dootask/tools`（公开） |
| `ref:appstore-docs` | 官方插件开发文档 `apps/_/README_CN.md` | `/home/coder/workspaces/dootask-appstore/appstore/apps/_/README_CN.md` | `dootask/appstore`（**私有**，需 gh 授权） |
| `ref:crm` | 同栈样板·TanStack Start | `/home/coder/workspaces/dootask-plugins/crm` | `dootask/crm`（公开） |
| `ref:approve` | 同仓库同栈参考（TanStack Start + SQLite + OpenAPI + ai-kb） | `/home/coder/workspaces/dootask-plugins/system-plugins/approve` | 本仓库相邻目录 |

> 上表取自技能 `dootask:create-plugin` 的 `references/samples.md`（按本插件 TanStack Start 栈已裁剪）；用到表外的样板时从该文件补对应 `ref:` 行。

## 雷区（踩了就 404 / 鉴权失败 / 并发撞单 / 装不上）

- **basePath 四处必须一致**，否则静态资源/路由 404，全是 `/apps/meeting-room`：`src/vite.config.ts`（`base: '/apps/meeting-room/'`）、`src/src/router.tsx`（`basepath: '/apps/meeting-room'`）、`<版本>/nginx.conf`（`/apps/meeting-room/assets/` 剥前缀转发 `/assets/`，`/apps/meeting-room/` 不剥）、`<版本>/config.yml` 的 `menu_items.url` 以及前端内部链接。验资源要单独 curl `/apps/meeting-room/assets/*.js`，页面 200 不代表资源能加载。
- **容器、端口、ffmpeg 与大音频上传**：容器监听 **3000**、不对外暴露端口；`nginx.conf` 上游写**显式端口** `http://meeting-room:3000`（漏端口 → 502）。`src/Dockerfile` 在 `runner` 阶段安装精简 `ffmpeg`（`--no-install-recommends`）用于合并浏览器录音分片与切割长会议音频；`0.1.0/nginx.conf` 在 `/apps/meeting-room/` 放宽大音频上传与同步等待转写限制（`client_max_body_size 256m; proxy_read_timeout 300s; proxy_send_timeout 300s;`）。
- **`appid` = 镜像名 `dootask/meeting-room` = 路径前缀**，三者同源别分叉。顶层 `config.yml` 只放元数据与共享入口声明；`fields`/`permissions`/`service_permissions`/`menu_items`/`require_version`/`openapi`/`knowledge_base` 放在 `<版本>/config.yml`，`menu_items.key` 必填（`home` / `detail`）。
- **SQLite 单例与并发冲突事务**：数据库挂载 `/app/data/meeting-room.db`（WAL 模式）。连接实例**必须挂在 `globalThis[Symbol.for('meeting-room.db.singleton')]`** 上，避免 Nitro/Rollup 将路由与定时任务打包进不同 chunk 导致双连接锁库。所有时间戳统一用 **UTC 毫秒整数（`INTEGER`）**。所有新增/修改预约必须在 `db.transaction(...).immediate()` 内校验 `room_id = ? AND status = 'confirmed' AND start_ms < ? AND end_ms > ?`（编辑排除自身），冲突返回 HTTP 409 与 `conflict` 信息。
- **定时任务（会前提醒 & 防占坑）**：走 Nitro `experimental.tasks` + `scheduledTasks` 每分钟扫描，保证幂等（依赖 `reminded_at`、`checked_in_at` 与 `status = 'confirmed'`）。防占坑默认关闭（`auto_release_enabled = 'false'`），开启后才自动将超时未签到预约置为 `auto_released`。
- **鉴权、后台服务令牌与隐私脱敏**：
  - 常规 `/api/*` **只认 `Authorization: Bearer <dta_应用令牌>`**：前端每次请求用 `@dootask/tools` 3.x `await getAppToken()` 写入请求头（绝不放 URL、绝不信任前端自报 `x-user-id`）；后端用 `DooTaskClient` 调主程序 `users/info` 反查真实 `userid`（60s TTL 缓存）。管理员由 `MEETING_ROOM_ADMIN_USER_IDS` 决定，留空时回退 DooTask 系统管理员。新增主程序接口调用时务必同步补充 `<版本>/config.yml` 的 `permissions`。
  - **后台异步语音转写服务令牌**：`0.1.0/docker-compose.yml` 注入 `APP_SECRET=${APP_SECRET}` 与 `DOOTASK_APP_ID=${DOOTASK_APP_ID:-meeting-room}`；`0.1.0/config.yml` 在 `permissions` 与 `service_permissions` 均声明 `apps/ai/capabilities`、`apps/ai/transcribe`（要求主程序 `>= 1.12.0`；老主程序 404 时自动优雅提示升级主程序）。后台异步转写 Worker 使用 `APP_SECRET` + `DOOTASK_APP_ID` 换取 `dts_` 服务令牌调用主程序语音转文字能力，无需单独配置语音 API Key。
  - **门口平板屏 `/api/display/$token/*`** 独立由 `rooms.display_token`（32 位随机 hex）鉴权，不依赖 DooTask 宿主登录；**普通用户调 `GET /api/rooms` 绝不能返回 `displayToken`**。
  - **私密会议（`is_private = 1`）**：服务端对非管理员、非发起人、非参会人自动脱敏（清空 `title`/`agenda`/`attendeeIds`/`attendeeNames`，`masked: true`），并拒绝无权限用户访问会议录音、转写文稿、手写笔记与纪要上下文（返回 403）；门口平板屏上私密预约**一律脱敏**。
- **`@dootask/tools` 分两侧别混用**：前端侧（`ready`/`getAppToken`/`getUserInfo`/`selectUsers`/`selectImage`/`openUserCard` 等，依赖 `window`，SSR 下必须动态 `import()`）、后端侧（`DooTaskClient`，调主程序 `http://nginx`）。不自建登录/员工/部门表，业务直接存 `userid`。
- **UI 与主程序对齐**：`body` 透明、`html` 的 `color-scheme` 随主题切换、主题色只用主程序主题 token（主题绿 `#84c56a` / `#5e9e48`）；`host-layout.ts` 监听 `getCapsuleRect()` / `onCapsuleChange()` / `getSafeArea()` / `onSafeAreaChange()`（**别用 CSS `env()`**）；桌面端横向时间轴（08:00–20:00）与移动端（`< 768px`）房间卡片 + 迷你时间条分治；移动端抽屉全屏、关闭按钮在左；集中返回层接 `onNativeBack()`（不借 `onBeforeClose()` 拦返回）；中/英双语 + 9 语种回退链（`zh-CHT -> zh -> en`）。
- **接入主程序 AI（OpenAPI + ai-kb）**：
  - 修改后端房间/预约/录音纪要接口时同步更新 `<版本>/openapi.yaml`：所有 `paths` 必须带完整 `/apps/meeting-room/api/...` 前缀（`doo app call` 直连容器不经 nginx），**不声明 `Authorization` 必填参数**。
  - 新增或调整面向用户的能力与规则时同步维护 `ai-kb/`（严格遵循 `ref:dootask` 的 `resources/ai-kb/_schema/{frontmatter,chunk-style}.md`，每个 chunk `id` 全局唯一且以 `meeting-room-` 开头）。
- **发版约定（mono-repo）**：本插件在 `system-plugins/meeting-room`，推送 `meeting-room/<版本>` tag 才会触发 CI 构建镜像并发布到 AppStore（纯版本号 tag 不触发，同一版本号不可重发），发版走 `release-plugin` 技能，详见上级 `system-plugins/AGENTS.md`。

## OpenAPI 指令清单（共 14 个）

| # | `operationId` | Method & Path | 说明 |
| --- | --- | --- | --- |
| 1 | `whoami` | `GET /apps/meeting-room/api/me` | 查询当前用户身份、管理员标记与全局预订规则 |
| 2 | `list-rooms` | `GET /apps/meeting-room/api/rooms` | 列出可用会议室（管理员可传 `includeDisabled=1`） |
| 3 | `find-available-rooms` | `GET /apps/meeting-room/api/bookings/available` | 按起止时间、人数、设备标签、楼层筛选空闲会议室 |
| 4 | `list-bookings` | `GET /apps/meeting-room/api/bookings` | 查询日期/区间内预约列表（支持 `mine=1`、`roomId`） |
| 5 | `create-booking` | `POST /apps/meeting-room/api/bookings` | 创建单次或周期重复会议室预约（事务防并发冲突） |
| 6 | `get-booking` | `GET /apps/meeting-room/api/bookings/{id}` | 获取单场预约详情及关联产出记录 |
| 7 | `update-booking` | `PATCH /apps/meeting-room/api/bookings/{id}` | 修改预约主题、房间、时间、参会人、议程等（发起人/管理员） |
| 8 | `cancel-booking` | `POST /apps/meeting-room/api/bookings/{id}/cancel` | 取消单场或整个重复系列未开始场次（发起人/管理员） |
| 9 | `end-booking-early` | `POST /apps/meeting-room/api/bookings/{id}/end-early` | 提前结束进行中的会议并立即释放房间（发起人/管理员） |
| 10 | `checkin-booking` | `POST /apps/meeting-room/api/bookings/{id}/checkin` | 为会议预约打卡签到（发起人/参会人/管理员） |
| 11 | `get-meeting-transcript` | `GET /apps/meeting-room/api/bookings/{id}/context` | 获取会议完整上下文（预约、房间、录音、合并转写文稿、手写笔记、已有纪要与转写状态），AI 整理纪要前必调 |
| 12 | `transcribe-recording` | `POST /apps/meeting-room/api/bookings/{id}/transcribe` | 触发未转写或失败录音进入后台切片异步转写（支持 `artifactId`、`language`、`waitSeconds` 0–25） |
| 13 | `save-meeting-summary` | `POST /apps/meeting-room/api/bookings/{id}/summary` | 回写 AI 整理的结构化会议纪要（`summaryMarkdown`、`decisions`、`openQuestions`、`actionItems`） |
| 14 | `share-meeting-summary` | `POST /apps/meeting-room/api/bookings/{id}/summary/share` | 通过「会议室」机器人向参会人（及可选 `extraUserIds`）推送纪要通知卡片 |

## 命令

```bash
# 后端单测与构建（在 src/backend 目录运行）
cd src/backend && moon test --target native
cd src/backend && moon build --target native --release cmd/server

# 前端类型检查与构建（在 src/frontend 目录运行）
cd src/frontend && pnpm install && npx tsc --noEmit && pnpm build

# 构建镜像（tag 必须与目标版本目录一致）
docker build -t dootask/meeting-room:0.2.0 -f src/Dockerfile src

# 本机联调验证（doo CLI 需预先安装 @dootask/cli 并 doo auth login）
doo app call meeting-room whoami
doo app call meeting-room list-rooms
doo app call meeting-room find-available-rooms --start "2026-12-15T14:00:00+08:00" --end "2026-12-15T15:00:00+08:00"
doo app call meeting-room get-meeting-transcript --id 42
doo app call meeting-room transcribe-recording --id 42 --data '{"language":"zh","waitSeconds":20}'
```

> `doo` 命令不确定时以 `doo --help` / `doo app --help` 为准（源码与文档见 `ref:tools` 的 `server/go/cmd/doo`）。

## 目录

- `src/`：MoonBit 1.0 Native 后端（`src/backend/`、`src/packages/`）+ 纯 Vite SPA 前端（`src/frontend/`）与多阶段 `Dockerfile`（CI 按 `.build.yml` 构建，不直接打入 AppStore 插件包）
- `0.1.0/`、`0.1.1/`、`0.2.0/`：版本目录（`config.yml`、`docker-compose.yml`、`nginx.conf`、`openapi.yaml`、`CHANGELOG*.md`）；安装字段 `fields` 与后台凭证环境变量见 `<版本>/{config.yml,docker-compose.yml}`
- `ai-kb/`：产品内 AI 助手 RAG 知识库（`zh/{concept,menu-map,howto,faq}/meeting-room/*.md`）
- `config.yml` / `logo.svg` / `README*.md`：AppStore 应用元数据与展示文案
- `DESIGN_PLAN.md`：产品与技术设计共享契约
- `AGENTS.md`（`CLAUDE.md -> AGENTS.md`）：本项目开发记忆
