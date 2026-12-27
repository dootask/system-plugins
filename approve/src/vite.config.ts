import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import {
  brotliCompressSync,
  constants as zlibConstants,
  gzipSync,
} from 'node:zlib'
import { defineConfig } from 'vite'
import type { Plugin } from 'vite'
import { tanstackRouter } from '@tanstack/router-plugin/vite'
import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const COMPRESSIBLE_EXTS = new Set([
  '.html',
  '.js',
  '.mjs',
  '.css',
  '.svg',
  '.json',
  '.txt',
])

/**
 * 构建后预生成 .br 与 .gz 文件，由 Go 静态服务按 Accept-Encoding 直接返回。
 */
function precompressPlugin(): Plugin {
  let outDir = 'dist'
  return {
    name: 'precompress-br-gz',
    apply: 'build',
    configResolved(cfg) {
      outDir = resolve(cfg.root, cfg.build.outDir)
    },
    closeBundle() {
      const walk = (dir: string) => {
        for (const entry of readdirSync(dir)) {
          const full = join(dir, entry)
          const st = statSync(full)
          if (st.isDirectory()) {
            walk(full)
            continue
          }
          if (!COMPRESSIBLE_EXTS.has(extname(entry).toLowerCase())) continue
          const raw = readFileSync(full)
          if (raw.length === 0) continue

          const br = brotliCompressSync(raw, {
            params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 },
          })
          if (br.length < raw.length) {
            writeFileSync(`${full}.br`, br)
          }

          const gz = gzipSync(raw, { level: 9 })
          if (gz.length < raw.length) {
            writeFileSync(`${full}.gz`, gz)
          }
        }
      }
      walk(outDir)
    },
  }
}

// 插件挂载在主程序的 /apps/approve 前缀下，资源 URL 与路由都要带这个 base。
// 与 nginx.conf 的 location /apps/approve/、menu_items.url 的 apps/approve/ 必须完全一致。
export default defineConfig({
  base: '/apps/approve/',
  resolve: { tsconfigPaths: true },
  server: {
    port: 5173,
    proxy: {
      '/apps/approve/api': 'http://127.0.0.1:3000',
    },
  },
  plugins: [
    tanstackRouter({
      target: 'react',
      autoCodeSplitting: true,
    }),
    tailwindcss(),
    viteReact(),
    precompressPlugin(),
  ],
})
