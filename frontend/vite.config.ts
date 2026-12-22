/// <reference types="vitest/config" />
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

// Backend: Vite chuyển /api/* sang (PORT=5001 trong backend/.env), giữ nguyên đường dẫn
// Realtime (Socket.IO) cũng đi qua proxy ở dev (ws: true để chuyển tiếp WebSocket)
const apiProxy = {
  '/api': { target: 'http://localhost:5001', changeOrigin: true },
  '/socket.io': { target: 'http://localhost:5001', changeOrigin: true, ws: true },
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    // PWA: cài lên màn hình chính + lưu sẵn giao diện. Service worker chỉ có ở bản build (npm run dev không bị cache).
    VitePWA({
      registerType: 'prompt', // có bản mới → hiện "Tải lại" (UpdatePrompt), không tự tải lại khi đang thao tác dở
      injectRegister: false, // tự đăng ký trong UpdatePrompt (virtual:pwa-register/react)
      includeAssets: ['favicon.svg', 'pwa/apple-touch-icon.png'],
      manifest: {
        id: '/',
        name: 'Điểm Hẹn CRM',
        short_name: 'Điểm Hẹn',
        description: 'Tích điểm, đổi quà và ưu đãi hội viên Điểm Hẹn Billiards Center',
        lang: 'vi',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'any',
        theme_color: '#0b0b0f',
        background_color: '#0b0b0f',
        icons: [
          { src: '/pwa/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/pwa/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/pwa/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // Lưu sẵn khung app (JS/CSS/HTML/ảnh tĩnh); ảnh nền đăng nhập lớn nên lưu khi dùng tới
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        navigateFallback: '/index.html',
        // KHÔNG trả index.html cho /api: dữ liệu điểm / tiền / voucher luôn lấy mới từ server
        navigateFallbackDenylist: [/^\/api\//],
        cleanupOutdatedCaches: true,
        runtimeCaching: [
          { urlPattern: ({ url }) => url.pathname.startsWith('/api/'), handler: 'NetworkOnly' },
          {
            urlPattern: ({ url }) => url.origin === 'https://fonts.googleapis.com',
            handler: 'StaleWhileRevalidate',
            options: { cacheName: 'google-fonts-css' },
          },
          {
            urlPattern: ({ url }) => url.origin === 'https://fonts.gstatic.com',
            handler: 'CacheFirst',
            options: { cacheName: 'google-fonts-files', expiration: { maxEntries: 30, maxAgeSeconds: 365 * 24 * 3600 }, cacheableResponse: { statuses: [0, 200] } },
          },
          {
            urlPattern: ({ request, sameOrigin }) => request.destination === 'image' && sameOrigin,
            handler: 'CacheFirst',
            options: { cacheName: 'images', expiration: { maxEntries: 60, maxAgeSeconds: 30 * 24 * 3600 } },
          },
        ],
      },
    }),
  ],
  server: {
    port: 5173,
    // Báo lỗi nếu cổng 5173 bị chiếm, vì backend chỉ cho phép CORS từ CLIENT_URL=http://localhost:5173
    strictPort: true,
    proxy: apiProxy,
  },
  // npm run preview (bản build, có service worker) cũng gọi được backend
  preview: { port: 4173, proxy: apiProxy },
  test: {
    // Giả lập trình duyệt để render React trong test
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
  },
})
