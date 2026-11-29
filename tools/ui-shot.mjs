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
const idArg = process.argv.find((a) => a.startsWith('--id='));
const scenArg = process.argv.find((a) => a.startsWith('--scen='));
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

if (only.includes('glass')) {
  // glass-cockpit displays: every airliner x scenario; individual PNGs + a contact sheet per case
  await page.goto(`${base}/tools/ui-glass.html`);
  await page.waitForFunction(() => window.__ready, null, { timeout: 60000 });
  const ids = idArg ? [idArg.slice(5)] : await page.evaluate(() => window.__glass.AIRCRAFT_IDS.filter((i) => window.__glass.info(i).screens.length));
  const scens = scenArg ? scenArg.slice(7).split(',') : await page.evaluate(() => window.__glass.SCENARIOS);
  for (const id of ids) {
    for (const sc of scens) {
      const names = await page.evaluate(([i, n]) => window.__glass.run(i, n, { frames: 20, std: n === 'cruise' }), [id, sc]);
      for (const nm of names) save(`glass-${id}-${sc}-${nm}.png`, await page.evaluate((x) => window.__glass.png(x), nm));
      const sheet = await page.evaluate((nms) => {
        const list = ['pfd1', 'nd1', 'eicas', 'ecam'].filter((n) => nms.includes(n));
        const cs = list.map((n) => window.__glass.current().disp.canvases[n]);
        const sc = 0.5, h = Math.max(...cs.map((c) => c.height)) * sc, w = cs.reduce((a, c) => a + c.width * sc, 0);
        const fcu = window.__glass.current().disp.canvases.fcu;
        const t = document.createElement('canvas'); t.width = w; t.height = h + (fcu ? fcu.height * sc * 0.5 : 0);
        const g = t.getContext('2d'); g.fillStyle = '#222'; g.fillRect(0, 0, t.width, t.height);
        let x = 0; for (const c of cs) { g.drawImage(c, x, 0, c.width * sc, c.height * sc); x += c.width * sc; }
        if (fcu) g.drawImage(fcu, 0, h, fcu.width * sc * 0.5, fcu.height * sc * 0.5);
        return t.toDataURL('image/png');
      }, names);
      save(`glass-${id}-${sc}-sheet.png`, sheet);
    }
  }
  // airliner HUD + hangar menu
  await page.goto(`${base}/tools/ui-glass.html`);
  await page.waitForFunction(() => window.__ready, null, { timeout: 60000 });
  for (const [id, sc] of [['corvid-n200', 'takeoff'], ['albatross-w300', 'cruise'], ['kestrel-t70', 'approach']]) {
    await page.evaluate(([i, n]) => { window.__glass.hud(i, n); }, [id, sc]);
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(out, `glass-hud-${id}-${sc}.png`), clip: { x: 0, y: 0, width: 520, height: 420 } });
  }
  await page.evaluate(() => { document.getElementById('scene').style.display = 'block'; window.__glass.menu().show('hangar'); });
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(out, 'menu-hangar.png') });
  await page.click('[data-ac="kestrel-t70"]');
  await page.click('[data-mode="approach"]');
  await page.screenshot({ path: path.join(out, 'menu-hangar-kestrel.png') });
  await page.click('[data-act="fly"]');
  console.log('onStart ->', JSON.stringify(await page.evaluate(() => window.__started)));
  await page.evaluate(() => window.__glass.menu().show('help'));
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(out, 'menu-help2.png') });
  // overlay as the player sees it
  await page.goto(`${base}/tools/ui-glass.html?overlay=1&id=corvid-n200&scenario=climb&anim=1`);
  await page.waitForFunction(() => window.__ready, null, { timeout: 60000 });
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(out, 'glass-overlay.png') });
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

