# 会议室预订（meeting-room）产品与技术设计契约

> 状态：已确认开工｜应用 ID：`meeting-room`｜首版：`0.1.0`｜归属：官方系统插件（`system-plugins/meeting-room`）
>
> 本文件是前后端开发、OpenAPI 规范、AI 知识库与端到端验收的共享契约。

---

## 1. 产品定位与设计原则

1. **全新官方插件，无历史包袱**：完全对齐 DooTask 1.11+/1.12+ 协议 v2 与主程序视觉体系（[contract.md](/home/coder/workspaces/dootask/docs/microapp-window/contract.md)、[ui-checklist.md](/home/coder/workspaces/dootask/docs/microapp-window/ui-checklist.md)）。
2. **极简优先，反传统 OA 冗余**：默认界面干净克制，覆盖 85%~90% 高频场景（看空闲、3 秒订房、提前结束、我的预约）；低频能力（议程、重复预订、私密会议、自定义提醒、视频会议关联）统一折叠在「更多选项」，管理员配置仅管理员可见。
3. **双端体验分治**：
   - **桌面端**：横向房间 × 时间轴（08:00–20:00），点击空白时段直接带房间+时间打开预订抽屉。
   - **移动端（< 768px）**：房间色块卡片 + 今日迷你时间条 + 快捷预订，拒绝难操作的横向大表格；所有抽屉自动全屏、关闭按钮在左（返回箭头）。
4. **面向未来的 AI 闭环**：
   - v0.1 同步交付 `openapi.yaml` + `ai-kb/`，支持 DooTask AI 助手通过 `doo app call` 查空房、订会议室、查/取消我的预约。
   - 数据库预留 `meeting_artifacts` 表，详情抽屉预留克制的「会议录音与 AI 纪要」扩展区，供后续版本无缝演进。

---

## 2. 技术栈与目录约定

- **全栈框架**：TanStack Start（Vite + Nitro SSR）+ React 19 + Tailwind v4 + shadcn/ui（统一 `radix-ui`）+ TypeScript。
- **数据库**：SQLite（`better-sqlite3` WAL 模式），挂载 `/app/data/meeting-room.db`。
  - **关键避坑**：连接实例必须挂在 `globalThis[Symbol.for('meeting-room.db.singleton')]` 上（避免 Nitro/Rollup 将路由和定时任务打进不同 chunk 导致双连接）。
- **基础路径四处一致**：`/apps/meeting-room`（`vite.config.ts` `base: '/apps/meeting-room/'`、`router.tsx` `basepath: '/apps/meeting-room'`、`0.1.0/nginx.conf`、`0.1.0/config.yml` `menu_items.url`）。
- **定时任务**：Nitro `experimental.tasks` + `scheduledTasks`（每分钟扫描会前提醒 & 防占坑自动释放）。
- **鉴权**：只认 `Authorization: Bearer <dta_应用令牌>`，前端每次请求由 `@dootask/tools` 3.x `getAppToken()` 获取；服务端用 `DooTaskClient` 调主程序 `users/info` 反查真实 `userid`（60s TTL 缓存）。本地非托管开发模式降级为本地演示管理员，生产环境未带有效令牌返回 401。

---

## 3. 数据库 Schema（SQLite）

所有时间戳统一使用 **UTC 毫秒整数（`INTEGER`）**，避免跨时区字符串比较错误；日期筛查由接口层按 `TZ`（默认 `Asia/Shanghai` 或请求参数 `tzOffset`）换算为 `[dayStartMs, dayEndMs)` 区间。

