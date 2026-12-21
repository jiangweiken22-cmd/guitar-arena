import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig(({ mode }) => ({
  publicDir: loadEnv(mode, '.', 'TINGXIAN_').TINGXIAN_BUILD_PUBLIC_DIR || 'public',
  build: { copyPublicDir: false },
  server: {
    host: '127.0.0.1',
    port: 9000,
    strictPort: true,
    proxy: {
      // 服务端 API(规格 14 章,Node+SQLite,默认 8789);生产由同一静态主机反代
      '/api': { target: 'http://127.0.0.1:8789', changeOrigin: false },
      // 用户图片、曲谱与音频由 API 鉴权；缺少代理会被 SPA 回退成 HTML。
      '/media': { target: 'http://127.0.0.1:8789', changeOrigin: false },
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 9000,
    strictPort: true,
  },
  plugins: [
    react(),
    VitePWA({
      // Updates must wait for this page's explicit action, including during practice.
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['favicon.svg', 'assets/brand-v16-favicon.png', 'assets/brand-v16-apple.png'],
      manifest: {
        name: '练吉他',
        short_name: '练吉他',
        lang: 'zh-CN',
        description: '看谱练习、计时打卡、视频点评与技能成长的吉他练习工具',
        // brand pairing: warm-paper splash (#FBF7F0) + white chrome
        theme_color: '#FFFFFF',
        background_color: '#FBF7F0',
        display: 'standalone',
        display_override: ['window-controls-overlay', 'standalone', 'minimal-ui'],
        start_url: './',
        icons: [
          { src: '/assets/brand-v16-pwa192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/assets/brand-v16-pwa512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          // dedicated maskable tile: cream full-bleed, glyph inside the 80% safe zone
          { src: '/assets/brand-v16-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
        ]
      },
      workbox: {
        skipWaiting: false,
        clientsClaim: true,
        navigateFallback: 'index.html',
        navigateFallbackDenylist: [/^\/api(?:\/|$)/, /^\/media(?:\/|$)/],
        globPatterns: ['**/*.{js,css,html,svg,woff2}'],
        // ponytail: keep optional generated/demo art out of first-install precache.
        // The files still ship and load on demand; this avoids Workbox rejecting
        // the 5–6 MB comic panels while keeping the initial cache small.
        globIgnores: ['assets/generated/**', 'assets/demo/**']
      }
    })
  ]
}))
