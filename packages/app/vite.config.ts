import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 3060,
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
