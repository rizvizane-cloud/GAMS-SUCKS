// Test bench for the glass-cockpit displays: animated fake FlightData / AircraftState for every airliner.
// Served by Vite at /tools/ui-glass.html ; tools/ui-shot.mjs drives window.__glass and saves PNGs.
import { createGlassDisplays, createGlassOverlay, createHud, createMenuOverlay } from '../src/ui';
import { AIRCRAFT_IDS, AircraftId, aircraftInfo } from '../src/aircraft/catalog';
import type { AircraftState, AutopilotState, ControlInputs, EngineState, FlightData, TerrainProvider } from '../src/contract';
import { DEFAULT_CONTROLS } from '../src/contract';

const KT = 0.514444, FT = 0.3048, D2R = Math.PI / 180;
const params = new URLSearchParams(location.search);

let terrain: TerrainProvider | undefined;
try {
  const mod = await import('../src/world/heightfield');
  terrain = mod.createTerrainProvider(1337);
} catch (e) {
  console.warn('real terrain unavailable, using synthetic', e);
}
if (!terrain) {
  terrain = {
    heightAt: (x, z) => 150 + 900 * Math.max(0, Math.sin(x / 7000) * Math.cos(z / 9000)) + 500 * Math.max(0, Math.sin(x / 2300 + z / 3100)),
    normalAt: () => ({ x: 0, y: 1, z: 0 }),
    surfaceAt: () => 'grass',
  };
}
const airports = [
  { id: 'OSKA', name: 'Open Skies Intl', x: 0, z: 0, headingRad: 0, lengthM: 3600 },
  { id: 'BLFF', name: 'Bluff Field', x: -16000, z: -24000, headingRad: 1.05, lengthM: 2400 },
];

export const SCENARIOS = ['takeoff', 'climb', 'cruise', 'approach', 'stall', 'engfail', 'reverse', 'sinkrate', 'terrain'] as const;
export type Scenario = (typeof SCENARIOS)[number];

function engineSet(id: AircraftId, n1: number[], over: Partial<EngineState>[] = []): EngineState[] {
  const info = aircraftInfo(id);
  const tp = info.engineKind === 'turboprop';
  return n1.map((v, i) => {
    const run = v > 20;
    const e: EngineState = {
      running: run, n1: v, n2: tp ? 60 + v * 0.38 : 40 + v * 0.62, egtC: run ? (tp ? 380 + v * 4 : 250 + v * 5.6) : 40 + v * 3,
      fuelFlowKgH: run ? (tp ? 100 + v * 3.9 : 300 + (v / 100) ** 2.4 * (info.engineThrustN! / 118000) * 2200) : 0,
      thrustN: run ? (v / 100) ** 2 * (info.engineThrustN ?? 40000) : 0, oilPressPsi: run ? 42 + v * 0.18 : 0, oilTempC: run ? 70 + v * 0.5 : 20, vibration: run ? 0.6 + v * 0.015 : 0,
    };
    return { ...e, ...(over[i] ?? {}) };
  });
}

