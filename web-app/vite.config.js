import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const CLOUD_API_DEV_TARGET = process.env.VITE_CLOUD_API_BASE || 'http://localhost:8787';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      '/api/sync': { target: CLOUD_API_DEV_TARGET, changeOrigin: true },
      '/api/profile': { target: CLOUD_API_DEV_TARGET, changeOrigin: true },
      '/api/ai': { target: CLOUD_API_DEV_TARGET, changeOrigin: true },
      '/api/mirror': { target: CLOUD_API_DEV_TARGET, changeOrigin: true },
      '/api/tts': {
        target: 'https://translate.google.com',
        changeOrigin: true,
        rewrite: (path) => {
          const url = new URL(path, 'http://localhost');
          const tl = url.searchParams.get('tl') || 'en';
          const q = url.searchParams.get('q') || '';
          return `/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(
            tl
          )}&q=${encodeURIComponent(q)}`;
        },
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq) => {
            proxyReq.removeHeader('referer');
            proxyReq.removeHeader('origin');
          });
        },
      },
    },
  },
});
