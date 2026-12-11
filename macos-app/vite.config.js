import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const host = process.env.TAURI_DEV_HOST;

export default defineConfig(({ mode }) => {
  const localEnv = loadEnv(mode, __dirname, 'VITE_');
  const webAppEnv = loadEnv(mode, path.resolve(__dirname, '../web-app'), 'VITE_');
  const resolvedGoogleClientId = (
    process.env.VITE_GOOGLE_CLIENT_ID ||
    localEnv.VITE_GOOGLE_CLIENT_ID ||
    webAppEnv.VITE_GOOGLE_CLIENT_ID ||
    ''
  ).trim();

  return {
    plugins: [react(), tailwindcss()],
    clearScreen: false,
    define: {
      'import.meta.env.VITE_GOOGLE_CLIENT_ID': JSON.stringify(resolvedGoogleClientId),
    },
    server: {
      port: 1420,
      strictPort: true,
      host: host || false,
      hmr: host
        ? {
            protocol: 'ws',
            host,
            port: 1421,
          }
        : undefined,
      watch: {
        ignored: ['**/src-tauri/**'],
      },
    },
    envPrefix: ['VITE_', 'TAURI_ENV_*'],
    build: {
      target: 'safari15',
      minify: !process.env.TAURI_ENV_DEBUG ? 'esbuild' : false,
      sourcemap: Boolean(process.env.TAURI_ENV_DEBUG),
    },
  };
});