interface Frame { d: FlightData; s: AircraftState; c: ControlInputs }
export function scenario(name: Scenario, id: AircraftId, t = 0): Frame {
  const info = aircraftInfo(id);
  const tp = info.engineKind === 'turboprop';
  const wide = id === 'albatross-w300';
  const sc = { // per-scenario inputs
    altFt: 0, ias: 0, gs: 0, mach: 0, vsFpm: 0, hdg: 0, trk: 0, pitch: 0, roll: 0, onGround: false, gear: 1, flapIdx: 0, n1: [0, 0], speedbrake: 0, reverser: 0,
    ap: undefined as AutopilotState | undefined, aglFt: 0, slip: 0, stalled: false, margin: 0.2, over: [] as Partial<EngineState>[], pos: { x: 0, z: 0 },
    autobrake: 0 as 0 | 1 | 2 | 3, armed: false, brakes: 0, cut: [] as boolean[], wind: [250, 18] as [number, number], fuel: 0.7,
  };
  const n = info.engines;
  const cruiseAlt = info.cruiseAltFt;
  const vr = info.vr, vref = info.vref;
  const apBase: AutopilotState = { ap: false, fd: false, athr: false, lateral: 'OFF', vertical: 'OFF', speedMode: 'OFF', targetSpeedKt: 0, targetMach: 0, targetHeadingDeg: 0, targetAltitudeFt: 0, targetVsFpm: 0, fdRoll: 0, fdPitch: 0 };
  const wob = Math.sin(t * 0.7);
  switch (name) {
    case 'takeoff':
      Object.assign(sc, { onGround: true, ias: vr - 12 + 6 * Math.sin(t), gs: vr - 12, hdg: 0, pitch: 0.5, flapIdx: Math.min(2, info.flapDetentsDeg.length - 1), n1: Array(n).fill(tp ? 92 : 91), altFt: 394, aglFt: 0, pos: { x: 0, z: 1200 }, autobrake: 3, armed: true,
        ap: { ...apBase, fd: true, athr: true, lateral: 'HDG', vertical: 'TOGA', speedMode: 'THR', targetHeadingDeg: 0, targetAltitudeFt: 5000, targetSpeedKt: vr + 10, fdPitch: 10 * D2R, fdRoll: 0 } });
      break;
    case 'climb':
      Object.assign(sc, { altFt: 9400 + t * 20, aglFt: 9000, ias: Math.round(info.vmo * 0.8), gs: Math.round(info.vmo * 0.8) + 15, mach: 0.5, vsFpm: 2200 + 100 * wob, hdg: 38, trk: 42, pitch: 6.5, roll: 6 + 3 * wob, gear: 0, n1: Array(n).fill(tp ? 96 : 88), slip: 0.05, pos: { x: 6000, z: -9000 }, fuel: 0.64,
        ap: { ...apBase, ap: true, fd: true, athr: true, lateral: 'HDG', vertical: 'CLB', speedMode: 'SPEED', targetSpeedKt: Math.round(info.vmo * 0.82), targetHeadingDeg: 45, targetAltitudeFt: cruiseAlt, fdRoll: 8 * D2R, fdPitch: 7 * D2R } });
      break;
    case 'cruise':
      Object.assign(sc, { altFt: cruiseAlt, aglFt: cruiseAlt - 400, ias: tp ? 195 : Math.round(info.vmo * 0.73), gs: tp ? 280 : 478, mach: info.cruiseMach ?? 0.45, vsFpm: 0 + 20 * wob, hdg: 87, trk: 91, pitch: 2.1, roll: 0.4, gear: 0, n1: Array(n).fill(tp ? 82 : 83), pos: { x: 40000, z: -52000 }, fuel: 0.5,
        ap: { ...apBase, ap: true, fd: true, athr: true, lateral: 'NAV', vertical: 'ALT', speedMode: 'MACH', targetMach: info.cruiseMach ?? 0.45, targetSpeedKt: 255, targetHeadingDeg: 88, targetAltitudeFt: cruiseAlt, speedManaged: true, fdRoll: 0.5 * D2R, fdPitch: 2 * D2R }, wind: [290, 64] });
      break;
    case 'approach':
      Object.assign(sc, { altFt: 600 + 394, aglFt: 600, ias: vref + 6, gs: vref - 2, mach: 0.22, vsFpm: -720 + 30 * wob, hdg: 1, trk: 3, pitch: -2.5, roll: 1.2 * wob, gear: 1, flapIdx: info.flapDetentsDeg.length - 2, n1: Array(n).fill(tp ? 55 : 42), pos: { x: 120, z: 5600 }, armed: true, autobrake: 2, fuel: 0.31,
        ap: { ...apBase, ap: true, fd: true, athr: true, lateral: 'LOC', vertical: 'GS', speedMode: 'SPEED', targetSpeedKt: vref + 5, targetHeadingDeg: 0, targetAltitudeFt: 3000, fdRoll: 1 * D2R, fdPitch: -2.6 * D2R } });
      break;
    case 'stall':
      Object.assign(sc, { altFt: 8200, aglFt: 7800, ias: info.vs1 - 9, gs: info.vs1 - 6, mach: 0.31, vsFpm: -2600, hdg: 180, trk: 177, pitch: 14, roll: -9, gear: 0, flapIdx: 1, n1: Array(n).fill(tp ? 100 : 98), stalled: true, margin: -0.01, slip: -0.3, pos: { x: 8000, z: -7000 }, fuel: 0.4,
        ap: { ...apBase, fd: false } });
      break;
    case 'engfail':
      Object.assign(sc, { altFt: 2400 + 394, aglFt: 2400, ias: info.v2 + 4, gs: info.v2, mach: 0.27, vsFpm: 800, hdg: 4, trk: 11, pitch: 8, roll: 4, gear: 0, flapIdx: Math.min(2, info.flapDetentsDeg.length - 1), n1: [tp ? 100 : 96, 14], over: [{}, { running: false, failed: true, egtC: 180, fuelFlowKgH: 0, thrustN: 0, vibration: 0, oilPressPsi: 4, n2: 12 }], slip: 0.55, pos: { x: 100, z: -4000 }, fuel: 0.66, armed: true,
        ap: { ...apBase, fd: true, athr: true, lateral: 'HDG', vertical: 'CLB', speedMode: 'SPEED', targetSpeedKt: info.v2 + 10, targetHeadingDeg: 0, targetAltitudeFt: 4000, fdRoll: -4 * D2R, fdPitch: 8 * D2R }, cut: [false, true] });
      break;
    case 'reverse':
      Object.assign(sc, { onGround: true, altFt: 394, aglFt: 0, ias: 92 - t * 2, gs: 90 - t * 2, hdg: 0, pitch: -1, flapIdx: info.flapDetentsDeg.length - 1, gear: 1, speedbrake: 1, reverser: 1, n1: Array(n).fill(tp ? 70 : 72), pos: { x: 0, z: -400 }, autobrake: 2, brakes: 0.5, fuel: 0.28, armed: true,
        ap: { ...apBase, ap: false, fd: false, lateral: 'ROLLOUT', vertical: 'OFF' } });
      break;
    case 'sinkrate':
      Object.assign(sc, { altFt: 900 + 394, aglFt: 900, ias: vref + 18, gs: vref + 12, mach: 0.25, vsFpm: -3600, hdg: 358, trk: 358, pitch: -7, roll: 0, gear: 1, flapIdx: info.flapDetentsDeg.length - 3, n1: Array(n).fill(tp ? 40 : 35), pos: { x: 0, z: 7500 }, fuel: 0.3,
        ap: { ...apBase, fd: true, lateral: 'HDG', vertical: 'VS', speedMode: 'OFF', targetVsFpm: -700, targetHeadingDeg: 0, targetAltitudeFt: 3000, fdPitch: -2 * D2R } });
      break;
    case 'terrain': {
      // placed over rising ground: altitude derived from the terrain so relief shows red / amber / green
      const px = -9000, pz = -14000;
      let hs: number[] = [];
      for (let i = -20; i <= 20; i++) for (let j = -20; j <= 20; j++) hs.push(terrain!.heightAt(px + i * 2500, pz + j * 2500));
      hs = hs.sort((a, b) => a - b);
      const alt = (hs[Math.floor(hs.length * 0.7)] + 120) / FT;
      Object.assign(sc, { altFt: alt, aglFt: 1500, ias: tp ? 180 : 240, gs: tp ? 200 : 250, mach: 0.38, vsFpm: 0, hdg: 36, trk: 40, pitch: 1, roll: 3, gear: 0, n1: Array(n).fill(tp ? 78 : 66), pos: { x: px, z: pz }, fuel: 0.45,
        ap: { ...apBase, ap: true, fd: true, athr: true, lateral: 'HDG', vertical: 'ALT', speedMode: 'SPEED', targetSpeedKt: 240, targetHeadingDeg: 36, targetAltitudeFt: Math.round(alt / 100) * 100, fdRoll: 3 * D2R } });
      break;
    }
  }
  const maxFlap = info.flapDetentsDeg[info.flapDetentsDeg.length - 1];
  const flapDeg = info.flapDetentsDeg[sc.flapIdx] ?? 0;
  const n1s = sc.n1;
  const engines = engineSet(id, n1s, sc.over);
  if (sc.reverser > 0.5) engines.forEach((e) => (e.thrustN = -e.thrustN * 0.4));
  const tasKt = sc.mach > 0.4 ? sc.mach * 573 * Math.sqrt(Math.max(0.6, 1 - sc.altFt * 6.5e-6 * 3.3)) : sc.gs + 4;
  void wide;
  const iasMs = sc.ias * KT;
  const d: FlightData = {
    ias: iasMs, tas: tasKt * KT, groundSpeed: sc.gs * KT, mach: sc.mach, aoa: sc.stalled ? 0.3 : 0.06, sideslip: 0, verticalSpeed: (sc.vsFpm * FT) / 60,
    heading: sc.hdg * D2R, pitch: sc.pitch * D2R, roll: sc.roll * D2R, altitudeMSL: sc.altFt * FT, altitudeAGL: sc.aglFt * FT, nz: sc.stalled ? 0.6 : 1.02, airDensity: 0.5, pressure: 30000, temperature: 216,
    rpm: 0, manifoldPressure: 0, fuelFlowKgPerHour: engines.reduce((a, e) => a + e.fuelFlowKgH, 0), fuelKg: info.maxFuelKg * sc.fuel, flaps: flapDeg / maxFlap, turnRate: 0, slipBall: sc.slip,
    n1: engines.map((e) => e.n1), egtC: engines.map((e) => e.egtC), gearPos: sc.gear, speedbrake: sc.speedbrake, flapsDeg: flapDeg,
    aoaBracketMarginRad: sc.margin, mmo: info.mmo, vmoKt: info.vmo, vlsKt: Math.round(info.vs1 * 1.13 + (flapDeg > 0 ? -8 : 0)), vsKt: info.vs1 - (flapDeg > 0 ? 8 : 0),
    radioAltitudeM: sc.aglFt * FT, groundTrack: (sc.trk || sc.hdg) * D2R, windFromDeg: sc.wind[0], windSpeedKt: sc.wind[1],
  };
  const s: AircraftState = {
    position: { x: sc.pos.x, y: sc.altFt * FT, z: sc.pos.z }, velocity: { x: 0, y: 0, z: 0 }, quaternion: { x: 0, y: 0, z: 0, w: 1 }, angularVelocity: { x: 0, y: 0, z: 0 },
    engineRPM: 0, fuelKg: info.maxFuelKg * sc.fuel, flapsActual: flapDeg / maxFlap, onGround: sc.onGround, stalled: sc.stalled, crashed: false, engineRunning: engines.some((e) => e.running), time: 1000 + t,
    gear: sc.gear, speedbrake: sc.speedbrake, reverser: sc.reverser, engines, flapsDetent: sc.flapIdx, slatsActual: flapDeg > 0 ? 1 : 0, autopilot: sc.ap,
  };
  const c: ControlInputs = { ...DEFAULT_CONTROLS, autobrake: sc.autobrake, speedbrakeArmed: sc.armed, brakes: sc.brakes, engineCut: sc.cut.length ? sc.cut : Array(n).fill(false), gear: sc.gear ? 1 : 0, flaps: flapDeg / maxFlap };
  return { d, s, c };
}