### 3.1 `rooms`（会议室）
| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | INTEGER PK AUTOINCREMENT | 房间 ID |
| `name` | TEXT NOT NULL | 名称（如「竹林 · 301」） |
| `floor` | TEXT NOT NULL DEFAULT '' | 楼层/位置（如「3F」） |
| `capacity` | INTEGER NOT NULL DEFAULT 6 | 容纳人数 |
| `tags` | TEXT NOT NULL DEFAULT '[]' | JSON `string[]`，如 `["投屏","白板","视频会议"]` |
| `description` | TEXT NOT NULL DEFAULT '' | 简介/注意事项 |
| `image_url` | TEXT NOT NULL DEFAULT '' | 实景图（可选，通过 SDK `selectImage` 选取） |
| `open_start` | TEXT NOT NULL DEFAULT '08:00' | 每日可订开始时间 `HH:MM` |
| `open_end` | TEXT NOT NULL DEFAULT '20:00' | 每日可订结束时间 `HH:MM` |
| `enabled` | INTEGER NOT NULL DEFAULT 1 | 1 启用，0 维护停用 |
| `sort_order` | INTEGER NOT NULL DEFAULT 0 | 排序权重（升序） |
| `display_token` | TEXT NOT NULL UNIQUE | 32 位随机 hex，用于门口平板屏免登录访问 |
| `created_by` | INTEGER NOT NULL DEFAULT 0 | 创建人 userid |
| `created_at` | INTEGER NOT NULL | 创建毫秒时间戳 |
| `updated_at` | INTEGER NOT NULL | 更新毫秒时间戳 |

### 3.2 `bookings`（会议室预约）
| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | INTEGER PK AUTOINCREMENT | 预约 ID |
| `room_id` | INTEGER NOT NULL REFERENCES rooms(id) | 会议室 ID |
| `series_id` | TEXT | 周期重复预订组 UUID（单次为 NULL） |
| `title` | TEXT NOT NULL | 会议主题 |
| `start_ms` | INTEGER NOT NULL | 开始时间（UTC 毫秒） |
| `end_ms` | INTEGER NOT NULL | 结束时间（UTC 毫秒） |
| `organizer_id` | INTEGER NOT NULL | 发起人 DooTask userid |
| `organizer_name` | TEXT NOT NULL DEFAULT '' | 发起人昵称快照（便于列表展示与门口屏） |
| `attendee_ids` | TEXT NOT NULL DEFAULT '[]' | JSON `number[]` 参会人 userid 列表 |
| `attendee_names` | TEXT NOT NULL DEFAULT '{}' | JSON `Record<string, string>` 参会人姓名快照 |
| `agenda` | TEXT NOT NULL DEFAULT '' | 会议议程/备注 |
| `is_private` | INTEGER NOT NULL DEFAULT 0 | 1 私密会议（公共视图隐藏主题、议程与参会人） |
| `remind_minutes` | INTEGER NOT NULL DEFAULT 15 | 会前提醒分钟数（0 表示不提醒） |
| `reminded_at` | INTEGER | 已发会前提醒的毫秒时间戳（NULL 未发） |
| `with_video` | INTEGER NOT NULL DEFAULT 0 | 是否标记为混合视频会议 |
| `meeting_url` | TEXT NOT NULL DEFAULT '' | 关联视频会议链接（可选） |
| `status` | TEXT NOT NULL DEFAULT 'confirmed' | `confirmed` / `cancelled` / `ended_early` / `auto_released` |
| `checked_in_at` | INTEGER | 签到时间（NULL 未签到） |
| `checked_in_by` | INTEGER | 签到人 userid（门口屏签到记 0） |
| `source` | TEXT NOT NULL DEFAULT 'app' | `app` / `display` / `ai` |
| `created_at` | INTEGER NOT NULL | 创建时间戳 |
| `updated_at` | INTEGER NOT NULL | 更新时间戳 |

索引：`idx_bookings_room_time (room_id, status, start_ms, end_ms)`、`idx_bookings_organizer (organizer_id, start_ms)`、`idx_bookings_series (series_id)`。

**并发冲突保护**：所有新增/修改预约操作在 `db.transaction(...).immediate()` 内检查 `room_id = ? AND status = 'confirmed' AND start_ms < ? AND end_ms > ?`（编辑时排除自身 `id != ?`），有冲突抛出 409 并返回冲突时段信息。

