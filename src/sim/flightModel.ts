/**
 * FlightModel implementation for the Sparrow GS-1: fixed-step RK4 integration of the 6-DOF
 * equations in dynamics.ts with internal sub-stepping, discrete subsystems (flaps, fuel, engine
 * on/off, crash detection) updated between sub-steps, and instrument data derivation.
 */
import type {
  AircraftState, ControlInputs, FlightData, FlightModel, SpawnConfig, TerrainProvider, Wind,
} from '../contract';
import { AIRCRAFT } from './aircraft';
import { casFromTas, G0, isaAtmosphere, ISA_RHO0, type Atmosphere } from './atmosphere';
import {
  checkContacts, derivatives, elevatorDeflection, makeDiag, NSTATE,
  type ContactStatus, type Ctl, type Diag, type Env,
} from './dynamics';
import { equivalenceRatio, mixturePowerFactor, RPM_PER_RADS } from './engine';
import { trimFlight } from './trim';

const CTL = AIRCRAFT.controls;
const ENG = AIRCRAFT.engine;
const MASS = AIRCRAFT.mass;
/** Largest internal integration step (s). The caller's 1/120 s step is split in two. */
export const MAX_SUBSTEP = 1 / 240;
/** Ground contact is evaluated only when the CG is within this height of the terrain (m). */
const CONTACT_RANGE = 12;
const TWO_PI = Math.PI * 2;

/** Quaternion (contract body -> world) from heading (0 = N, clockwise), pitch (+ up) and roll (+ right wing down). */
export function quatFromEuler(heading: number, pitch: number, roll: number): { x: number; y: number; z: number; w: number } {
  // q = Ry(-heading) * Rx(pitch) * Rz(-roll)
  const hy = -heading / 2, hp = pitch / 2, hr = -roll / 2;
  const cy = Math.cos(hy), sy = Math.sin(hy), cp = Math.cos(hp), sp = Math.sin(hp), cr = Math.cos(hr), sr = Math.sin(hr);
  // Ry * Rx
  const ax = cy * sp, ay = sy * cp, az = -sy * sp, aw = cy * cp;
  // (Ry*Rx) * Rz
  return {
    x: ax * cr + ay * sr,
    y: ay * cr - ax * sr,
    z: aw * sr + az * cr,
    w: aw * cr - az * sr,
  };
}

