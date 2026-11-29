// Build config for the exterior test page (no dev server: avoids Vite's per-project dev lock).
import { defineConfig } from 'vite';
import { resolve } from 'node:path';
export default defineConfig({
  root: resolve(import.meta.dirname, '..'),
  base: './',
  build: { outDir: process.env.EXT_OUT ?? '/tmp/exterior-dist', emptyOutDir: true, target: 'es2022', minify: false, sourcemap: false, rollupOptions: { input: resolve(import.meta.dirname, 'exterior-test.html') } },
  logLevel: 'warn',
});
