import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: '.',
  base: './',
  publicDir: 'public',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@contracts': path.resolve(__dirname, 'contracts'),
      '@pipeline': path.resolve(__dirname, 'pipeline'),
      '@src': path.resolve(__dirname, 'src'),
      '@data': path.resolve(__dirname, 'data'),
      '@story': path.resolve(__dirname, 'story'),
    },
  },
  server: {
    port: 3000,
    allowedHosts: true,
    hmr: process.env.DISABLE_HMR !== 'true',
  },
  preview: {
    port: 3000,
    allowedHosts: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    chunkSizeWarningLimit: 750,
  },
});
