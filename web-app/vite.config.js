import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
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
