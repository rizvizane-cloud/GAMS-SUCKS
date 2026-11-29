/**
 * Gas-turbine engine models for the transport aircraft.
 *
 * Turbofan: thrust T = T_idle + (T_max - T_idle) * L^2.2, where L is the normalised core-speed
 * (N2) position between idle and TOGA. T_max lapses with density (sigma^k, steeper above the
 * tropopause) and Mach (1 - aM + bM^2, i.e. momentum drag partly recovered by ram), and is flat
 * rated to ISA+15. Fuel flow from TSFC = c0 (1 + cM M) sqrt(theta) (+ part-power penalty).
 * Spool dynamics act on N2 with acceleration limits (slow from idle) and faster deceleration.
 *
 * Turboprop: shaft power P = P_idle + (P_avail - P_idle) L with flat-rated lapse; a governed
 * constant-speed propeller converts it to thrust through actuator-disc momentum theory with a
 * profile efficiency that drops at low advance ratio, T (V + v_i) = eta_p P, T = 2 rho A (V + v_i) v_i.
 * Ground beta / reverse, windmilling vs feathered drag, auto-feather and take-off uptrim.
 */
import type { EngineState } from '../../contract';
import { G0 } from '../atmosphere';
import type { TurbofanData, TurbopropData } from '../aircraft/types';

export interface EngineCond {
  lever: number;       // 0..1 thrust lever (already including alpha-floor override)
  reverse: number;     // 0..1 reverse demand
  onGround: boolean;   // main gear weight-on-wheels
  gs: number;          // ground speed m/s
  V: number;           // true airspeed (m/s, along body x, >= 0)
  M: number;
  rho: number; sigma: number; delta: number; theta: number; Tamb: number; isaDev: number; altM: number;
  /** another engine has failed (turboprop uptrim) */
  otherFailed: boolean;
}

/** Lever -> commanded normalised level: 0.87 lever is the CLB/MCT detent (95.5%), 1.0 = TOGA. */
export function levelFromLever(lever: number): number {
  const l = Math.max(0, Math.min(1, lever));
  return l <= 0.87 ? (0.955 * l) / 0.87 : 0.955 + (0.045 * (l - 0.87)) / 0.13;
}

export interface Engine {
  readonly st: EngineState;
  /** net force along the thrust line (N, + forward), incl. reverse and windmill drag */
  force: number;
  /** slipstream dynamic-pressure rise (Pa), turboprops only */
  slipQ: number;
  /** shaft torque (Nm) for the roll reaction, turboprops only */
  torque: number;
  fuelKgS: number;
  update(h: number, c: EngineCond, fuelAvailable: boolean): void;
  /** Set the engine to its steady state for the given conditions (used by trim/reset). */
  settle(c: EngineCond, running: boolean): void;
  fail(): void;
  cut(on: boolean): void;
  start(): boolean;
  stop(): void;
  readonly reverser: number;
}

const LB_LBF_H_TO_KG_N_S = 1 / 3600 / G0; // TSFC lb/(lbf h) == kg/(kgf h) -> kg/(N s)

/** Density ratio of the ISA day at the same pressure (the ambient temperature effect is in the flat-rate term). */
function flatSigma(c: EngineCond): number {
  const thetaIsa = c.theta - c.isaDev / 288.15;
  return c.isaDev === 0 ? c.sigma : c.delta / Math.max(0.5, thetaIsa);
}

export class Turbofan implements Engine {
  readonly st: EngineState = { running: true, n1: 0, n2: 0, egtC: 15, fuelFlowKgH: 0, thrustN: 0, failed: false, oilPressPsi: 0, oilTempC: 15, vibration: 0 };
  force = 0; slipQ = 0; torque = 0; fuelKgS = 0;
  reverser = 0;
  private n2 = 0; private cutOn = false; private starting = false;
  constructor(private readonly d: TurbofanData) { this.n2 = d.n2Idle; }

  private level(): number { return Math.max(0, (this.n2 - this.d.n2Idle) / (this.d.n2Max - this.d.n2Idle)); }

  /** maximum (TOGA) and idle thrust at the conditions */
  maxThrust(c: EngineCond): number {
    const d = this.d;
    const s11 = 0.29708; // ISA density ratio at 11 km
    // flat rating: below the ISA+15 corner the engine holds the thrust of the ISA day (pressure-altitude density)
    const sig = flatSigma(c);
    const lapse = sig >= s11 ? Math.pow(sig, d.densityExp) : Math.pow(s11, d.densityExp) * (sig / s11);
    const fM = 1 - d.thrustMachA * c.M + d.thrustMachB * c.M * c.M;
    const flat = 1 - 0.012 * Math.max(0, c.isaDev - 15);
    return d.staticThrustN * lapse * Math.max(0.05, fM) * flat;
  }
  idleThrust(c: EngineCond): number {
    return this.d.staticThrustN * this.d.idleThrustFrac * c.delta * Math.max(0.15, 1 - 1.3 * c.M);
  }
  private grossThrust(L: number, c: EngineCond): number {
    const ti = this.idleThrust(c), tm = this.maxThrust(c);
    return ti + Math.max(0, tm - ti) * Math.pow(Math.min(L, 1.05), 2.2);
  }

