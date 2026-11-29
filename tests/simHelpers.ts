/**
 * Shared helpers for the airliner flight-dynamics tests: a local flat terrain stub (the real world
 * module is developed in parallel), unit constants and simple closed-loop "pilots" that use only
 * the normal ControlInputs.
 */
import type { ControlInputs, SurfaceType, TerrainProvider, Wind } from '../src/contract';
import { DEFAULT_CONTROLS } from '../src/contract';
import type { AircraftId } from '../src/aircraft/catalog';
import { AirlinerFlightModel, createFlightModel, isaAtmosphere, performanceNumbers, tasFromCas } from '../src/sim';
import type { AirlinerResetOptions } from '../src/sim';

export const KT = 0.514444;
export const FPM = 0.00508;
export const FT = 0.3048;
export const DT = 1 / 120;
export const DEG = Math.PI / 180;
export const CALM: Wind = { x: 0, y: 0, z: 0 };
export const clamp = (v: number, lo = -1, hi = 1): number => Math.max(lo, Math.min(hi, v));

export function flatTerrain(elev = 0, surface: SurfaceType = 'runway'): TerrainProvider {
  return { heightAt: () => elev, normalAt: () => ({ x: 0, y: 1, z: 0 }), surfaceAt: () => surface };
}
export const FLAT = flatTerrain();

export function ctl(over: Partial<ControlInputs> = {}): ControlInputs {
  return { ...DEFAULT_CONTROLS, ...over };
}

export type Airliner = Exclude<AircraftId, 'sparrow-gs1'>;

/** Model on the runway at rest (heading north) with a loadout. */
export function onRunway(id: Airliner, massKg?: number, fuelKg?: number, terrain = FLAT, engineRunning = true): AirlinerFlightModel {
  const fm = createFlightModel(id);
  if (massKg !== undefined) loadTo(fm, massKg, fuelKg);
  fm.reset({ x: 0, z: 0, headingRad: 0, altitudeAGL: 0, airspeed: 0, engineRunning }, terrain);
  return fm;
}

/** Airborne at an INDICATED airspeed (kt) and altitude MSL (m), heading north. */
export function airborne(id: Airliner, kias: number, altM: number, massKg?: number, opts: AirlinerResetOptions = {},
  terrain = FLAT, fuelKg?: number): AirlinerFlightModel {
  const fm = createFlightModel(id);
  if (massKg !== undefined) loadTo(fm, massKg, fuelKg);
  const tas = tasFromCas(kias * KT, isaAtmosphere(altM));
  fm.reset({ x: 0, z: 0, headingRad: 0, altitudeAGL: altM - terrain.heightAt(0, 0), airspeed: tas, engineRunning: true }, terrain, opts);
  return fm;
}

/** Set the loadout so the total mass is massKg (fuel defaults to 40% of capacity). */
export function loadTo(fm: AirlinerFlightModel, massKg: number, fuelKg?: number): void {
  const m = fm.data.mass;
  const fuel = fuelKg ?? Math.min(m.maxFuel, 0.4 * m.maxFuel);
  fm.setLoadout({ fuelKg: fuel, payloadKg: Math.max(0, massKg - m.oew - fuel) });
}

export function fly(fm: AirlinerFlightModel, c: ControlInputs, seconds: number, pilot?: (t: number) => boolean | void,
  terrain = FLAT, wind: Wind = CALM): number {
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) {
    if (pilot && pilot(i * DT) === true) return i * DT;
    fm.step(DT, c, terrain, wind);
    if (fm.state.crashed) return i * DT;
  }
  return seconds;
}

export const wrapPi = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

/** Pitch-attitude pilot (stick): PID on pitch error. Works through the normal law's g-demand too. */
export function makePitchPilot(fm: AirlinerFlightModel, kp = 8, ki = 1.5, kd = 4, terrain = FLAT) {
  let integ = 0;
  const f = (c: ControlInputs, target: number): void => {
    const d = fm.flightData(terrain);
    const e = target - d.pitch;
    integ = clamp(integ + ki * e * DT, -0.6, 0.6);
    c.elevator = clamp(kp * e + integ - kd * fm.state.angularVelocity.x);
  };
  f.reset = (): void => { integ = 0; };
  return f;
}
export function pitchTo(fm: AirlinerFlightModel, c: ControlInputs, target: number, kp = 8, kd = 4, terrain = FLAT): void {
  const d = fm.flightData(terrain);
  c.elevator = clamp(kp * (target - d.pitch) - kd * fm.state.angularVelocity.x);
}

