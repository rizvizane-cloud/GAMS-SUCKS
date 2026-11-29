/**
 * Glass-cockpit displays for the airliners: PFD, ND (with terrain relief), EICAS / systems page, FCU, standby.
 * Every screen is an HTMLCanvasElement sized per SCREEN_PIXELS (DPR independent) that the renderer maps onto the
 * cockpit display meshes (or that createGlassOverlay docks as a 2D panel). All drawing is procedural canvas 2D.
 */
import type { AircraftState, ControlInputs, FlightData, TerrainProvider } from '../../contract';
import { AircraftId, SCREEN_PIXELS, ScreenName, aircraftInfo } from '../../aircraft/catalog';
import { GlassModel } from './model';
import type { AirportRef } from './model';
import { drawPfd } from './pfd';
import { NdMode, NdState, drawNd, ndMapRows } from './nd';
import { drawEcam, drawEicas } from './eicas';
import { drawFcu, drawStandby } from './fcu';
import { TerrainMap } from './terrainMap';
import { RANGES_NM } from './logic';
import { clamp } from '../dynamics';

export type { AirportRef } from './model';

export interface GlassOptions {
  terrain?: TerrainProvider;
  airports?: AirportRef[];
  /** Override the screens to create (default: the catalog list of the aircraft). */
  screens?: ScreenName[];
}

export interface GlassDisplays {
  canvases: Partial<Record<ScreenName, HTMLCanvasElement>>;
  /** Feed the latest data; screens redraw themselves at 10-25 Hz (pass the real frame dt). */
  update(d: FlightData, s: AircraftState, dt: number): void;
  /** Called after a screen has been repainted (renderer sets texture.needsUpdate here). */
  onRedraw: ((name: ScreenName) => void) | null;
  /** Barometric setting: hPa number, or 'std' for 1013.25 / flight-level mode. */
  setBaro(v: number | 'std'): void;
  /** One click = 1 hPa; leaves STD mode. */
  adjustBaro(clicks: number): void;
  toggleStd(): void;
  readonly baroHpa: number;
  readonly baroStd: boolean;
  /** Optional: pilot control inputs, so brakes / autobrake / armed speedbrake / engine cut-offs show on EICAS. */
  setControls(c: ControlInputs): void;
  setNdRange(nm: number): void;
  /** Cycle 10 -> 20 -> 40 -> 80 nm; returns the new range. */
  cycleNdRange(): number;
  readonly ndRange: number;
  setNdMode(m: NdMode): void;
  toggleNdMode(): NdMode;
  readonly ndMode: NdMode;
  setTerrainOverlay(on: boolean): void;
  setAirports(a: AirportRef[]): void;
  readonly id: AircraftId;
  readonly model: GlassModel;
  /** Repaint every screen on the next update (e.g. after a mode change). */
  invalidate(): void;
  dispose(): void;
}

interface Screen {
  name: ScreenName;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  period: number;
  due: number;
  draw(ctx: CanvasRenderingContext2D): void;
}

