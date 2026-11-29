import { describe, expect, it } from 'vitest';
import type { AircraftState, AutopilotState, FlightData, TerrainProvider } from '../src/contract';
import { AIRCRAFT_CATALOG, AIRCRAFT_IDS, SCREEN_PIXELS, aircraftInfo } from '../src/aircraft/catalog';
import {
  DEFAULT_AP, buildMessages, computeAlerts, engineViews, fdBarOffsets, flapDetentIndex, fmaCells, fmtHdg, gpwsColor, masterLevel,
  pullUpLimitFpm, sinkRateLimitFpm, speedLimits, tapeY, targetSpeedKt, terrainClass, terrainInhibitFt, toHeadingUp, turbopropTorquePct,
  vSpeedHint, vsScalePx,
} from '../src/ui/glass/logic';
import { aircraftStats, categoryLabel, cruiseSpeedKt, estimateRangeNm, profileGeometry } from '../src/ui/hangar';
import { coreWhineHz, fanBladeCount, fanBladePassHz, fanRatedHz, propBladePassHz, propRatedHz } from '../src/ui/audioAirliner';

const KT = 0.514444, FT = 0.3048;
const corvid = aircraftInfo('corvid-n200');
const kestrel = aircraftInfo('kestrel-t70');

const fd = (o: Partial<FlightData> = {}): FlightData => ({
  ias: 140 * KT, tas: 150 * KT, groundSpeed: 150 * KT, mach: 0.23, aoa: 0.06, sideslip: 0, verticalSpeed: 0, heading: 0, pitch: 0, roll: 0,
  altitudeMSL: 3000 * FT, altitudeAGL: 3000 * FT, nz: 1, airDensity: 1.1, pressure: 90000, temperature: 285, rpm: 0, manifoldPressure: 0,
  fuelFlowKgPerHour: 2000, fuelKg: 9000, flaps: 0, turnRate: 0, slipBall: 0, mmo: 0.82, vmoKt: 350, vlsKt: 145, vsKt: 128, radioAltitudeM: 3000 * FT,
  ...o,
});
const eng = (n1: number, extra: Record<string, unknown> = {}) => ({ running: n1 > 20, n1, n2: n1 * 0.9, egtC: 500, fuelFlowKgH: 1500, thrustN: 50000, oilPressPsi: 45, oilTempC: 90, vibration: 1, ...extra });
const st = (o: Partial<AircraftState> = {}): AircraftState => ({
  position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, quaternion: { x: 0, y: 0, z: 0, w: 1 }, angularVelocity: { x: 0, y: 0, z: 0 },
  engineRPM: 0, fuelKg: 9000, flapsActual: 0, onGround: false, stalled: false, crashed: false, engineRunning: true, time: 100,
  gear: 0, engines: [eng(85), eng(85)], ...o,
});

describe('tape / scale geometry', () => {
  it('tapeY puts the current value at the centre and higher values higher on screen', () => {
    expect(tapeY(250, 250, 5.6, 309)).toBe(309);
    expect(tapeY(260, 250, 5.6, 309)).toBeCloseTo(309 - 56, 10);
    expect(tapeY(240, 250, 5.6, 309)).toBeGreaterThan(309);
  });
  it('vertical-speed scale is odd, monotonic and compressed at the ends', () => {
    expect(vsScalePx(0)).toBe(0);
    let prev = -1;
    for (let v = 0; v <= 6000; v += 100) { const p = vsScalePx(v); expect(p).toBeGreaterThanOrEqual(prev); prev = p; }
    expect(vsScalePx(-1500)).toBeCloseTo(-vsScalePx(1500), 10);
    expect(vsScalePx(1000)).toBe(72);
    expect(vsScalePx(2000) - vsScalePx(1000)).toBeLessThan(vsScalePx(1000) * 1.0);
    expect(vsScalePx(9000)).toBe(vsScalePx(6000));
  });
  it('flight-director bars: above the symbol when commanding nose-up, right when commanding right bank', () => {
    const up = fdBarOffsets(0, 0, 10, 0, 7.4);
    expect(up.dy).toBeLessThan(0);
    expect(up.dy).toBeCloseTo(-74, 6);
    const dn = fdBarOffsets(5, 0, 2, 0, 7.4);
    expect(dn.dy).toBeGreaterThan(0);
    expect(fdBarOffsets(0, 0, 0, 10, 7.4).dx).toBeGreaterThan(0);
    expect(fdBarOffsets(0, 20, 0, 0, 7.4).dx).toBeLessThan(0);
    expect(Math.abs(fdBarOffsets(0, 0, 90, 90, 7.4).dy)).toBeLessThanOrEqual(120);
  });
  it('heading-up projection: ahead is forward, east of a north-bound aircraft is right', () => {
    const a = toHeadingUp(0, 1000, 0);
    expect(a.fwd).toBeCloseTo(1000); expect(a.right).toBeCloseTo(0);
    const b = toHeadingUp(1000, 0, 0);
    expect(b.right).toBeCloseTo(1000); expect(b.fwd).toBeCloseTo(0);
    const c = toHeadingUp(1000, 0, Math.PI / 2); // heading east: east is dead ahead
    expect(c.fwd).toBeCloseTo(1000); expect(c.right).toBeCloseTo(0);
  });
});

