// Headless screenshot harness for the airliner interiors: node tools/interior-shot.mjs [name ...]
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('/opt/node-tools/node_modules/playwright');
const PORT = 5302;
const base = (id, extra) => `id=${id}&${extra}`;
const SHOTS = {};
for (const [id, tag] of [['corvid-n200', 'n200'], ['albatross-w300', 'w300'], ['kestrel-t70', 't70']]) {
  SHOTS[`int-${tag}-captain-day`] = base(id, 'view=captain&t=12&lights=0.8');
  SHOTS[`int-${tag}-captain-night`] = base(id, 'view=captain&t=23&lights=0.15&thr=0.5');
  SHOTS[`int-${tag}-fo`] = base(id, 'view=first-officer&t=14&lights=0.8');
  SHOTS[`int-${tag}-jumpseat`] = base(id, 'view=jumpseat&t=14&lights=0.8');
  SHOTS[`int-${tag}-pedestal`] = base(id, `cam=0,${{ 'corvid-n200': 0.62, 'albatross-w300': 0.9, 'kestrel-t70': 0.5 }[id]},${{ 'corvid-n200': -12.9, 'albatross-w300': -24.8, 'kestrel-t70': -10.0 }[id]}&la=0,${{ 'corvid-n200': 0.25, 'albatross-w300': 0.5, 'kestrel-t70': 0.1 }[id]},${{ 'corvid-n200': -13.6, 'albatross-w300': -25.6, 'kestrel-t70': -10.7 }[id]}&fov=55&t=14&thr=0.6&flaps=0.5&sb=0.4`);
  SHOTS[`int-${tag}-cabin-left`] = base(id, 'view=cabin-left-window&t=14');
  SHOTS[`int-${tag}-cabin-right`] = base(id, 'view=cabin-right-window&t=14');
  SHOTS[`int-${tag}-aisle`] = base(id, 'view=cabin-aisle&t=14&lights=0.9');
  SHOTS[`int-${tag}-aisle-night`] = base(id, 'view=cabin-aisle&t=23&lights=0.3');
}
// exterior proof: same outside camera with setInteriorView(false) (hull drawn, interior hidden) vs setInteriorView(true) (hull hidden: cut-away into the cabin)
SHOTS['ext-n200-hull'] = base('corvid-n200', 'cam=-17,7,-6&la=0,0.4,0&fov=48&inside=0&t=14');
SHOTS['ext-n200-cutaway'] = base('corvid-n200', 'cam=-17,7,-6&la=0,0.4,0&fov=48&inside=1&t=14');
SHOTS['ext-n200-chase'] = base('corvid-n200', 'mode=chase&t=14');
// ad-hoc: node tools/interior-shot.mjs --q "id=...&view=..." name
const adhoc = process.argv.indexOf('--q');
if (adhoc >= 0) { SHOTS[process.argv[adhoc + 2] ?? 'adhoc'] = process.argv[adhoc + 1]; process.argv.splice(adhoc, 2); }
const only = process.argv.slice(2);
mkdirSync('screenshots', { recursive: true });
const vite = spawn('npx', ['vite', '--config', 'tools/interior-vite.config.ts', '--port', String(PORT), '--strictPort', '--bypass-lock'], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
let log = '';
vite.stdout.on('data', (d) => (log += d)); vite.stderr.on('data', (d) => (log += d));
const kill = () => { try { process.kill(-vite.pid, 'SIGKILL'); } catch {} };
process.on('exit', kill); process.on('SIGINT', () => { kill(); process.exit(1); });
try {
  for (let i = 0; i < 100 && !log.includes('Local'); i++) await new Promise((r) => setTimeout(r, 200));
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  for (const [name, q] of Object.entries(SHOTS)) {
    if (only.length && !only.some((o) => name.includes(o))) continue;
    const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
    page.on('console', (m) => { const t = m.text(); if (!t.includes('GPU stall') && !t.includes('[vite]')) console.log(`[${name}]`, t); });
    let failed = null;
    page.on('pageerror', (e) => { failed = e; console.log(`[${name}] PAGEERROR`, e.stack ?? e.message); });
    const t0 = Date.now();
    await page.goto(`http://localhost:${PORT}/tools/interior-test.html?${q}`);
    const ready = page.waitForFunction('window.__ready === true', null, { timeout: 170000, polling: 250 });
    await Promise.race([ready, new Promise((_, rej) => { const iv = setInterval(() => { if (failed) { clearInterval(iv); rej(failed); } }, 200); })]).catch((e) => { console.log(`[${name}] FAILED`, e.message); });
    if (failed) { await page.close(); continue; }
    await page.screenshot({ path: `screenshots/${name}.png` });
    console.log(`${name}: ${Date.now() - t0} ms`);
    await page.close();
  }
  await browser.close();
} finally { kill(); process.exit(0); }
