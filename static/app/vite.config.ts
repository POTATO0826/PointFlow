import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const core = fileURLToPath(new URL('../../src', import.meta.url));

export default defineConfig({
  plugins: [react()],
  base: './', // Forge serves the app from a nested path
  resolve: { alias: { '@core': core }, dedupe: ['zod'] },
  server: { port: 5178, strictPort: true, fs: { allow: ['../..'] } },
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
});
