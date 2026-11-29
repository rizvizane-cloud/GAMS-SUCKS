// Renders screenshots of the world module with headless Chromium (SwiftShader).
// usage: node tools/world-shot.mjs [name ...]   (names from the SHOTS table; default: all)
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const PORT = +(process.env.PORT || 5217);
const W = +(process.env.W || 1024), H = +(process.env.H || 576);

const SHOTS = {
  runway_north: 'x=0&z=800&agl=300&yaw=0&pitch=-6&sun=38&saz=140',
  runway_ground: 'x=0&z=700&agl=3&yaw=0&pitch=1&sun=30&saz=130',
  runway_low: 'x=0&z=780&agl=40&yaw=0&pitch=-3&sun=22&saz=150',
  mountains: 'x=9000&y=3600&z=-14000&yaw=-20&pitch=-14&sun=32&saz=100&fog=0.000028',
  coast: 'x=-14000&agl=700&z=2000&yaw=-90&pitch=-9&sun=50&saz=160',
  lake: 'x=6500&agl=450&z=1500&yaw=60&pitch=-10&sun=45&saz=200',
  top: 'x=0&y=9000&z=2000&yaw=0&pitch=-75&sun=60&saz=140',
  night: 'x=0&z=800&agl=60&yaw=0&pitch=-3&sun=-9&saz=140&exp=1.6',
  forest_low: 'x=3000&z=-2300&agl=40&yaw=22&pitch=-4&sun=35&saz=120',
  forest_ground: 'x=3150&z=-2650&agl=2&yaw=10&pitch=3&sun=35&saz=120',
  windsock: 'x=-18&z=-120&agl=7&yaw=-14&pitch=2&sun=35&saz=120',
  alpine: 'x=9000&z=-13000&agl=150&yaw=0&pitch=-4&sun=30&saz=110&fog=0.00003',
  shadow: 'x=0&z=700&agl=14&yaw=0&pitch=-10&sun=30&saz=100&caster=1&cx=0&cz=640',
  origin: 'x=0&z=800&agl=300&yaw=0&pitch=-6&sun=38&saz=140&org=1',
  fallback_lights: 'x=0&z=800&agl=120&yaw=10&pitch=-6&sun=38&saz=140&lights=0&exp=1',
  apron: 'x=60&z=480&agl=60&yaw=20&pitch=-14&sun=35&saz=200',
};

const vite = spawn('npx', ['vite', '--config', 'tools/world-vite.config.mjs', '--port', String(PORT), '--strictPort'], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
let ready = false;
vite.stdout.on('data', (d) => { if (String(d).includes('Local')) ready = true; });
vite.stderr.on('data', (d) => process.stderr.write(d));
for (let i = 0; i < 100 && !ready; i++) await new Promise((r) => setTimeout(r, 200));

const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(SHOTS);
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--use-gl=angle', '--enable-webgl'] });
try {
  for (const name of names) {
    const qs = SHOTS[name] ?? name;
    const page = await browser.newPage({ viewport: { width: W, height: H } });
    page.on('console', (m) => { const t = m.text(); if (!t.includes('[vite]')) console.log('  [page]', t.slice(0, 400)); });
    page.on('pageerror', (e) => console.log('  [pageerror]', e.message.slice(0, 600)));
    const t0 = Date.now();
    await page.goto(`http://localhost:${PORT}/tools/world-test.html?${qs}&w=${W}&h=${H}`);
    try {
      await page.waitForFunction('window.__ready === true', null, { timeout: 240000, polling: 500 });
    } catch (e) { console.log('  timeout waiting for ready; stats', JSON.stringify(await page.evaluate('window.__stats'))); }
    await new Promise((r) => setTimeout(r, 1500));
    const stats = await page.evaluate('JSON.stringify(window.__stats)');
    await page.screenshot({ path: `screenshots/${name}.png` });
    console.log(name, `${((Date.now() - t0) / 1000).toFixed(1)}s`, stats);
    await page.close();
  }
} finally {
  await browser.close();
  try { process.kill(-vite.pid); } catch {}
}
