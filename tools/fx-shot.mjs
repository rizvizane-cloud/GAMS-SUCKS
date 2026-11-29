// Headless screenshot harness for the FX work:  node tools/fx-shot.mjs [--tag before|after] [--w 960] [name ...]
// Writes screenshots/fx-<tag>-<name>.png (screenshots/ is gitignored). Vite runs on port 5304 (--strictPort) and is killed afterwards.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('/opt/node-tools/node_modules/playwright');
const PORT = 5304;
const BASE = 'cam=-70,12,95&la=0,5,0';
export const SHOTS = {
  // shadows + AO on the airliner stand-in (low sun for long shadows)
  'shadows-low': `t=8.2&cov=0.25&cir=0.2&cam=-80,9,70&la=0,4,0&fov=55&sr=45&n=8`,
  'shadows-noon': `t=12&cov=0.3&cam=-75,16,80&la=0,4,0&fov=55&sr=45&n=8`,
  'shadows-far': `t=9.3&cov=0.3&cam=-250,60,260&la=0,4,-100&fov=60&sr=45&n=8`,
  'ao-closeup': `t=12.5&cov=0.3&cam=-14,5,-14&la=-6,3.5,-4&fov=60&sr=30&n=8`,
  'ao-buildings': `t=10&cov=0.3&cam=40,10,-120&la=150,8,-230&fov=60&sr=45&n=8&plane=0`,
  // sun, flare, god rays
  'sun-flare': `t=16.2&cov=0.35&cir=0.3&cam=0,12,60&sun=1&lift=14&fov=65&n=8`,
  'godrays-clouds': `t=17.2&cov=0.55&cir=0.4&cam=0,40,300&sun=1&lift=8&fov=75&n=8`,
  'godrays-terrain': `t=7.1&cov=0.2&cir=0.1&cam=-40,6,150&sun=1&lift=6&fov=70&n=8`,
  // atmosphere
  'sunset': `t=18.4&cov=0.45&cir=0.6&cam=0,20,200&sun=1&lift=22&fov=75&n=8`,
  'sunset-opposite': `t=18.4&cov=0.45&cir=0.6&cam=0,20,200&sun=1&yawoff=180&lift=10&fov=75&n=8`,
  'twilight': `t=19.0&cov=0.3&cir=0.4&cam=0,20,200&sun=1&yawoff=150&lift=15&fov=80&n=8`,
  'dawn': `t=5.9&cov=0.35&cir=0.5&cam=0,15,200&sun=1&lift=14&fov=75&n=8`,
  'night': `t=23&cov=0.25&cir=0.2&cam=-80,9,70&la=0,4,-100&fov=65&sr=45&n=8`,
  'night-sky': `t=23.2&cov=0.15&cir=0.1&cam=0,15,200&la=40,120,-250&fov=90&n=8&plane=0`,
  'clouds-day': `t=13&cov=0.6&cir=0.5&cam=0,30,300&la=0,420,-3000&fov=70&n=8&plane=0`,
  'clouds-low-sun': `t=17.8&cov=0.6&cir=0.6&cam=0,30,300&la=-500,300,-3000&fov=75&n=8&plane=0`,
  'cirrus-sunset': `t=18.5&cov=0.1&cir=0.8&cam=0,30,300&sun=1&lift=40&fov=80&n=8&plane=0`,
  'clouds-above': `t=12&cov=0.7&cir=0.3&cam=0,3200,0&la=0,0,-4000&fov=70&n=8&plane=0`,
  // weather
  'rain': `t=11&w=rain&cam=-60,8,60&la=0,4,0&fov=60&sr=45&n=10`,
  'storm': `t=14&w=storm&cam=-80,12,160&la=0,40,-300&fov=70&sr=45&n=10&bolt=1`,
  'fog': `t=9&w=fog&cam=-60,8,60&la=0,4,0&fov=60&sr=45&n=8`,
  'overcast': `t=12&w=overcast&cam=-80,12,140&la=0,60,-400&fov=70&sr=45&n=8`,
  'windscreen-rain': `t=11&w=rain&inside=1&cam=0,5.6,-20&la=0,5.2,-100&fov=70&sr=45&n=10&plane=0`,
  'cockpit-dof': `t=12&inside=1&cam=0,5.6,-20&la=0,5.0,-100&fov=65&focus=0.9&n=8&plane=0`,
  // whole-frame comparisons
  'overview-day': `t=10.5&cov=0.4&cir=0.4&cam=-95,22,125&la=0,6,0&fov=58&sr=45&n=8`,
  'overview-logz': `t=10.5&cov=0.4&cir=0.4&cam=-95,22,125&la=0,6,0&fov=58&sr=45&n=8&log=1`,
};
const args = process.argv.slice(2);
let tag = 'after', only = [], width = 960, q = 'high';
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--tag') tag = args[++i];
  else if (args[i] === '--w') width = parseInt(args[++i]);
  else if (args[i] === '--q') q = args[++i];
  else only.push(args[i]);
}
mkdirSync('screenshots', { recursive: true });
const vite = spawn('npx', ['vite', '--config', 'tools/fx-vite.config.mjs', '--port', String(PORT), '--strictPort'], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
let log = '';
vite.stdout.on('data', (d) => (log += d)); vite.stderr.on('data', (d) => (log += d));
const kill = () => { try { process.kill(-vite.pid, 'SIGKILL'); } catch {} };
process.on('exit', kill); process.on('SIGINT', () => { kill(); process.exit(1); });
try {
  for (let i = 0; i < 100 && !log.includes('Local'); i++) await new Promise((r) => setTimeout(r, 200));
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  for (const [name, p] of Object.entries(SHOTS)) {
    if (only.length && !only.some((o) => name === o || name.startsWith(o))) continue;
    const page = await browser.newPage({ viewport: { width, height: Math.round(width * 9 / 16) } });
    page.on('console', (m) => { const t = m.text(); if (!t.includes('GPU stall') && !t.includes('[vite]') && !t.includes('Download the React')) console.log(`[${name}]`, t); });
    let failed = null;
    page.on('pageerror', (e) => { failed = e; console.log(`[${name}] PAGEERROR`, e.stack ?? e.message); });
    const t0 = Date.now();
    await page.goto(`http://localhost:${PORT}/tools/fx-test.html?${p}${p.includes('q=') ? '' : '&q=' + q}`);
    const ready = page.waitForFunction('window.__ready === true', null, { timeout: 280000, polling: 250 });
    await Promise.race([ready, new Promise((_, rej) => { const iv = setInterval(() => { if (failed) { clearInterval(iv); rej(failed); } }, 200); })]).catch((e) => { console.log(`[${name}] FAILED`, e.message); });
    if (failed) { await page.close(); continue; }
    await page.screenshot({ path: `screenshots/fx-${tag}-${name}.png` });
    console.log(`${name}: ${Date.now() - t0} ms`);
    await page.close();
  }
  await browser.close();
} finally { kill(); process.exit(0); }
