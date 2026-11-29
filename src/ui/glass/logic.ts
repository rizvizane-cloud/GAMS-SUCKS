/**
 * Pure (DOM-free, unit-tested) logic behind the glass-cockpit displays: tape geometry, flight-director bars,
 * mode annunciator text, GPWS-style alerts, terrain colour classes, engine/system messages, turboprop torque.
 */
import type { AircraftState, AutopilotState, ControlInputs, EngineState, FlightData } from '../../contract';
import type { AircraftInfo } from '../../aircraft/catalog';
import { clamp, wrap360 } from '../dynamics';
import { M_TO_FT, MS_TO_FPM, MS_TO_KT } from '../warnings';

export const NM = 1852;
export const RANGES_NM = [10, 20, 40, 80] as const;

export const DEFAULT_AP: AutopilotState = {
  ap: false, fd: false, athr: false, lateral: 'OFF', vertical: 'OFF', speedMode: 'OFF',
  targetSpeedKt: 0, targetMach: 0, targetHeadingDeg: 0, targetAltitudeFt: 0, targetVsFpm: 0, fdRoll: 0, fdPitch: 0,
};

/* ------------------------------------------------------------------ limits */
export interface SpeedLimits { vmo: number; mmo: number | null; vfe: number; vle: number; vls: number; vs: number }
export function speedLimits(info: AircraftInfo, d: FlightData): SpeedLimits {
  const vs = d.vsKt ?? info.vs1;
  return {
    vmo: d.vmoKt ?? info.vmo,
    mmo: d.mmo ?? info.mmo ?? null,
    vfe: info.vfe, vle: info.vle,
    vls: d.vlsKt ?? Math.round(vs * 1.13),
    vs,
  };
}

/* ------------------------------------------------------------------ tape / scale geometry */
/** Screen y of a tape value (higher value = higher on screen). */
export function tapeY(v: number, cur: number, ppu: number, cy: number): number {
  return cy - (v - cur) * ppu;
}

/** Vertical-speed scale: piecewise-linear, compressed towards the ends. Returns pixels above (+) / below (-) the zero line. */
const VS_PTS: [number, number][] = [[0, 0], [500, 36], [1000, 72], [2000, 132], [4000, 190], [6000, 226]];
export function vsScalePx(fpm: number): number {
  const a = Math.min(Math.abs(fpm), 6000);
  let px = VS_PTS[VS_PTS.length - 1][1];
  for (let i = 1; i < VS_PTS.length; i++) {
    const [v0, p0] = VS_PTS[i - 1], [v1, p1] = VS_PTS[i];
    if (a <= v1) { px = p0 + ((a - v0) / (v1 - v0)) * (p1 - p0); break; }
  }
  return Math.sign(fpm) * px;
}

/** Flight-director bar offsets (screen px from the aircraft symbol; +x right, +y down). */
export function fdBarOffsets(pitchDeg: number, rollDeg: number, fdPitchDeg: number, fdRollDeg: number, ppd: number, bankGain = 3.2): { dx: number; dy: number } {
  return {
    dy: clamp(-(fdPitchDeg - pitchDeg) * ppd, -120, 120),
    dx: clamp((fdRollDeg - rollDeg) * bankGain, -120, 120),
  };
}

/** Indicated target speed (kt) for the speed-tape bug; converts a Mach target using the current speed of sound. */
export function targetSpeedKt(ap: AutopilotState, d: FlightData): number | null {
  if (ap.speedMode === 'SPEED' || ap.speedMode === 'THR') return ap.targetSpeedKt > 0 ? ap.targetSpeedKt : null;
  if (ap.speedMode === 'MACH' && ap.targetMach > 0 && d.mach > 0.05 && d.tas > 1) {
    const a = d.tas / d.mach;
    return (d.ias * MS_TO_KT * (ap.targetMach * a)) / d.tas;
  }
  return null;
}

