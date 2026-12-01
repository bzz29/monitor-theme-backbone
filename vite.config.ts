import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react-swc'

// A monitor theme only reads the hub's public API, so any hub with its status
// page open can be the data source while developing:
//   MONITOR_HUB=https://hub.example.com npm run dev
// Without MONITOR_HUB the dev server proxies to a local hub on 127.0.0.1:9911.
export default defineConfig({
  // Relative asset URLs: the hub serves dist/ at the site root, but relative
  // paths keep the bundle working behind a sub-path reverse proxy too.
  base: './',
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 1600,
  },
  server: {
    proxy: {
      '/api': { target: process.env.MONITOR_HUB || 'http://127.0.0.1:9911', changeOrigin: true, ws: true },
      '/cdn-cgi': { target: process.env.MONITOR_HUB || 'http://127.0.0.1:9911', changeOrigin: true },
    },
  },
})
