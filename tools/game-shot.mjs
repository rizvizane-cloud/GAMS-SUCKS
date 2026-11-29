// Headless end-to-end check: boots the integrated game, logs console errors, takes screenshots.
import { createRequire } from 'module';
import { spawn } from 'child_process';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const PORT = 5231;
const vite = spawn('npx', ['vite', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const shots = [
  { name: 'game-title', q: 'auto=0&q=low&cam=chase' },
  { name: 'game-cockpit-ground', q: 'auto=1&q=low&cam=cockpit&t=10' },
  { name: 'game-chase-air', q: 'auto=1&q=low&cam=chase&alt=400&spd=45&t=17.5' },
];
let failed = false;
try {
  await wait(4000);
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'] });
  for (const s of shots) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const errs = [];
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errs.push(m.type() + ': ' + m.text().slice(0, 300)); });
    page.on('pageerror', (e) => errs.push('pageerror: ' + String(e).slice(0, 400)));
    await page.goto(`http://localhost:${PORT}/?${s.q}`);
    await wait(25000);
    const info = await page.evaluate(() => {
      const g = window.__openSkies; if (!g) return null;
      const d = g.data, st = g.model.state;
      return { phase: g.phase, ias_kt: +(d.ias * 1.944).toFixed(1), altMSL: +d.altitudeMSL.toFixed(1), agl: +d.altitudeAGL.toFixed(1), onGround: st.onGround, crashed: st.crashed, rpm: Math.round(d.rpm) };
    });
    console.log(s.name, JSON.stringify(info));
    if (errs.length) { console.log('  console issues:', [...new Set(errs)].slice(0, 6)); }
    await page.screenshot({ path: `screenshots/${s.name}.png` });
    await page.close();
  }
  await browser.close();
} catch (e) { console.error('FAILED', e); failed = true; } finally { vite.kill('SIGTERM'); }
process.exit(failed ? 1 : 0);
