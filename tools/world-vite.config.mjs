// Vite config used by tools/world-shot.mjs: no HMR / file watching, so editing sources while a screenshot run is in
// flight cannot reload the page.
export default { server: { host: true, hmr: false, watch: null }, base: './', build: { target: 'es2022' } };
