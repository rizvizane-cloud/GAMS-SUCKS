// Visual + audio verification for the UI module.
//   npx vite &            (serve the project on :5173)
//   node tools/ui-shot.mjs [baseUrl] [--only=panel,menus,audio]
// Saves PNGs under screenshots/ (gitignored) and prints audio spectrum checks.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const base = process.argv.find((a) => a.startsWith('http')) || 'http://localhost:5173';
const onlyArg = process.argv.find((a) => a.startsWith('--only='));
const only = onlyArg ? onlyArg.slice(7).split(',') : ['panel', 'menus', 'audio'];
const out = path.resolve('screenshots');
fs.mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 820 }, deviceScaleFactor: 2 });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => errors.push('[pageerror] ' + e.message));

const save = (name, b64) => fs.writeFileSync(path.join(out, name), Buffer.from(b64.split(',')[1], 'base64'));

async function open(query = '') {
  await page.goto(`${base}/tools/ui-test.html${query}`);
  await page.waitForFunction(() => window.__ui, null, { timeout: 30000 });
}

if (only.includes('panel')) {
  await open('?hud=0&panel=1');
  const names = await page.evaluate(() => window.__ui.scenarios);
  for (const n of names) {
    await page.evaluate((name) => window.__ui.scenario(name, 150), n);
    save(`panel-${n}.png`, await page.evaluate(() => window.__ui.panel.canvas.toDataURL('image/png')));
  }
  // overlay as the player sees it (with HUD) at DPR2
  await open('?hud=1&panel=1');
  await page.evaluate(() => window.__ui.scenario('climbturn', 150));
  await page.screenshot({ path: path.join(out, 'overlay-hud.png') });
  // zoomed gauge crops for close inspection (logical panel coordinates)
  const crops = {
    asi: [55, 105, 330, 330], ai: [415, 105, 330, 330], alt: [775, 105, 330, 330],
    tc: [55, 485, 330, 330], dg: [415, 485, 330, 330], vsi: [775, 485, 330, 330],
    tach: [1125, 105, 330, 330], oil: [1455, 105, 330, 330], fuel: [1125, 485, 330, 330], cluster: [1455, 485, 330, 330],
    strip: [0, 0, 1800, 82],
  };
  for (const sc of ['climbturn', 'cruise']) {
    await page.evaluate((name) => window.__ui.scenario(name, 150), sc);
    for (const [k, r] of Object.entries(crops)) {
      const d = await page.evaluate(([x, y, w, h]) => {
        const c = window.__ui.panel.canvas; const s = c.width / 1800;
        const t = document.createElement('canvas'); t.width = Math.round(w * s); t.height = Math.round(h * s);
        t.getContext('2d').drawImage(c, x * s, y * s, w * s, h * s, 0, 0, t.width, t.height);
        return t.toDataURL('image/png');
      }, r);
      save(`crop-${sc}-${k}.png`, d);
    }
  }
}

if (only.includes('menus')) {
  await open('?hud=1&panel=0&scenario=approach');
  await page.evaluate(() => window.__ui.scenario('approach', 10));
  await page.screenshot({ path: path.join(out, 'hud.png'), clip: { x: 0, y: 0, width: 700, height: 420 } });
  await page.evaluate(() => window.__ui.scenario('stall', 10));
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(out, 'hud-stall.png') });
  for (const s of ['title', 'pause', 'help', 'crash']) {
    await page.evaluate((n) => window.__ui.menu.show(n, n === 'crash' ? { detail: 'Impact at 142 ft/min... no: 612 ft/min sink rate on the nose gear.', stats: [['Impact speed', '74 kt'], ['Sink rate', '612 fpm'], ['Flight time', '12:41']] } : undefined), s);
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(out, `menu-${s}.png`) });
  }
}