describe('target speed + FMA', () => {
  const ap = (o: Partial<AutopilotState>): AutopilotState => ({ ...DEFAULT_AP, ...o });
  it('selected speed passes through, Mach converts through the current speed of sound', () => {
    expect(targetSpeedKt(ap({ speedMode: 'SPEED', targetSpeedKt: 250 }), fd())).toBe(250);
    expect(targetSpeedKt(ap({ speedMode: 'OFF', targetSpeedKt: 250 }), fd())).toBeNull();
    const d = fd({ ias: 260 * KT, tas: 450 * KT, mach: 0.78 });
    const t = targetSpeedKt(ap({ speedMode: 'MACH', targetMach: 0.8 }), d)!;
    expect(t).toBeCloseTo(260 * (0.8 / 0.78), 2);
  });
  it('FMA cells show mode names and targets', () => {
    const f = fmaCells(ap({ ap: true, fd: true, athr: true, lateral: 'HDG', vertical: 'VS', speedMode: 'MACH', targetMach: 0.78, targetVsFpm: -700, targetHeadingDeg: 45 }));
    expect(f.speed.text).toBe('MACH');
    expect(f.speed.sub).toBe('.780');
    expect(f.vert.text).toBe('V/S');
    expect(f.vert.sub).toBe('-700');
    expect(f.lat.text).toBe('HDG');
    expect(f.lat.sub).toBe('045');
    expect(f.status).toEqual({ ap: true, fd: true, athr: true });
    const ils = fmaCells(ap({ lateral: 'LOC', vertical: 'GS' }));
    expect(ils.appr.text).toBe('ILS');
    expect(fmaCells(undefined).vert.text).toBe('');
  });
  it('formats headings 001..360', () => {
    expect(fmtHdg(0)).toBe('360'); expect(fmtHdg(5)).toBe('005'); expect(fmtHdg(359.6)).toBe('360'); expect(fmtHdg(-90)).toBe('270');
  });
});

describe('terrain classes', () => {
  it('red above / just under the aircraft, amber, green, light green, then nothing', () => {
    expect(terrainClass(-500)).toBe(4);
    expect(terrainClass(150)).toBe(4);
    expect(terrainClass(600)).toBe(3);
    expect(terrainClass(1500)).toBe(2);
    expect(terrainClass(2500)).toBe(1);
    expect(terrainClass(3500)).toBe(0);
  });
  it('near-ground inhibit fades with height', () => {
    expect(terrainInhibitFt(0)).toBe(900);
    expect(terrainInhibitFt(600)).toBe(0);
    expect(terrainInhibitFt(5000)).toBe(0);
    expect(terrainClass(30 + terrainInhibitFt(0))).not.toBe(4); // flat airfield does not paint red
  });
});

