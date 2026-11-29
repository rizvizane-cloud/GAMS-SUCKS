// Private Vite config for the interior harness: its own dependency-cache dir so it never fights other dev servers over node_modules/.vite.
import { defineConfig } from 'vite';
export default defineConfig({ cacheDir: 'node_modules/.vite-interior', server: { host: true, port: 5302 }, base: './', build: { target: 'es2022' } });