### 3.3 `meeting_artifacts`（v0.3 AI 会议录音/转写/纪要预留表）
| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | INTEGER PK AUTOINCREMENT | ID |
| `booking_id` | INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE | 关联预约 |
| `kind` | TEXT NOT NULL | `note` / `recording` / `transcript` / `summary` |
| `content` | TEXT NOT NULL DEFAULT '' | 文本或 JSON 内容 |
| `audio_url` | TEXT NOT NULL DEFAULT '' | 音频存储路径/链接 |
| `action_items` | TEXT NOT NULL DEFAULT '[]' | JSON 待办行动项数组 |
| `created_by` | INTEGER NOT NULL DEFAULT 0 | 创建人 userid |
| `created_at` | INTEGER NOT NULL | 创建时间戳 |
| `updated_at` | INTEGER NOT NULL | 更新时间戳 |

### 3.4 `sys_settings`（全局规则与内部状态）
键值表（`key TEXT PRIMARY KEY, value TEXT NOT NULL`）：
- `auto_release_enabled`: `'true' | 'false'`（默认 `'false'`）
- `auto_release_minutes`: 数字字符串（默认 `'15'`）
- `max_duration_minutes`: 数字字符串（默认 `'240'`，即 4 小时）
- `max_advance_days`: 数字字符串（默认 `'30'`）
- `builtin_seeded`: `'1'`（首次幂等播种示例会议室，尊重 `MEETING_ROOM_SKIP_SEED=true`）
- `bot_token`: 自动发现/创建的「会议室」通知机器人 token

---

## 4. 后端 REST API 契约（全部在 `/apps/meeting-room/api/*`）

统一响应：成功返回 JSON（HTTP 200/201），错误返回 `{ error: string, code?: string, details?: unknown }` + 对应 HTTP 状态码（400/401/403/404/409）。

### 4.1 身份与配置
- `GET /api/me` → `{ user: { userid, nickname, email, avatar, isAdmin }, settings: PublicSettings, version }`
- `GET /api/settings`（管理员）→ `{ settings: GlobalSettings }`
- `PATCH /api/settings`（管理员）→ 更新防占坑/最大时长/提前天数规则

### 4.2 会议室管理
- `GET /api/rooms`（query: `includeDisabled=1` 仅管理员生效）→ `{ items: RoomDTO[] }`（非管理员不返回 `displayToken`）
- `POST /api/rooms`（管理员）→ 创建会议室，返回 `{ item: RoomDTO }`
- `PATCH /api/rooms/$id`（管理员）→ 更新信息/启停/`regenerateDisplayToken: true`，返回 `{ item: RoomDTO }`
- `DELETE /api/rooms/$id`（管理员）→ 若存在未来 `confirmed` 预约返回 409，否则删除并返回 `{ ok: true }`

### 4.3 预约查询与操作
- `GET /api/bookings`（query: `date=YYYY-MM-DD` 或 `fromMs`&`toMs`, `roomId`, `mine=1`, `includeCancelled=1`）→ `{ items: BookingDTO[] }`
  - 私密脱敏：若 `isPrivate === true` 且当前用户既非管理员、非发起人、也不在 `attendeeIds` 中，则 `title` 返回空（前端按当前语言显示「私密会议」），`agenda` 清空，`attendeeIds`/`attendeeNames` 清空，`masked: true`。
