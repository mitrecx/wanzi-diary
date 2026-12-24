import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

export default defineConfig({
  plugins: [react()],
  base: './',
  define: { __APP_VERSION__: JSON.stringify(version) },
  build: { cssMinify: false },
  server: {
    port: 5173,
    strictPort: true,
    proxy: { '/wanzi-api': { target: 'http://127.0.0.1:8640', rewrite: path => path.replace(/^\/wanzi-api/, '') } },
  },
  preview: { port: 4173, strictPort: true },
});
