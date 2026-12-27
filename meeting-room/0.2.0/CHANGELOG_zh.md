## 优化
- 将后端由 Node.js / TanStack Start / Nitro 迁移为 MoonBit 1.0 Native 单二进制服务（SQLite WAL），100% 兼容存量数据库、全部 27 个接口、会议室并发防冲突、录音分片合并与切片转写、AI 纪要行动项及定时提醒/防占坑任务。
- 前端切换为纯 Vite SPA（预压缩 `.br`/`.gz`），由 MoonBit 后端直接静态托管并规范缓存头（HTML `no-cache`、`/assets/*` `immutable`、缺失资源 `404` + `no-store`）。
- 运行时采用 distroless + 精简纯音频 ffmpeg/ffprobe，大幅降低镜像体积与常驻内存占用。