  private outputs(c: EngineCond): void {
    const d = this.d, st = this.st;
    const L = this.level();
    let fwd = 0;
    if (st.running) fwd = this.grossThrust(L, c);
    // reverser: cascade diverts fan flow; net reverse ~ reverseFrac of the gross thrust
    const rv = this.reverser;
    let net = fwd * (1 - rv) - d.reverseFrac * fwd * rv;
    // windmilling drag of a dead engine (on the fan face area)
    if (!st.running) {
      const A = 0.25 * Math.PI * d.fanDiameter * d.fanDiameter;
      net -= 0.5 * c.rho * c.V * c.V * A * d.windmillCd;
    }
    this.force = net;
    st.thrustN = st.running ? net : 0;
    if (st.running) {
      const tsfc = d.tsfc0 * (1 + d.tsfcMach * c.M) * Math.sqrt(c.theta) * (1 + 0.25 * (1 - Math.min(1, L)) ** 2);
      const ffIdle = (d.idleFuelKgH / 3600) * Math.max(0.25, c.delta) * (1 + 0.5 * c.M);
      this.fuelKgS = Math.max(ffIdle, tsfc * LB_LBF_H_TO_KG_N_S * fwd);
    } else this.fuelKgS = 0;
    st.fuelFlowKgH = this.fuelKgS * 3600;
    const n1Run = d.n1Idle + (d.n1Max - d.n1Idle) * Math.pow(Math.min(L, 1.05), 1.3);
    st.n1 = st.running ? n1Run : (this.n2 / d.n2Idle) * d.n1Idle * 0.9;
    st.n2 = this.n2;
    const ambC = c.Tamb - 273.15;
    const egtTarget = st.running ? ambC + d.egtIdle + (d.egtMax - d.egtIdle) * Math.pow(Math.min(L, 1.05), 1.5) : ambC;
    st.egtC = egtTarget;
    st.oilPressPsi = st.running ? 25 + 35 * Math.min(1, this.n2 / d.n2Max) : 2 * this.n2 / d.n2Max;
    st.oilTempC = ambC + (st.running ? 70 + 40 * L : 0);
    st.vibration = st.running ? 0.3 + 0.6 * L : 0;
  }

  update(h: number, c: EngineCond, fuelAvailable: boolean): void {
    const d = this.d, st = this.st;
    if (st.running && (!fuelAvailable || this.cutOn || st.failed)) st.running = false;
    // in-flight relight: fuel back on while still windmilling above 18% N2
    if (!st.running && !st.failed && !this.cutOn && fuelAvailable && this.starting === false && this.n2 > 18 && this.wasRunning) {
      this.starting = true;
    }
    // reverser logic (ground only; auto-stow below autoStowKt)
    const gsKt = c.gs / 0.514444;
    const wantRev = c.reverse > 0.05 && c.onGround && st.running && c.lever < 0.08 && gsKt > d.autoStowKt;
    if (wantRev) this.reverser = Math.min(1, this.reverser + h / d.reverserDeployS);
    else this.reverser = Math.max(0, this.reverser - h / d.reverserStowS);

    if (this.starting) {
      // starter + light-off to idle in ~30 s
      this.n2 += (this.n2 < 25 ? 1.8 : 2.4) * h;
      if (this.n2 >= d.n2Idle) { this.n2 = d.n2Idle; this.starting = false; st.running = true; this.wasRunning = true; }
      if (this.cutOn || !fuelAvailable || st.failed) this.starting = false;
    } else if (st.running) {
      let Lc = levelFromLever(c.lever);
      if (this.reverser > 0) Lc = this.reverser > 0.95 && wantRev ? c.reverse * d.reverseLevel : 0;
      const n2c = d.n2Idle + (d.n2Max - d.n2Idle) * Lc;
      const err = n2c - this.n2;
      let rate = 1.3 * err;
      const acc = this.n2 < d.n2Idle + 0.3 * (d.n2Max - d.n2Idle) ? d.accelLow : d.accelHigh;
      rate = Math.max(-d.decel, Math.min(acc, rate));
      this.n2 += rate * h;
    } else {
      // run-down to windmill speed
      const wm = 32 * Math.min(1, c.M / 0.8);
      this.n2 += (wm - this.n2) * Math.min(1, h / 4);
    }
    this.outputs(c);
  }
  private wasRunning = true;

