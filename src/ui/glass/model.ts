/** Shared per-frame display model: derived, lightly filtered values every glass screen draws from. */
import type { AircraftState, AutopilotState, ControlInputs, FlightData, TerrainProvider } from '../../contract';
import type { AircraftInfo } from '../../aircraft/catalog';
import { angleDiffDeg, clamp, lag, wrap360 } from '../dynamics';
import { M_TO_FT, MS_TO_FPM, MS_TO_KT } from '../warnings';
import { indicatedAltitudeFt } from '../scales';
import {
  Alerts, DEFAULT_AP, EngineView, Message, SpeedLimits, buildMessages, computeAlerts, engineViews, masterLevel, speedLimits,
} from './logic';

export interface AirportRef { id: string; name: string; x: number; z: number; headingRad: number; lengthM: number }

export interface BaroState { std: boolean; hpa: number }

export class GlassModel {
  d!: FlightData;
  s!: AircraftState;
  ap: AutopilotState = DEFAULT_AP;
  lim!: SpeedLimits;
  alerts!: Alerts;
  engines: EngineView[] = [];
  msgs: Message[] = [];
  master: 'warning' | 'caution' | null = null;
  controls: ControlInputs | null = null;

  // primary flight values
  ias = 0; trend = 0; gs = 0; tas = 0; mach = 0;
  alt = 0; vs = 0; pitch = 0; roll = 0; hdg = 0; trk = 0; slip = 0; aoaMarginDeg: number | null = null;
  agl = 0; ra: number | null = null; fpa = 0; drift = 0;
  alphaLimited = false;
  gear = 1; flapsDeg = 0; flaps = 0; slats = 0; speedbrake = 0; reverser = 0; fuel = 0;
  fdPitchDeg = 0; fdRollDeg = 0;
  windFrom = 0; windSpd = 0;
  time = 0; flash = false; flashFast = false;
  baro: BaroState = { std: false, hpa: 1013 };
  terrainAhead: null | 'caution' | 'warning' = null;
  /** landing configuration near an airport: terrain display is desensitised (TAWS-style inhibit) */
  landingMode = false;
  apOffAge = Infinity;
  /** timestamp (model time) of the last change of each FMA cell */
  fmaChanged = { speed: -99, vert: -99, lat: -99, appr: -99 };
  private fmaPrev = { speed: '', vert: '', lat: '', appr: '' };
  private prevIas = 0;
  private trendF = 0;
  private vsF = 0;
  private first = true;
  private prevAp = false;
  private lastTerrainCheck = -99;
  private egtF: number[] = [];
  /** low-passed engine gauges (needles) */
  gauges: { n1: number; n2: number; egt: number; ff: number; torque: number; oilP: number; oilT: number }[] = [];

  constructor(readonly info: AircraftInfo, private terrain?: TerrainProvider, public airports: AirportRef[] = []) {}

  get turboprop(): boolean { return this.info.engineKind === 'turboprop'; }
  get nEng(): number { return this.info.engines; }

