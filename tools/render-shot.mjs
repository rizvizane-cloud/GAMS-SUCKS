// Headless screenshot harness: node tools/render-shot.mjs [name ...]   (see SHOTS below)
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('/opt/node-tools/node_modules/playwright');
const PORT = 5199;
const SHOTS = {
  'render-sky-noon': 't=12&cov=0.0&cir=0.3&pitch=10&ac=0&panel=0',
  'render-clouds': 't=12&cov=0.55&cir=0.5&pitch=12&y=30&ac=0&panel=0',
  'render-aircraft-34': 't=14&cov=0.3&x=-9&y=3.2&z=-9&la=0,1.2,0.5&fov=38&sr=25&n=3',
  'render-aircraft-34b': 't=15.5&cov=0.3&x=8&y=2.2&z=10&la=0,1.2,-0.5&fov=40&sr=25&n=3&rpm=2300&flaps=0.6&ail=0.6&el=0.4',
  'render-aircraft-front': 't=11&cov=0.3&x=3.5&y=1.4&z=-9&la=0,0.6,-1&fov=40&sr=25&n=3&rpm=1500&spd=20',
  'render-aircraft-rear': 't=16.5&cov=0.3&x=-6&y=2.8&z=12&la=0,1.0,2&fov=40&sr=25&n=3&rud=0.6&el=-0.5&trim=0.6',
  'render-aircraft-sunset': 't=18.3&cov=0.4&x=-9&y=2.4&z=-8&la=0,1.0,0&fov=38&sr=25&n=3&rpm=800',
  'render-aircraft-night': 't=22.5&cov=0.3&x=-9&y=2.4&z=-8&la=0,1.0,0&fov=38&sr=25&n=3&rpm=800&st=0.05',
  'render-sky-sunset': 't=18.35&cov=0.45&cir=0.6&sun=1&lift=40&y=15&ac=0&panel=0&fov=70',
  'render-sky-dusk': 't=19.1&cov=0.4&cir=0.5&yaw=250&pitch=18&y=15&ac=0&panel=0&fov=80',
  'render-sky-night': 't=23&cov=0.2&cir=0.2&yaw=160&pitch=35&y=15&ac=0&panel=0&fov=80',
  'render-chase': 't=10&cov=0.35&mode=chase&air=1&ay=900&spd=55&rpm=2400&roll_ac=25&pitch_ac=4&n=90&sr=40',
  'render-orbit': 't=9&cov=0.35&mode=orbit&air=1&ay=700&spd=50&rpm=2200&oyaw=1.3&opit=0.2&n=60&sr=40',
  'render-tower': 't=15&cov=0.35&mode=tower&tower=60,12,250&az=-60&spd=40&rpm=2300&n=40&sr=60',
  'render-incloud': 't=12&cov=0.8&incloud=0&ac=1&air=1&az2=-60&ay2=-10&pitch=0&yaw=0&n=6&panel=0&sr=60&fov=70',
  'render-abovecloud': 't=12&cov=0.7&x=0&y=3200&z=0&pitch=-22&n=6&panel=0&ac=0&fov=70',
  'render-incloud-edge': 't=12&cov=0.8&incloud=0&iz=700&iy=-120&ac=0&pitch=3&yaw=180&n=6&panel=0&fov=70',
  'render-logdepth': 't=14&cov=0.3&x=-9&y=3.2&z=-9&la=0,1.2,0.5&fov=38&sr=25&n=3&log=1',
  'render-cockpit-sun': 't=8.3&cov=0.3&mode=cockpit&rpm=900&thr=0.4&n=20&yawl=-40&hdg=-35',
  'render-cockpit-night': 't=22&cov=0.3&mode=cockpit&rpm=1000&thr=0.4&n=20',
  'render-close-nose': 'q=high&t=14&cov=0.3&x=-3.2&y=0.9&z=-5.5&la=0,0,-2.3&fov=42&sr=15&n=3&rpm=0&panel=0',
  'render-close-tail': 'q=high&t=14&cov=0.3&x=4&y=1.8&z=9&la=0,0.5,4.5&fov=42&sr=15&n=3&el=0.6&rud=0.7&trim=0.8&panel=0',
  'render-close-wing': 'q=high&t=14&cov=0.3&x=7.5&y=2.0&z=-3&la=3.5,1.0,0&fov=45&sr=15&n=3&flaps=1&ail=-0.7&panel=0',
  'render-close-gear': 'q=high&t=14&cov=0.3&x=3.5&y=0.2&z=-3.5&la=0.5,-0.6,-0.3&fov=50&sr=15&n=3&spd=10&panel=0',
  'render-sunset-agx': 't=18.35&cov=0.45&cir=0.6&sun=1&lift=40&y=15&ac=0&panel=0&fov=70&tm=agx',
  'render-cockpit': 't=13&cov=0.3&mode=cockpit&rpm=900&thr=0.4&n=20',
  'render-cockpit-left': 't=13&cov=0.3&mode=cockpit&rpm=900&thr=0.4&n=20&yawl=75&pitl=-10',
  'render-cockpit-down': 't=13&cov=0.3&mode=cockpit&rpm=2300&thr=0.9&n=20&pitl=-32&ail=0.5&el=0.5&trim=0.4&flaps=0.5',
};
const only = process.argv.slice(2);
mkdirSync('screenshots', { recursive: true });
const vite = spawn('npx', ['vite', '--port', String(PORT), '--strictPort'], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
let log = '';
vite.stdout.on('data', (d) => (log += d)); vite.stderr.on('data', (d) => (log += d));
const kill = () => { try { process.kill(-vite.pid, 'SIGKILL'); } catch {} };
process.on('exit', kill); process.on('SIGINT', () => { kill(); process.exit(1); });
try {
  for (let i = 0; i < 100 && !log.includes('Local'); i++) await new Promise((r) => setTimeout(r, 200));
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  for (const [name, q] of Object.entries(SHOTS)) {
    if (only.length && !only.includes(name)) continue;
    const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
    page.on('console', (m) => { const t = m.text(); if (!t.includes('GPU stall') && !t.includes('[vite]')) console.log(`[${name}]`, t); });
    let failed = null;
    page.on('pageerror', (e) => { failed = e; console.log(`[${name}] PAGEERROR`, e.stack ?? e.message); });
    const t0 = Date.now();
    await page.goto(`http://localhost:${PORT}/tools/render-test.html?${q}`);
    const ready = page.waitForFunction('window.__ready === true', null, { timeout: 170000, polling: 250 });
    await Promise.race([ready, new Promise((_, rej) => { const iv = setInterval(() => { if (failed) { clearInterval(iv); rej(failed); } }, 200); })]).catch((e) => { console.log(`[${name}] FAILED`, e.message); });
    if (failed) { await page.close(); continue; }
    await page.screenshot({ path: `screenshots/${name}.png` });
    console.log(`${name}: ${Date.now() - t0} ms`);
    await page.close();
  }
  await browser.close();
} finally { kill(); process.exit(0); }
