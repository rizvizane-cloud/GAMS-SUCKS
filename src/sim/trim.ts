/**
 * Steady-flight trim solver: finds angle of attack, elevator trim, throttle and propeller speed
 * that make the full nonlinear equations of motion stationary (wings level, constant flight-path
 * angle) at a given true airspeed and altitude. Newton iteration with a finite-difference Jacobian.
 */
import { AIRCRAFT } from './aircraft';
import { isaAtmosphere, ISA_RHO0 } from './atmosphere';
import { derivatives, elevatorDeflection, makeDiag, NSTATE, type Ctl, type Env } from './dynamics';
import { RPM_PER_RADS } from './engine';

export interface TrimOptions {
  flaps?: number;          // 0..1 flap position
  gammaRad?: number;       // flight-path angle (+ climb), rad
  massKg?: number;         // total mass (default: empty + payload + default fuel)
  mixture?: number;        // 0..1
  /** If set, throttle is held at this value and the flight-path angle is solved instead. */
  throttle?: number;
  engineRunning?: boolean; // default true
}

export interface TrimResult {
  alpha: number;        // rad
  pitch: number;        // rad
  gamma: number;        // rad flight-path angle
  elevatorTrim: number; // -1..1 (hands-off, stick neutral)
  throttle: number;     // 0..1
  omega: number;        // prop rad/s
  rpm: number;
  thrust: number;       // N
  shaftPower: number;   // W
  converged: boolean;
  residual: number;
}

/** Solve for steady, wings-level flight at true airspeed `tas` (m/s) and altitude (m MSL). */
export function trimFlight(tas: number, altitudeM: number, opts: TrimOptions = {}): TrimResult {
  const atm = isaAtmosphere(altitudeM);
  const M = AIRCRAFT.mass;
  const env: Env = {
    rho: atm.rho, p: atm.p, T: atm.T, a: atm.a, sigma: atm.rho / ISA_RHO0,
    windX: 0, windY: 0, windZ: 0, terrain: null, groundH: -1e9, nearGround: false,
    mass: opts.massKg ?? M.empty + M.payload + M.fuelDefault,
  };
  const running = opts.engineRunning ?? true;
  const ctl: Ctl = {
    de: 0, da: 0, dr: 0, steer: 0, throttle: 0.6, mixture: opts.mixture ?? 1,
    flap: opts.flaps ?? 0, brake: 0, running,
  };
  const fixedThrottle = opts.throttle !== undefined || !running;
  if (opts.throttle !== undefined) ctl.throttle = opts.throttle;
  if (!running) ctl.throttle = 0;
  const y = new Float64Array(NSTATE), dy = new Float64Array(NSTATE);
  const diag = makeDiag();

  // unknowns: alpha, trim, throttle-or-gamma, omega
  const W = env.mass * 9.80665;
  const q0 = 0.5 * atm.rho * tas * tas * AIRCRAFT.geometry.S;
  let x = [
    Math.max(-0.05, Math.min(0.25, (W / q0 - AIRCRAFT.wing.CL0) / AIRCRAFT.wing.CLa)),
    0,
    fixedThrottle ? (running ? 0 : -0.1) : 0.6,
    running ? 2300 / RPM_PER_RADS : tas / (1.1 * AIRCRAFT.propeller.D) * 2 * Math.PI,
  ];
  let gamma = opts.gammaRad ?? 0;

  const residual = (xv: number[], res: number[]): void => {
    const alpha = xv[0];
    if (fixedThrottle) gamma = xv[2]; else ctl.throttle = xv[2];
    ctl.de = elevatorDeflection(0, xv[1]);
    const theta = alpha + gamma;
    // heading north (-Z), pitch theta about body X
    y[0] = 0; y[1] = altitudeM; y[2] = 0;
    y[3] = 0; y[4] = tas * Math.sin(gamma); y[5] = -tas * Math.cos(gamma);
    y[6] = Math.sin(theta / 2); y[7] = 0; y[8] = 0; y[9] = Math.cos(theta / 2);
    y[10] = 0; y[11] = 0; y[12] = 0; y[13] = xv[3];
    derivatives(y, ctl, env, dy, diag);
    // accelerations along / normal to the flight path
    const cg = Math.cos(gamma), sg = Math.sin(gamma);
    res[0] = -dy[5] * cg + dy[4] * sg;       // along path
    res[1] = dy[4] * cg + dy[5] * sg;        // normal to path
    res[2] = dy[10] * 10;                    // pitch acceleration
    res[3] = dy[13] * 0.05;                  // shaft acceleration
  };

  const r0 = [0, 0, 0, 0], r1 = [0, 0, 0, 0];
  const steps = [1e-5, 1e-4, 1e-4, 0.05];
  let norm = Infinity;
  for (let it = 0; it < 60; it++) {
    residual(x, r0);
    norm = Math.hypot(r0[0], r0[1], r0[2], r0[3]);
    if (norm < 1e-7) break;
    const Jm: number[][] = [[], [], [], []];
    for (let j = 0; j < 4; j++) {
      const xs = x.slice(); xs[j] += steps[j];
      residual(xs, r1);
      for (let i = 0; i < 4; i++) Jm[i][j] = (r1[i] - r0[i]) / steps[j];
    }
    const dx = solve4(Jm, r0.map((v) => -v));
    if (!dx) break;
    // damped update with sensible limits
    let lam = 1;
    const maxDa = 0.05;
    if (Math.abs(dx[0]) > maxDa) lam = Math.min(lam, maxDa / Math.abs(dx[0]));
    if (Math.abs(dx[1]) > 0.3) lam = Math.min(lam, 0.3 / Math.abs(dx[1]));
    if (Math.abs(dx[2]) > 0.2) lam = Math.min(lam, 0.2 / Math.abs(dx[2]));
    x = x.map((v, i) => v + lam * dx[i]);
    x[1] = Math.max(-1.5, Math.min(1.5, x[1]));
    if (!fixedThrottle) x[2] = Math.max(0, Math.min(1.2, x[2]));
    x[3] = Math.max(1, x[3]);
  }
  residual(x, r0);
  norm = Math.hypot(r0[0], r0[1], r0[2], r0[3]);
  const thr = fixedThrottle ? ctl.throttle : x[2];
  const ok = norm < 1e-3 && x[1] >= -1 && x[1] <= 1 && thr >= 0 && thr <= 1;
  return {
    alpha: x[0], pitch: x[0] + gamma, gamma, elevatorTrim: x[1], throttle: thr, omega: x[3],
    rpm: x[3] * RPM_PER_RADS, thrust: diag.thrust, shaftPower: diag.qBrake * x[3],
    converged: ok, residual: norm,
  };
}

/** Gaussian elimination with partial pivoting for a 4x4 system. */
function solve4(A: number[][], b: number[]): number[] | null {
  const n = 4;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-12) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = [0, 0, 0, 0];
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x;
}
