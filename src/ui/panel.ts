import type { AircraftState, FlightData } from '../contract';
import { AngleSpring, Spring, clamp, lag, wrap360 } from './dynamics';
import { C, glass, mount } from './draw';
import {
  F, G, POS, MINI, PANEL_H, PANEL_W, PANEL_ASPECT, g,
  panelBackground, asiStatic, asiDyn, aiDyn, aiFront, altStatic, altDyn, tcStatic, tcDyn, dgDyn, dgFront,
  vsiStatic, vsiDyn, tachStatic, tachDyn, oilStatic, oilDyn, fuelStatic, fuelDyn, clusterStatic, clusterDyn,
  stripStatic, compassDyn, compassFront, lampsDyn, flapsDyn,
} from './instruments';
import { STD_BARO_INHG, engineTargets, indicatedAltitudeFt, turnTiltDeg } from './scales';
import { MS_TO_FPM, MS_TO_KT, overspeedWarning, stallWarning } from './warnings';

export { PANEL_ASPECT, PANEL_W, PANEL_H };

export interface PanelOptions {
  /** Internal canvas width in pixels (height follows PANEL_ASPECT). Default 2400: crisp at devicePixelRatio 2 on a ~1200px wide overlay. */
  pixelWidth?: number;
  /** CSS width of the overlay canvas (only when a parent element is given). */
  cssWidth?: string;
  /** Usable fuel capacity in kg, for the fuel gauges. */
  fuelCapacityKg?: number;
  /** Redraw rate cap in Hz. */
  maxHz?: number;
  /** Initial altimeter setting in inHg. */
  baroInHg?: number;
}

export interface InstrumentPanel {
  /** The canvas; usable as `new THREE.CanvasTexture(panel.canvas)`. */
  canvas: HTMLCanvasElement;
  /** Feed latest flight data; redraws at most `maxHz` (default 30) while visible. */
  update(d: FlightData, s: AircraftState, dtOverride?: number): void;
  /** Hidden panels do no drawing work. */
  setVisible(v: boolean): void;
  readonly visible: boolean;
  /** Altimeter Kollsman setting (inHg). */
  baro: number;
  setBaro(inHg: number): void;
  adjustBaro(deltaInHg: number): void;
  /** Called after every redraw: a cockpit texture owner sets `texture.needsUpdate = true` here. */
  onRedraw: (() => void) | null;
  /** Stable counter that increments on each redraw. */
  readonly frame: number;
  dispose(): void;
}

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** Simulated "engine hours" shown on the tach, offset so the aircraft looks used. */
const HOURS_BASE = 1284.6;