describe('alerts (stall, overspeed, gear, GPWS)', () => {
  it('is quiet in normal flight', () => {
    const a = computeAlerts(fd(), st(), corvid);
    expect(a).toMatchObject({ stall: false, overspeed: false, gearWarning: false, gpws: null });
  });
  it('stall from the flag, the alpha margin or low speed in the air; never on the ground', () => {
    expect(computeAlerts(fd(), st({ stalled: true }), corvid).stall).toBe(true);
    expect(computeAlerts(fd({ aoaBracketMarginRad: 0.01 }), st(), corvid).stall).toBe(true);
    expect(computeAlerts(fd({ ias: 100 * KT }), st(), corvid).stall).toBe(true);
    expect(computeAlerts(fd({ ias: 100 * KT, altitudeAGL: 0, radioAltitudeM: 0 }), st({ onGround: true }), corvid).stall).toBe(false);
  });
  it('overspeed over Vmo or Mmo, flap speed and gear speed limits', () => {
    expect(computeAlerts(fd({ ias: 356 * KT }), st(), corvid).overspeed).toBe(true);
    expect(computeAlerts(fd({ ias: 340 * KT, mach: 0.83 }), st(), corvid).overspeed).toBe(true);
    expect(computeAlerts(fd({ ias: 200 * KT, flapsDeg: 20 }), st({ flapsActual: 0.5 }), corvid).flapOverspeed).toBe(true);
    expect(computeAlerts(fd({ ias: 300 * KT }), st({ gear: 1 }), corvid).gearOverspeed).toBe(true);
  });
  it('gear-not-down warning low and descending', () => {
    const low = fd({ altitudeAGL: 400 * FT, radioAltitudeM: 400 * FT, verticalSpeed: -500 * FT / 60 });
    const a = computeAlerts(low, st({ gear: 0 }), corvid);
    expect(a.gearWarning).toBe(true);
    expect(a.gpws).toBe('TOO LOW GEAR');
    expect(computeAlerts(low, st({ gear: 1 }), corvid).gearWarning).toBe(false);
  });
  it('GPWS sink-rate and pull-up envelopes grow with height; flare is inhibited', () => {
    expect(sinkRateLimitFpm(0)).toBe(1000);
    expect(sinkRateLimitFpm(1000)).toBeGreaterThan(sinkRateLimitFpm(300));
    expect(pullUpLimitFpm(500)).toBeGreaterThan(sinkRateLimitFpm(500));
    const at = (agl: number, vs: number) => computeAlerts(fd({ altitudeAGL: agl * FT, radioAltitudeM: agl * FT, verticalSpeed: (vs * FT) / 60 }), st({ gear: 1 }), corvid).gpws;
    expect(at(1000, -700)).toBeNull();               // stable approach
    expect(at(1000, -3200)).toBe('SINK RATE');
    expect(at(400, -4500)).toBe('PULL UP');
    expect(at(20, -1500)).toBeNull();                // flare / touchdown
    expect(gpwsColor('PULL UP')).toBe('red');
    expect(gpwsColor('SINK RATE')).toBe('amber');
    expect(gpwsColor(null)).toBeNull();
    expect(computeAlerts(fd(), st(), corvid, 'warning').gpws).toBe('PULL UP');
    expect(computeAlerts(fd(), st(), corvid, 'caution').gpws).toBe('TERRAIN');
  });
  it('no alerts after a crash', () => {
    expect(computeAlerts(fd({ ias: 400 * KT }), st({ crashed: true }), corvid).overspeed).toBe(false);
  });
});

describe('engines, torque and messages', () => {
  it('engine views come from s.engines and fall back to FlightData', () => {
    const v = engineViews(fd(), st({ engines: [eng(90), eng(10, { running: false, failed: true })] }), corvid);
    expect(v).toHaveLength(2);
    expect(v[0].n1).toBe(90);
    expect(v[1].failed).toBe(true);
    const legacy = engineViews(fd({ n1: [70, 71], egtC: [400, 410] }), st({ engines: undefined }), corvid);
    expect(legacy[1].n1).toBe(71);
    expect(legacy[1].egt).toBe(410);
  });
  it('turboprop torque is proportional to fuel flow and bounded', () => {
    const rated = (kestrel.enginePowerW! / 1000) * 0.285;
    expect(turbopropTorquePct(rated, kestrel)).toBeCloseTo(100, 6);
    expect(turbopropTorquePct(0, kestrel)).toBe(0);
    expect(turbopropTorquePct(rated * 0.5, kestrel)).toBeGreaterThan(40);
    expect(turbopropTorquePct(rated * 0.5, kestrel)).toBeLessThan(60);
    expect(turbopropTorquePct(rated * 5, kestrel)).toBe(125);
  });
  const msgs = (d: FlightData, s: AircraftState, info = corvid, controls = null) => {
    const engines = engineViews(d, s, info);
    return buildMessages({ d, s, info, alerts: computeAlerts(d, s, info), controls, engines, apOffAge: Infinity });
  };
  it('engine failure in the air is a red warning; master level follows the worst message', () => {
    const m = msgs(fd(), st({ engines: [eng(90), eng(0, { running: false, failed: true })] }));
    expect(m[0]).toEqual({ text: 'ENG 2 FAIL', level: 'warning' });
    expect(masterLevel(m)).toBe('warning');
    expect(masterLevel(msgs(fd(), st()))).toBeNull();
  });
  it('fuel cut-off switch is a caution; overspeed + stall rank above memos', () => {
    const c = msgs(fd(), st(), corvid, { engineCut: [false, true] } as never);
    expect(c.some((x) => x.text === 'ENG 2 FUEL CUT-OFF' && x.level === 'caution')).toBe(true);
    const m = msgs(fd({ ias: 360 * KT }), st({ stalled: true }));
    expect(m.map((x) => x.text)).toEqual(expect.arrayContaining(['OVERSPEED', 'STALL']));
    expect(m.every((x, i, a) => i === 0 || ['warning', 'caution', 'info', 'memo'].indexOf(x.level) >= ['warning', 'caution', 'info', 'memo'].indexOf(a[i - 1].level))).toBe(true);
  });
  it('take-off memo on the ground, landing memo on approach', () => {
    const ground = msgs(fd({ ias: 5 * KT, altitudeAGL: 0, radioAltitudeM: 0 }), st({ onGround: true, gear: 1, flapsActual: 0.3, engines: [eng(30), eng(30)] }));
    expect(ground.some((x) => x.text === 'T.O CONFIG NORMAL')).toBe(true);
    const app = msgs(fd({ altitudeAGL: 800 * FT, radioAltitudeM: 800 * FT, verticalSpeed: -700 * FT / 60, flapsDeg: 30 }), st({ gear: 1, flapsActual: 0.8 }));
    expect(app.some((x) => x.text === 'LDG GEAR DN')).toBe(true);
  });
});

