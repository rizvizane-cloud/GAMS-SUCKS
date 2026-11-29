/**
 * AirlinerFlightModel — 6-DOF rigid-body model shared by the transport aircraft (Corvid N200,
 * Albatross W300, Kestrel T70). Everything emerges from forces and moments:
 *
 *  - aerodynamics (airliner/aero.ts) with flaps/slats/gear/spoilers, ground effect, Mach effects
 *  - engines (airliner/engines.ts): turbofans with spool dynamics/reversers, or turboprops with
 *    governed props, propwash, beta/reverse, feathering; thrust acts at each engine position
 *  - landing gear: one spring/damper "leg" per catalog gear entry (bogies = one leg with more
 *    wheels + scrub moment), tyre friction per surface, anti-skid brakes, autobrake, steering
 *  - structure contact (belly, tail bumper, nacelles, wingtips, nose, prop discs) for scrapes/crashes
 *  - flight-control laws: fly-by-wire "normal law" (C*-style load-factor demand with auto-trim,
 *    roll-rate demand with bank hold, alpha/bank/speed/attitude protections, alpha-floor, turn
 *    coordination) or "direct law" (stick -> surfaces, q-scaled, trim, yaw damper)
 *
 * Fixed-step RK4 at 1/240 s internal sub-steps (two per 1/120 s caller step). Discrete systems
 * (surface actuators, engines, control laws) update once per sub-step. Deterministic.
 *
 * State vector y (13): 0..2 position (world), 3..5 velocity (world), 6..9 quaternion (body->world),
 * 10..12 angular velocity (contract body frame). Internally forces/moments are in AERO axes
 * (x fwd, y right, z down): p = -wz, q = wx, r = -wy.
 */
import type {
  AircraftState, ControlInputs, EngineState, FlightData, FlightModel, SpawnConfig, SurfaceType, TerrainProvider, Wind,
} from '../../contract';
import type { AircraftId } from '../../aircraft/catalog';
import { casFromTas, G0, isaAtmosphere, ISA_RHO0, R_AIR, GAMMA_AIR, tasFromCas, type Atmosphere } from '../atmosphere';
import { aeroBasis } from '../dynamics';
import { airlinerData, type AirlinerData } from '../aircraft/index';
import { aeroCoefficients, clConfig, flapSchedules, makeAeroOut, type AeroConfig, type AeroOut } from './aero';
import { createEngine, levelFromLever, type Engine, type EngineCond, Turbofan, Turboprop } from './engines';

export const AIRLINER_SUBSTEP = 1 / 240;
const NS = 13;
const KT = 0.514444;
const FPM = 0.00508;
const DEG = Math.PI / 180;
const TWO_PI = Math.PI * 2;
const CONTACT_RANGE = 30;

const SURF: Record<SurfaceType, { mu: number; roll: number }> = {
  runway: { mu: 0.80, roll: 0.0 }, grass: { mu: 0.45, roll: 0.045 }, dirt: { mu: 0.55, roll: 0.03 },
  rock: { mu: 0.65, roll: 0.035 }, snow: { mu: 0.25, roll: 0.035 }, water: { mu: 0.05, roll: 0.3 },
};

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

export interface AirlinerWarnings {
  overspeed: boolean; overG: boolean; flapOverspeed: boolean; gearOverspeed: boolean; stall: boolean;
  tailStrike: boolean; bellyScrape: boolean; hardLanding: boolean; engineFire: boolean; buffet: boolean;
}

export interface AirlinerDiag {
  alpha: number; beta: number; vAir: number; mach: number; qbar: number;
  CL: number; CD: number; sep: number; alphaStall: number; CLmax: number; buffet: number;
  sfX: number; sfY: number; sfZ: number;
  wowNose: boolean; wowMain: number; gearLoad: number[]; gearDefl: number[];
  de: number; ih: number; da: number; dr: number; spoiler: number; rollSpoiler: number; steer: number; brake: number;
  law: 'normal' | 'direct' | 'ground'; lawBlend: number;
  autobrakeActive: boolean; groundSpoilers: boolean; alphaFloor: boolean;
  protAlpha: boolean; protBank: boolean; protSpeed: boolean;
  thrustN: number; fuelFlowKgH: number;
  lastTouchdownFpm: number; landing: 'none' | 'normal' | 'firm' | 'hard' | 'crash';
  /** peak gear-leg load during the last touchdown, as a multiple of the leg's static load at MTOW */
  peakGearLoad: number;
  warnings: AirlinerWarnings;
}

function makeDiag(): AirlinerDiag {
  return {
    alpha: 0, beta: 0, vAir: 0, mach: 0, qbar: 0, CL: 0, CD: 0, sep: 0, alphaStall: 0.27, CLmax: 1.5, buffet: 0,
    sfX: 0, sfY: 0, sfZ: 0, wowNose: false, wowMain: 0, gearLoad: [0, 0, 0], gearDefl: [0, 0, 0],
    de: 0, ih: 0, da: 0, dr: 0, spoiler: 0, rollSpoiler: 0, steer: 0, brake: 0, law: 'ground', lawBlend: 0,
    autobrakeActive: false, groundSpoilers: false, alphaFloor: false, protAlpha: false, protBank: false, protSpeed: false,
    thrustN: 0, fuelFlowKgH: 0, lastTouchdownFpm: 0, landing: 'none', peakGearLoad: 0,
    warnings: { overspeed: false, overG: false, flapOverspeed: false, gearOverspeed: false, stall: false, tailStrike: false, bellyScrape: false, hardLanding: false, engineFire: false, buffet: false },
  };
}

interface Env {
  rho: number; p: number; T: number; a: number; sigma: number;
  windX: number; windY: number; windZ: number;
  terrain: TerrainProvider | null; groundH: number; nearGround: boolean;
}

/** Held (per sub-step) control and systems outputs consumed by the derivative function. */
interface Ctl {
  cfg: AeroConfig;
  steer: number; brake: number; gearLocked: boolean;
  thrust: Float64Array; slipQ: Float64Array; torque: Float64Array;
  buffetAz: number;
  mass: number; Ixx: number; Iyy: number; Izz: number; Ixz: number;
}

export interface LoadoutOptions { fuelKg?: number; payloadKg?: number }
export interface AirlinerResetOptions {
  /** flap lever detent to spawn with (airborne); default chosen from the airspeed */
  flapsDetent?: number;
  /** gear down (airborne spawn); default: down below 450 m AGL with flaps out */
  gearDown?: boolean;
  throttle?: number;
}

export interface AirlinerTrimOptions {
  aircraft: AircraftId;
  massKg?: number;
  flapsDetent?: number;
  gearDown?: boolean;
  gammaRad?: number;
  /** hold the throttle and solve the flight-path angle instead */
  throttle?: number;
  /** engines running (default all); false entries are dead/windmilling */
  enginesRunning?: boolean[];
  spoiler?: number;
  isaDevK?: number;
}

export interface AirlinerTrimResult {
  alpha: number; pitch: number; gamma: number;
  throttle: number;
  /** stabiliser (or, for the turboprop, elevator-trim) angle, rad, + nose-up */
  stabRad: number;
  /** normalised trim position -1..1 (ControlInputs.elevatorTrim convention) */
  elevatorTrim: number;
  thrustN: number; dragN: number; CL: number;
  flapsDetent: number; gearDown: boolean;
  fuelFlowKgH: number; mach: number;
  converged: boolean; residual: number;
}

export class AirlinerFlightModel implements FlightModel {
  readonly aircraftId: AircraftId;
  readonly data: AirlinerData;
  readonly state: AircraftState;
  crashReason = '';
  payloadKg: number;
  /** ISA temperature deviation (K) applied to the atmosphere and engine ratings */
  isaDevK = 0;
  /** active flight-control law; starts as the aircraft's normal law, can be degraded to 'direct' */
  flightLaw: 'normal' | 'direct';
  readonly engines: Engine[];
  readonly diag: AirlinerDiag = makeDiag();
  /** last trim solution used by reset() when airborne */
  lastTrim: AirlinerTrimResult | null = null;

  private readonly y = new Float64Array(NS);
  private readonly k1 = new Float64Array(NS);
  private readonly k2 = new Float64Array(NS);
  private readonly k3 = new Float64Array(NS);
  private readonly k4 = new Float64Array(NS);
  private readonly tmp = new Float64Array(NS);
  private readonly ao: AeroOut = makeAeroOut();
  private readonly env: Env = { rho: ISA_RHO0, p: 101325, T: 288.15, a: 340.3, sigma: 1, windX: 0, windY: 0, windZ: 0, terrain: null, groundH: 0, nearGround: false };
  private readonly ctl: Ctl;
  private readonly nEng: number;
  private lastWind: Wind = { x: 0, y: 0, z: 0 };
  // systems
  private flapDeg = 0;
  private slat = 0;
  private gearPos = 1;
  private spoiler = 0;
  private ih = 0;
  private lawI = 0; private rollI = 0; private yawI = 0;
  private phiRef = 0;
  private lawBlend = 0;
  private airTime = 0; private groundTime = 0;
  private autobrakeBrake = 0; private autobrakeOn = false; private autobrakeArmedLevel = 0;
  private groundSpoilers = false;
  private alphaFloor = false;
  private prevGs = 0;
  private alphaDot = 0; private prevAlpha = 0;
  private wasAirborne = false;
  private bellySliding = false;
  private lastThrottle = 0;
  private readonly gearTmp = { load: [0, 0, 0] as number[], defl: [0, 0, 0] as number[], wowMain: 0, wowNose: false };
  private readonly struct = { tail: 0, belly: 0, bellyVs: 0 };

