import { createRequire } from 'module';
import { spawn } from 'child_process';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const PORT = 5232;
const vite = spawn('npx', ['vite', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const shots = JSON.parse(process.argv[2]);
try {
  for (let i = 0; i < 60; i++) { try { const r = await fetch(`http://localhost:${PORT}/`); if (r.ok) break; } catch {} await wait(500); }
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  for (const s of shots) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE ERROR:', m.text().slice(0, 300)); });
    page.on('pageerror', (e) => console.log('pageerror', String(e).slice(0, 300)));
    await page.goto(`http://localhost:${PORT}/?${s.q}`);
    await wait(s.wait ?? 40000);
    const info = await page.evaluate(() => {
      const g = window.__openSkies; const c = g.rig.camera;
      return { mode: g.rig.mode, cam: c.position.toArray().map((v) => +v.toFixed(1)), plane: g.model.state.position, ap: g.ap.state, ias: +(g.data.ias*1.944).toFixed(0), altFt: Math.round(g.data.altitudeMSL/0.3048), vs: Math.round(g.data.verticalSpeed*196.85), phase: g.phase, id: g.aircraftId, worldStats: g.world.stats?.() };
    });
    console.log(s.name, JSON.stringify(info));
    await page.screenshot({ path: `screenshots/${s.name}.png` });
    await page.close();
  }
  await browser.close();
} finally { vite.kill('SIGTERM'); }