describe('limits + hints', () => {
  it('speed limits fall back to the catalog', () => {
    const l = speedLimits(corvid, fd({ vmoKt: undefined, mmo: undefined, vlsKt: undefined, vsKt: undefined }));
    // Read the expected values from the catalog so retuning an aircraft doesn't silently break this test.
    expect(l.vmo).toBe(corvid.vmo); expect(l.mmo).toBe(corvid.mmo); expect(l.vs).toBe(corvid.vs1);
    expect(l.vls).toBeGreaterThan(l.vs);
  });
  it('flap detent index', () => {
    expect(flapDetentIndex(corvid, 0)).toBe(0);
    expect(flapDetentIndex(corvid, 1)).toBe(6);
    expect(flapDetentIndex(corvid, 0.5)).toBe(3);
  });
  it('V-speed hints: Vr on the roll, Vref on short final, limits in cruise', () => {
    const roll = vSpeedHint(corvid, fd({ ias: 130 * KT }), st({ onGround: true, engines: [eng(90), eng(90)] }));
    expect(roll).toContain('Vr 145');
    expect(vSpeedHint(corvid, fd({ ias: 143 * KT }), st({ onGround: true, engines: [eng(90), eng(90)] }))).toContain('ROTATE');
    const fin = vSpeedHint(corvid, fd({ altitudeAGL: 800 * FT, radioAltitudeM: 800 * FT }), st({ gear: 1, flapsActual: 0.8 }));
    expect(fin).toContain('Vref 135');
    expect(vSpeedHint(corvid, fd(), st())).toContain('VMO 350');
    expect(vSpeedHint(aircraftInfo('sparrow-gs1'), fd(), st())).toBe('');
  });
});