- `GET /api/bookings/available`（query: `startMs` 或 `start` ISO、`endMs` 或 `end` ISO、`minCapacity`、`tag`、`floor`）→ `{ startMs, endMs, items: RoomDTO[] }`（同时供前端智能筛选与 AI 助手 `doo app call` 使用）
- `POST /api/bookings` → body:
  ```json
  {
    "roomId": 1,
    "title": "产品评审",
    "startMs": 1765778400000,
    "endMs": 1765782000000,
    "attendeeIds": [1, 2],
    "agenda": "",
    "isPrivate": false,
    "remindMinutes": 15,
    "withVideo": false,
    "meetingUrl": "",
    "repeat": "none",        // "none" | "workdays" | "weekly"
    "repeatCount": 1,        // 1..12
    "source": "app"          // "app" | "ai"
  }
  ```
  - 单次遇冲突直接返回 409（带 `conflict` 字段）；周期预订默认原子校验（若指定 `skipConflicts: true` 可跳过冲突场次并返回 `skippedDates`）。
  - 返回 `{ item: BookingDTO, items: BookingDTO[], skippedDates: string[] }`。
- `GET /api/bookings/$id` → `{ item: BookingDTO, artifacts: ArtifactDTO[] }`（带私密脱敏）
- `PATCH /api/bookings/$id`（发起人或管理员）→ 修改主题、房间、时间、参会人、议程、私密、提醒、视频会议；事务防冲突；发变更通知
- `POST /api/bookings/$id/cancel`（发起人或管理员）→ body `{ scope?: 'single' | 'series' }`；取消单场或该系列中未开始的场次；发取消通知
- `POST /api/bookings/$id/end-early`（发起人或管理员）→ 将进行中预约的 `end_ms` 收缩为当前时间（且不早于 `start_ms + 60000`），`status = 'ended_early'`，立刻释放房间
- `POST /api/bookings/$id/checkin`（发起人、参会人或管理员）→ 写入 `checked_in_at` 与 `checked_in_by`

### 4.4 门口平板屏免登录 API（由 `room.display_token` 鉴权）
- `GET /api/display/$token` → `{ room: PublicRoomDTO, nowMs, currentBooking: DisplayBookingDTO | null, nextBooking: DisplayBookingDTO | null, todayBookings: DisplayBookingDTO[], settings: { autoReleaseEnabled, autoReleaseMinutes } }`（私密预约一律脱敏）
- `POST /api/display/$token/quick-book` → body `{ durationMinutes: 15 | 30 | 45 | 60, title?: string }`，校验不与下一场冲突后立刻创建临时使用预约（`source = 'display'`）
- `POST /api/display/$token/checkin` → 为当前进行中的预约打卡签到
- `POST /api/display/$token/end-early` → 提前结束当前进行中的预约并释放房间

---

## 5. 前端路由与交互对齐

1. `/`：主页面（桌面横向时间轴 / 手机房间卡片 + 迷你时间条 + 「全部房间 / 我的预约」切换 + 新建/编辑抽屉 + 详情抽屉 + 管理员房间管理抽屉）。
2. `/bookings`（query `?id=123`）：独立预约详情承接页（给机器人 `open-micro-app` 卡片用，对应 `menu_items` 的 `key: detail`）。
3. `/display/$token`：门口平板屏极简全屏模式（不依赖 DooTask 宿主，直接浏览器打开即可全屏挂墙使用，每 30 秒静默轮询刷新，支持一键「立即使用 15/30/45 分钟」「签到」「提前结束」）。

UI 规范严格执行 [ui-checklist.md](/home/coder/workspaces/dootask/docs/microapp-window/ui-checklist.md) 与 `dootask-skills/skills/create-plugin/references/ui-alignment.md`：
- `host-layout.ts` 监听 `getCapsuleRect()` / `onCapsuleChange()` / `getSafeArea()` / `onSafeAreaChange()` 写入 CSS 变量。
- `body` 透明、`html` 的 `color-scheme` 随主题切换；颜色只用 DooTask 主题 token（浅/深双套，主色主题绿 `#84c56a` / `#5e9e48`）。
- 集中返回层管理 `onNativeBack()`（返回键优先关最顶层抽屉/筛选）。
- 中/英双语完整覆盖，支持 9 语种回退链（`zh-CHT -> zh -> en`）。