/** Speed hold on the elevator via a pitch target (outer loop), for the climb/approach phases. */
export function makeSpeedOnPitch(fm: AirlinerFlightModel, targetKt: number, terrain = FLAT) {
  let theta = fm.flightData(terrain).pitch;
  const pp = makePitchPilot(fm, 8, 1.5, 4, terrain);
  const f = (c: ControlInputs): void => {
    const d = fm.flightData(terrain);
    const err = d.ias / KT - f.target;
    theta = clamp(theta + 0.15 * DEG * err * DT, -10 * DEG, 22 * DEG);
    pp(c, clamp(theta + 0.25 * DEG * err, -10 * DEG, 22 * DEG));
  };
  f.target = targetKt;
  return f;
}

/** Lateral pilot: keeps wings level and the runway centreline/heading north. */
export function holdHeading(fm: AirlinerFlightModel, c: ControlInputs, terrain = FLAT, headingTarget = 0): void {
  const d = fm.flightData(terrain);
  const s = fm.state;
  const hdgErr = wrapPi(d.heading - headingTarget);
  if (s.onGround) {
    c.rudder = clamp(-0.02 * s.position.x - 0.15 * s.velocity.x - 3.0 * hdgErr + 4 * s.angularVelocity.y);
    c.aileron = clamp(-1.5 * d.roll);
  } else {
    const bank = clamp(-1.2 * hdgErr - 0.004 * s.position.x, -15 * DEG, 15 * DEG);
    c.aileron = clamp(2.0 * (bank - d.roll) + 0.5 * s.angularVelocity.z);
    c.rudder = 0;
  }
}

export interface TakeoffResult {
  liftoffDist: number; liftoffKias: number; rotateKias: number; crashed: boolean; reason: string;
  climbFpm: number; v2Kias: number; maxPitchDeg: number; tailStrike: boolean;
}

/**
 * Standard take-off: flaps take-off detent, TOGA, rotate at vr (kt) at ~3 deg/s to `pitchDeg`,
 * gear up once climbing, then hold V2+10 on pitch. Measures the lift-off roll (sustained airborne).
 */
export function takeoff(fm: AirlinerFlightModel, vr: number, flapDetent: number, pitchDeg = 15, seconds = 90,
  enginesFail?: { atKias: number; engine: number }, climbKias?: number): TakeoffResult {
  const n = fm.data.info.flapDetentsDeg.length;
  const c = ctl({ throttle: 1, flaps: flapDetent / (n - 1), gear: 1, autobrake: 3, speedbrakeArmed: true });
  const z0 = fm.state.position.z;
  let lift: number | null = null, liftKias = 0, airT = 0, rotKias = 0, theta = 0, maxPitch = 0, unstick = 0, unstickKias = 0;
  let climbFpm = 0, v2 = 0, tail = false, failed = false;
  const hist: number[] = [];
  const pp = makePitchPilot(fm);
  let sh: ReturnType<typeof makeSpeedOnPitch> | null = null;
  fly(fm, c, seconds, (t) => {
    const d = fm.flightData(FLAT);
    const ias = d.ias / KT;
    holdHeading(fm, c);
    if (enginesFail && !failed && ias >= enginesFail.atKias) { fm.failEngine(enginesFail.engine); failed = true; }
    if (rotKias === 0 && ias >= vr) { rotKias = ias; theta = d.pitch; }
    if (rotKias > 0) {
      const lim = fm.state.onGround ? Math.min(pitchDeg, fm.data.tailStrikeDeg - 2) : pitchDeg;
      theta = Math.min(lim * DEG, theta + 3 * DEG * DT);
      if (lift !== null && climbKias !== undefined && d.altitudeAGL > 15) {
        if (!sh) sh = makeSpeedOnPitch(fm, climbKias);
        sh(c);
      } else pp(c, theta);
    } else c.elevator = 0;
    if (fm.diagnostics.warnings.tailStrike) tail = true;
    maxPitch = Math.max(maxPitch, d.pitch / DEG);
    if (!fm.state.onGround && airT === 0) { unstick = z0 - fm.state.position.z; unstickKias = ias; }
    airT = fm.state.onGround ? 0 : airT + DT;
    if (airT > 1 && lift === null) { lift = unstick; liftKias = unstickKias; }
    if (lift !== null && d.verticalSpeed > 2 && d.altitudeAGL > 10) c.gear = 0;
    hist.push(d.altitudeAGL); if (hist.length > 1200) hist.shift();
    if (lift !== null && d.altitudeAGL > 460 && climbFpm === 0) { climbFpm = (hist[hist.length - 1] - hist[0]) / (hist.length * DT) / FPM; v2 = ias; }
    if (climbFpm !== 0) return true;
  });
  return {
    liftoffDist: lift ?? NaN, liftoffKias: liftKias, rotateKias: rotKias, crashed: fm.state.crashed, reason: fm.crashReason,
    climbFpm, v2Kias: v2, maxPitchDeg: maxPitch, tailStrike: tail,
  };
}