  update(d: FlightData, s: AircraftState, dt: number): void {
    this.d = d; this.s = s;
    this.time += dt;
    this.flash = (this.time % 1) < 0.5;
    this.flashFast = (this.time % 0.5) < 0.25;
    const kt = d.ias * MS_TO_KT;
    const vsRaw = d.verticalSpeed * MS_TO_FPM;
    if (this.first) { this.prevIas = kt; this.vsF = vsRaw; }
    this.ap = s.autopilot ?? DEFAULT_AP;
    this.lim = speedLimits(this.info, d);
    this.ias = kt;
    // trend = predicted speed change in 10 s from a low-passed acceleration
    const acc = dt > 0 ? (kt - this.prevIas) / dt : 0;
    this.trendF = lag(this.trendF, clamp(acc, -8, 8), dt, 1.2);
    this.trend = this.trendF * 10;
    this.prevIas = kt;
    this.gs = d.groundSpeed * MS_TO_KT; this.tas = d.tas * MS_TO_KT; this.mach = d.mach;
    const baroInHg = this.baro.std ? 29.92 : this.baro.hpa / 33.8639;
    this.alt = indicatedAltitudeFt(d.altitudeMSL, baroInHg);
    this.vsF = lag(this.vsF, vsRaw, dt, 0.35);
    this.vs = this.vsF;
    this.pitch = (d.pitch * 180) / Math.PI; this.roll = (d.roll * 180) / Math.PI;
    this.hdg = wrap360((d.heading * 180) / Math.PI);
    this.trk = wrap360((((d.groundTrack ?? d.heading) as number) * 180) / Math.PI);
    this.drift = this.gs > 20 ? angleDiffDeg(this.hdg, this.trk) : 0;
    this.slip = clamp(d.slipBall, -1, 1);
    this.aoaMarginDeg = d.aoaBracketMarginRad !== undefined ? (d.aoaBracketMarginRad * 180) / Math.PI : null;
    this.agl = d.altitudeAGL * M_TO_FT;
    this.ra = (d.radioAltitudeM ?? d.altitudeAGL) * M_TO_FT;
    if (this.ra > 2500) this.ra = null;
    this.fpa = this.gs > 20 ? (Math.atan2(d.verticalSpeed, Math.max(1, d.groundSpeed)) * 180) / Math.PI : 0;
    this.gear = s.gear ?? d.gearPos ?? 1;
    const maxFlap = this.info.flapDetentsDeg[this.info.flapDetentsDeg.length - 1] ?? 0;
    this.flaps = s.flapsActual;
    this.flapsDeg = d.flapsDeg ?? s.flapsActual * maxFlap;
    this.slats = s.slatsActual ?? 0;
    this.speedbrake = s.speedbrake ?? d.speedbrake ?? 0;
    this.reverser = s.reverser ?? 0;
    this.fuel = s.fuelKg;
    this.fdPitchDeg = (this.ap.fdPitch * 180) / Math.PI;
    this.fdRollDeg = (this.ap.fdRoll * 180) / Math.PI;
    this.windFrom = d.windFromDeg ?? 0; this.windSpd = d.windSpeedKt ?? 0;

    // engines (+ filtered needles)
    this.engines = engineViews(d, s, this.info);
    this.engines.forEach((e, i) => {
      const g = this.gauges[i] ?? (this.gauges[i] = { n1: e.n1, n2: e.n2, egt: e.egt, ff: e.ff, torque: e.torque, oilP: e.oilP, oilT: e.oilT });
      if (this.first) { Object.assign(g, { n1: e.n1, n2: e.n2, egt: e.egt, ff: e.ff, torque: e.torque, oilP: e.oilP, oilT: e.oilT }); }
      g.n1 = lag(g.n1, e.n1, dt, 0.18); g.n2 = lag(g.n2, e.n2, dt, 0.18); g.egt = lag(g.egt, e.egt, dt, 0.8);
      g.ff = lag(g.ff, e.ff, dt, 0.4); g.torque = lag(g.torque, e.torque, dt, 0.2);
      g.oilP = lag(g.oilP, e.oilP, dt, 0.6); g.oilT = lag(g.oilT, e.oilT, dt, 3);
    });

    // autopilot disconnect timer + FMA change tracking
    if (this.prevAp && !this.ap.ap) this.apOffAge = 0;
    else this.apOffAge += dt;
    this.prevAp = this.ap.ap;
    const cells = {
      speed: this.ap.speedMode + (this.ap.athr ? '+' : ''), vert: this.ap.vertical, lat: this.ap.lateral,
      appr: this.ap.lateral === 'LOC' || this.ap.vertical === 'GS' ? 'A' : '',
    };
    for (const k of ['speed', 'vert', 'lat', 'appr'] as const) {
      if (this.fmaPrev[k] !== cells[k]) { if (!this.first) this.fmaChanged[k] = this.time; this.fmaPrev[k] = cells[k]; }
    }

    this.landingMode = this.gear > 0.9 && this.agl < 3000 && this.airports.some((a) => Math.hypot(a.x - s.position.x, a.z - s.position.z) < 14000);
    // terrain look-ahead (only a few Hz)
    if (this.terrain && this.time - this.lastTerrainCheck > 0.5) { this.lastTerrainCheck = this.time; this.terrainAhead = this.checkTerrainAhead(d, s); }
    this.alerts = computeAlerts(d, s, this.info, this.terrainAhead);
    this.msgs = buildMessages({ d, s, info: this.info, alerts: this.alerts, controls: this.controls, engines: this.engines, apOffAge: this.apOffAge });
    this.master = masterLevel(this.msgs);
    this.first = false;
  }

  private checkTerrainAhead(d: FlightData, s: AircraftState): null | 'caution' | 'warning' {
    if (!this.terrain || s.onGround || d.groundSpeed < 40 || s.crashed) return null;
    const altM = d.altitudeMSL;
    const agl = d.altitudeAGL;
    if (agl < 15) return null;
    // landing inhibit: gear down, low, close to an airport
    const nearApt = this.airports.some((a) => Math.hypot(a.x - s.position.x, a.z - s.position.z) < 9000);
    if (nearApt && this.gear > 0.9 && agl < 450) return null;
    const trk = (this.trk * Math.PI) / 180;
    const ex = Math.sin(trk), ez = -Math.cos(trk); // world +x east, -z north
    let worst: null | 'caution' | 'warning' = null;
    for (const t of [4, 8, 12, 18, 25, 35]) {
      const dist = d.groundSpeed * t;
      const h = this.terrain.heightAt(s.position.x + ex * dist, s.position.z + ez * dist);
      const climbAlt = altM + Math.max(0, d.verticalSpeed) * t; // optimistic: keeps climbing
      const clearance = climbAlt - h;
      if (t <= 12 && clearance < 30) return 'warning';
      if (t <= 35 && clearance < 90) worst = 'caution';
    }
    return worst;
  }

  get ndPos(): { x: number; z: number } { return { x: this.s.position.x, z: this.s.position.z }; }
}
