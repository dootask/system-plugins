import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import { devtools } from '@tanstack/devtools-vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { nitro } from 'nitro/vite'

// 插件挂载在主程序的 /apps/meeting-room 前缀下，资源 URL 与路由都要带这个 base。
// 与 router.tsx 的 basepath、0.1.0/nginx.conf、0.1.0/config.yml 保持四处一致。
const config = defineConfig({
  base: '/apps/meeting-room/',
  resolve: { tsconfigPaths: true },
  plugins: [
    devtools(),
    nitro({
      // 显式保持 Nitro 静态资源根路径为 '/'，对齐 0.1.0/nginx.conf 中
      // `/apps/meeting-room/assets/ -> http://meeting-room:3000/assets/` 的剥前缀转发，
      // 避免新版 Nitro 继承 Vite base 后对 `/assets/*` 返回 302 导致循环重定向。
      baseURL: '/',
      rollupConfig: { external: [/^@sentry\//] },
      // 定时扫描会前提醒与防占坑自动释放（每分钟一次）。
      // node-server 预设启动时会拉起 croner 调度器执行 scheduledTasks。
      experimental: { tasks: true },
      tasks: {
        'meeting-room:booking-scheduler': {
          handler: fileURLToPath(
            new URL('./src/tasks/booking-scheduler.ts', import.meta.url),
          ),
          description: '每分钟扫描会议室预约会前提醒与防占坑自动释放',
        },
      },
      scheduledTasks: {
        '* * * * *': ['meeting-room:booking-scheduler'],
      },
    }),
    tailwindcss(),
    tanstackStart(),
    viteReact(),
  ],
})

export default config