export class SparrowFlightModel implements FlightModel {
  readonly state: AircraftState = {
    position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 },
    quaternion: { x: 0, y: 0, z: 0, w: 1 }, angularVelocity: { x: 0, y: 0, z: 0 },
    engineRPM: 0, fuelKg: MASS.fuelDefault, flapsActual: 0, onGround: false, stalled: false,
    crashed: false, engineRunning: false, time: 0,
  };
  /** Why the aircraft crashed ('' if it has not). */
  crashReason = '';
  /** Payload (kg) — pilot + passengers + baggage. */
  payloadKg: number = MASS.payload;

  private readonly y = new Float64Array(NSTATE);
  private readonly k1 = new Float64Array(NSTATE);
  private readonly k2 = new Float64Array(NSTATE);
  private readonly k3 = new Float64Array(NSTATE);
  private readonly k4 = new Float64Array(NSTATE);
  private readonly tmp = new Float64Array(NSTATE);
  private readonly diag: Diag = makeDiag();
  private readonly diagK1: Diag = makeDiag();
  private readonly contact: ContactStatus = { onGround: false, crashed: false, reason: '' };
  private readonly env: Env = {
    rho: ISA_RHO0, p: 101325, T: 288.15, a: 340.3, sigma: 1, windX: 0, windY: 0, windZ: 0,
    terrain: null, groundH: 0, nearGround: false, mass: 1000,
  };
  private readonly ctl: Ctl = {
    de: 0, da: 0, dr: 0, steer: 0, throttle: 0, mixture: 1, flap: 0, brake: 0, running: false,
  };
  private lastWind: Wind = { x: 0, y: 0, z: 0 };
  private lastThrottle = 0;
  private lastMixture = 1;

  constructor() { this.pullState(); }

  /** Total mass, kg. */
  get massKg(): number { return MASS.empty + this.payloadKg + this.state.fuelKg; }

  /** Latest internal diagnostics (thrust, torque, manifold pressure, ...). Read-only use. */
  get diagnostics(): Readonly<Diag> { return this.diag; }

  /** Engage the starter: the engine fires if there is fuel and a combustible mixture. */
  startEngine(mixture = this.lastMixture): boolean {
    const st = this.state;
    if (st.crashed || st.fuelKg <= 0) return false;
    const phi = equivalenceRatio(mixture, this.env.sigma);
    if (mixturePowerFactor(phi) < 0.2) return false;
    st.engineRunning = true;
    if (this.y[13] < 700 / RPM_PER_RADS) this.y[13] = 700 / RPM_PER_RADS;
    st.engineRPM = this.y[13] * RPM_PER_RADS;
    return true;
  }

  /** Cut the engine (magnetos off). */
  stopEngine(): void { this.state.engineRunning = false; }

  step(dt: number, controls: ControlInputs, terrain: TerrainProvider, wind: Wind): void {
    const st = this.state;
    if (!(dt > 0)) return;
    if (st.crashed) { st.time += dt; return; }
    this.pushState();
    const y = this.y;
    const n = Math.max(1, Math.ceil(dt / MAX_SUBSTEP - 1e-9));
    const h = dt / n;

    // environment for this step
    const atm = isaAtmosphere(y[1]);
    this.setEnv(atm, wind, terrain);
    this.lastWind = { x: wind.x, y: wind.y, z: wind.z };

    // controls -> surface deflections
    const c = this.ctl;
    c.de = elevatorDeflection(controls.elevator, controls.elevatorTrim);
    c.da = clamp(controls.aileron, -1, 1) * CTL.aileron;
    c.dr = clamp(controls.rudder, -1, 1) * CTL.rudder;
    const gs = Math.hypot(y[3], y[5]);
    c.steer = (clamp(controls.rudder, -1, 1) * CTL.noseSteer) / (1 + (gs / CTL.noseSteerFadeSpeed) ** 2);
    c.throttle = clamp(controls.throttle, 0, 1);
    c.mixture = clamp(controls.mixture, 0, 1);
    c.brake = clamp(controls.brakes, 0, 1);
    this.lastThrottle = c.throttle; this.lastMixture = c.mixture;
    const flapCmd = clamp(controls.flaps, 0, 1);
    const flapRate = 1 / CTL.flapTravelTime;

    for (let s = 0; s < n; s++) {
      // flaps travel at a finite rate
      const df = flapCmd - st.flapsActual;
      st.flapsActual += Math.sign(df) * Math.min(Math.abs(df), flapRate * h);
      c.flap = st.flapsActual;
      c.running = st.engineRunning;
      this.env.mass = this.massKg;

      this.rk4(h);
      // fuel burn (from the sub-step start derivative)
      if (st.engineRunning) {
        st.fuelKg = Math.max(0, st.fuelKg - this.diagK1.fuelFlow * h);
        const pf = mixturePowerFactor(this.diagK1.phi);
        if (st.fuelKg <= 0 || pf < 0.02 || y[13] * RPM_PER_RADS < ENG.stallRPM) st.engineRunning = false;
      }
      st.time += h;

      if (this.env.nearGround) {
        checkContacts(y, this.env, this.contact);
        st.onGround = this.contact.onGround;
        if (this.contact.crashed) { this.crash(this.contact.reason); break; }
      } else st.onGround = false;
    }

    // final evaluation for instruments (load factor, stall state, thrust, ...)
    if (!st.crashed) {
      this.ctl.running = st.engineRunning;
      derivatives(y, this.ctl, this.env, this.k1, this.diag);
      st.stalled = this.diag.sepAvg > 0.3 && this.diag.vAir > 5;
    }
    this.pullState();
  }

  flightData(terrain: TerrainProvider): FlightData {
    const st = this.state, d = this.diag;
    const atm = isaAtmosphere(st.position.y);
    const vx = st.velocity.x - this.lastWind.x, vy = st.velocity.y - this.lastWind.y, vz = st.velocity.z - this.lastWind.z;
    const tas = Math.hypot(vx, vy, vz);
    const q = st.quaternion;
    // body forward (-Z), right (+X), up (+Y) in world
    const fX = -2 * (q.x * q.z + q.w * q.y), fY = -2 * (q.y * q.z - q.w * q.x), fZ = -(1 - 2 * (q.x * q.x + q.y * q.y));
    const rY = 2 * (q.x * q.y + q.w * q.z);
    const uY = 1 - 2 * (q.x * q.x + q.z * q.z);
    let heading = Math.atan2(fX, -fZ);
    if (heading < 0) heading += TWO_PI;
    const pitch = Math.asin(clamp(fY, -1, 1));
    const roll = Math.atan2(-rY, uY);
    // world angular velocity Y component: (R w)_y
    const w = st.angularVelocity;
    const r10 = 2 * (q.x * q.y + q.w * q.z), r11 = uY, r12 = 2 * (q.y * q.z - q.w * q.x);
    const omegaWorldY = r10 * w.x + r11 * w.y + r12 * w.z;
    const ground = terrain.heightAt(st.position.x, st.position.z);
    const running = st.engineRunning;
    return {
      ias: casFromTas(tas, atm),
      tas,
      groundSpeed: Math.hypot(st.velocity.x, st.velocity.z),
      mach: tas / atm.a,
      aoa: d.alpha,
      sideslip: d.beta,
      verticalSpeed: st.velocity.y,
      heading,
      pitch,
      roll,
      altitudeMSL: st.position.y,
      altitudeAGL: Math.max(0, st.position.y - ground - AIRCRAFT.gear.cgHeightStatic),
      nz: -d.sfZ / G0,
      airDensity: atm.rho,
      pressure: atm.p,
      temperature: atm.T,
      rpm: st.engineRPM,
      manifoldPressure: d.map,
      fuelFlowKgPerHour: running ? d.fuelFlow * 3600 : 0,
      fuelKg: st.fuelKg,
      flaps: st.flapsActual,
      turnRate: -omegaWorldY,
      slipBall: clamp(-d.sfY / (0.2 * G0), -1, 1),
    };
  }

  reset(init: SpawnConfig, terrain: TerrainProvider): void {
    const st = this.state;
    st.time = 0; st.crashed = false; st.stalled = false; this.crashReason = '';
    st.fuelKg = MASS.fuelDefault; st.flapsActual = 0;
    st.engineRunning = init.engineRunning;
    const gh = terrain.heightAt(init.x, init.z);
    const y = this.y;
    y.fill(0);
    this.lastWind = { x: 0, y: 0, z: 0 };
    const onGround = init.altitudeAGL <= 0.5 && init.airspeed < 1;
    if (onGround) {
      const q = quatFromEuler(init.headingRad, 0, 0);
      y[0] = init.x; y[1] = gh + AIRCRAFT.gear.cgHeightStatic + 0.02; y[2] = init.z;
      y[6] = q.x; y[7] = q.y; y[8] = q.z; y[9] = q.w;
      y[13] = init.engineRunning ? 700 / RPM_PER_RADS : 0;
      this.pullState();
      // let the oleos settle with the brakes on, then clear residual motion
      const hold: ControlInputs = { elevator: 0, aileron: 0, rudder: 0, throttle: 0, mixture: 1, flaps: 0, brakes: 1, elevatorTrim: 0 };
      const calm: Wind = { x: 0, y: 0, z: 0 };
      for (let i = 0; i < 480 && !st.crashed; i++) this.step(1 / 120, hold, terrain, calm);
      this.pushState();
      y[0] = init.x; y[2] = init.z;
      y[3] = 0; y[4] = 0; y[5] = 0; y[10] = 0; y[11] = 0; y[12] = 0;
      st.time = 0; st.fuelKg = MASS.fuelDefault; st.engineRunning = init.engineRunning;
    } else {
      const alt = gh + Math.max(init.altitudeAGL, 0) + AIRCRAFT.gear.cgHeightStatic;
      const V = Math.max(init.airspeed, 0);
      const trim = trimFlight(Math.max(V, 15), alt, {
        massKg: MASS.empty + this.payloadKg + st.fuelKg, engineRunning: init.engineRunning,
      });
      const q = quatFromEuler(init.headingRad, trim.pitch, 0);
      y[0] = init.x; y[1] = alt; y[2] = init.z;
      const cg = Math.cos(trim.gamma), sg = Math.sin(trim.gamma);
      y[3] = Math.sin(init.headingRad) * V * cg; y[4] = V * sg; y[5] = -Math.cos(init.headingRad) * V * cg;
      y[6] = q.x; y[7] = q.y; y[8] = q.z; y[9] = q.w;
      y[13] = trim.omega;
    }
    this.pullState();
    const atm = isaAtmosphere(y[1]);
    this.setEnv(atm, this.lastWind, terrain);
    this.ctl.running = st.engineRunning;
    derivatives(y, this.ctl, this.env, this.k1, this.diag);
    st.onGround = onGround;
  }

  // ------------------------------------------------------------------------------------------

  private setEnv(atm: Atmosphere, wind: Wind, terrain: TerrainProvider): void {
    const e = this.env, y = this.y;
    e.rho = atm.rho; e.p = atm.p; e.T = atm.T; e.a = atm.a; e.sigma = atm.rho / ISA_RHO0;
    e.windX = wind.x; e.windY = wind.y; e.windZ = wind.z;
    e.terrain = terrain;
    e.groundH = terrain.heightAt(y[0], y[2]);
    e.nearGround = y[1] - e.groundH < CONTACT_RANGE;
    e.mass = this.massKg;
  }

  private rk4(h: number): void {
    const { y, k1, k2, k3, k4, tmp, ctl, env } = this;
    derivatives(y, ctl, env, k1, this.diagK1);
    for (let i = 0; i < NSTATE; i++) tmp[i] = y[i] + 0.5 * h * k1[i];
    derivatives(tmp, ctl, env, k2, this.diag);
    for (let i = 0; i < NSTATE; i++) tmp[i] = y[i] + 0.5 * h * k2[i];
    derivatives(tmp, ctl, env, k3, this.diag);
    for (let i = 0; i < NSTATE; i++) tmp[i] = y[i] + h * k3[i];
    derivatives(tmp, ctl, env, k4, this.diag);
    const h6 = h / 6;
    for (let i = 0; i < NSTATE; i++) y[i] += h6 * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]);
    // renormalise the attitude quaternion
    const qn = Math.hypot(y[6], y[7], y[8], y[9]) || 1;
    y[6] /= qn; y[7] /= qn; y[8] /= qn; y[9] /= qn;
    if (y[13] < 0) y[13] = 0;
  }

  private crash(reason: string): void {
    const st = this.state, y = this.y;
    st.crashed = true; this.crashReason = reason; st.engineRunning = false;
    y[3] = 0; y[4] = 0; y[5] = 0; y[10] = 0; y[11] = 0; y[12] = 0; y[13] = 0;
  }

  /** Copy the public state into the integrator vector (picks up external edits of `state`). */
  private pushState(): void {
    const s = this.state, y = this.y;
    y[0] = s.position.x; y[1] = s.position.y; y[2] = s.position.z;
    y[3] = s.velocity.x; y[4] = s.velocity.y; y[5] = s.velocity.z;
    y[6] = s.quaternion.x; y[7] = s.quaternion.y; y[8] = s.quaternion.z; y[9] = s.quaternion.w;
    y[10] = s.angularVelocity.x; y[11] = s.angularVelocity.y; y[12] = s.angularVelocity.z;
    y[13] = s.engineRPM / RPM_PER_RADS;
  }

  /** Copy the integrator vector into the public state. */
  private pullState(): void {
    const s = this.state, y = this.y;
    s.position.x = y[0]; s.position.y = y[1]; s.position.z = y[2];
    s.velocity.x = y[3]; s.velocity.y = y[4]; s.velocity.z = y[5];
    s.quaternion.x = y[6]; s.quaternion.y = y[7]; s.quaternion.z = y[8]; s.quaternion.w = y[9];
    s.angularVelocity.x = y[10]; s.angularVelocity.y = y[11]; s.angularVelocity.z = y[12];
    s.engineRPM = y[13] * RPM_PER_RADS;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Create a new Sparrow GS-1 flight model (call reset() before stepping). */
export function createFlightModel(): SparrowFlightModel {
  return new SparrowFlightModel();
}