if (only.includes('audio')) {
  await open('?panel=0&hud=0');
  const res = await page.evaluate(async () => {
    const { createEngineAudio, } = await import('/src/ui/audio.ts');
    const sr = 22050, secs = 1.5;
    const goertzel = (x, f) => {
      const w = (2 * Math.PI * f) / sr, c = 2 * Math.cos(w); let s0 = 0, s1 = 0, s2 = 0;
      for (let i = 0; i < x.length; i++) { s0 = x[i] + c * s1 - s2; s2 = s1; s1 = s0; }
      return Math.sqrt(s1 * s1 + s2 * s2 - c * s1 * s2) / x.length * 2;
    };
    async function render(rpm, extra = {}) {
      const ctx = new OfflineAudioContext(2, Math.floor(sr * secs), sr);
      const a = createEngineAudio({ context: ctx });
      a.start();
      const s = { onGround: false, stalled: false, crashed: false, engineRunning: true, time: 1, position: {}, velocity: {}, quaternion: {}, angularVelocity: {}, engineRPM: rpm, fuelKg: 50, flapsActual: 0, ...(extra.s || {}) };
      const d = { ias: 50, tas: 52, groundSpeed: 50, aoa: 0.05, sideslip: 0, verticalSpeed: 0, rpm, manifoldPressure: 70000, altitudeAGL: 500, nz: 1, ...(extra.d || {}) };
      a.update(s, d);
      const buf = await ctx.startRendering();
      const x = buf.getChannelData(0).slice(Math.floor(sr * 0.5));
      let rms = 0, bad = 0; for (const v of x) { rms += v * v; if (!Number.isFinite(v)) bad++; }
      rms = Math.sqrt(rms / x.length);
      // scan 20..400 Hz in 2 Hz steps
      let best = [0, 0];
      const spec = [];
      for (let f = 20; f <= 400; f += 1) { const m = goertzel(x, f); spec.push([f, m]); if (m > best[1]) best = [f, m]; }
      spec.sort((p, q) => q[1] - p[1]);
      return { rms: +rms.toFixed(4), nonFinite: bad, peak: best[0], top: spec.slice(0, 4).map((p) => p[0]), expectFire: a.firingHz(rpm) };
    }
    return {
      idle700: await render(700, { d: { ias: 0, tas: 0, groundSpeed: 0, manifoldPressure: 40000 }, s: { onGround: true } }),
      cruise2400: await render(2400),
      full2700: await render(2700, { d: { manifoldPressure: 98000 } }),
      engineOut: await render(500, { s: { engineRunning: false } }),
      stallHorn: await render(2000, { d: { aoa: 0.3 }, s: { stalled: true } }),
      rolling: await render(2000, { d: { ias: 20, groundSpeed: 25, tas: 20, rpm: 2000 }, s: { onGround: true } }),
      silentNoAudio: await render(0, { d: { ias: 0, tas: 0, groundSpeed: 0, manifoldPressure: 101000 }, s: { engineRunning: false, onGround: true } }),
    };
  });
  console.log('AUDIO', JSON.stringify(res, null, 1));
}

if (only.includes('input')) {
  await open('?panel=0&hud=0');
  const r = await page.evaluate(async () => {
    const { createInput } = await import('/src/input/index.ts');
    const inp = createInput();
    const acts = []; inp.onAction((a) => acts.push(a));
    const key = (type, code) => window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true }));
    const out = {};
    key('keydown', 'ArrowRight'); for (let i = 0; i < 15; i++) inp.poll(1 / 60); out.rollRamp = inp.poll(1 / 60).aileron;
    for (let i = 0; i < 60; i++) inp.poll(1 / 60); out.rollFull = inp.poll(1 / 60).aileron;
    key('keyup', 'ArrowRight'); for (let i = 0; i < 6; i++) inp.poll(1 / 60); out.rollCentring = inp.poll(1 / 60).aileron;
    for (let i = 0; i < 60; i++) inp.poll(1 / 60); out.rollCentred = inp.poll(1 / 60).aileron;
    key('keydown', 'ShiftLeft'); for (let i = 0; i < 120; i++) inp.poll(1 / 60); key('keyup', 'ShiftLeft'); out.throttle2s = inp.poll(1 / 60).throttle;
    key('keydown', 'KeyF'); key('keyup', 'KeyF'); key('keydown', 'KeyF'); key('keyup', 'KeyF'); out.flaps = inp.poll(0.01).flaps;
    key('keydown', 'KeyB'); for (let i = 0; i < 30; i++) inp.poll(1 / 60); out.brakes = inp.poll(1 / 60).brakes; key('keyup', 'KeyB');
    key('keydown', 'KeyP'); key('keyup', 'KeyP'); key('keydown', 'KeyN'); key('keyup', 'KeyN'); key('keydown', 'F1'); key('keyup', 'F1'); key('keydown', 'KeyC'); key('keyup', 'KeyC');
    out.actions = acts.join(',');
    inp.dispose();
    return out;
  });
  console.log('INPUT', JSON.stringify(r));
}

if (errors.length) console.log('PAGE ERRORS:\n' + errors.join('\n'));
else console.log('no console errors');
await browser.close();