describe('hangar stats and silhouettes', () => {
  it('range estimates are plausible for each class', () => {
    const r = Object.fromEntries(AIRCRAFT_IDS.map((id) => [id, estimateRangeNm(aircraftInfo(id))]));
    expect(r['sparrow-gs1']).toBeGreaterThan(250); expect(r['sparrow-gs1']).toBeLessThan(900);
    expect(r['corvid-n200']).toBeGreaterThan(2500); expect(r['corvid-n200']).toBeLessThan(5000);
    expect(r['albatross-w300']).toBeGreaterThan(5000); expect(r['albatross-w300']).toBeLessThan(9000);
    expect(r['kestrel-t70']).toBeGreaterThan(700); expect(r['kestrel-t70']).toBeLessThan(2500);
  });
  it('cruise speed follows Mach for jets and Vmo for the others', () => {
    expect(cruiseSpeedKt(corvid)).toBeGreaterThan(430); expect(cruiseSpeedKt(corvid)).toBeLessThan(470);
    expect(cruiseSpeedKt(kestrel)).toBeGreaterThan(220); expect(cruiseSpeedKt(kestrel)).toBeLessThan(330);
  });
  it('card stats cover seats, MTOW, cruise and range', () => {
    const rows = Object.fromEntries(aircraftStats(corvid));
    expect(rows['Seats']).toBe('150');
    expect(rows['Max take-off']).toBe('73.5 t');
    expect(rows['Cruise']).toContain('M 0.78');
    expect(rows['Range (est.)']).toContain('nm');
    expect(categoryLabel(kestrel)).toContain('turboprop');
  });
  it('silhouette geometry is built from the catalog dimensions', () => {
    for (const info of Object.values(AIRCRAFT_CATALOG)) {
      const p = profileGeometry(info);
      const xs = p.fuselage.map((v) => v[0]), ys = p.fuselage.map((v) => v[1]);
      expect(Math.min(...xs)).toBeCloseTo(0, 6);
      expect(Math.max(...xs)).toBeCloseTo(info.lengthM, 6);
      expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(info.fuselageDiameterM, 0);
      expect(Math.max(...p.fin.map((v) => v[1]))).toBeLessThanOrEqual(info.heightM);
      expect(p.fin.some((v) => Math.abs(v[1] - info.heightM) < 0.2)).toBe(true);
      expect(p.gear.length).toBeGreaterThan(0);
      expect(p.nacelles.length).toBe(1);
      expect(p.gear.every((g) => g.y1 >= 0)).toBe(true);
    }
    expect(profileGeometry(kestrel).highWing).toBe(true);
    expect(profileGeometry(corvid).highWing).toBe(false);
  });
});

describe('engine-sound frequency maps', () => {
  it('fan blade-pass scales linearly with N1 and sits in the audible whine range', () => {
    const d = corvid.fanDiameterM!;
    expect(fanBladePassHz(0, d)).toBe(0);
    expect(fanBladePassHz(50, d)).toBeCloseTo(fanBladePassHz(100, d) / 2, 8);
    expect(fanBladePassHz(100, d)).toBeCloseTo(fanRatedHz(d) * fanBladeCount(d), 8);
    expect(fanBladePassHz(100, d)).toBeGreaterThan(900); expect(fanBladePassHz(100, d)).toBeLessThan(2600);
    // bigger fan turns slower: lower whine
    expect(fanBladePassHz(100, aircraftInfo('albatross-w300').fanDiameterM!)).toBeLessThan(fanBladePassHz(100, d));
  });
  it('core whine rises with N2; prop blade-pass follows rpm and blade count', () => {
    expect(coreWhineHz(100)).toBeGreaterThan(coreWhineHz(50));
    const D = kestrel.propDiameterM!;
    const bp = propBladePassHz(100, D, kestrel.propBlades!);
    expect(bp).toBeCloseTo(propRatedHz(D) * 6, 8);
    expect(bp).toBeGreaterThan(80); expect(bp).toBeLessThan(160);
    expect(propBladePassHz(50, D, 6)).toBeCloseTo(bp / 2, 8);
  });
});

/* ---------- smoke test: every display of every airliner draws for every flight phase (fake 2D context) ---------- */
function fakeCtx(): CanvasRenderingContext2D {
  const grad = { addColorStop() { /* noop */ } };
  const target: Record<string, unknown> = {};
  const p: CanvasRenderingContext2D = new Proxy(target, {
    get(t, prop: string) {
      if (prop in t) return t[prop];
      if (prop === 'measureText') return () => ({ width: 10 });
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient') return () => grad;
      if (prop === 'createImageData') return (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h });
      if (prop === 'getContext') return () => p;
      return () => undefined;
    },
    set(t, prop: string, v) { t[prop] = v; return true; },
  }) as unknown as CanvasRenderingContext2D;
  return p;
}
function fakeCanvas(): HTMLCanvasElement {
  const ctx = fakeCtx();
  const c: Record<string, unknown> = { width: 0, height: 0, dataset: {}, style: {}, getContext: () => ctx, remove() { /* noop */ } };
  (ctx as unknown as Record<string, unknown>).canvas = c;
  return c as unknown as HTMLCanvasElement;
}

