import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import type { UserConfig } from 'vite';

const server = 'http://127.0.0.1:8787';

export const base = (name: string, port: number): UserConfig => ({
  base: `/${name}/`,
  publicDir: '../public',
  plugins: [react(), tailwindcss()],
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
  build: { outDir: `../dist/${name}`, emptyOutDir: true, target: 'es2022', chunkSizeWarningLimit: 2000 },
  server: { port, strictPort: true, proxy: { '/api': server, '/map': server } },
});
