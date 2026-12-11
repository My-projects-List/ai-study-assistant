import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:8000',
        changeOrigin: true,
        timeout: 600000,       // 10 min — Claude generation can take 3-5 min for large PDFs
        proxyTimeout: 600000,
      },
    },
  },
})
