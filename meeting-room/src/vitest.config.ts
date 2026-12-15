import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// 后端与数据层单测：纯 Node 环境，使用内存 SQLite（见各 *.test.ts）。
export default defineConfig({
  resolve: {
    alias: {
      '#': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}', 'tests/**/*.test.{ts,tsx}'],
  },
})