export interface LandingResult {
  touchdownFpm: number; touchdownKias: number; rollDist: number; crashed: boolean; reason: string;
  landing: string; stopped: boolean; maxDecel: number; touchdownPitchDeg: number;
}

/**
 * Stabilised approach from `startAglM` on a 3 deg path to a touchdown point at z = 0 (runway north
 * of the start), speed held on the throttle, path on pitch, flare at `flareFt`. After touchdown:
 * derotate, reverse (if wanted), autobrake/brakes. `sinkFpm` overrides the flare to force a firm/hard arrival.
 */
export function land(fm: AirlinerFlightModel, opts: {
  vapp: number; autobrake?: 0 | 1 | 2 | 3; reverse?: boolean; spoilers?: boolean; gearDown?: boolean;
  flareFt?: number; noFlare?: boolean; manualBrakes?: number; seconds?: number; log?: (s: string) => void;
}): LandingResult {
  const D = fm.data;
  const n = D.info.flapDetentsDeg.length;
  const c = ctl({
    flaps: 1, gear: opts.gearDown === false ? 0 : 1, speedbrakeArmed: opts.spoilers !== false, autobrake: opts.autobrake ?? 0,
    throttle: fm.lastTrim?.throttle ?? 0.4, elevatorTrim: fm.lastTrim?.elevatorTrim ?? 0,
  });
  void n;
  const pp = makePitchPilot(fm, 6, 1.0, 4);
  let thI = c.throttle;
  let tdZ: number | null = null, tdFpm = 0, tdKias = 0, tdPitch = 0, maxDecel = 0, flare = false, flareTheta = 0;
  let theta = 0, gI = 0, accel = 0, prevIas = fm.flightData(FLAT).ias / KT;
  const fbw = fm.flightLaw === 'normal';
  let aF = fm.flightData(FLAT).aoa;
  let prevGs = fm.flightData(FLAT).groundSpeed;
  const gamma = -3 * DEG;
  let k = 0;
  fly(fm, c, opts.seconds ?? 240, () => {
    const d = fm.flightData(FLAT);
    const s = fm.state;
    const ias = d.ias / KT;
    accel += ((ias - prevIas) / DT - accel) * (DT / 1.5); prevIas = ias;
    if (opts.log && (k++ % ((d.radioAltitudeM ?? 99) < 30 ? 15 : 240)) === 0) {
      opts.log(`z ${s.position.z.toFixed(0)} ra ${((d.radioAltitudeM ?? 0) / FT).toFixed(1)} vs ${(d.verticalSpeed / FPM).toFixed(0)} ias ${ias.toFixed(1)} th ${(d.pitch / DEG).toFixed(2)} a ${(d.aoa / DEG).toFixed(2)} el ${c.elevator.toFixed(2)} thr ${c.throttle.toFixed(2)} flare ${flare} law ${fm.diagnostics.law} gnd ${s.onGround} loads ${fm.diagnostics.gearLoad.map((x) => (x / 1000).toFixed(0)).join('/')}`);
    }
    holdHeading(fm, c);
    if (tdZ === null) {
      const ra = d.radioAltitudeM ?? d.altitudeAGL;
      // glide path: height target from the distance to the aim point (z = 0, approaching from +z)
      const hT = Math.max(0, s.position.z * Math.tan(-gamma));
      const fh = (opts.flareFt ?? 35) * FT;
      if (!flare && !opts.noFlare && ra < fh) flare = true;
      let vsT: number;
      if (!flare) vsT = clamp(d.groundSpeed * Math.tan(gamma) + 0.12 * (hT - ra), -8, 2);
      else {
        const vs0 = d.groundSpeed * Math.tan(gamma);
        vsT = Math.max(vs0, -0.6 + (ra / fh) * (vs0 + 0.6));
      }
      const V = Math.max(d.tas, 30);
      const gam = Math.asin(clamp(d.verticalSpeed / V));
      const gT = Math.asin(clamp(vsT / V));
      if (fbw) {
        // fly-by-wire: the stick commands flight-path change (load factor)
        gI = clamp(gI + 0.1 * (gT - gam) * DT, -0.2, 0.2);
        c.elevator = clamp((V / ((flare ? 0.8 : 4) * 9.81)) * (gT - gam) + gI);
      } else {
        theta = clamp(theta + 0.3 * (gT - gam) * DT, -5 * DEG, 5 * DEG);
        aF += (d.aoa - aF) * (DT / 8);
        pp(c, clamp(gT + aF + theta + (flare ? 3 : 1) * (gT - gam), -6 * DEG, 12 * DEG));
      }
      const e = ias - opts.vapp;
      if (!flare) {
        thI = clamp(thI - 0.004 * e * DT, 0, 1);
        c.throttle = clamp(thI - 0.04 * e - 0.15 * accel, 0, 1);
      } else if (ra < 20 * FT) c.throttle = 0;
      if (fm.diagnostics.wowMain > 0) {
        tdZ = s.position.z; tdFpm = fm.diagnostics.lastTouchdownFpm; tdKias = ias; tdPitch = d.pitch / DEG;
      }
    } else {
      c.throttle = 0;
      // derotate gently, then hold the nose down
      pp(c, -0.5 * DEG);
      if (opts.reverse) c.reverse = d.groundSpeed > 65 * KT ? 1 : 0;
      if (opts.manualBrakes !== undefined && fm.diagnostics.wowNose) c.brakes = opts.manualBrakes;
      const dec = (prevGs - d.groundSpeed) / DT;
      maxDecel = Math.max(maxDecel, dec);
      if (d.groundSpeed < 1) return true;
    }
    prevGs = d.groundSpeed;
  });
  return {
    touchdownFpm: tdFpm, touchdownKias: tdKias, rollDist: tdZ === null ? NaN : tdZ - fm.state.position.z,
    crashed: fm.state.crashed, reason: fm.crashReason, landing: fm.diagnostics.landing,
    stopped: fm.flightData(FLAT).groundSpeed < 1, maxDecel, touchdownPitchDeg: tdPitch,
  };
}