/** Terrain-awareness colour class from clearance below the aircraft (ft, + = terrain below). 0 none, 1 light green, 2 green, 3 amber, 4 red. */
export type TerrainClass = 0 | 1 | 2 | 3 | 4;
export function terrainClass(clearanceFt: number): TerrainClass {
  if (clearanceFt < 200) return 4;
  if (clearanceFt < 1000) return 3;
  if (clearanceFt < 2000) return 2;
  if (clearanceFt < 3000) return 1;
  return 0;
}
/** Near the ground the display "inhibits" (shifts the thresholds) so a flat airfield does not paint red. */
export function terrainInhibitFt(aglFt: number): number {
  return clamp(900 - aglFt * 1.5, 0, 900);
}

/** World offset -> heading-up display coordinates. dx east, dn north (m). Returns forward / right (m). */
export function toHeadingUp(dxEast: number, dnNorth: number, headingRad: number): { fwd: number; right: number } {
  const sh = Math.sin(headingRad), ch = Math.cos(headingRad);
  return { fwd: dxEast * sh + dnNorth * ch, right: dxEast * ch - dnNorth * sh };
}

/* ------------------------------------------------------------------ flight-mode annunciator */
export interface FmaCell { text: string; sub: string; color: 'green' | 'cyan' | 'magenta' | 'white' | 'amber' }
export function fmaCells(ap: AutopilotState | undefined): { speed: FmaCell; vert: FmaCell; lat: FmaCell; appr: FmaCell; status: { ap: boolean; fd: boolean; athr: boolean } } {
  const a = ap ?? DEFAULT_AP;
  const none: FmaCell = { text: '', sub: '', color: 'green' };
  const speed: FmaCell = a.speedMode === 'SPEED' ? { text: 'SPEED', sub: String(Math.round(a.targetSpeedKt)), color: 'green' }
    : a.speedMode === 'MACH' ? { text: 'MACH', sub: '.' + String(Math.round(a.targetMach * 1000)).padStart(3, '0'), color: 'green' }
    : a.speedMode === 'THR' ? { text: a.athr ? 'THR' : 'MAN', sub: a.vertical === 'DES' ? 'IDLE' : a.vertical === 'TOGA' ? '' : 'CLB', color: 'green' } : { ...none };
  const vertMap: Record<AutopilotState['vertical'], string> = { ALT: 'ALT', VS: 'V/S', FPA: 'FPA', CLB: 'CLB', DES: 'DES', LEVEL: 'LEVEL', GS: 'G/S', FLARE: 'FLARE', TOGA: 'TOGA', OFF: '' };
  const vert: FmaCell = { text: vertMap[a.vertical], sub: a.vertical === 'VS' ? (a.targetVsFpm > 0 ? '+' : '') + Math.round(a.targetVsFpm) : a.vertical === 'ALT' ? String(Math.round(a.targetAltitudeFt)) : '', color: a.vertical === 'ALT' ? 'cyan' : 'green' };
  if (a.vertical === 'ALT') vert.color = 'green';
  const latMap: Record<AutopilotState['lateral'], string> = { HDG: 'HDG', NAV: 'NAV', LOC: 'LOC', TRK: 'TRK', ROLLOUT: 'ROLL OUT', WINGS: 'WINGS LVL', OFF: '' };
  const lat: FmaCell = { text: latMap[a.lateral], sub: a.lateral === 'HDG' || a.lateral === 'TRK' ? String(Math.round(wrap360(a.targetHeadingDeg))).padStart(3, '0') : '', color: 'green' };
  const ils = a.lateral === 'LOC' || a.vertical === 'GS' || a.vertical === 'FLARE' || a.lateral === 'ROLLOUT';
  const appr: FmaCell = ils ? { text: a.vertical === 'GS' && a.lateral === 'LOC' ? 'ILS' : a.vertical === 'GS' ? 'G/S' : a.lateral === 'LOC' ? 'LOC' : 'LAND', sub: 'APPR', color: 'magenta' } : { ...none };
  return { speed, vert, lat, appr, status: { ap: a.ap, fd: a.fd, athr: a.athr } };
}

