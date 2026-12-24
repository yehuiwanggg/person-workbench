import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import type { Plugin } from 'vite'

/**
 * 开发态由 Vite/React refresh 注入内联脚本，HMR 还要连 ws；生产构建不包含这些。
 * 因此按模式生成两套 CSP，生产环境尽量收紧，开发环境只放宽必要的脚本和连接。
 */
function cspPlugin(): Plugin {
  return {
    name: 'person-workbench-csp',
    transformIndexHtml(html, ctx) {
      const dev = Boolean(ctx.server)
      const policy = [
        "default-src 'self'",
        dev ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'" : "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob: http://127.0.0.1:* http://localhost:*",
        "font-src 'self' data:",
        // PDF 通过本机媒体端口按 Range 拉取，pdf.js 用 worker 解析；都只放行 loopback。
        dev
          ? "connect-src 'self' ws://localhost:* ws://127.0.0.1:* http://localhost:* http://127.0.0.1:*"
          : "connect-src 'self' http://localhost:* http://127.0.0.1:*",
        "frame-src http://localhost:* http://127.0.0.1:*",
        "media-src 'self' blob: http://127.0.0.1:* http://localhost:*",
        "worker-src 'self' blob:",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
      ].join('; ')
      return html.replace('__CSP__', policy)
    },
  }
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    // 三个进程都从项目根读 .env.*：发行包的控制面/公网网关地址写在 .env.production，
    // 默认 envDir 是各自 root（renderer 是 src/renderer），不统一会漏读。
    envDir: resolve(__dirname),
    build: {
      rollupOptions: {
        input: resolve(__dirname, 'src/main/index.ts')
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    envDir: resolve(__dirname),
    build: {
      rollupOptions: {
        input: resolve(__dirname, 'src/preload/index.ts')
      }
    }
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    envDir: resolve(__dirname),
    // 显式绑定 IPv4：Windows 上 localhost 可能先解析到 ::1，而主窗口加载的是
    // http://127.0.0.1:5173，Vite 只监听 ::1 时会 ERR_CONNECTION_REFUSED。
    // 固定端口也避免端口漂移后主窗口仍指向旧地址。
    server: { host: '127.0.0.1', port: 5173, strictPort: true },
    plugins: [react(), cspPlugin()],
    build: {
      rollupOptions: {
        input: resolve(__dirname, 'src/renderer/index.html')
      }
    }
  }
})
