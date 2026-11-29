// Headless screenshot harness: node tools/render-shot.mjs [name ...]   (see SHOTS below)
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('/opt/node-tools/node_modules/playwright');
const PORT = 5199;
const SHOTS = {
  'sky-noon': 't=12&cov=0.0&cir=0.2&pitch=10',
  'sky-noon-clouds': 't=12&cov=0.5&cir=0.5&pitch=12&y=30',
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
    page.on('console', (m) => { const t = m.text(); if (!t.includes('GPU stall')) console.log(`[${name}]`, t); });
    page.on('pageerror', (e) => console.log(`[${name}] PAGEERROR`, e.message));
    const t0 = Date.now();
    await page.goto(`http://localhost:${PORT}/tools/render-test.html?${q}`);
    await page.waitForFunction('window.__ready === true', null, { timeout: 180000 });
    await page.screenshot({ path: `screenshots/${name}.png` });
    console.log(`${name}: ${Date.now() - t0} ms`);
    await page.close();
  }
  await browser.close();
} finally { kill(); process.exit(0); }