if (only.includes('audio2')) {
  // airliner engine voices: offline-render and check the spectrum peaks against the analytic blade-pass / whine frequencies
  await open('?panel=0&hud=0');
  const res = await page.evaluate(async () => {
    const { createEngineAudio, fanBladePassHz, propBladePassHz, coreWhineHz } = await import('/src/ui/audio.ts');
    const { aircraftInfo } = await import('/src/aircraft/catalog.ts');
    const sr = 22050, secs = 2;
    const goertzel = (x, f) => {
      const w = (2 * Math.PI * f) / sr, c = 2 * Math.cos(w); let s0 = 0, s1 = 0, s2 = 0;
      for (let i = 0; i < x.length; i++) { s0 = x[i] + c * s1 - s2; s2 = s1; s1 = s0; }
      return Math.sqrt(s1 * s1 + s2 * s2 - c * s1 * s2) / x.length * 2;
    };
    const eng = (n1, over = {}) => ({ running: n1 > 20, n1, n2: n1 * 0.9 + 8, egtC: 500, fuelFlowKgH: 1200, thrustN: 60000, ...over });
    async function render(id, n1s, { listener = 'outside', s: sx = {}, d: dx = {} } = {}) {
      const ctx = new OfflineAudioContext(2, Math.floor(sr * secs), sr);
      const a = createEngineAudio({ context: ctx, aircraft: id, listener });
      a.start();
      const s = { onGround: false, stalled: false, crashed: false, engineRunning: true, time: 1, position: {}, velocity: {}, quaternion: {}, angularVelocity: {}, engineRPM: 0, fuelKg: 9000, flapsActual: 0, gear: 0, engines: n1s.map((v) => eng(v)), ...sx };
      const d = { ias: 30, tas: 30, groundSpeed: 30, aoa: 0.05, sideslip: 0, verticalSpeed: 0, rpm: 0, manifoldPressure: 0, altitudeAGL: 3000, radioAltitudeM: 3000, nz: 1, mach: 0.2, ...dx };
      a.update(s, d);
      const buf = await ctx.startRendering();
      const x = buf.getChannelData(0).slice(Math.floor(sr * 0.6));
      let rms = 0, bad = 0; for (const v of x) { rms += v * v; if (!Number.isFinite(v)) bad++; }
      return { x, rms: +Math.sqrt(rms / x.length).toFixed(4), bad };
    }
    // peak-to-floor ratio of the tone at f: magnitude in a +-6 Hz window vs the median magnitude 60..200 Hz away
    const tone = (x, f) => {
      let pk = 0; for (let df = -6; df <= 6; df += 1.5) pk = Math.max(pk, goertzel(x, f + df));
      const fl = []; for (let df = 60; df <= 200; df += 20) { fl.push(goertzel(x, f + df)); fl.push(goertzel(x, f - df)); }
      fl.sort((p, q) => p - q);
      return +(pk / (fl[Math.floor(fl.length / 2)] + 1e-9)).toFixed(1);
    };
    const out = {};
    for (const id of ['corvid-n200', 'albatross-w300']) {
      const info = aircraftInfo(id);
      for (const n1 of [55, 90]) {
        const r = await render(id, [n1, n1]);
        const f = fanBladePassHz(n1, info.fanDiameterM);
        const f2 = coreWhineHz(n1 * 0.9 + 8);
        out[`${id}@${n1}`] = { rms: r.rms, bad: r.bad, fanHz: Math.round(f), fanPeakRatio: tone(r.x, f), offBinRatio: tone(r.x, f * 1.37), coreHz: Math.round(f2), corePeakRatio: tone(r.x, f2) };
      }
      const idle = await render(id, [25, 25]); const full = await render(id, [100, 100]);
      out[`${id}-level`] = { idleRms: idle.rms, fullRms: full.rms, monotonic: full.rms > idle.rms * 1.5 };
      const out1 = await render(id, [80, 80], { listener: 'outside' }); const cock = await render(id, [80, 80], { listener: 'cockpit' }); const cab = await render(id, [80, 80], { listener: 'cabin' });
      const hf = (x) => { let e = 0; for (let f = 3000; f <= 5000; f += 250) e += goertzel(x, f) ** 2; return Math.sqrt(e); };
      out[`${id}-listener`] = { outsideHF: +hf(out1.x).toFixed(5), cockpitHF: +hf(cock.x).toFixed(5), cabinHF: +hf(cab.x).toFixed(5), muffled: hf(cab.x) < hf(cock.x) && hf(cock.x) < hf(out1.x) };
      const rev = await render(id, [70, 70], { s: { onGround: true, reverser: 1 }, d: { ias: 4, groundSpeed: 4, altitudeAGL: 0, radioAltitudeM: 0 } });
      const norev = await render(id, [70, 70], { s: { onGround: true, reverser: 0 }, d: { ias: 4, groundSpeed: 4, altitudeAGL: 0, radioAltitudeM: 0 } });
      out[`${id}-reverse`] = { withRev: rev.rms, without: norev.rms, louder: rev.rms > norev.rms };
      const eo = await render(id, [90, 12]);
      out[`${id}-engineOut`] = { rms: eo.rms, fan1Ratio: tone(eo.x, fanBladePassHz(90, info.fanDiameterM)), fan2Ratio: tone(eo.x, fanBladePassHz(12, info.fanDiameterM)) };
    }
    { // turboprop
      const id = 'kestrel-t70', info = aircraftInfo(id);
      for (const n1 of [70, 100]) {
        const r = await render(id, [n1, n1], { s: { engines: [eng(n1, { fuelFlowKgH: 330 }), eng(n1, { fuelFlowKgH: 330 })] } });
        const f = propBladePassHz(n1, info.propDiameterM, info.propBlades);
        let best = [0, 0]; for (let q = 20; q <= 400; q += 1) { const m = goertzel(r.x, q); if (m > best[1]) best = [q, m]; }
        out[`${id}@${n1}`] = { rms: r.rms, bad: r.bad, bladePassHz: +f.toFixed(1), peakHz: best[0], bpfRatio: tone(r.x, f), harmonic2Ratio: tone(r.x, f * 2) };
      }
    }
    { // alerts: stall cricket, overspeed clacker, gear horn, GPWS
      const base = { ias: 70, tas: 70, groundSpeed: 70, mach: 0.2, altitudeAGL: 1200, radioAltitudeM: 400 };
      const a0 = await render('corvid-n200', [60, 60], { listener: 'cockpit', d: base });
      const st = await render('corvid-n200', [60, 60], { listener: 'cockpit', d: base, s: { stalled: true } });
      const cabin = await render('corvid-n200', [60, 60], { listener: 'cabin', d: base, s: { stalled: true } });
      const outside = await render('corvid-n200', [60, 60], { listener: 'outside', d: base, s: { stalled: true } });
      const sink = await render('corvid-n200', [60, 60], { listener: 'cockpit', d: { ...base, ias: 80, verticalSpeed: -18, altitudeAGL: 300, radioAltitudeM: 100, aoaBracketMarginRad: 0.2 }, s: { gear: 1 } });
      const ov = await render('corvid-n200', [80, 80], { listener: 'cockpit', d: { ...base, ias: 190, tas: 190 } });
      out.alerts = { quietRms: a0.rms, stallRms: st.rms, stallCricket1480: tone(st.x, 1480), stallCabinRms: cabin.rms, stallOutsideRms: outside.rms, sinkRateRms: sink.rms, overspeedRms: ov.rms };
    }
    return out;
  });
  console.log('AUDIO2', JSON.stringify(res, null, 1));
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