describe('createGlassDisplays', () => {
  const g = globalThis as unknown as Record<string, unknown>;
  const terrain: TerrainProvider = {
    heightAt: (x, z) => 150 + 800 * Math.max(0, Math.sin(x / 6000) * Math.cos(z / 8000)), normalAt: () => ({ x: 0, y: 1, z: 0 }), surfaceAt: () => 'grass',
  };
  it('creates only the catalog screens, sized per SCREEN_PIXELS, and redraws at a bounded rate', async () => {
    const saved = g.document;
    g.document = { createElement: () => fakeCanvas() };
    try {
      const { createGlassDisplays } = await import('../src/ui/glass');
      for (const id of AIRCRAFT_IDS) {
        const info = aircraftInfo(id);
        const gd = createGlassDisplays(id, { terrain, airports: [{ id: 'OSKA', name: 'Open Skies', x: 0, z: 0, headingRad: 0, lengthM: 3600 }] });
        expect(Object.keys(gd.canvases).sort()).toEqual([...info.screens].sort());
        for (const [name, c] of Object.entries(gd.canvases)) {
          const [w, h] = SCREEN_PIXELS[name as keyof typeof SCREEN_PIXELS];
          expect([c!.width, c!.height]).toEqual([w, h]);
        }
        if (!info.screens.length) { gd.update(fd(), st(), 0.016); continue; }
        const redraws: string[] = [];
        gd.onRedraw = (n) => redraws.push(n);
        const apv: AutopilotState = { ...DEFAULT_AP, ap: true, fd: true, athr: true, lateral: 'HDG', vertical: 'ALT', speedMode: 'MACH', targetMach: 0.78, targetHeadingDeg: 90, targetAltitudeFt: 35000, targetSpeedKt: 250, fdPitch: 0.03, fdRoll: -0.1 };
        gd.update(fd({ aoaBracketMarginRad: 0.02 }), st({ autopilot: apv, stalled: true }), 0.016);
        expect(redraws.length).toBe(info.screens.length * 1 + (info.screens.includes('pfd2') ? 0 : 0));
        // 1 s of 60 Hz frames: no screen may exceed 25 Hz
        redraws.length = 0;
        for (let i = 0; i < 60; i++) gd.update(fd({ heading: i * 0.01 }), st({ autopilot: apv, time: 100 + i / 60 }), 1 / 60);
        const per = new Map<string, number>();
        redraws.forEach((n) => per.set(n, (per.get(n) ?? 0) + 1));
        for (const [n, k] of per) expect(k, n).toBeLessThanOrEqual(26);
        expect(per.get('pfd1') ?? 0).toBeGreaterThan(15);
        gd.setBaro('std'); expect(gd.baroStd).toBe(true);
        gd.adjustBaro(3); expect(gd.baroStd).toBe(false); expect(gd.baroHpa).toBe(1016);
        expect(gd.cycleNdRange()).toBe(40); expect(gd.cycleNdRange()).toBe(80); expect(gd.cycleNdRange()).toBe(10);
        gd.setNdRange(35); expect(gd.ndRange).toBe(40);
        expect(gd.toggleNdMode()).toBe('rose');
        for (let i = 0; i < 5; i++) gd.update(fd(), st(), 0.05);
        gd.dispose();
      }
    } finally { g.document = saved; }
  });

  it('draws every flight phase without throwing', async () => {
    const saved = g.document;
    g.document = { createElement: () => fakeCanvas() };
    try {
      const { createGlassDisplays } = await import('../src/ui/glass');
      const phases: [Partial<FlightData>, Partial<AircraftState>][] = [
        [{ ias: 150 * KT, altitudeAGL: 0, radioAltitudeM: 0 }, { onGround: true, gear: 1, flapsActual: 0.3 }],
        [{ ias: 290 * KT, verticalSpeed: 2400 * FT / 60 }, { gear: 0 }],
        [{ ias: 140 * KT, altitudeAGL: 300 * FT, radioAltitudeM: 300 * FT, verticalSpeed: -700 * FT / 60 }, { gear: 0.5, flapsActual: 0.8 }],
        [{ ias: 90 * KT, aoaBracketMarginRad: -0.02 }, { stalled: true }],
        [{ ias: 360 * KT, mach: 0.85 }, { speedbrake: 1 }],
        [{ ias: 90 * KT }, { onGround: true, reverser: 1, speedbrake: 1, engines: [eng(70), eng(0, { running: false, failed: true })] }],
        [{}, { crashed: true }],
      ];
      for (const id of ['corvid-n200', 'albatross-w300', 'kestrel-t70'] as const) {
        const gd = createGlassDisplays(id, { terrain, screens: ['pfd1', 'nd1', 'eicas', 'ecam', 'fcu', 'standby', 'pfd2', 'nd2'] });
        for (const [d, s] of phases) for (let i = 0; i < 4; i++) gd.update(fd(d), st(s), 0.05);
        expect(Object.keys(gd.canvases)).toContain('standby');
      }
    } finally { g.document = saved; }
  });
});
