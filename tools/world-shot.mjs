// Renders screenshots of the world module with headless Chromium (SwiftShader).
// usage: node tools/world-shot.mjs [name ...]   (names from the SHOTS table; default: all)
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const PORT = +(process.env.PORT || 5305);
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
  // --- airliner world tour ---
  approach: 'x=0&z=6500&agl=330&yaw=0&pitch=-3&sun=34&saz=150',
  approach_night: 'x=0&z=5200&agl=250&yaw=0&pitch=-3&sun=-12&saz=150&exp=2.0',
  rwy_threshold: 'x=-12&z=1790&agl=6&yaw=0&pitch=-1&sun=30&saz=130',
  terminal_close: 'x=640&z=130&agl=8&yaw=70&pitch=-2&sun=32&saz=210',
  terminal_night: 'x=600&z=140&agl=14&yaw=80&pitch=-3&sun=-12&saz=210&exp=2.0',
  city_day: 'x=16920&z=-2400&agl=600&yaw=0&pitch=-14&sun=40&saz=160',
  city_night: 'x=16920&z=-2400&agl=600&yaw=0&pitch=-14&sun=-12&saz=160&exp=2.0',
  city_street: 'x=16640&z=-2880&agl=6&yaw=0&pitch=2&sun=35&saz=150',
  jet_close: 'x=640&z=130&agl=5&yaw=-8&pitch=3&sun=32&saz=210',
  carpark: 'x=830&z=-60&agl=45&yaw=250&pitch=-18&sun=32&saz=210',
  pylons: 'x=1800&z=11900&agl=35&yaw=-82&pitch=-2&sun=35&saz=150',
  farmstead: 'x=2400&z=2930&agl=22&yaw=-20&pitch=-4&sun=35&saz=150',
  country_300: 'x=6000&z=8000&agl=300&yaw=25&pitch=-12&sun=35&saz=140',
  country_3000: 'x=8000&z=12000&agl=3000&yaw=20&pitch=-20&sun=40&saz=140',
  mountains_low: 'x=9000&y=3600&z=-14000&yaw=-20&pitch=-14&sun=8&saz=100&fog=0.000028',
  second_approach: 'x=26623&z=1966&agl=140&yaw=35&pitch=-3&sun=34&saz=150',
  second_apron: 'x=27566&z=795&agl=60&yaw=35&pitch=-10&sun=34&saz=150',
  second_night: 'x=26623&z=1966&agl=140&yaw=35&pitch=-3&sun=-12&saz=150&exp=2.0',
  river: 'x=17000&z=9000&agl=500&yaw=0&pitch=-15&sun=40&saz=150',
  rain: 'x=0&z=1900&agl=10&yaw=0&pitch=-2&sun=20&saz=130&wet=1',

};

const vite = spawn('npx', ['vite', '--config', 'tools/world-vite.config.mjs', '--port', String(PORT), '--strictPort', '--bypass-lock'], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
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