  constructor(id: AircraftId) {
    this.aircraftId = id;
    this.data = airlinerData(id);
    const d = this.data;
    this.nEng = d.info.engines;
    this.engines = Array.from({ length: this.nEng }, () => createEngine(d.engine));
    this.payloadKg = d.mass.defaultPayload;
    this.flightLaw = d.flightLaw;
    this.state = {
      position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 },
      quaternion: { x: 0, y: 0, z: 0, w: 1 }, angularVelocity: { x: 0, y: 0, z: 0 },
      engineRPM: 0, fuelKg: d.mass.defaultFuel, flapsActual: 0, onGround: false, stalled: false, crashed: false,
      engineRunning: true, time: 0,
      gear: 1, speedbrake: 0, reverser: 0, engines: this.engines.map((e) => e.st), flapsDetent: 0, slatsActual: 0,
    };
    this.ctl = {
      cfg: { fL: 0, fD: 0, slat: 0, gear: 1, spoiler: 0, rollSp: 0, de: 0, ih: 0, da: 0, dr: 0, geLift: 1, geInd: 1 },
      steer: 0, brake: 0, gearLocked: true,
      thrust: new Float64Array(this.nEng), slipQ: new Float64Array(this.nEng), torque: new Float64Array(this.nEng),
      buffetAz: 0, mass: 1, Ixx: 1, Iyy: 1, Izz: 1, Ixz: 0,
    };
    this.ih = d.ctl.stabTakeoff;
    this.setMass();
    this.pullState();
  }

  // ------------------------------------------------------------------------------------------
  // public helpers

  get massKg(): number { return this.data.mass.oew + this.payloadKg + this.state.fuelKg; }
  get diagnostics(): Readonly<AirlinerDiag> { return this.diag; }

  /** Set fuel and payload (kg). Clamped to tank capacity and MTOW-independent physical limits. */
  setLoadout(l: LoadoutOptions): void {
    const m = this.data.mass;
    if (l.fuelKg !== undefined) this.state.fuelKg = clamp(l.fuelKg, 0, m.maxFuel);
    if (l.payloadKg !== undefined) this.payloadKg = clamp(l.payloadKg, 0, Math.max(m.maxPayload, m.mtow - m.oew));
    this.setMass();
  }
  /** Fail engine i (flame-out, no relight). */
  failEngine(i: number): void { this.engines[i]?.fail(); }
  /** Start engine i (or all if omitted). Returns true if a start sequence began / engine runs. */
  startEngine(i?: number): boolean {
    if (this.state.crashed || this.state.fuelKg <= 0) return false;
    if (i === undefined || typeof i !== 'number') return this.engines.map((e) => e.start()).every(Boolean);
    return this.engines[i]?.start() ?? false;
  }
  stopEngine(i?: number): void {
    if (i === undefined) this.engines.forEach((e) => e.stop()); else this.engines[i]?.stop();
  }

  /** Atmosphere at an altitude with the model's ISA deviation. */
  atmosphere(alt: number): Atmosphere {
    const a = isaAtmosphere(alt);
    if (this.isaDevK === 0) return a;
    const T = a.T + this.isaDevK;
    return { T, p: a.p, rho: a.p / (R_AIR * T), a: Math.sqrt(GAMMA_AIR * R_AIR * T) };
  }

  // ------------------------------------------------------------------------------------------

  step(dt: number, controls: ControlInputs, terrain: TerrainProvider, wind: Wind): void {
    const st = this.state;
    if (!(dt > 0)) return;
    if (st.crashed) { st.time += dt; return; }
    this.pushState();
    const n = Math.max(1, Math.ceil(dt / AIRLINER_SUBSTEP - 1e-9));
    const h = dt / n;
    this.lastWind = { x: wind.x, y: wind.y, z: wind.z };
    for (let s = 0; s < n && !st.crashed; s++) {
      this.setEnv(terrain, wind);
      this.systems(h, controls);
      this.rk4(h);
      // fuel burn
      let ff = 0;
      for (const e of this.engines) ff += e.fuelKgS;
      st.fuelKg = Math.max(0, st.fuelKg - ff * h);
      this.setMass();
      st.time += h;
      this.contacts(h);
    }
    if (!st.crashed) {
      this.derivatives(this.y, this.k1, true);
      this.warnings();
    }
    this.pullState();
  }

  flightData(terrain: TerrainProvider): FlightData {
    const st = this.state, d = this.diag, D = this.data;
    const atm = this.atmosphere(st.position.y);
    const vx = st.velocity.x - this.lastWind.x, vy = st.velocity.y - this.lastWind.y, vz = st.velocity.z - this.lastWind.z;
    const tas = Math.hypot(vx, vy, vz);
    const q = st.quaternion;
    const fX = -2 * (q.x * q.z + q.w * q.y), fY = -2 * (q.y * q.z - q.w * q.x), fZ = -(1 - 2 * (q.x * q.x + q.y * q.y));
    const rY = 2 * (q.x * q.y + q.w * q.z);
    const uY = 1 - 2 * (q.x * q.x + q.z * q.z);
    let heading = Math.atan2(fX, -fZ);
    if (heading < 0) heading += TWO_PI;
    const pitch = Math.asin(clamp(fY, -1, 1));
    const roll = Math.atan2(-rY, uY);
    const w = st.angularVelocity;
    const r12 = 2 * (q.y * q.z - q.w * q.x);
    const omegaWorldY = rY * w.x + uY * w.y + r12 * w.z;
    const ground = terrain.heightAt(st.position.x, st.position.z);
    const gs = Math.hypot(st.velocity.x, st.velocity.z);
    let track = Math.atan2(st.velocity.x, -st.velocity.z);
    if (track < 0) track += TWO_PI;
    const wsp = Math.hypot(this.lastWind.x, this.lastWind.z);
    let wFrom = Math.atan2(-this.lastWind.x, this.lastWind.z);
    if (wFrom < 0) wFrom += TWO_PI;
    const ra = this.radioAltitude(terrain);
    const m = this.massKg;
    const cfg = this.ctl.cfg;
    const { CLmax } = clConfig(D.aero, cfg, Math.min(0.3, tas / atm.a));
    const vs = Math.sqrt((2 * m * G0) / (ISA_RHO0 * D.aero.S * CLmax)) / KT;
    const detent = this.state.flapsDetent ?? 0;
    let vmax = D.info.vmo;
    if (detent > 0 || this.flapDeg > 0.5) vmax = Math.min(vmax, D.vfe[Math.max(1, detent)] ?? D.info.vfe);
    if (this.gearPos > 0.02) vmax = Math.min(vmax, D.info.vle);
    const mmo = D.info.mmo ?? 0.55;
    // the Mmo limit expressed as a CAS at this altitude
    const vmoMach = casFromTas(mmo * atm.a, atm) / KT;
    let fuelFlow = 0;
    for (const e of this.engines) fuelFlow += e.st.fuelFlowKgH;
    return {
      ias: casFromTas(tas, atm), tas, groundSpeed: gs, mach: tas / atm.a,
      aoa: d.alpha, sideslip: d.beta, verticalSpeed: st.velocity.y, heading, pitch, roll,
      altitudeMSL: st.position.y, altitudeAGL: Math.max(0, ra),
      nz: -d.sfZ / G0, airDensity: atm.rho, pressure: atm.p, temperature: atm.T,
      rpm: this.shaftRpm(),
      manifoldPressure: atm.p,
      fuelFlowKgPerHour: fuelFlow, fuelKg: st.fuelKg, flaps: st.flapsActual,
      turnRate: -omegaWorldY, slipBall: clamp(-d.sfY / (0.2 * G0), -1, 1),
      n1: this.engines.map((e) => e.st.n1), egtC: this.engines.map((e) => e.st.egtC),
      gearPos: this.gearPos, speedbrake: this.spoiler, flapsDeg: this.flapDeg,
      aoaBracketMarginRad: d.alphaStall - d.alpha,
      mmo: D.info.mmo, vmoKt: Math.min(vmax, vmoMach), vsKt: vs, vlsKt: vs * (detent > 0 ? 1.23 : 1.28),
      radioAltitudeM: ra, groundTrack: track, windFromDeg: (wFrom * 180) / Math.PI, windSpeedKt: wsp / KT,
      gForceNx: d.sfX / G0,
    };
  }

  reset(init: SpawnConfig, terrain: TerrainProvider, opts: AirlinerResetOptions = {}): void {
    const st = this.state, D = this.data, y = this.y;
    st.time = 0; st.crashed = false; st.stalled = false; this.crashReason = '';
    this.lastWind = { x: 0, y: 0, z: 0 };
    this.lawI = 0; this.rollI = 0; this.yawI = 0; this.phiRef = 0;
    this.autobrakeBrake = 0; this.autobrakeOn = false; this.autobrakeArmedLevel = 0; this.groundSpoilers = false;
    this.alphaFloor = false; this.spoiler = 0; this.bellySliding = false; this.alphaDot = 0; this.prevAlpha = NaN;
    this.diag.landing = 'none'; this.diag.lastTouchdownFpm = 0;
    for (const e of this.engines) { e.st.failed = false; e.cut(false); }
    const gh = terrain.heightAt(init.x, init.z);
    y.fill(0);
    const onGround = init.altitudeAGL <= 0.5 && init.airspeed < 1;
    if (onGround) {
      this.flapDeg = 0; this.slat = 0; this.gearPos = 1; this.ih = D.ctl.stabTakeoff;
      this.lawBlend = 0; this.airTime = 0; this.groundTime = 10; this.wasAirborne = false;
      const q = quatFromEuler(init.headingRad, 0, 0);
      const mainR = D.gear[1].r;
      y[0] = init.x; y[1] = gh + mainR[2] - 0.4 * D.gear[1].stroke; y[2] = init.z;
      y[6] = q.x; y[7] = q.y; y[8] = q.z; y[9] = q.w;
      this.pullState();
      this.setEnv(terrain, this.lastWind);
      const cond = this.engineCond(0, 0, true, 0);
      for (const e of this.engines) e.settle(cond, init.engineRunning);
      // settle on the oleos with the brakes set, then clear residual motion
      const hold: ControlInputs = { elevator: 0, aileron: 0, rudder: 0, throttle: 0, mixture: 1, flaps: 0, brakes: 1, elevatorTrim: 0, gear: 1 };
      const calm: Wind = { x: 0, y: 0, z: 0 };
      const fuel = st.fuelKg;
      for (let i = 0; i < 600 && !st.crashed; i++) this.step(1 / 120, hold, terrain, calm);
      this.pushState();
      y[0] = init.x; y[2] = init.z; y[3] = 0; y[4] = 0; y[5] = 0; y[10] = 0; y[11] = 0; y[12] = 0;
      st.time = 0; st.fuelKg = fuel; this.setMass();
      for (const e of this.engines) e.settle(cond, init.engineRunning);
      this.diag.landing = 'none';
    } else {
      const agl = Math.max(init.altitudeAGL, 0);
      const alt = gh + agl - D.gear[1].r[2];
      const V = Math.max(init.airspeed, 30);
      const atm = this.atmosphere(alt);
      const ias = casFromTas(V, atm) / KT;
      // pick a sensible configuration for the speed
      let detent = opts.flapsDetent;
      const nDet = D.info.flapDetentsDeg.length;
      if (detent === undefined) {
        detent = 0;
        for (let i = nDet - 1; i >= 0; i--) {
          if (ias <= D.vfe[i] - 5 && (i === 0 || ias < D.info.vfe + 10 + (nDet - 1 - i) * 25)) { detent = i; break; }
        }
        if (ias > 1.45 * D.info.vs1 + 20 || agl > 1500) detent = 0;
      }
      const gearDown = opts.gearDown ?? (agl < 450 && detent >= Math.max(1, nDet - 3));
      this.flapDeg = D.info.flapDetentsDeg[detent]; this.slat = detent > 0 && D.info.slats ? 1 : 0;
      this.gearPos = D.info.retractableGear ? (gearDown ? 1 : 0) : 1;
      this.lawBlend = 1; this.airTime = 10; this.groundTime = 0; this.wasAirborne = true;
      const tr = this.trim(V, alt, { aircraft: this.aircraftId, massKg: this.massKg, flapsDetent: detent, gearDown: this.gearPos > 0.5, throttle: opts.throttle,
        enginesRunning: this.engines.map(() => init.engineRunning) });
      this.lastTrim = tr;
      this.ih = tr.stabRad;
      const q = quatFromEuler(init.headingRad, tr.pitch, 0);
      y[0] = init.x; y[1] = alt; y[2] = init.z;
      const cg = Math.cos(tr.gamma), sg = Math.sin(tr.gamma);
      y[3] = Math.sin(init.headingRad) * V * cg; y[4] = V * sg; y[5] = -Math.cos(init.headingRad) * V * cg;
      y[6] = q.x; y[7] = q.y; y[8] = q.z; y[9] = q.w;
      this.pullState();
      this.setEnv(terrain, this.lastWind);
      const cond = this.engineCond(tr.throttle, 0, false, V);
      cond.V = V; cond.M = V / atm.a;
      for (const e of this.engines) e.settle(cond, init.engineRunning);
      this.lastThrottle = tr.throttle;
    }
    this.pullState();
    this.updateSurfaceState();
    this.setEnv(terrain, this.lastWind);
    this.holdEngines();
    this.derivatives(this.y, this.k1, true);
    st.onGround = onGround;
    st.engineRunning = this.engines.some((e) => e.st.running);
  }

  // ------------------------------------------------------------------------------------------
  // trim

  /** Steady wings-level trim (alpha, stabiliser, throttle or flight-path angle) at TAS / altitude. */
  trim(tas: number, alt: number, o: AirlinerTrimOptions): AirlinerTrimResult {
    const D = this.data;
    const nDet = D.info.flapDetentsDeg.length;
    const detent = clamp(Math.round(o.flapsDetent ?? 0), 0, nDet - 1);
    const flapDeg = D.info.flapDetentsDeg[detent];
    const saved = { y: Float64Array.from(this.y), cfg: { ...this.ctl.cfg }, mass: this.ctl.mass, env: { ...this.env }, isa: this.isaDevK };
    if (o.isaDevK !== undefined) this.isaDevK = o.isaDevK;
    const atm = this.atmosphere(alt);
    const e = this.env;
    e.rho = atm.rho; e.p = atm.p; e.T = atm.T; e.a = atm.a; e.sigma = atm.rho / ISA_RHO0;
    e.windX = 0; e.windY = 0; e.windZ = 0; e.terrain = null; e.nearGround = false; e.groundH = -1e9;
    const m = o.massKg ?? this.massKg;
    this.setMassValue(m);
    const fs = flapSchedules(flapDeg / Math.max(1e-6, D.info.flapDetentsDeg[nDet - 1]));
    const cfg = this.ctl.cfg;
    cfg.fL = fs.fL; cfg.fD = fs.fD; cfg.slat = detent > 0 && D.info.slats ? 1 : 0;
    cfg.gear = (o.gearDown ?? false) || !D.info.retractableGear ? 1 : 0;
    cfg.spoiler = o.spoiler ?? 0; cfg.rollSp = 0; cfg.de = 0; cfg.da = 0; cfg.dr = 0; cfg.geLift = 1; cfg.geInd = 1;
    const running = o.enginesRunning ?? this.engines.map(() => true);
    const fixedThr = o.throttle !== undefined || !running.some(Boolean);
    let thr = o.throttle ?? 0.6;
    if (!running.some(Boolean)) thr = 0;
    let gamma = o.gammaRad ?? 0;
    const y = this.y, dy = this.tmp;
    const M = tas / atm.a;
    const cond = this.engineCond(0, 0, false, tas);
    cond.V = tas; cond.M = M; cond.rho = atm.rho; cond.sigma = e.sigma; cond.delta = atm.p / 101325; cond.theta = atm.T / 288.15; cond.Tamb = atm.T; cond.altM = alt;
    const thrustAt = (lever: number): void => {
      for (let i = 0; i < this.nEng; i++) {
        const eng = this.engines[i];
        if (running[i]) {
          this.ctl.thrust[i] = (eng as Turbofan | Turboprop).steadyThrust(lever, cond);
          this.ctl.slipQ[i] = this.ctl.thrust[i] / ((eng as Turboprop).diskArea ?? 1);
          this.ctl.torque[i] = 0;
        } else {
          const ed = D.engine;
          const A = ed.kind === 'turbofan' ? 0.25 * Math.PI * ed.fanDiameter ** 2 : 0.25 * Math.PI * ed.propDiameter ** 2;
          const cd = ed.kind === 'turbofan' ? ed.windmillCd : ed.featherCd;
          this.ctl.thrust[i] = -0.5 * atm.rho * tas * tas * A * cd; this.ctl.slipQ[i] = 0; this.ctl.torque[i] = 0;
        }
        if (D.engine.kind !== 'turboprop') this.ctl.slipQ[i] = 0;
      }
    };
    const W = m * G0;
    const q0 = 0.5 * atm.rho * tas * tas * D.aero.S;
    const CL0 = D.aero.CL0 + D.aero.dCL0Flap * cfg.fL;
    let x = [clamp((W / q0 - CL0) / 5.5, -0.1, 0.25), 0.0, fixedThr ? 0 : 0.6];
    const res = [0, 0, 0], r1 = [0, 0, 0];
    const residual = (xv: number[], out: number[]): void => {
      const alpha = xv[0];
      if (fixedThr) gamma = xv[2]; else thr = xv[2];
      cfg.ih = xv[1];
      thrustAt(thr);
      const th = alpha + gamma;
      y[0] = 0; y[1] = alt; y[2] = 0; y[3] = 0; y[4] = tas * Math.sin(gamma); y[5] = -tas * Math.cos(gamma);
      y[6] = Math.sin(th / 2); y[7] = 0; y[8] = 0; y[9] = Math.cos(th / 2); y[10] = 0; y[11] = 0; y[12] = 0;
      this.derivatives(y, dy, true);
      const cg = Math.cos(gamma), sg = Math.sin(gamma);
      out[0] = -dy[5] * cg + dy[4] * sg;
      out[1] = dy[4] * cg + dy[5] * sg;
      out[2] = dy[10] * 10;
    };
    const steps = [1e-5, 1e-5, 1e-4];
    let norm = Infinity;
    for (let it = 0; it < 60; it++) {
      residual(x, res);
      norm = Math.hypot(res[0], res[1], res[2]);
      if (norm < 1e-7) break;
      const J: number[][] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
      for (let j = 0; j < 3; j++) {
        const xs = x.slice(); xs[j] += steps[j];
        residual(xs, r1);
        for (let i = 0; i < 3; i++) J[i][j] = (r1[i] - res[i]) / steps[j];
      }
      const dx = solve3(J, [-res[0], -res[1], -res[2]]);
      if (!dx) break;
      let lam = 1;
      if (Math.abs(dx[0]) > 0.04) lam = Math.min(lam, 0.04 / Math.abs(dx[0]));
      if (Math.abs(dx[1]) > 0.05) lam = Math.min(lam, 0.05 / Math.abs(dx[1]));
      if (Math.abs(dx[2]) > 0.15) lam = Math.min(lam, 0.15 / Math.abs(dx[2]));
      x = x.map((v, i) => v + lam * dx[i]);
      if (!fixedThr) x[2] = clamp(x[2], 0, 1.1);
      x[1] = clamp(x[1], -0.5, 0.5);
    }
    residual(x, res);
    norm = Math.hypot(res[0], res[1], res[2]);
    let T = 0, ff = 0;
    for (let i = 0; i < this.nEng; i++) T += this.ctl.thrust[i];
    // fuel flow at the trim point
    const scratch = createEngine(D.engine);
    for (let i = 0; i < this.nEng; i++) {
      if (!running[i]) continue;
      scratch.settle({ ...cond, lever: thr }, true);
      ff += scratch.st.fuelFlowKgH;
    }
    const ih = x[1];
    const C = D.ctl;
    const result: AirlinerTrimResult = {
      alpha: x[0], pitch: x[0] + gamma, gamma, throttle: thr, stabRad: ih,
      elevatorTrim: ih >= 0 ? ih / C.stabMax : -ih / C.stabMin,
      thrustN: T, dragN: this.diag.CD * q0, CL: this.diag.CL, flapsDetent: detent, gearDown: cfg.gear > 0.5,
      fuelFlowKgH: ff, mach: M,
      converged: norm < 1e-3 && thr >= 0 && thr <= 1 && ih >= C.stabMin - 1e-6 && ih <= C.stabMax + 1e-6, residual: norm,
    };
    // restore
    this.y.set(saved.y); Object.assign(this.ctl.cfg, saved.cfg); Object.assign(this.env, saved.env); this.isaDevK = saved.isa;
    this.setMass();
    return result;
  }

  // ------------------------------------------------------------------------------------------
  // systems (once per sub-step)

  private engineCond(lever: number, reverse: number, onGround: boolean, gs: number): EngineCond {
    const e = this.env;
    const ua = Math.max(0, this.diag.vAir * Math.cos(this.diag.alpha));
    return {
      lever, reverse, onGround, gs, V: ua, M: ua / e.a, rho: e.rho, sigma: e.sigma, delta: e.p / 101325, theta: e.T / 288.15,
      Tamb: e.T, isaDev: this.isaDevK, altM: this.y[1], otherFailed: false,
    };
  }

  private holdEngines(): void {
    for (let i = 0; i < this.nEng; i++) {
      const e = this.engines[i];
      this.ctl.thrust[i] = e.force; this.ctl.slipQ[i] = e.slipQ; this.ctl.torque[i] = e.torque;
    }
  }

  private updateSurfaceState(): void {
    const st = this.state, D = this.data;
    const det = D.info.flapDetentsDeg, n = det.length;
    let lev = 0, near = 0, best = 1e9;
    for (let i = 0; i < n; i++) {
      if (Math.abs(det[i] - this.flapDeg) < best) { best = Math.abs(det[i] - this.flapDeg); near = i; }
      if (i < n - 1 && this.flapDeg >= det[i] && this.flapDeg <= det[i + 1]) lev = (i + (this.flapDeg - det[i]) / Math.max(1e-6, det[i + 1] - det[i])) / (n - 1);
    }
    if (this.flapDeg >= det[n - 1]) lev = 1;
    st.flapsActual = lev; st.flapsDetent = near; st.slatsActual = this.slat;
    st.gear = this.gearPos; st.speedbrake = this.spoiler;
    st.reverser = this.engines.reduce((s, e) => Math.max(s, e.reverser), 0);
    const fs = flapSchedules(this.flapDeg / Math.max(1e-6, det[n - 1]));
    const cfg = this.ctl.cfg;
    cfg.fL = fs.fL; cfg.fD = fs.fD; cfg.slat = this.slat; cfg.gear = this.gearPos; cfg.spoiler = this.spoiler; cfg.ih = this.ih;
    this.ctl.gearLocked = this.gearPos > 0.98;
  }

  private systems(h: number, c: ControlInputs): void {
    const D = this.data, C = D.ctl, st = this.state, y = this.y, d = this.diag, F = D.fbw;
    const gs = Math.hypot(y[3], y[5]);
    const mainsWow = this.gearTmp.wowMain > 0;
    const anyWow = mainsWow || this.gearTmp.wowNose;
    // air/ground timers & touchdown bookkeeping
    if (anyWow) { this.groundTime += h; this.airTime = 0; } else { this.airTime += h; this.groundTime = 0; }
    if (this.airTime > 1) this.wasAirborne = true;

    // ---- flaps & slats ------------------------------------------------------------------
    const det = D.info.flapDetentsDeg, nDet = det.length;
    const lever = clamp(Math.round(clamp(c.flaps, 0, 1) * (nDet - 1)), 0, nDet - 1);
    const tgt = det[lever];
    const df = tgt - this.flapDeg;
    this.flapDeg += Math.sign(df) * Math.min(Math.abs(df), C.flapRateDegS * h);
    if (D.info.slats) {
      const sT = lever > 0 ? 1 : 0;
      const ds = sT - this.slat;
      this.slat += Math.sign(ds) * Math.min(Math.abs(ds), C.slatRate * h);
    }
    // ---- gear (WOW interlock) -------------------------------------------------------------
    if (D.info.retractableGear) {
      const gT = mainsWow ? 1 : (c.gear ?? 1) >= 0.5 ? 1 : 0;
      const dg = gT - this.gearPos;
      this.gearPos += Math.sign(dg) * Math.min(Math.abs(dg), h / C.gearTransitS);
    } else this.gearPos = 1;

    // ---- engines -------------------------------------------------------------------------
    const thr = clamp(c.throttle, 0, 1);
    this.lastThrottle = thr;
    const cut = c.engineCut;
    const fuelOk = st.fuelKg > 0;
    let failedCount = 0;
    for (const e of this.engines) if (!e.st.running) failedCount++;
    for (let i = 0; i < this.nEng; i++) {
      const e = this.engines[i];
      e.cut(!!(cut && cut[i]));
      const cond = this.engineCond(this.alphaFloor ? 1 : thr, clamp(c.reverse ?? 0, 0, 1), mainsWow, gs);
      cond.otherFailed = e.st.running && failedCount > 0 && thr >= 0.85;
      e.update(h, cond, fuelOk);
    }
    this.holdEngines();
    st.engineRunning = this.engines.some((e) => e.st.running);
    const anyReverser = this.engines.some((e) => e.reverser > 0.05);

    // ---- spoilers -------------------------------------------------------------------------
    let spT = 0;
    if (D.info.spoilers) {
      const lev = clamp(c.speedbrake ?? 0, 0, 1);
      spT = anyWow ? lev : 0.6 * lev;
      if (c.speedbrakeArmed && mainsWow && thr < 0.1 && (gs > 20 * KT || this.groundSpoilers)) this.groundSpoilers = true;
      if (anyReverser && mainsWow) this.groundSpoilers = true;
      if (thr > 0.3 || !mainsWow && this.airTime > 1) this.groundSpoilers = false;
      if (this.groundSpoilers) spT = 1;
    }
    const dsp = spT - this.spoiler;
    this.spoiler += Math.sign(dsp) * Math.min(Math.abs(dsp), C.spoilerRate * h);

    // ---- brakes / autobrake ------------------------------------------------------------------
    const ab = c.autobrake ?? 0;
    if (ab > 0 && this.autobrakeArmedLevel !== ab) { this.autobrakeArmedLevel = ab; }
    if (ab === 0) { this.autobrakeArmedLevel = 0; this.autobrakeOn = false; }
    const decel = (this.prevGs - gs) / h;
    this.prevGs = gs;
    if (this.autobrakeArmedLevel > 0 && !this.autobrakeOn && mainsWow && thr < 0.1 && gs > 20 * KT
      && (this.groundSpoilers || this.autobrakeArmedLevel === 3 || anyReverser)) {
      this.autobrakeOn = true; this.autobrakeBrake = 0.1;
    }
    if (this.autobrakeOn && (c.brakes > 0.6 || thr > 0.3 || gs < 1)) { this.autobrakeOn = false; this.autobrakeArmedLevel = c.brakes > 0.6 ? 0 : this.autobrakeArmedLevel; }
    if (this.autobrakeOn) {
      const target = D.autobrakeDecel[this.autobrakeArmedLevel];
      if (this.autobrakeArmedLevel === 3) this.autobrakeBrake = 1;
      else this.autobrakeBrake = clamp(this.autobrakeBrake + 0.6 * (target - decel) * h, 0, 1);
    } else this.autobrakeBrake = 0;
    this.ctl.brake = Math.max(clamp(c.brakes, 0, 1), this.autobrakeBrake);

    // ---- steering -------------------------------------------------------------------------
    const rud = clamp(c.rudder, -1, 1);
    const fade = 1 / (1 + (gs / 8) ** 2);
    const pedalFade = 1 / (1 + (gs / (90 * KT)) ** 4);
    if (c.nwSteer !== undefined) this.ctl.steer = clamp(c.nwSteer, -1, 1) * C.tillerMaxRad * fade + rud * C.pedalSteerRad * pedalFade;
    else this.ctl.steer = rud * (C.pedalSteerRad * pedalFade + (C.tillerMaxRad - C.pedalSteerRad) * fade * 0.6);

    // ---- flight control law ---------------------------------------------------------------
    this.controlLaw(h, c, anyWow);

    // buffet (deterministic pseudo-random vertical shake)
    const t = st.time;
    this.ctl.buffetAz = d.buffet > 0 ? D.aero.buffetGain * G0 * d.buffet * 0.25
      * (Math.sin(TWO_PI * 7.3 * t) + 0.6 * Math.sin(TWO_PI * 11.7 * t + 1.3) + 0.4 * Math.sin(TWO_PI * 4.1 * t + 0.4)) : 0;
    this.updateSurfaceState();
  }

  private controlLaw(h: number, c: ControlInputs, anyWow: boolean): void {
    const D = this.data, C = D.ctl, F = D.fbw, d = this.diag, y = this.y, cfg = this.ctl.cfg;
    const se = clamp(c.elevator, -1, 1), sa = clamp(c.aileron, -1, 1), sr = clamp(c.rudder, -1, 1);
    const qbar = Math.max(d.qbar, 50);
    if (this.prevAlpha === this.prevAlpha) this.alphaDot += ((d.alpha - this.prevAlpha) / h - this.alphaDot) * Math.min(1, h / 0.3);
    this.prevAlpha = d.alpha;
    const ias = casFromTas(d.vAir, { T: this.env.T, p: this.env.p, rho: this.env.rho, a: this.env.a }) / KT;
    const V = Math.max(d.vAir, 30);
    // attitude
    const bs = aeroBasis(y[6], y[7], y[8], y[9]);
    const theta = Math.asin(clamp(bs.exY, -1, 1));
    const phi = Math.atan2(bs.eyY, -bs.ezY) * -1; // + right wing down
    const p = -y[12], q = y[10], r = -y[11];
    // rudder travel limiter
    const rudLim = Math.max(C.rudderHighSpeed, C.rudder * Math.min(1, (160 / Math.max(ias, 1)) ** 2));
    const auth = Math.sqrt(Math.min(1, C.qRef / qbar));
    // direct commands
    const deDirect = se >= 0 ? se * C.elevUp : se * C.elevDown;
    const daDirect = sa * C.aileron;
    const drDirect = sr * rudLim;
    const trimIn = clamp(c.elevatorTrim, -1, 1);
    const ihManual = trimIn >= 0 ? trimIn * C.stabMax : -trimIn * C.stabMin;

    let de: number, da: number, dr: number;
    if (this.flightLaw === 'direct') {
      // conventional controls: q-scaled authority, trim = stabiliser/elevator-trim, yaw damper
      this.ih += clamp(ihManual - this.ih, -C.stabRate * h * 4, C.stabRate * h * 4);
      de = deDirect * (anyWow ? 1 : auth);
      da = daDirect * (anyWow ? 1 : auth);
      const rTurn = (G0 * Math.sin(phi)) / V;
      const yd = anyWow ? 0 : clamp(F.kR * (rTurn - r) * auth, -5 * DEG, 5 * DEG);
      dr = clamp(drDirect + yd, -rudLim, rudLim);
      d.law = 'direct'; d.lawBlend = 0;
      d.protAlpha = false; d.protBank = false; d.protSpeed = false; this.alphaFloor = false;
    } else {
      // ---- normal law with ground/flight blending ----
      if (anyWow && this.groundTime > 0.3) this.lawBlend = Math.max(0, this.lawBlend - h / 1.5);
      else if (!anyWow && this.airTime > 0.3) this.lawBlend = Math.min(1, this.lawBlend + h / 3);
      const lam = this.lawBlend;
      if (lam <= 0) {
        this.lawI = deDirect; this.rollI = 0; this.yawI = 0; this.phiRef = phi;
        // on the ground the stabiliser follows the manual/take-off trim setting
        const ihG = trimIn !== 0 ? ihManual : C.stabTakeoff;
        if (this.groundTime > 2 || !this.wasAirborne) this.ih += clamp(ihG - this.ih, -C.stabRate * h * 2, C.stabRate * h * 2);
      }
      const flapsOut = this.flapDeg > 0.5 || this.slat > 0.05;
      const nzMax = flapsOut ? F.nzMaxFlap : F.nzMaxClean, nzMin = flapsOut ? F.nzMinFlap : F.nzMinClean;
      // protections
      const aS = d.alphaStall;
      // margins shrink at high Mach where CLmax (shock stall) is lower and the lift slope steeper
      const msc = clamp(d.CLmax / clConfig(D.aero, cfg, 0.2).CLmax, 0.3, 1);
      const aProt = aS - F.alphaProtMargin * msc, aMax = aS - F.alphaMaxMargin * msc, aFloor = aS - F.alphaFloorMargin * msc;
      const vmoLim = D.info.vmo + 6;
      const mmo = D.info.mmo ?? 0.8;
      const overspeed = ias > vmoLim || d.mach > mmo + 0.01;
      // pitch: load-factor demand (C*)
      const phiC = clamp(phi, -33 * DEG, 33 * DEG);
      const nz = -d.sfZ / G0;
      const vTot = Math.hypot(y[3], y[4], y[5]);
      const gam = vTot > 1 ? Math.asin(clamp(y[4] / vTot, -1, 1)) : theta;
      const dnz = nz - Math.cos(gam) / Math.cos(phiC);
      let cmd = se >= 0 ? se * (nzMax - 1) : se * (1 - nzMin);
      // high-speed protection: nose-down authority fades above VMO/MMO, nose-up demand beyond
      const over = Math.max(ias - D.info.vmo, (d.mach - mmo) * 600);
      if (cmd < 0 && over > 0) cmd *= clamp(1 - over / 8, 0, 1);
      let protA = false;
      if (d.alpha > aProt - 3 * DEG * msc) {
        const aCmd = aProt + Math.max(0, se) * (aMax - aProt);
        const cmdA = 0.35 * ((aCmd - d.alpha - 2.5 * this.alphaDot) / DEG) - 0.1 * (q / DEG);
        if (cmdA < cmd) { cmd = cmdA; protA = true; }
      }
      if (over > 2) cmd = Math.max(cmd, 0.15 * (over - 2));
      cmd = Math.min(cmd, 0.08 * ((30 * DEG - theta) / DEG));
      cmd = Math.max(cmd, 0.08 * ((-15 * DEG - theta) / DEG));
      cmd = clamp(cmd, nzMin - 1, nzMax - 1);
      const qTurn = (G0 / V) * Math.sin(phiC) * Math.tan(phiC);
      const qCmd = (G0 / V) * cmd + qTurn;
      const e = (cmd - dnz) + F.kq * (V * 0 + 100) / G0 * (qCmd - q);
      const sched = clamp(C.qRef / qbar, 0.15, 4);
      if (lam > 0) this.lawI = clamp(this.lawI + F.kiN * e * h * sched, -C.elevDown, C.elevUp);
      const deLaw = clamp(this.lawI + F.kpN * e * sched, -C.elevDown, C.elevUp);
      // auto-trim (offloads the elevator integrator onto the stabiliser)
      if (lam >= 1 && !protA && !(overspeed && this.lawI < 0)) {
        const dih = clamp(F.trimGain * this.lawI, -C.stabRate, C.stabRate) * h;
        const ihNew = clamp(this.ih + dih, C.stabMin, C.stabMax);
        this.lawI -= (D.aero.Cmih / D.aero.Cmde) * (ihNew - this.ih);
        this.ih = ihNew;
      }
      // alpha floor -> TOGA
      if (lam >= 1 && d.alpha > aFloor && !anyWow) this.alphaFloor = true;
      if (this.alphaFloor && (d.alpha < aProt - 2 * DEG || anyWow)) this.alphaFloor = false;

      // roll: rate demand, bank hold, bank protection
      const bankLim = protA || overspeed ? F.bankMaxProt : F.bankMax;
      let pCmd = sa * F.rollRateMax;
      // bank protection: the roll-rate demand fades to zero approaching the bank limit
      if (pCmd * phi > 0) pCmd *= clamp((bankLim - Math.abs(phi)) / (15 * DEG), 0, 1);
      if (Math.abs(sa) > 0.03) this.phiRef += pCmd * h;
      else if (Math.abs(this.phiRef) > F.bankHold) this.phiRef -= Math.sign(this.phiRef) * Math.min(Math.abs(this.phiRef) - F.bankHold, 5 * DEG * h);
      this.phiRef = clamp(this.phiRef, -bankLim, bankLim);
      this.phiRef = clamp(this.phiRef, phi - 2 * DEG, phi + 2 * DEG);
      const pRef = clamp(pCmd + F.kPhi * (this.phiRef - phi), -F.rollRateMax * 1.2, F.rollRateMax * 1.2);
      if (lam > 0) this.rollI = clamp(this.rollI + 0.6 * (pRef - p) * h * sched, -0.5 * C.aileron, 0.5 * C.aileron);
      const daLaw = clamp(F.kP * (pRef - p) * sched + this.rollI, -C.aileron, C.aileron);
      // yaw: sideslip demand from the pedals + turn coordination + yaw damping
      const bCmd = -sr * F.betaMax;
      const rTurn = (G0 * Math.sin(phi) * Math.cos(theta)) / V;
      if (lam > 0) this.yawI = clamp(this.yawI + 1.0 * (d.beta - bCmd) * h * sched, -rudLim, rudLim);
      const drLaw = clamp(F.kBeta * (d.beta - bCmd) * sched + F.kR * (rTurn - r) * sched + this.yawI, -rudLim, rudLim);

      de = (1 - lam) * deDirect + lam * deLaw;
      da = (1 - lam) * daDirect + lam * daLaw;
      dr = (1 - lam) * drDirect + lam * drLaw;
      d.law = lam >= 1 ? 'normal' : 'ground'; d.lawBlend = lam;
      d.protAlpha = protA; d.protSpeed = overspeed; d.protBank = Math.abs(phi) > F.bankHold + 1 * DEG;
    }
    cfg.de = de; cfg.da = da; cfg.dr = dr; cfg.ih = this.ih;
    // roll spoilers assist ailerons beyond ~15% wheel
    const af = da / C.aileron;
    cfg.rollSp = D.info.spoilers && Math.abs(af) > 0.15 ? (Math.sign(af) * (Math.abs(af) - 0.15)) / 0.85 : 0;
    d.de = de; d.ih = this.ih; d.da = da; d.dr = dr; d.rollSpoiler = cfg.rollSp; d.spoiler = this.spoiler;
    d.steer = this.ctl.steer; d.brake = this.ctl.brake; d.autobrakeActive = this.autobrakeOn;
    d.groundSpoilers = this.groundSpoilers; d.alphaFloor = this.alphaFloor;
  }

  // ------------------------------------------------------------------------------------------
  // dynamics

  private setMass(): void { this.setMassValue(this.massKg); }
  private setMassValue(m: number): void {
    const D = this.data, R = D.radii, info = D.info;
    const c = this.ctl;
    c.mass = m;
    c.Ixx = m * ((info.wingspanM * R.Rx) / 2) ** 2;
    c.Iyy = m * ((info.lengthM * R.Ry) / 2) ** 2;
    c.Izz = m * ((((info.wingspanM + info.lengthM) / 2) * R.Rz) / 2) ** 2;
    c.Ixz = R.IxzFrac * c.Izz;
  }

  private setEnv(terrain: TerrainProvider, wind: Wind): void {
    const e = this.env, y = this.y;
    const atm = this.atmosphere(y[1]);
    e.rho = atm.rho; e.p = atm.p; e.T = atm.T; e.a = atm.a; e.sigma = atm.rho / ISA_RHO0;
    e.windX = wind.x; e.windY = wind.y; e.windZ = wind.z;
    e.terrain = terrain;
    e.groundH = terrain.heightAt(y[0], y[2]);
    e.nearGround = y[1] - e.groundH < CONTACT_RANGE + this.data.info.wingspanM * 0.5;
  }

  private rk4(h: number): void {
    const { y, k1, k2, k3, k4, tmp } = this;
    this.derivatives(y, k1, true);
    for (let i = 0; i < NS; i++) tmp[i] = y[i] + 0.5 * h * k1[i];
    this.derivatives(tmp, k2, false);
    for (let i = 0; i < NS; i++) tmp[i] = y[i] + 0.5 * h * k2[i];
    this.derivatives(tmp, k3, false);
    for (let i = 0; i < NS; i++) tmp[i] = y[i] + h * k3[i];
    this.derivatives(tmp, k4, false);
    const h6 = h / 6;
    for (let i = 0; i < NS; i++) y[i] += h6 * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]);
    const qn = Math.hypot(y[6], y[7], y[8], y[9]) || 1;
    y[6] /= qn; y[7] /= qn; y[8] /= qn; y[9] /= qn;
  }

  /** State derivative. If `record`, diagnostics are written. */
  private derivatives(y: Float64Array, out: Float64Array, record: boolean): void {
    const D = this.data, A = D.aero, env = this.env, ctl = this.ctl, cfg = ctl.cfg;
    const bs = aeroBasis(y[6], y[7], y[8], y[9]);
    const { exX, exY, exZ, eyX, eyY, eyZ, ezX, ezY, ezZ } = bs;
    const m = ctl.mass;
    const vax = y[3] - env.windX, vay = y[4] - env.windY, vaz = y[5] - env.windZ;
    const ua = vax * exX + vay * exY + vaz * exZ;
    const va = vax * eyX + vay * eyY + vaz * eyZ;
    const wa = vax * ezX + vay * ezY + vaz * ezZ;
    const V2 = ua * ua + va * va + wa * wa;
    const V = Math.sqrt(V2);
    const qbar = 0.5 * env.rho * V2;
    const p = -y[12], q = y[10], r = -y[11];
    const S = A.S, b = A.b, c = A.c;
    const M = V / env.a;

    let Fx = 0, Fy = 0, Fz = 0, Lm = 0, Mm = 0, Nm = 0;
    let alpha = 0, beta = 0;
    // ground effect (wing height above the terrain)
    cfg.geLift = 1; cfg.geInd = 1;
    if (env.nearGround) {
      const hw = y[1] + A.wingHeight * ezY - env.groundH;
      if (hw > 0 && hw < b) {
        const x = (16 * Math.max(hw, 0.3)) / b;
        const phi = (x * x) / (1 + x * x);
        cfg.geInd = phi; cfg.geLift = 1 + A.groundEffectLift * (1 - phi);
      }
    }
    const ao = this.ao;
    if (V > 1) {
      const Vxz = Math.sqrt(ua * ua + wa * wa);
      alpha = Math.atan2(wa, ua);
      beta = Math.asin(clamp(va / V, -1, 1));
      const sinA = Vxz > 1e-6 ? wa / Vxz : 0, cosA = Vxz > 1e-6 ? ua / Vxz : 1;
      const Vd = Math.max(V, 5);
      aeroCoefficients(A, alpha, beta, M, (p * b) / (2 * Vd), (q * c) / (2 * Vd), (r * b) / (2 * Vd), cfg, ao);
      const qS = qbar * S;
      let L = qS * ao.CL;
      // turboprop slipstream over the wing behind each propeller
      if (D.engine.kind === 'turboprop') {
        const g = D.engine.propwashGain * (1 - ao.sep) * ao.CLwing * 0.5 * S * (D.engine.propDiameter / (0.5 * b));
        for (let i = 0; i < this.nEng; i++) {
          const dL = g * ctl.slipQ[i] * 0.5;
          L += dL;
          Lm += D.enginePos[i][1] * dL * cosA; // more lift on one side rolls away from it
        }
      }
      const Dg = qS * ao.CD;
      Fx += L * sinA - (Dg * ua) / V;
      Fz += -L * cosA - (Dg * wa) / V;
      Fy += -(Dg * va) / V + qS * ao.CY;
      Lm += qS * b * ao.Cl;
      Mm += qS * c * ao.Cm;
      Nm += qS * b * ao.Cn;
    } else {
      ao.sep = 0; ao.buffet = 0; ao.CL = 0; ao.CD = 0;
    }
    Fz += ctl.buffetAz * m;

    // engines: force along body x at each engine position
    for (let i = 0; i < this.nEng; i++) {
      const T = ctl.thrust[i];
      const ep = D.enginePos[i];
      Fx += T;
      Mm += ep[2] * T;
      Nm -= ep[1] * T;
    }
    if (D.engine.kind === 'turboprop') {
      let Q = 0, T = 0;
      for (let i = 0; i < this.nEng; i++) { Q += ctl.torque[i]; T += Math.max(0, ctl.thrust[i]); }
      Lm -= D.engine.torqueRoll * Q;
      Nm -= D.engine.pFactor * T * (D.engine.propDiameter / 2) * alpha;
    }

    let FwX = Fx * exX + Fy * eyX + Fz * ezX;
    let FwY = Fx * exY + Fy * eyY + Fz * ezY;
    let FwZ = Fx * exZ + Fy * eyZ + Fz * ezZ;

    // ---- landing gear & structure contact ---------------------------------------------------
    const gt = this.gearTmp;
    if (record) { gt.wowMain = 0; gt.wowNose = false; for (let i = 0; i < gt.load.length; i++) { gt.load[i] = 0; gt.defl[i] = 0; } }
    if (env.nearGround && env.terrain) {
      const owX = p * exX + q * eyX + r * ezX;
      const owY = p * exY + q * eyY + r * ezY;
      const owZ = p * exZ + q * eyZ + r * ezZ;
      let MwX = 0, MwY = 0, MwZ = 0;
      const legs = D.gear;
      const nLeg = ctl.gearLocked ? legs.length : 0;
      const nStruct = D.structure.length;
      for (let i = 0; i < nLeg + nStruct; i++) {
        const isLeg = i < nLeg;
        const sp = isLeg ? null : D.structure[i - nLeg];
        if (sp && sp.kind === 'crash') continue;
        const rr = isLeg ? legs[i].r : (sp as { r: number[] }).r;
        const rwX = rr[0] * exX + rr[1] * eyX + rr[2] * ezX;
        const rwY = rr[0] * exY + rr[1] * eyY + rr[2] * ezY;
        const rwZ = rr[0] * exZ + rr[1] * eyZ + rr[2] * ezZ;
        const px = y[0] + rwX, py = y[1] + rwY, pz = y[2] + rwZ;
        const hgt = env.terrain.heightAt(px, pz);
        const pen = hgt - py;
        if (pen <= 0) continue;
        const nrm = env.terrain.normalAt(px, pz);
        const nx = nrm.x, ny = nrm.y, nz = nrm.z;
        const delta = pen * ny;
        const vpx = y[3] + (owY * rwZ - owZ * rwY);
        const vpy = y[4] + (owZ * rwX - owX * rwZ);
        const vpz = y[5] + (owX * rwY - owY * rwX);
        const vn = vpx * nx + vpy * ny + vpz * nz;
        const dDot = -vn;
        let fn: number, muL: number, muS: number, brakeMu = 0;
        const surf = SURF[env.terrain.surfaceAt(px, pz)] ?? SURF.grass;
        if (isLeg) {
          const leg = legs[i];
          const s = delta / leg.stroke;
          fn = leg.k * delta * (1 + 2 * s * s * s) + (dDot > 0 ? leg.cComp : leg.cExt) * dDot;
          if (delta > leg.stroke) fn += 30 * leg.k * (delta - leg.stroke);
          muS = surf.mu; muL = D.rollMu + surf.roll;
          if (leg.braked) brakeMu = Math.min(ctl.brake * D.brakeMu, 0.9 * surf.mu);
        } else {
          const kS = (D.mass.mtow * G0) / 0.15;
          fn = kS * delta + 2 * Math.sqrt(kS * D.mass.mtow * 0.3) * dDot;
          muS = 0.45; muL = 0.45;
        }
        if (fn <= 0) continue;
        if (record && isLeg) {
          gt.load[i] = fn; gt.defl[i] = delta;
          if (i === 0) gt.wowNose = true; else gt.wowMain++;
        }
        // wheel axes in the ground plane
        const dotn = exX * nx + exY * ny + exZ * nz;
        let fwX = exX - dotn * nx, fwY = exY - dotn * ny, fwZ = exZ - dotn * nz;
        const fl2 = Math.sqrt(fwX * fwX + fwY * fwY + fwZ * fwZ) || 1;
        fwX /= fl2; fwY /= fl2; fwZ /= fl2;
        let rtX = fwY * nz - fwZ * ny, rtY = fwZ * nx - fwX * nz, rtZ = fwX * ny - fwY * nx;
        if (isLeg && legs[i].steer && ctl.steer !== 0) {
          const cs = Math.cos(ctl.steer), sn = Math.sin(ctl.steer);
          const ax = fwX * cs + rtX * sn, ay = fwY * cs + rtY * sn, az = fwZ * cs + rtZ * sn;
          rtX = rtX * cs - fwX * sn; rtY = rtY * cs - fwY * sn; rtZ = rtZ * cs - fwZ * sn;
          fwX = ax; fwY = ay; fwZ = az;
        }
        const vl = vpx * fwX + vpy * fwY + vpz * fwZ;
        const vlat = vpx * rtX + vpy * rtY + vpz * rtZ;
        let fLong: number, fLat: number;
        if (isLeg) {
          const epsLat = 0.08 + 0.04 * Math.abs(vl);
          fLong = (-(muL + brakeMu) * fn * vl) / Math.sqrt(vl * vl + 0.04 * 0.04);
          fLat = (-muS * fn * vlat) / Math.sqrt(vlat * vlat + epsLat * epsLat);
          const ft = Math.sqrt(fLong * fLong + fLat * fLat), lim = muS * fn;
          if (ft > lim) { const sc = lim / ft; fLong *= sc; fLat *= sc; }
        } else {
          const vt = Math.sqrt(vl * vl + vlat * vlat + 0.25);
          fLong = (-muL * fn * vl) / vt; fLat = (-muS * fn * vlat) / vt;
        }
        const gx = nx * fn + fwX * fLong + rtX * fLat;
        const gy = ny * fn + fwY * fLong + rtY * fLat;
        const gz = nz * fn + fwZ * fLong + rtZ * fLat;
        FwX += gx; FwY += gy; FwZ += gz;
        MwX += rwY * gz - rwZ * gy; MwY += rwZ * gx - rwX * gz; MwZ += rwX * gy - rwY * gx;
        // bogie scrub: multi-axle bogies resist yawing about the leg
        if (isLeg && legs[i].bogie) {
          const yawRate = owX * nx + owY * ny + owZ * nz;
          const Ms = (-muS * fn * legs[i].bogieLength * 0.25 * yawRate) / Math.sqrt(yawRate * yawRate + 0.02 * 0.02);
          MwX += Ms * nx; MwY += Ms * ny; MwZ += Ms * nz;
        }
        Fx += gx * exX + gy * exY + gz * exZ;
        Fy += gx * eyX + gy * eyY + gz * eyZ;
        Fz += gx * ezX + gy * ezY + gz * ezZ;
      }
      Lm += MwX * exX + MwY * exY + MwZ * exZ;
      Mm += MwX * eyX + MwY * eyY + MwZ * eyZ;
      Nm += MwX * ezX + MwY * ezY + MwZ * ezZ;
    }

    out[0] = y[3]; out[1] = y[4]; out[2] = y[5];
    out[3] = FwX / m; out[4] = FwY / m - G0; out[5] = FwZ / m;
    const Ixx = ctl.Ixx, Iyy = ctl.Iyy, Izz = ctl.Izz, Ixz = ctl.Ixz;
    const hx = Ixx * p - Ixz * r, hy = Iyy * q, hz = Izz * r - Ixz * p;
    const Lr = Lm - (q * hz - r * hy);
    const Mr = Mm - (r * hx - p * hz);
    const Nr = Nm - (p * hy - q * hx);
    const det = Ixx * Izz - Ixz * Ixz;
    const pDot = (Izz * Lr + Ixz * Nr) / det;
    const rDot = (Ixz * Lr + Ixx * Nr) / det;
    const qDot = Mr / Iyy;
    out[10] = qDot; out[11] = -rDot; out[12] = -pDot;
    const qx = y[6], qy = y[7], qz = y[8], qw = y[9];
    const wbx = y[10], wby = y[11], wbz = y[12];
    out[6] = 0.5 * (qw * wbx + qy * wbz - qz * wby);
    out[7] = 0.5 * (qw * wby + qz * wbx - qx * wbz);
    out[8] = 0.5 * (qw * wbz + qx * wby - qy * wbx);
    out[9] = -0.5 * (qx * wbx + qy * wby + qz * wbz);

    if (record) {
      const d = this.diag;
      d.alpha = alpha; d.beta = beta; d.vAir = V; d.mach = M; d.qbar = qbar;
      d.CL = ao.CL; d.CD = ao.CD; d.sep = ao.sep; d.alphaStall = ao.alphaStall; d.CLmax = ao.CLmax; d.buffet = V > 20 ? ao.buffet : 0;
      d.sfX = Fx / m; d.sfY = Fy / m; d.sfZ = (Fz - ctl.buffetAz * m) / m;
      d.wowNose = gt.wowNose; d.wowMain = gt.wowMain;
      for (let i = 0; i < gt.load.length; i++) { d.gearLoad[i] = gt.load[i]; d.gearDefl[i] = gt.defl[i]; }
      let T = 0;
      for (let i = 0; i < this.nEng; i++) T += ctl.thrust[i];
      d.thrustN = T;
    }
  }

  // ------------------------------------------------------------------------------------------
  // contact / crash classification (after each sub-step)

  private contacts(h: number): void {
    const st = this.state, D = this.data, y = this.y, env = this.env, d = this.diag;
    const t = env.terrain;
    const gt = this.gearTmp;
    // gear state from the start-of-substep evaluation is in gt; re-evaluate at the end state
    this.derivatives(y, this.tmp, true);
    const wow = gt.wowMain > 0 || gt.wowNose;
    const sink = -y[4];
    if (!t || !env.nearGround) { st.onGround = false; d.warnings.tailStrike = false; d.warnings.bellyScrape = false; return; }
    const bs = aeroBasis(y[6], y[7], y[8], y[9]);
    const world = (rr: readonly number[]): [number, number, number] => [
      y[0] + rr[0] * bs.exX + rr[1] * bs.eyX + rr[2] * bs.ezX,
      y[1] + rr[0] * bs.exY + rr[1] * bs.eyY + rr[2] * bs.ezY,
      y[2] + rr[0] * bs.exZ + rr[1] * bs.eyZ + rr[2] * bs.ezZ,
    ];
    // touchdown classification at the first main-gear contact after being airborne
    if (gt.wowMain > 0 && this.wasAirborne) {
      const fpm = sink / FPM;
      d.lastTouchdownFpm = fpm; d.peakGearLoad = 0;
      d.landing = fpm < 360 ? 'normal' : fpm < D.hardLandingFpm ? 'firm' : 'hard';
      d.warnings.hardLanding = fpm >= D.hardLandingFpm;
      this.wasAirborne = false;
      if (fpm > D.crashFpm) { d.landing = 'crash'; this.crash(`gear collapsed: hard landing at ${fpm.toFixed(0)} fpm`); return; }
    }
    // gear structural limits
    if (this.ctl.gearLocked) {
      for (let i = 0; i < D.gear.length; i++) {
        const leg = D.gear[i];
        d.peakGearLoad = Math.max(d.peakGearLoad, gt.load[i] / leg.staticLoadMtow);
        if (gt.load[i] > leg.maxLoad || gt.defl[i] > leg.stroke + 0.12) {
          d.landing = 'crash';
          this.crash(`${leg.id} gear collapsed (load ${(gt.load[i] / leg.staticLoadMtow).toFixed(1)}x static)`);
          return;
        }
        if (gt.load[i] > 0 && t.surfaceAt(...xz(world(leg.r))) === 'water') { this.crash('ditched in water'); return; }
      }
    }
    let tailPen = 0, bellyPen = 0;
    for (const sp of D.structure) {
      const [px, py, pz] = world(sp.r);
      const pen = t.heightAt(px, pz) - py;
      if (pen <= 0) continue;
      if (t.surfaceAt(px, pz) === 'water') { this.crash('ditched in water'); return; }
      if (sp.kind === 'crash') { this.crash(`${sp.name} struck the ground`); return; }
      if (sp.kind === 'tail') tailPen = Math.max(tailPen, pen);
      else bellyPen = Math.max(bellyPen, pen);
    }
    // propeller discs (turboprop)
    if (D.engine.kind === 'turboprop') {
      const R = D.engine.propDiameter / 2;
      for (const ep of D.enginePos) {
        const hub = world([ep[0] + 2.2, ep[1], ep[2]]);
        // lowest point of the disc: world-down projected into the disc plane (normal = body x)
        let dx = bs.exY * bs.exX, dy = -1 + bs.exY * bs.exY, dz = bs.exY * bs.exZ;
        const dl = Math.hypot(dx, dy, dz);
        if (dl < 1e-6) continue;
        dx = (dx / dl) * R; dy = (dy / dl) * R; dz = (dz / dl) * R;
        if (t.heightAt(hub[0] + dx, hub[2] + dz) > hub[1] + dy) { this.crash('propeller strike'); return; }
      }
    }
    d.warnings.tailStrike = tailPen > 0;
    if (tailPen > 0.35) { this.crash('tail strike: aft fuselage driven into the runway'); return; }
    d.warnings.bellyScrape = bellyPen > 0;
    if (bellyPen > 0) {
      if (!this.bellySliding) {
        this.bellySliding = true;
        if (sink > 4) { this.crash('belly impact: gear not down'); return; }
      }
      const gs = Math.hypot(y[3], y[5]);
      if (gs < 3 || bellyPen > 0.6) { this.crash(this.gearPos < 0.98 ? 'gear-up landing: belly scrape' : 'fuselage scraped along the ground'); return; }
    }
    st.onGround = wow || tailPen > 0 || bellyPen > 0;
    void h;
  }

  private warnings(): void {
    const d = this.diag, D = this.data, w = d.warnings, st = this.state;
    const ias = casFromTas(d.vAir, { T: this.env.T, p: this.env.p, rho: this.env.rho, a: this.env.a }) / KT;
    w.overspeed = ias > D.info.vmo + 4 || d.mach > (D.info.mmo ?? 9) + 0.005;
    const nz = -d.sfZ / G0;
    const flapsOut = this.flapDeg > 0.5;
    w.overG = nz > (flapsOut ? 2.0 : D.maxG) + 0.05 || nz < (flapsOut ? 0 : D.minG) - 0.05;
    const det = st.flapsDetent ?? 0;
    w.flapOverspeed = this.flapDeg > 0.5 && ias > (D.vfe[Math.max(1, det)] ?? D.info.vfe) + 4;
    w.gearOverspeed = this.gearPos > 0.02 && D.info.retractableGear && ias > D.info.vle + 4;
    w.stall = d.vAir > 20 && !st.onGround && (d.alpha > d.alphaStall - 1 * DEG || d.sep > 0.05);
    w.buffet = d.buffet > 0.15;
    st.stalled = d.sep > 0.25 && d.vAir > 10 && !st.onGround;
  }

  private crash(reason: string): void {
    const st = this.state, y = this.y;
    st.crashed = true; this.crashReason = reason;
    for (const e of this.engines) { e.st.running = false; e.st.thrustN = 0; e.st.fuelFlowKgH = 0; e.fuelKgS = 0; }
    st.engineRunning = false;
    y[3] = 0; y[4] = 0; y[5] = 0; y[10] = 0; y[11] = 0; y[12] = 0;
  }

  /** Height of the lowest gear contact point (extended) above the terrain, m. */
  private radioAltitude(terrain: TerrainProvider): number {
    const y = this.y;
    const bs = aeroBasis(y[6], y[7], y[8], y[9]);
    let minH = Infinity;
    for (const leg of this.data.gear) {
      const r = leg.r;
      const px = y[0] + r[0] * bs.exX + r[1] * bs.eyX + r[2] * bs.ezX;
      const py = y[1] + r[0] * bs.exY + r[1] * bs.eyY + r[2] * bs.ezY;
      const pz = y[2] + r[0] * bs.exZ + r[1] * bs.eyZ + r[2] * bs.ezZ;
      minH = Math.min(minH, py - terrain.heightAt(px, pz));
    }
    return Math.max(0, minH);
  }

  private pushState(): void {
    const s = this.state, y = this.y;
    y[0] = s.position.x; y[1] = s.position.y; y[2] = s.position.z;
    y[3] = s.velocity.x; y[4] = s.velocity.y; y[5] = s.velocity.z;
    y[6] = s.quaternion.x; y[7] = s.quaternion.y; y[8] = s.quaternion.z; y[9] = s.quaternion.w;
    y[10] = s.angularVelocity.x; y[11] = s.angularVelocity.y; y[12] = s.angularVelocity.z;
  }
  private pullState(): void {
    const s = this.state, y = this.y;
    s.position.x = y[0]; s.position.y = y[1]; s.position.z = y[2];
    s.velocity.x = y[3]; s.velocity.y = y[4]; s.velocity.z = y[5];
    s.quaternion.x = y[6]; s.quaternion.y = y[7]; s.quaternion.z = y[8]; s.quaternion.w = y[9];
    s.angularVelocity.x = y[10]; s.angularVelocity.y = y[11]; s.angularVelocity.z = y[12];
    s.engineRPM = this.shaftRpm();
  }

  /** Propeller RPM (turboprop) or fan RPM at ~450 m/s tip speed for 100% N1 (turbofan), engine 1. */
  private shaftRpm(): number {
    const e0 = this.engines[0]?.st as EngineState | undefined;
    if (!e0) return 0;
    const E = this.data.engine;
    return E.kind === 'turboprop' ? (e0.n1 / 100) * E.propRpm : (e0.n1 / 100) * ((450 / (Math.PI * E.fanDiameter)) * 60);
  }
}

const xz = (p: [number, number, number]): [number, number] => [p[0], p[2]];

/** Quaternion (contract body -> world) from heading (0 = N, clockwise), pitch (+ up) and roll (+ right wing down). */
export function quatFromEuler(heading: number, pitch: number, roll: number): { x: number; y: number; z: number; w: number } {
  const hy = -heading / 2, hp = pitch / 2, hr = -roll / 2;
  const cy = Math.cos(hy), sy = Math.sin(hy), cp = Math.cos(hp), sp = Math.sin(hp), cr = Math.cos(hr), sr = Math.sin(hr);
  const ax = cy * sp, ay = sy * cp, az = -sy * sp, aw = cy * cp;
  return { x: ax * cr + ay * sr, y: ay * cr - ax * sr, z: aw * sr + az * cr, w: aw * cr - az * sr };
}

function solve3(A: number[][], b: number[]): number[] | null {
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < 3; c++) {
    let piv = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-14) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = c + 1; r < 3; r++) {
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= 3; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = [0, 0, 0];
  for (let r = 2; r >= 0; r--) {
    let s = M[r][3];
    for (let k = r + 1; k < 3; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x;
}

export { levelFromLever, tasFromCas };