export function createGlassDisplays(id: AircraftId, opts: GlassOptions = {}): GlassDisplays {
  const info = aircraftInfo(id);
  const names: ScreenName[] = opts.screens ?? info.screens;
  let airports: AirportRef[] = opts.airports ?? [];
  const model = new GlassModel(info, opts.terrain, airports);
  const nd: NdState = { mode: 'arc', rangeNm: 20, terrain: !!opts.terrain };
  const tmap = new TerrainMap(opts.terrain);
  const canvases: Partial<Record<ScreenName, HTMLCanvasElement>> = {};
  const screens: Screen[] = [];
  const mirrors: [ScreenName, ScreenName][] = [];
  let lastNd = { x: 1e9, z: 1e9, h: 0, a: 0, r: 0, mode: '' };

  const make = (name: ScreenName): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } => {
    const [w, h] = SCREEN_PIXELS[name];
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    canvas.dataset.screen = name;
    canvases[name] = canvas;
    return { canvas, ctx: canvas.getContext('2d', { alpha: false })! };
  };

  for (const name of names) {
    if (name === 'pfd2' && names.includes('pfd1')) { make(name); mirrors.push(['pfd1', 'pfd2']); continue; }
    if (name === 'nd2' && names.includes('nd1')) { make(name); mirrors.push(['nd1', 'nd2']); continue; }
    const { canvas, ctx } = make(name);
    let draw: (c: CanvasRenderingContext2D) => void;
    let period = 1 / 10;
    switch (name) {
      case 'pfd1': case 'pfd2': draw = (c) => drawPfd(c, model); period = 1 / 25; break;
      case 'nd1': case 'nd2':
        draw = (c) => {
          if (nd.terrain && opts.terrain && !model.s.onGround) {
            const p = model.s.position, h = model.d.heading, a = model.d.altitudeMSL;
            const moved = Math.hypot(p.x - lastNd.x, p.z - lastNd.z) > (nd.rangeNm * 1852) / 90 || Math.abs(h - lastNd.h) > 0.012 || Math.abs(a - lastNd.a) > 25 || lastNd.r !== nd.rangeNm || lastNd.mode !== nd.mode;
            if (moved || tmap.pending > 0) {
              tmap.build(p.x, p.z, h, a, model.agl, nd.rangeNm, ndMapRows(nd.mode), model.landingMode);
              lastNd = { x: p.x, z: p.z, h, a, r: nd.rangeNm, mode: nd.mode };
            }
          }
          drawNd(c, model, nd, tmap, airports);
        };
        period = 1 / 20; break;
      case 'eicas': draw = (c) => drawEicas(c, model); break;
      case 'ecam': draw = (c) => drawEcam(c, model); break;
      case 'fcu': draw = (c) => drawFcu(c, model); break;
      case 'standby': draw = (c) => drawStandby(c, model); period = 1 / 15; break;
      default: draw = () => undefined;
    }
    screens.push({ name, canvas, ctx, period, due: 0, draw });
  }

  let acc = 0;
  let clock = 0;
  let started = false;
  let force = true;
  let last: { d: FlightData; s: AircraftState } | null = null;

  const paint = (sc: Screen): void => {
    sc.draw(sc.ctx);
    for (const [src, dst] of mirrors) {
      if (src === sc.name) { const dc = canvases[dst]!.getContext('2d')!; dc.drawImage(sc.canvas, 0, 0); api.onRedraw?.(dst); }
    }
    api.onRedraw?.(sc.name);
  };

  const api: GlassDisplays = {
    canvases,
    onRedraw: null,
    id,
    model,
    get baroHpa() { return model.baro.hpa; },
    get baroStd() { return model.baro.std; },
    get ndRange() { return nd.rangeNm; },
    get ndMode() { return nd.mode; },
    setBaro(v) { if (v === 'std') model.baro.std = true; else { model.baro.std = false; model.baro.hpa = clamp(v, 940, 1060); } force = true; },
    adjustBaro(c) { model.baro.std = false; model.baro.hpa = clamp(Math.round(model.baro.hpa + c), 940, 1060); force = true; },
    toggleStd() { model.baro.std = !model.baro.std; force = true; },
    setControls(c) { model.controls = c; },
    setNdRange(nm) { nd.rangeNm = RANGES_NM.reduce((b, r) => (Math.abs(r - nm) < Math.abs(b - nm) ? r : b), 10 as number); force = true; },
    cycleNdRange() { const i = RANGES_NM.indexOf(nd.rangeNm as 10); nd.rangeNm = RANGES_NM[(i + 1) % RANGES_NM.length]; force = true; return nd.rangeNm; },
    setNdMode(m) { nd.mode = m; force = true; },
    toggleNdMode() { nd.mode = nd.mode === 'arc' ? 'rose' : 'arc'; force = true; return nd.mode; },
    setTerrainOverlay(on) { nd.terrain = on && !!opts.terrain; force = true; },
    setAirports(a) { airports = a; model.airports = a; },
    invalidate() { force = true; },
    update(d, s, dt) {
      if (!screens.length) return;
      last = { d, s };
      acc += Math.max(0, Math.min(dt, 0.25));
      clock += Math.max(0, Math.min(dt, 0.25));
      model.update(d, s, started ? acc : 1 / 30);
      acc = 0;
      for (const sc of screens) {
        if (!started || force || clock >= sc.due) {
          paint(sc);
          // accumulate the period (average rate = 1 / period) but never fall more than one period behind
          sc.due = started ? Math.max(sc.due + sc.period, clock - sc.period * 0.5) : clock + sc.period * (0.3 + 0.7 * (screens.indexOf(sc) / screens.length));
        }
      }
      started = true;
      force = false;
    },
    dispose() {
      for (const c of Object.values(canvases)) c?.remove();
      screens.length = 0;
      api.onRedraw = null;
      void last;
    },
  };
  return api;
}