/** Slow deceleration at idle holding altitude (direct law, so the stall is reachable): 1-g stall speed. */
export function measureStall(id: Airliner, massKg: number, landing: boolean): { vs: number; alphaMax: number } {
  const probe = createFlightModel(id);
  const nd = probe.data.info.flapDetentsDeg.length;
  const det = landing ? nd - 1 : 0;
  const P = performanceNumbers(id, massKg);
  const fm = airborne(id, 1.35 * (landing ? P.vs1gLanding : P.vs1gClean), 3000, massKg, { flapsDetent: det, gearDown: landing });
  fm.flightLaw = 'direct';
  const c = ctl({ throttle: 0, flaps: det / (nd - 1), gear: landing ? 1 : 0, elevatorTrim: fm.lastTrim!.elevatorTrim });
  const alt0 = fm.state.position.y;
  const pp = makePitchPilot(fm, 6, 1, 4);
  let th = fm.flightData(FLAT).pitch, vs = 999, aMax = 0;
  fly(fm, c, 150, () => {
    const d = fm.flightData(FLAT);
    holdHeading(fm, c);
    th = clamp(th + 0.4 * DEG * ((alt0 - d.altitudeMSL) * 0.05 - d.verticalSpeed) * DT, -5 * DEG, 30 * DEG);
    pp(c, th);
    if (d.nz > 0.97) vs = Math.min(vs, d.ias / KT);
    aMax = Math.max(aMax, d.aoa);
    if (fm.state.stalled || d.verticalSpeed < -1500 * FPM) return true;
  });
  return { vs, alphaMax: aMax };
}