/* ------------------------------------------------------------------ engines */
export interface EngineView {
  running: boolean; failed: boolean; n1: number; n2: number; egt: number; ff: number; thrust: number;
  oilP: number; oilT: number; vib: number; torque: number;
}
/** Rated fuel flow (kg/h) of one turboprop at full power (sfc ~0.285 kg/kWh). */
export function turbopropRatedFlowKgH(info: AircraftInfo): number {
  return ((info.enginePowerW ?? 1.9e6) / 1000) * 0.285;
}
/** Torque % for a turboprop, taken from fuel flow (power ~ fuel flow). */
export function turbopropTorquePct(ffKgH: number, info: AircraftInfo): number {
  const idle = 0.12;
  const f = ffKgH / turbopropRatedFlowKgH(info);
  return clamp(((f - idle * 0.6) / (1 - idle * 0.6)) * 100, 0, 125);
}

export function engineViews(d: FlightData, s: AircraftState, info: AircraftInfo): EngineView[] {
  const out: EngineView[] = [];
  for (let i = 0; i < info.engines; i++) {
    const e: EngineState | undefined = s.engines?.[i];
    const n1 = e ? e.n1 : d.n1?.[i] ?? (i === 0 ? (d.rpm / 2700) * 100 : 0);
    const ff = e ? e.fuelFlowKgH : i === 0 ? d.fuelFlowKgPerHour : 0;
    const egt = e ? e.egtC : d.egtC?.[i] ?? 15;
    const running = e ? e.running : s.engineRunning;
    out.push({
      running, failed: !!e?.failed, n1, n2: e?.n2 ?? n1 * 0.9 + (running ? 8 : 0), egt, ff, thrust: e?.thrustN ?? 0,
      oilP: e?.oilPressPsi ?? (running ? 38 + n1 * 0.2 : 0), oilT: e?.oilTempC ?? (running ? 60 + n1 * 0.6 : 15), vib: e?.vibration ?? (running ? 0.3 + n1 * 0.01 : 0),
      torque: info.engineKind === 'turboprop' ? turbopropTorquePct(ff, info) : 0,
    });
  }
  return out;
}

/* ------------------------------------------------------------------ alerts (shared by display + audio) */
export type Gpws = null | 'SINK RATE' | 'PULL UP' | 'TERRAIN' | 'TOO LOW GEAR' | 'TOO LOW FLAPS';
export interface Alerts {
  stall: boolean; overspeed: boolean; flapOverspeed: boolean; gearOverspeed: boolean;
  gearWarning: boolean; gpws: Gpws; takeoffConfig: boolean;
}
export const NO_ALERTS: Alerts = { stall: false, overspeed: false, flapOverspeed: false, gearOverspeed: false, gearWarning: false, gpws: null, takeoffConfig: false };

/** Sink-rate boundary (fpm, positive) as a function of radio altitude (ft): alerts when descending faster. */
export function sinkRateLimitFpm(aglFt: number): number { return clamp(1000 + 1.55 * aglFt, 1000, 5000); }
export function pullUpLimitFpm(aglFt: number): number { return sinkRateLimitFpm(aglFt) * 1.35; }

export function computeAlerts(d: FlightData, s: AircraftState, info: AircraftInfo, terrainAhead: null | 'caution' | 'warning' = null): Alerts {
  if (s.crashed) return NO_ALERTS;
  const kt = d.ias * MS_TO_KT;
  const lim = speedLimits(info, d);
  const aglFt = (d.radioAltitudeM ?? d.altitudeAGL) * M_TO_FT;
  const vsFpm = d.verticalSpeed * MS_TO_FPM;
  const air = !s.onGround && aglFt > 3;
  const margin = d.aoaBracketMarginRad;
  const stall = air && (s.stalled || (margin !== undefined && margin < 0.03) || (kt < lim.vs * 0.97 && aglFt > 30));
  const overspeed = kt > lim.vmo + 3 || (lim.mmo !== null && d.mach > lim.mmo + 0.006);
  const flapDeg = d.flapsDeg ?? s.flapsActual * (info.flapDetentsDeg[info.flapDetentsDeg.length - 1] ?? 0);
  const flapOverspeed = flapDeg > 0.5 && kt > info.vfe + 4;
  const gear = s.gear ?? d.gearPos ?? 1;
  const gearOverspeed = info.retractableGear && gear > 0.05 && kt > info.vle + 4;
  const lowGearCfg = info.retractableGear && air && gear < 0.9;
  const gearWarning = lowGearCfg && aglFt < 500 && vsFpm < -100;
  let gpws: Gpws = null;
  if (air && aglFt > 30 && aglFt < 2450) {
    if (-vsFpm > pullUpLimitFpm(aglFt)) gpws = 'PULL UP';
    else if (-vsFpm > sinkRateLimitFpm(aglFt)) gpws = 'SINK RATE';
  }
  if (!gpws && terrainAhead === 'warning') gpws = 'PULL UP';
  if (!gpws && terrainAhead === 'caution') gpws = 'TERRAIN';
  if (!gpws && gearWarning && kt < 200) gpws = 'TOO LOW GEAR';
  const takeoffConfig = s.onGround && info.flapDetentsDeg.length > 1 && s.flapsActual < 0.01 && (s.engines?.[0]?.n1 ?? 0) > 80 && kt < 80;
  return { stall, overspeed, flapOverspeed, gearOverspeed, gearWarning, gpws, takeoffConfig };
}

