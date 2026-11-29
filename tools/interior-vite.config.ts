// Private Vite config for the interior harness: its own dependency-cache dir so it never fights other dev servers over node_modules/.vite.
import { defineConfig } from 'vite';
import { resolve } from 'node:path';
export default defineConfig({
  cacheDir: 'node_modules/.vite-interior',
  server: { host: true, port: 5302 },
  base: './',
  build: { target: 'es2022' },
  resolve: {
    alias: [
      { find: /^three$/, replacement: resolve(__dirname, 'interior-three-shim.js') },
      { find: 'three-real', replacement: resolve(__dirname, '../node_modules/three/build/three.module.js') },
    ],
  },
  optimizeDeps: { exclude: ['three'] },
});