  settle(c: EngineCond, running: boolean): void {
    const d = this.d;
    this.st.running = running && !this.st.failed; this.starting = false; this.wasRunning = running;
    this.reverser = 0;
    this.n2 = this.st.running ? d.n2Idle + (d.n2Max - d.n2Idle) * levelFromLever(c.lever) : 32 * Math.min(1, c.M / 0.8);
    this.outputs(c);
  }
  fail(): void { this.st.failed = true; this.st.running = false; this.starting = false; }
  cut(on: boolean): void {
    if (on && !this.cutOn) { this.wasRunning = this.st.running; }
    this.cutOn = on;
  }
  start(): boolean {
    if (this.st.failed || this.cutOn || this.st.running) return this.st.running;
    this.starting = true; return true;
  }
  stop(): void { this.st.running = false; this.starting = false; this.wasRunning = false; }
  /** steady net thrust at a lever for trim */
  steadyThrust(lever: number, c: EngineCond): number { return this.grossThrust(levelFromLever(lever), c); }
}

export class Turboprop implements Engine {
  readonly st: EngineState = { running: true, n1: 0, n2: 0, egtC: 15, fuelFlowKgH: 0, thrustN: 0, failed: false, oilPressPsi: 0, oilTempC: 15, vibration: 0 };
  force = 0; slipQ = 0; torque = 0; fuelKgS = 0;
  reverser = 0; // beta/reverse range 0..1
  /** power level 0..1 */
  private L = 0;
  /** propeller speed fraction of rated */
  private np = 1;
  private feather = 0; // 0 = fine pitch .. 1 = feathered
  private offTime = 0;
  private cutOn = false; private starting = false;
  readonly diskArea: number;
  constructor(private readonly d: TurbopropData) { this.diskArea = 0.25 * Math.PI * d.propDiameter * d.propDiameter; }

  /** available (max) shaft power at the conditions */
  availPower(c: EngineCond): number {
    const d = this.d;
    const frac = c.otherFailed ? 1 : d.takeoffPowerFrac; // ATPCS-style uptrim on engine failure
    const thermo = d.flatRateK * Math.pow(flatSigma(c), 0.75) * (1 + 0.2 * c.M * c.M) * (1 - 0.01 * Math.max(0, c.isaDev - 15));
    return d.ratedPowerW * frac * Math.min(1, thermo);
  }
  /** profile efficiency vs advance ratio */
  private etaP(V: number): number {
    const d = this.d;
    const J = V / ((d.propRpm / 60) * this.np * d.propDiameter + 1e-6);
    return d.etaMax - d.etaLowJ * Math.exp(-J / d.etaJScale);
  }
  /** momentum-theory thrust (N) from shaft power P at airspeed V */
  propThrust(P: number, V: number, rho: number): number {
    if (P <= 0) return 0;
    const Pu = this.etaP(V) * P, A = this.diskArea;
    // solve T (V + vi) = Pu with T = 2 rho A (V + vi) vi  -> f(vi) = 2 rho A (V+vi)^2 vi - Pu = 0
    let vi = V > 1 ? Pu / (2 * rho * A * V * V + 1) : Math.cbrt(Pu / (2 * rho * A));
    vi = Math.max(0.1, Math.min(vi, 200));
    for (let k = 0; k < 8; k++) {
      const s = V + vi;
      const f = 2 * rho * A * s * s * vi - Pu;
      const df = 2 * rho * A * (s * s + 2 * s * vi);
      vi = Math.max(0.01, vi - f / df);
    }
    return 2 * rho * A * (V + vi) * vi;
  }
  private power(c: EngineCond): number {
    const d = this.d, P0 = this.availPower(c);
    const idle = (c.onGround ? d.groundIdlePowerFrac : d.idlePowerFrac) * d.ratedPowerW * Math.min(1, c.sigma + 0.3);
    return idle + Math.max(0, P0 - idle) * this.L;
  }