const host = document.getElementById('host')!;
let cur: { id: AircraftId; name: Scenario; disp: ReturnType<typeof createGlassDisplays> } | null = null;
let anim = params.get('anim') === '1';
let hudEl: ReturnType<typeof createHud> | null = null;
let menuEl: ReturnType<typeof createMenuOverlay> | null = null;
let t0 = performance.now();

function make(id: AircraftId): ReturnType<typeof createGlassDisplays> {
  cur?.disp.dispose();
  const disp = createGlassDisplays(id, { terrain, airports });
  cur = { id, name: cur?.name ?? 'cruise', disp };
  return disp;
}

const api = {
  SCENARIOS, AIRCRAFT_IDS, airports,
  make,
  /** Settle a scenario on a (new) display set; returns the canvas names. */
  run(id: AircraftId, name: Scenario, opts: { range?: number; mode?: 'arc' | 'rose'; std?: boolean; frames?: number } = {}) {
    if (!cur || cur.id !== id) make(id);
    const disp = cur!.disp;
    cur!.name = name;
    anim = false;
    if (opts.range) disp.setNdRange(opts.range);
    if (opts.mode) disp.setNdMode(opts.mode);
    if (opts.std !== undefined) disp.setBaro(opts.std ? 'std' : 1013);
    for (let i = 0; i < (opts.frames ?? 12); i++) {
      const f = scenario(name, id, i * 0.05);
      disp.setControls(f.c);
      disp.update(f.d, f.s, 0.05);
    }
    return Object.keys(disp.canvases);
  },
  png(name: string): string { return cur!.disp.canvases[name as 'pfd1']!.toDataURL('image/png'); },
  overlay(id: AircraftId) {
    const o = createGlassOverlay(host, id, { displays: cur?.id === id ? cur.disp : make(id), terrain, airports });
    o.setVisible(true);
    return o;
  },
  info: (id: AircraftId) => aircraftInfo(id),
  hud(id: AircraftId, name: Scenario) {
    hudEl ??= createHud(document.body);
    hudEl.setAircraft(id);
    const f = scenario(name, id, 3);
    hudEl.setControls(f.c);
    hudEl.setVisible(true);
    hudEl.update(f.d, f.s, 60);
    return hudEl;
  },
  menu() { menuEl ??= createMenuOverlay(document.body, { onStart: (sel) => ((window as unknown as { __started: unknown }).__started = sel) }); return menuEl; },
  current: () => cur,
  setAnim: (v: boolean) => { anim = v; t0 = performance.now(); },
};
(window as unknown as { __glass: typeof api }).__glass = api;

// live animated preview
const idParam = (params.get('id') as AircraftId) || 'corvid-n200';
const scenParam = (params.get('scenario') as Scenario) || 'cruise';
if (params.get('overlay') === '1') {
  make(idParam);
  api.run(idParam, scenParam);
  api.overlay(idParam);
  document.getElementById('scene')!.style.display = 'block';
}
let last = performance.now();
function loop(): void {
  const now = performance.now();
  if (anim && cur) {
    const t = (now - t0) / 1000;
    const f = scenario(cur.name, cur.id, t);
    cur.disp.setControls(f.c);
    cur.disp.update(f.d, f.s, Math.min(0.1, (now - last) / 1000));
  }
  last = now;
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
document.title += ' (ready)';
(window as unknown as { __ready: boolean }).__ready = true;