export function createInstrumentPanel(parent: HTMLElement | null, opts: PanelOptions = {}): InstrumentPanel {
  const pw = Math.round(opts.pixelWidth ?? 2400);
  const ph = Math.round(pw / PANEL_ASPECT);
  const res = pw / PANEL_W;
  const maxHz = opts.maxHz ?? 30;
  const fuelCap = opts.fuelCapacityKg ?? 110;

  const canvas = makeCanvas(pw, ph);
  canvas.style.display = 'block';
  const ctx = canvas.getContext('2d', { alpha: false }) as C;

  // ---- static layers
  const back = makeCanvas(pw, ph);
  const front = makeCanvas(pw, ph);
  {
    const b = back.getContext('2d') as C;
    b.scale(res, res);
    panelBackground(b);
    for (const k of ['asi', 'ai', 'alt', 'tc', 'dg', 'vsi', 'tach', 'oil', 'fuel'] as const) g(b, POS[k], () => mount(b, G, F, k.length));
    g(b, POS.asi, () => asiStatic(b));
    g(b, POS.alt, () => altStatic(b));
    g(b, POS.tc, () => tcStatic(b));
    g(b, POS.vsi, () => vsiStatic(b));
    g(b, POS.tach, () => tachStatic(b));
    g(b, POS.oil, () => oilStatic(b));
    g(b, POS.fuel, () => fuelStatic(b));
    g(b, POS.cluster, () => clusterStatic(b));
    stripStatic(b);

    const f = front.getContext('2d') as C;
    f.scale(res, res);
    for (const k of ['asi', 'ai', 'alt', 'tc', 'dg', 'vsi', 'tach', 'oil', 'fuel'] as const) {
      g(f, POS[k], () => {
        if (k === 'ai') aiFront(f);
        if (k === 'dg') dgFront(f);
        glass(f, F);
      });
    }
    g(f, POS.cluster, () => {
      for (const m of [MINI.egt, MINI.mp, MINI.amp]) g(f, m, () => glass(f, MINI.F));
    });
    compassFront(f);
  }

  // ---- dynamic state
  const sp = {
    ias: new Spring(0, 9, 0.95), alt: new Spring(0, 7, 1.0), vs: new Spring(0, 1.9, 1.0),
    pitch: new Spring(0, 16, 0.85), roll: new Spring(0, 14, 0.85), hdg: new AngleSpring(0, 9, 0.95),
    turn: new Spring(0, 6, 0.75), slip: new Spring(0, 5.5, 0.4), rpm: new Spring(0, 8, 0.8),
    mp: new Spring(0, 7, 0.9), oilP: new Spring(0, 3.5, 0.9), fuel: new Spring(0.5, 2.2, 1.0),
    amps: new Spring(0, 4, 0.8), comp: new AngleSpring(0, 3.2, 0.42), flaps: new Spring(0, 7, 1.0),
  };
  const th = { oilT: 60, egt: 60 };
  let baro = opts.baroInHg ?? STD_BARO_INHG;
  let first = true;
  let visible = true;
  let lastDraw = -Infinity;
  let lastWall = 0;
  let tAcc = 0;
  let frame = 0;
  let hours = HOURS_BASE;

  type Vals = {
    ias: number; alt: number; vs: number; pitch: number; roll: number; hdg: number; turn: number; slip: number;
    rpm: number; mp: number; oilT: number; oilP: number; egt: number; amps: number; volts: number; ff: number;
    fuel: number; flaps: number; comp: number; stall: boolean; over: boolean; low: boolean; tas: number;
  };
  let vals: Vals | null = null;

  function advance(dt: number, d: FlightData, s: AircraftState): void {
    const et = engineTargets(d, s, s.time);
    const kt = d.ias * MS_TO_KT;
    const altFt = indicatedAltitudeFt(d.altitudeMSL, baro);
    const vsFpm = d.verticalSpeed * MS_TO_FPM;
    const hdgDeg = wrap360((d.heading * 180) / Math.PI);
    const fuelFrac = clamp(s.fuelKg / fuelCap, 0, 1);
    const vib = s.engineRunning ? (Math.random() - 0.5) * 18 * clamp(d.rpm / 2700, 0, 1) : 0;
    if (first) {
      sp.ias.snap(kt); sp.alt.snap(altFt); sp.vs.snap(vsFpm); sp.pitch.snap(d.pitch * 57.2958); sp.roll.snap(d.roll * 57.2958);
      sp.hdg.snap(hdgDeg); sp.turn.snap(turnTiltDeg(d.turnRate)); sp.slip.snap(d.slipBall); sp.rpm.snap(d.rpm);
      sp.mp.snap(et.mpInHg); sp.oilP.snap(et.oilPressPsi); sp.fuel.snap(fuelFrac); sp.amps.snap(et.amps); sp.comp.snap(hdgDeg); sp.flaps.snap(s.flapsActual * 30);
      // an engine that is already running at first sight starts part-way warmed up
      th.oilT = s.engineRunning && d.rpm > 300 ? 60 + (et.oilTempF - 60) * 0.8 : et.oilTempF;
      th.egt = et.egtF;
      first = false;
    }
    th.oilT = lag(th.oilT, et.oilTempF, dt, 75);
    th.egt = lag(th.egt, et.egtF, dt, 5);
    hours += (s.engineRunning ? dt : 0) / 3600;
    vals = {
      ias: sp.ias.step(kt, dt), alt: sp.alt.step(altFt, dt), vs: sp.vs.step(clamp(vsFpm, -2400, 2400), dt),
      pitch: sp.pitch.step((d.pitch * 180) / Math.PI, dt), roll: sp.roll.step((d.roll * 180) / Math.PI, dt),
      hdg: sp.hdg.stepAngle(hdgDeg, dt), turn: sp.turn.step(turnTiltDeg(d.turnRate), dt),
      slip: sp.slip.step(clamp(d.slipBall, -1, 1), dt), rpm: sp.rpm.step(d.rpm, dt) + vib,
      mp: sp.mp.step(et.mpInHg, dt), oilT: th.oilT, oilP: sp.oilP.step(et.oilPressPsi, dt) + vib * 0.03, egt: th.egt,
      amps: sp.amps.step(et.amps, dt), volts: et.volts, ff: et.fuelFlowGph, fuel: sp.fuel.step(fuelFrac, dt),
      flaps: sp.flaps.step(s.flapsActual * 30, dt), comp: sp.comp.stepAngle(hdgDeg, dt),
      stall: stallWarning(d, s), over: overspeedWarning(d), low: fuelFrac < 0.1, tas: d.tas * MS_TO_KT,
    };
  }

  function draw(): void {
    const v = vals;
    if (!v) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(back, 0, 0);
    ctx.setTransform(res, 0, 0, res, 0, 0);
    g(ctx, POS.asi, () => asiDyn(ctx, v.ias));
    g(ctx, POS.ai, () => aiDyn(ctx, v.pitch, v.roll));
    g(ctx, POS.alt, () => altDyn(ctx, v.alt, baro));
    g(ctx, POS.tc, () => tcDyn(ctx, v.turn, v.slip));
    g(ctx, POS.dg, () => dgDyn(ctx, v.hdg));
    g(ctx, POS.vsi, () => vsiDyn(ctx, v.vs));
    g(ctx, POS.tach, () => tachDyn(ctx, v.rpm, hours));
    g(ctx, POS.oil, () => oilDyn(ctx, v.oilT, v.oilP));
    g(ctx, POS.fuel, () => fuelDyn(ctx, v.fuel, v.fuel));
    g(ctx, POS.cluster, () => clusterDyn(ctx, { egt: v.egt, mp: v.mp, amps: v.amps, ffGph: v.ff, volts: v.volts, tasKt: v.tas }));
    compassDyn(ctx, v.comp);
    lampsDyn(ctx, [v.stall, v.over, v.low], tAcc);
    flapsDyn(ctx, v.flaps);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(front, 0, 0);
    frame++;
    api.onRedraw?.();
  }

  const api: InstrumentPanel = {
    canvas,
    onRedraw: null,
    get frame() { return frame; },
    get visible() { return visible; },
    get baro() { return baro; },
    set baro(v: number) { baro = clamp(v, 28.1, 31.0); },
    setBaro(v) { baro = clamp(v, 28.1, 31.0); },
    adjustBaro(dv) { baro = clamp(Math.round((baro + dv) * 100) / 100, 28.1, 31.0); },
    setVisible(v) {
      visible = v;
      if (parent) canvas.style.display = v ? 'block' : 'none';
      if (v) lastDraw = -Infinity;
    },
    update(d, s, dtOverride) {
      if (!visible) return;
      const now = performance.now();
      if (dtOverride === undefined) {
        if (now - lastDraw < 1000 / maxHz - 1) return;
        const dt = lastWall ? clamp((now - lastWall) / 1000, 0.001, 0.15) : 1 / maxHz;
        lastWall = now;
        lastDraw = now;
        tAcc += dt;
        advance(dt, d, s);
      } else {
        lastWall = now;
        lastDraw = now;
        tAcc += dtOverride;
        advance(dtOverride, d, s);
      }
      draw();
    },
    dispose() {
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('pointerdown', onPointer);
      canvas.remove();
    },
  };

  // ---- overlay mode + altimeter interaction
  const toLogical = (e: MouseEvent): { x: number; y: number } => {
    const r = canvas.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * PANEL_W, y: ((e.clientY - r.top) / r.height) * PANEL_H };
  };
  const overAlt = (p: { x: number; y: number }) => Math.hypot(p.x - POS.alt.x, p.y - POS.alt.y) < G + 8;
  const onWheel = (e: WheelEvent) => {
    if (!overAlt(toLogical(e))) return;
    e.preventDefault();
    api.adjustBaro(e.deltaY < 0 ? 0.01 : -0.01);
  };
  const onPointer = (e: PointerEvent) => {
    const p = toLogical(e);
    const kx = POS.alt.x - G * 0.76, ky = POS.alt.y + G * 0.76;
    if (Math.hypot(p.x - kx, p.y - ky) < 26) {
      e.preventDefault();
      api.adjustBaro(p.x < kx ? -0.01 : 0.01);
    } else if (overAlt(p)) {
      api.adjustBaro(p.x < POS.alt.x ? -0.01 : 0.01);
    }
  };
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('pointerdown', onPointer);

  if (parent) {
    const s = canvas.style;
    s.position = 'absolute';
    s.left = '50%';
    s.bottom = '10px';
    s.transform = 'translateX(-50%)';
    s.width = opts.cssWidth ?? 'min(78vw, 1000px)';
    s.height = 'auto';
    s.aspectRatio = String(PANEL_ASPECT);
    s.borderRadius = '10px';
    s.boxShadow = '0 8px 30px rgba(0,0,0,0.55)';
    s.pointerEvents = 'auto';
    s.touchAction = 'none';
    parent.appendChild(canvas);
  }
  return api;
}