  private outputs(c: EngineCond): void {
    const d = this.d, st = this.st;
    const A = this.diskArea;
    let T = 0, P = 0;
    if (st.running) {
      P = this.power(c);
      if (this.reverser > 0) {
        const fwd = this.propThrust(P, c.V, c.rho) * (1 - this.reverser);
        const rev = d.reverseFrac * this.propThrust(P, 0, c.rho) * this.reverser;
        T = fwd - rev;
      } else T = this.propThrust(P, c.V, c.rho);
    } else {
      const cd = d.windmillCd + (d.featherCd - d.windmillCd) * this.feather;
      T = -0.5 * c.rho * c.V * c.V * A * cd;
    }
    this.force = T;
    this.slipQ = T > 0 ? T / A : 0;
    const omega = (2 * Math.PI * d.propRpm * Math.max(this.np, 0.2)) / 60;
    this.torque = st.running ? P / omega : 0;
    if (st.running) {
      const frac = P / d.ratedPowerW;
      const bsfc = d.bsfc * Math.sqrt(c.Tamb / 288.15) * (1 + 0.5 * (1 - Math.min(1, frac / 0.9)) ** 2);
      this.fuelKgS = Math.max((bsfc * P) / 1000 / 3600, (0.03 * d.ratedPowerW * d.bsfc) / 1000 / 3600);
    } else this.fuelKgS = 0;
    st.fuelFlowKgH = this.fuelKgS * 3600;
    st.thrustN = T;
    st.n1 = this.np * 100;
    st.n2 = st.running ? 66 + 34 * this.L : Math.max(0, st.n2 ?? 0);
    const ambC = c.Tamb - 273.15;
    st.egtC = st.running ? ambC + d.ittIdle + (d.ittMax - d.ittIdle) * this.L : ambC;
    st.oilPressPsi = st.running ? 40 + 20 * this.L : 0;
    st.oilTempC = ambC + (st.running ? 60 + 30 * this.L : 0);
    st.vibration = st.running ? 0.2 + 0.4 * this.L : 0;
  }

  update(h: number, c: EngineCond, fuelAvailable: boolean): void {
    const d = this.d, st = this.st;
    if (st.running && (!fuelAvailable || this.cutOn || st.failed)) st.running = false;
    if (this.starting) {
      this.np = Math.min(0.7, this.np + h / 25);
      st.n2 = Math.min(66, (st.n2 ?? 0) + h * 2.6);
      this.feather = Math.max(0, this.feather - h / 6);
      if ((st.n2 ?? 0) >= 66) { this.starting = false; st.running = true; }
      if (this.cutOn || !fuelAvailable || st.failed) this.starting = false;
    }
    // beta / reverse on the ground
    const wantRev = c.reverse > 0.05 && c.onGround && st.running && c.lever < 0.08;
    this.reverser = wantRev ? Math.min(1, this.reverser + h / 1.2) : Math.max(0, this.reverser - h / 1.2);
    if (st.running) {
      this.offTime = 0;
      this.feather = Math.max(0, this.feather - h / 4);
      const Lc = this.reverser > 0 ? (wantRev ? 0.75 * c.reverse * this.reverser : 0) : levelFromLever(c.lever);
      const dL = Lc - this.L;
      this.L += Math.sign(dL) * Math.min(Math.abs(dL) * 2.5 * h, d.spoolRate * h, Math.abs(dL));
      // governed prop speed: 100% in flight, 70% at low ground power
      const npT = c.onGround && this.L < 0.3 && c.gs < 20 ? 0.72 + this.L : 1.0;
      this.np += (Math.min(1, npT) - this.np) * Math.min(1, h / 2);
    } else if (!this.starting) {
      this.L = Math.max(0, this.L - h * 0.5);
      this.offTime += h;
      if (this.offTime > d.autoFeatherS) this.feather = Math.min(1, this.feather + h / 3);
      const npWm = (1 - this.feather) * Math.min(0.9, c.V / 120) + this.feather * 0.05;
      this.np += (npWm - this.np) * Math.min(1, h / 3);
      st.n2 = Math.max(0, (st.n2 ?? 0) - h * 6);
    }
    this.outputs(c);
  }

  settle(c: EngineCond, running: boolean): void {
    this.st.running = running && !this.st.failed; this.starting = false;
    this.reverser = 0; this.offTime = this.st.running ? 0 : 10;
    this.L = this.st.running ? levelFromLever(c.lever) : 0;
    this.feather = this.st.running ? 0 : 1;
    this.np = this.st.running ? (c.onGround && c.gs < 20 && this.L < 0.3 ? 0.72 + this.L : 1) : 0.05;
    this.st.n2 = this.st.running ? 66 + 34 * this.L : 0;
    this.outputs(c);
  }
  fail(): void { this.st.failed = true; this.st.running = false; this.starting = false; }
  cut(on: boolean): void { this.cutOn = on; }
  start(): boolean {
    if (this.st.failed || this.cutOn || this.st.running) return this.st.running;
    this.starting = true; return true;
  }
  stop(): void { this.st.running = false; this.starting = false; }
  steadyThrust(lever: number, c: EngineCond): number {
    const saved = this.L; this.L = levelFromLever(lever);
    const savedNp = this.np; this.np = 1;
    const T = this.propThrust(this.power(c), c.V, c.rho);
    this.L = saved; this.np = savedNp;
    return T;
  }
  steadyPower(lever: number, c: EngineCond): number {
    const saved = this.L; this.L = levelFromLever(lever);
    const P = this.power(c); this.L = saved; return P;
  }
}

export function createEngine(d: TurbofanData | TurbopropData): Turbofan | Turboprop {
  return d.kind === 'turbofan' ? new Turbofan(d) : new Turboprop(d);
}
