import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: './',
  build: { cssMinify: false },
  server: {
    port: 5173,
    strictPort: true,
    proxy: { '/wanzi-api': { target: 'http://127.0.0.1:8640', rewrite: path => path.replace(/^\/wanzi-api/, '') } },
  },
  preview: { port: 4173, strictPort: true },
});