/** Which GPWS callouts the displays show as the amber/red text. */
export function gpwsColor(g: Gpws): 'red' | 'amber' | null {
  if (!g) return null;
  return g === 'PULL UP' ? 'red' : 'amber';
}

/* ------------------------------------------------------------------ messages (EICAS) */
export type MsgLevel = 'warning' | 'caution' | 'memo' | 'info';
export interface Message { text: string; level: MsgLevel }

export interface MessageInput {
  d: FlightData; s: AircraftState; info: AircraftInfo; alerts: Alerts; controls?: ControlInputs | null;
  engines: EngineView[]; /** seconds since the autopilot was last disconnected (Infinity = never) */ apOffAge: number;
}
export function buildMessages(m: MessageInput): Message[] {
  const out: Message[] = [];
  const { d, s, info, alerts, engines } = m;
  const aglFt = (d.radioAltitudeM ?? d.altitudeAGL) * M_TO_FT;
  const kt = d.ias * MS_TO_KT;
  const cut = m.controls?.engineCut;
  engines.forEach((e, i) => {
    const n = i + 1;
    if (e.failed || (!e.running && !s.onGround && !cut?.[i])) out.push({ text: `ENG ${n} FAIL`, level: 'warning' });
    else if (cut?.[i]) out.push({ text: `ENG ${n} FUEL CUT-OFF`, level: 'caution' });
    if (e.running && e.egt > (info.engineKind === 'turbofan' ? 950 : 820)) out.push({ text: `ENG ${n} EGT HIGH`, level: 'warning' });
    if (e.running && e.oilP < 15 && e.n1 > 30) out.push({ text: `ENG ${n} OIL LO PR`, level: 'warning' });
    if (e.vib > 5) out.push({ text: `ENG ${n} HIGH VIBRATION`, level: 'caution' });
  });
  if (alerts.stall) out.push({ text: 'STALL', level: 'warning' });
  if (alerts.overspeed) out.push({ text: 'OVERSPEED', level: 'warning' });
  if (alerts.flapOverspeed) out.push({ text: 'FLAPS OVERSPEED', level: 'caution' });
  if (alerts.gearOverspeed) out.push({ text: 'L/G OVERSPEED', level: 'caution' });
  if (alerts.gearWarning) out.push({ text: 'L/G NOT DOWN', level: 'warning' });
  if (alerts.takeoffConfig) out.push({ text: 'T.O CONFIG: FLAPS', level: 'warning' });
  if (alerts.gpws === 'PULL UP' || alerts.gpws === 'SINK RATE' || alerts.gpws === 'TERRAIN') out.push({ text: `GPWS ${alerts.gpws}`, level: alerts.gpws === 'PULL UP' ? 'warning' : 'caution' });
  if (m.apOffAge < 8 && !s.autopilot?.ap) out.push({ text: 'AP OFF', level: m.apOffAge < 3 ? 'warning' : 'caution' });
  const fuelFrac = s.fuelKg / info.maxFuelKg;
  if (fuelFrac < 0.1) out.push({ text: 'FUEL LOW', level: 'caution' });
  if (!s.onGround && (s.speedbrake ?? 0) > 0.1 && (d.flapsDeg ?? 0) > 20) out.push({ text: 'SPEEDBRAKES EXTENDED', level: 'caution' });
  if ((s.reverser ?? 0) > 0.1) out.push({ text: 'REVERSERS DEPLOYED', level: 'info' });
  // memos
  if (s.onGround && kt < 90 && !s.crashed && !out.some((x) => x.level === 'warning')) {
    const c = m.controls;
    out.push({ text: c?.autobrake ? `AUTO BRK ${['', 'LO', 'MED', 'MAX'][c.autobrake]}` : 'AUTO BRK OFF', level: 'memo' });
    out.push({ text: c?.speedbrakeArmed ? 'SPLRS ARM' : 'SPLRS NOT ARMED', level: c?.speedbrakeArmed ? 'memo' : 'caution' });
    if (info.flapDetentsDeg.length > 1) out.push({ text: s.flapsActual > 0.01 ? `FLAPS ${Math.round(d.flapsDeg ?? s.flapsActual * info.flapDetentsDeg[info.flapDetentsDeg.length - 1])}` : 'FLAPS UP', level: s.flapsActual > 0.01 ? 'memo' : 'caution' });
    out.push({ text: 'T.O CONFIG NORMAL', level: 'memo' });
  } else if (!s.onGround && aglFt < 2500 && (d.verticalSpeed * MS_TO_FPM) < -200 && (s.gear ?? 1) > 0.9) {
    out.push({ text: 'LDG GEAR DN', level: 'memo' });
    out.push({ text: m.controls?.speedbrakeArmed ? 'SPLRS ARM' : 'SPLRS NOT ARMED', level: m.controls?.speedbrakeArmed ? 'memo' : 'caution' });
    out.push({ text: `FLAPS ${Math.round(d.flapsDeg ?? 0)}`, level: 'memo' });
  }
  const rank: Record<MsgLevel, number> = { warning: 0, caution: 1, info: 2, memo: 3 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}

export function masterLevel(msgs: Message[]): 'warning' | 'caution' | null {
  if (msgs.some((x) => x.level === 'warning')) return 'warning';
  if (msgs.some((x) => x.level === 'caution')) return 'caution';
  return null;
}

/* ------------------------------------------------------------------ formatting */
export const fmtHdg = (deg: number): string => String(Math.round(wrap360(deg)) % 360 || 360).padStart(3, '0');
export const fmtFt = (ft: number): string => String(Math.round(ft));
export function flapLabel(info: AircraftInfo, d: FlightData, s: AircraftState): string {
  const max = info.flapDetentsDeg[info.flapDetentsDeg.length - 1] ?? 0;
  const deg = d.flapsDeg ?? s.flapsActual * max;
  return String(Math.round(deg));
}
/** Lever-detent index nearest to a 0..1 flap position. */
export function flapDetentIndex(info: AircraftInfo, pos: number): number {
  const n = info.flapDetentsDeg.length;
  return n > 1 ? Math.round(clamp(pos, 0, 1) * (n - 1)) : 0;
}

/** Short V-speed hint for the HUD: take-off speeds on the runway, Vref on approach, limit speeds otherwise. */
export function vSpeedHint(info: AircraftInfo, d: FlightData, s: AircraftState): string {
  const kt = d.ias * MS_TO_KT;
  if (info.category === 'trainer') return '';
  const aglFt = (d.radioAltitudeM ?? d.altitudeAGL) * M_TO_FT;
  if (s.onGround && kt < info.vr + 15 && (s.engines?.[0]?.n1 ?? 0) > 50) {
    const tag = kt >= info.vr - 3 ? '  ROTATE' : kt >= info.vr - 25 ? '  >> Vr' : '';
    return `Vr ${info.vr}  V2 ${info.v2}${tag}`;
  }
  if (!s.onGround && (s.gear ?? 1) > 0.9 && aglFt < 3000 && s.flapsActual > 0.3) return `Vref ${info.vref}  Vfe ${info.vfe}`;
  if (s.onGround) return `Vref ${info.vref}`;
  const l = speedLimits(info, d);
  return `VLS ${Math.round(l.vls)}  VS ${Math.round(l.vs)}  VMO ${Math.round(l.vmo)}` + (l.mmo ? `  MMO .${Math.round(l.mmo * 100)}` : '');
}
