import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      // Single-user tool: refresh silently, no update-prompt UX.
      registerType: 'autoUpdate',
      // Dialocus is served by the Vite dev server (not a prod build), so the
      // SW + manifest must be emitted in dev or install is impossible.
      devOptions: { enabled: true, type: 'module' },
      manifest: {
        name: 'Dialocus',
        short_name: 'Dialocus',
        description: 'Conversational IDE for Claude Code',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        // Dark shell (matches index.html bg-gray-900) — no white flash on launch.
        theme_color: '#111827',
        background_color: '#111827',
        icons: [
          { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          {
            src: '/maskable-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        // The SW must never intercept or cache the proxied backend. Navigation
        // requests to these paths fall through to the network; combined with no
        // runtime caching for them, /api GETs and the /events SSE stay live.
        navigateFallbackDenylist: [/^\/api/, /^\/events/, /^\/ws/],
      },
    }),
  ],
  server: {
    port: 3060,
    // Vite's DNS-rebind guard 403s unknown Host headers; scripts/dev.mjs
    // proxies the tailnet's MagicDNS origin (https://<host>.<tailnet>.ts.net)
    // to this server, so allow it. HMR needs no config: the client derives
    // wss://<page-host>:443 from the https page origin (and stays ws://localhost:3060
    // on localhost), and tailscale serve proxies websockets.
    allowedHosts: ['.ts.net'],
    proxy: {
      '/api': 'http://localhost:3061',
      '/ws': {
        target: 'http://localhost:3061',
        ws: true,
      },
      '/events': {
        target: 'http://localhost:3061',
        headers: { Connection: 'keep-alive' },
      },
    },
  },
})
