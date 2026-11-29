/**
 * Flight-dynamics verification for the Sparrow GS-1. Every figure below EMERGES from the force and
 * moment model: the "pilots" here are simple feedback loops on the normal flight controls.
 * A flat TerrainProvider stub stands in for the real world module.
 */
import { describe, expect, it } from 'vitest';
import type { ControlInputs, SurfaceType, TerrainProvider, Wind } from '../src/contract';
import { DEFAULT_CONTROLS } from '../src/contract';
import {
  AIRCRAFT, createFlightModel, createWindModel, isaAtmosphere, tasFromCas, trimFlight,
  type SparrowFlightModel,
} from '../src/sim';

// ---------------------------------------------------------------------------------------------
// helpers
const KT = 0.514444;  // m/s per knot
const FPM = 0.00508;  // m/s per ft/min
const DT = 1 / 120;
const DEG = Math.PI / 180;
const CALM: Wind = { x: 0, y: 0, z: 0 };
const clamp = (v: number, lo = -1, hi = 1): number => Math.max(lo, Math.min(hi, v));

function flatTerrain(elev = 0, surface: SurfaceType = 'runway'): TerrainProvider {
  return { heightAt: () => elev, normalAt: () => ({ x: 0, y: 1, z: 0 }), surfaceAt: () => surface };
}
const FLAT = flatTerrain();

function ctl(over: Partial<ControlInputs> = {}): ControlInputs {
  return { ...DEFAULT_CONTROLS, ...over };
}

/** Airborne spawn at an INDICATED airspeed (kt) and height AGL (m), heading north. */
function airborne(kias: number, agl = 1500, engineRunning = true, terrain = FLAT): SparrowFlightModel {
  const fm = createFlightModel();
  const tas = tasFromCas(kias * KT, isaAtmosphere(agl + AIRCRAFT.gear.cgHeightStatic));
  fm.reset({ x: 0, z: 0, headingRad: 0, altitudeAGL: agl, airspeed: tas, engineRunning }, terrain);
  return fm;
}

function onRunway(engineRunning = true, terrain = FLAT, headingRad = 0): SparrowFlightModel {
  const fm = createFlightModel();
  fm.reset({ x: 0, z: 0, headingRad, altitudeAGL: 0, airspeed: 0, engineRunning }, terrain);
  return fm;
}

/** Run `seconds`; `pilot(t)` is called before every step and may return true to stop early. */
function fly(fm: SparrowFlightModel, c: ControlInputs, seconds: number, pilot?: (t: number) => boolean | void,
  terrain = FLAT, wind: Wind = CALM): number {
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) {
    if (pilot && pilot(i * DT) === true) return i * DT;
    fm.step(DT, c, terrain, wind);
  }
  return seconds;
}

const wrapPi = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

/** Lateral pilot: wing leveller on ailerons, slip-ball centring on rudder. */
function levelWings(fm: SparrowFlightModel, c: ControlInputs, terrain = FLAT): void {
  const d = fm.flightData(terrain);
  const p = -fm.state.angularVelocity.z;
  c.aileron = clamp(-2.0 * d.roll - 0.6 * p);
  c.rudder = clamp(3 * d.sideslip + 0.5 * fm.state.angularVelocity.y);
}

/**
 * Longitudinal pilot: holds an indicated airspeed (m/s) with the elevator. Outer loop: a pitch
 * attitude target that slowly integrates the speed error; inner loop: PI on pitch with rate damping.
 */
function makeSpeedHold(fm: SparrowFlightModel, target: number, e0 = 0, terrain = FLAT) {
  let thetaC = fm.flightData(terrain).pitch, ei = e0;
  return (c: ControlInputs): void => {
    const d = fm.flightData(terrain);
    const err = d.ias - target;
    thetaC = clamp(thetaC + 0.006 * err * DT, -20 * DEG, 20 * DEG);
    const e = thetaC + 0.015 * err - d.pitch;
    ei = clamp(ei + 1.0 * e * DT, -1, 1);
    c.elevator = clamp(ei + 4 * e - 1.2 * fm.state.angularVelocity.x);
  };
}

function totalEnergy(fm: SparrowFlightModel): number {
  const s = fm.state, I = AIRCRAFT.inertia, m = fm.massKg;
  const v = s.velocity, w = s.angularVelocity;
  // aero axes rates: p = -wz, q = wx, r = -wy
  const p = -w.z, q = w.x, r = -w.y;
  const rot = 0.5 * (I.Ixx * p * p + I.Iyy * q * q + I.Izz * r * r) - I.Ixz * p * r;
  const om = (s.engineRPM * 2 * Math.PI) / 60;
  return 0.5 * m * (v.x * v.x + v.y * v.y + v.z * v.z) + m * 9.80665 * s.position.y + rot
    + 0.5 * AIRCRAFT.propeller.inertia * om * om;
}

// ---------------------------------------------------------------------------------------------

describe('integrator sanity', () => {
  it('is deterministic and keeps the quaternion normalised', () => {
    const run = (): SparrowFlightModel => {
      const fm = airborne(90);
      const c = ctl({ throttle: 0.7 });
      fly(fm, c, 60, (t) => {
        c.aileron = 0.6 * Math.sin(0.7 * t);
        c.elevator = 0.2 * Math.sin(0.3 * t);
        c.rudder = 0.3 * Math.sin(1.1 * t);
      });
      return fm;
    };
    const a = run(), b = run();
    expect(a.state).toEqual(b.state);
    const q = a.state.quaternion;
    expect(Math.abs(Math.hypot(q.x, q.y, q.z, q.w) - 1)).toBeLessThan(1e-12);
  });

  it('turbulence helper is seeded and deterministic', () => {
    const w1 = createWindModel({ x: 5, y: 0, z: 0 }, 1.5, 42), w2 = createWindModel({ x: 5, y: 0, z: 0 }, 1.5, 42);
    for (let i = 0; i < 500; i++) {
      const a = w1.sample(DT, 50, 300), b = w2.sample(DT, 50, 300);
      expect(a).toEqual(b);
    }
  });

  it('engine-off flight never gains mechanical energy (aero is dissipative)', () => {
    const fm = airborne(70, 2000, false);
    const c = ctl({ mixture: 0 });
    const hold = makeSpeedHold(fm, 70 * KT, trimFlight(70 * KT, 2001, { engineRunning: false }).elevatorTrim);
    let prev = totalEnergy(fm);
    const e0 = prev;
    let maxRise = 0;
    fly(fm, c, 60, (t) => {
      hold(c);
      levelWings(fm, c);
      if (t > 0 && Math.round(t / DT) % 120 === 0) {
        const e = totalEnergy(fm);
        maxRise = Math.max(maxRise, e - prev);
        prev = e;
      }
    });
    expect(totalEnergy(fm)).toBeLessThan(e0);
    // any 1 s window may not gain more than 0.05% of the aircraft's kinetic energy
    expect(maxRise).toBeLessThan(0.0005 * 0.5 * fm.massKg * (70 * KT) ** 2);
  });

  it('sits still on its gear with the brakes set', () => {
    const fm = onRunway(true);
    const x0 = { ...fm.state.position };
    const c = ctl({ brakes: 1, throttle: 0 });
    fly(fm, c, 20);
    const d = fm.flightData(FLAT);
    expect(fm.state.onGround).toBe(true);
    expect(fm.state.crashed).toBe(false);
    expect(Math.hypot(fm.state.position.x - x0.x, fm.state.position.z - x0.z)).toBeLessThan(0.05);
    expect(d.nz).toBeCloseTo(1, 2);
    expect(d.altitudeAGL).toBeLessThan(0.05);
    expect(Math.abs(d.pitch)).toBeLessThan(2 * DEG);
  });

  it('runs well under 0.2 ms per 1/120 s step', () => {
    const fm = airborne(100);
    const c = ctl({ throttle: 0.7 });
    const g = onRunway(true);
    const cg = ctl({ throttle: 0.4, rudder: 0.3 });
    const N = 6000;
    const t0 = performance.now();
    for (let i = 0; i < N; i++) fm.step(DT, c, FLAT, CALM);
    const tAir = (performance.now() - t0) / N;
    const t1 = performance.now();
    for (let i = 0; i < N; i++) g.step(DT, cg, FLAT, CALM);
    const tGround = (performance.now() - t1) / N;
    console.log(`perf: ${(tAir * 1000).toFixed(1)} us/step airborne, ${(tGround * 1000).toFixed(1)} us/step on ground`);
    expect(tAir).toBeLessThan(0.2);
    expect(tGround).toBeLessThan(0.2);
  });
});

describe('cruise and trim', () => {
  it('hands-off level flight at 100 KIAS settles near trim with sensible AoA and power', () => {
    const agl = 1500;
    const fm = airborne(100, agl);
    const tr = trimFlight(fm.flightData(FLAT).tas, fm.state.position.y);
    expect(tr.converged).toBe(true);
    const c = ctl({ throttle: tr.throttle, elevatorTrim: tr.elevatorTrim });
    const alt0 = fm.state.position.y;
    fly(fm, c, 120); // no pilot at all
    const d = fm.flightData(FLAT);
    console.log(`cruise 100 KIAS @${agl} m: AoA ${(d.aoa / DEG).toFixed(2)} deg, throttle ${tr.throttle.toFixed(2)}, ` +
      `${d.rpm.toFixed(0)} RPM, shaft ${(tr.shaftPower / 1000).toFixed(1)} kW, thrust ${tr.thrust.toFixed(0)} N, ` +
      `MAP ${(d.manifoldPressure / 3386.39).toFixed(1)} inHg, FF ${d.fuelFlowKgPerHour.toFixed(1)} kg/h`);
    expect(Math.abs(d.altitudeMSL - alt0)).toBeLessThan(15);
    expect(Math.abs(d.ias / KT - 100)).toBeLessThan(2);
    expect(d.aoa / DEG).toBeGreaterThan(2);
    expect(d.aoa / DEG).toBeLessThan(5);
    expect(Math.abs(d.roll)).toBeLessThan(5 * DEG);
    expect(tr.shaftPower / 1000).toBeGreaterThan(50);
    expect(tr.shaftPower / 1000).toBeLessThan(95);
    expect(tr.thrust).toBeGreaterThan(800);
    expect(tr.thrust).toBeLessThan(1400);
    expect(d.rpm).toBeGreaterThan(2100);
    expect(d.rpm).toBeLessThan(2600);
    expect(d.fuelFlowKgPerHour).toBeGreaterThan(18);
    expect(d.fuelFlowKgPerHour).toBeLessThan(40);
  });

  it('full-throttle level speed is a plausible 110-130 KTAS at sea level', () => {
    let vmax = 0;
    for (let kt = 100; kt <= 140; kt += 1) {
      const t = trimFlight(kt * KT, 300);
      if (t.converged && t.throttle <= 1) vmax = kt;
    }
    console.log(`Vmax (full throttle, 300 m): ${vmax} KTAS`);
    expect(vmax).toBeGreaterThanOrEqual(110);
    expect(vmax).toBeLessThanOrEqual(130);
  });
});

describe('dynamic stability', () => {
  it('phugoid is a lightly damped, stable long-period oscillation', () => {
    const fm = airborne(90, 1500);
    const tr = trimFlight(fm.flightData(FLAT).tas, fm.state.position.y);
    const c = ctl({ throttle: tr.throttle, elevatorTrim: tr.elevatorTrim });
    // perturb: +8 kt along the flight path
    const v = fm.state.velocity, s = 1 + (8 * KT) / Math.hypot(v.x, v.y, v.z);
    v.x *= s; v.y *= s; v.z *= s;
    const ias: number[] = [];
    fly(fm, c, 300, () => { ias.push(fm.flightData(FLAT).ias); });
    // find successive maxima of IAS
    const peaks: { t: number; v: number }[] = [];
    for (let i = 60; i < ias.length - 60; i++) {
      let isMax = true;
      for (let k = i - 60; k <= i + 60; k++) if (ias[k] > ias[i]) { isMax = false; break; }
      if (isMax) peaks.push({ t: i * DT, v: ias[i] });
    }
    const mean = ias.slice(-6000).reduce((a, b) => a + b, 0) / 6000;
    expect(peaks.length).toBeGreaterThanOrEqual(3);
    const period = (peaks[peaks.length - 1].t - peaks[0].t) / (peaks.length - 1);
    const a1 = peaks[0].v - mean, aN = peaks[peaks.length - 1].v - mean;
    console.log(`phugoid: period ${period.toFixed(1)} s, first peak +${(a1 / KT).toFixed(2)} kt, last +${(aN / KT).toFixed(2)} kt`);
    expect(period).toBeGreaterThan(20);
    expect(period).toBeLessThan(60);
    expect(aN).toBeLessThan(a1 * 0.8);
  });

  it('short-period pitch response to an elevator pulse is well damped', () => {
    const fm = airborne(100, 1500);
    const tr = trimFlight(fm.flightData(FLAT).tas, fm.state.position.y);
    const c = ctl({ throttle: tr.throttle, elevatorTrim: tr.elevatorTrim });
    let qPeak = 0, qLate = 0;
    fly(fm, c, 4, (t) => {
      c.elevator = t < 0.4 ? 0.4 : 0;
      const q = Math.abs(fm.state.angularVelocity.x);
      if (t < 1.5) qPeak = Math.max(qPeak, q);
      else if (t > 3) qLate = Math.max(qLate, q);
    });
    console.log(`short period: peak q ${(qPeak / DEG).toFixed(1)} deg/s, after 3 s ${(qLate / DEG).toFixed(2)} deg/s`);
    expect(qPeak).toBeGreaterThan(3 * DEG);
    expect(qLate).toBeLessThan(0.2 * qPeak);
  });

  it('Dutch roll after a rudder doublet damps out', () => {
    const fm = airborne(100, 1500);
    const tr = trimFlight(fm.flightData(FLAT).tas, fm.state.position.y);
    const c = ctl({ throttle: tr.throttle, elevatorTrim: tr.elevatorTrim });
    let bPeak = 0, bLate = 0;
    fly(fm, c, 15, (t) => {
      c.rudder = t < 0.5 ? 0.5 : t < 1 ? -0.5 : 0;
      const b = Math.abs(fm.flightData(FLAT).sideslip);
      if (t < 3) bPeak = Math.max(bPeak, b); else if (t > 10) bLate = Math.max(bLate, b);
    });
    expect(bPeak).toBeGreaterThan(1 * DEG);
    expect(bLate).toBeLessThan(0.3 * bPeak);
  });
});

/** Slow-deceleration stall entry (about 1 kt/s); returns the minimum IAS before the break. */
function measureStall(flaps: number): { vs: number; stalled: boolean } {
  const fm = airborne(70, 1500);
  fm.state.flapsActual = flaps;
  const tr = trimFlight(fm.flightData(FLAT).tas, fm.state.position.y, { flaps });
  const c = ctl({ throttle: 0, flaps, elevatorTrim: tr.elevatorTrim });
  let minIas = Infinity, stalled = false;
  // hold altitude-ish by pitching up progressively; the elevator reaches the stop after 30 s
  fly(fm, c, 40, (t) => {
    const d = fm.flightData(FLAT);
    c.elevator = Math.min(1, t / 30);
    c.aileron = clamp(-2 * d.roll + 0.6 * fm.state.angularVelocity.z);
    if (!stalled) minIas = Math.min(minIas, d.ias);
    if (fm.state.stalled) stalled = true;
  });
  return { vs: minIas / KT, stalled };
}

describe('low-speed characteristics', () => {
  it('stall speed: clean 45-55 KIAS, full flaps lower', () => {
    const clean = measureStall(0), flaps = measureStall(1);
    console.log(`Vs clean ${clean.vs.toFixed(1)} KIAS, Vs0 (full flaps) ${flaps.vs.toFixed(1)} KIAS`);
    expect(clean.vs).toBeGreaterThan(45);
    expect(clean.vs).toBeLessThan(55);
    expect(flaps.vs).toBeLessThan(clean.vs - 3);
    expect(flaps.vs).toBeGreaterThan(38);
    expect(clean.stalled).toBe(true);
  });

  it('stick-back stall: lift break, nose drop, wing-drop tendency, recovery on release', () => {
    const fm = airborne(65, 1500);
    const tr = trimFlight(fm.flightData(FLAT).tas, fm.state.position.y);
    const c = ctl({ throttle: 0, elevatorTrim: tr.elevatorTrim });
    let tStall = -1, pitchAtStall = 0, minPitchAfter = Infinity, maxRoll = 0;
    // pull smoothly (about 1 kt/s deceleration) to the stop and hold it, no aileron/rudder
    fly(fm, c, 30, (t) => {
      c.elevator = Math.min(1, t / 12);
      const d = fm.flightData(FLAT);
      if (tStall < 0 && fm.state.stalled) { tStall = t; pitchAtStall = d.pitch; }
      if (tStall >= 0) { minPitchAfter = Math.min(minPitchAfter, d.pitch); maxRoll = Math.max(maxRoll, Math.abs(d.roll)); }
      return tStall >= 0 && t > tStall + 4;
    });
    expect(tStall).toBeGreaterThan(0);
    console.log(`stall break: nose drop ${((pitchAtStall - minPitchAfter) / DEG).toFixed(1)} deg, max bank ${(maxRoll / DEG).toFixed(1)} deg`);
    expect(pitchAtStall - minPitchAfter).toBeGreaterThan(5 * DEG); // nose drops while the stick is held back
    expect(maxRoll).toBeGreaterThan(3 * DEG);                       // asymmetric wing drop
    // release: stick forward to neutral, wings level, power on
    const h0 = fm.state.position.y;
    let recovered = -1, minY = h0;
    fly(fm, c, 20, (t) => {
      minY = Math.min(minY, fm.state.position.y);
      c.elevator = 0; c.throttle = 1;
      levelWings(fm, c);
      const d = fm.flightData(FLAT);
      if (recovered < 0 && !fm.state.stalled && d.ias > 60 * KT && d.verticalSpeed > -1) recovered = t;
    });
    console.log(`stall recovery: ${recovered.toFixed(1)} s, height lost ${(h0 - minY).toFixed(0)} m`);
    expect(recovered).toBeGreaterThan(0);
    expect(recovered).toBeLessThan(15);
    expect(fm.state.stalled).toBe(false);
  });

  it('spins with stick held back and full rudder, recovers with opposite rudder', () => {
    const fm = airborne(65, 2500);
    const tr = trimFlight(fm.flightData(FLAT).tas, fm.state.position.y);
    const c = ctl({ throttle: 0, elevatorTrim: tr.elevatorTrim });
    let yawRate = 0;
    fly(fm, c, 20, (t) => {
      c.elevator = Math.min(1, t / 4);
      if (fm.state.stalled || t > 6) c.rudder = -1; // left spin
      if (t > 14) yawRate = Math.max(yawRate, Math.abs(fm.flightData(FLAT).turnRate));
    });
    const stalledInSpin = fm.state.stalled;
    console.log(`spin: yaw rate ${(yawRate / DEG).toFixed(0)} deg/s, stalled ${stalledInSpin}`);
    expect(yawRate).toBeGreaterThan(60 * DEG);
    // PARE: power idle, ailerons neutral, rudder opposite, stick forward
    let stopped = -1;
    fly(fm, c, 20, (t) => {
      c.rudder = 1; c.elevator = -0.3; c.aileron = 0;
      if (stopped < 0 && Math.abs(fm.flightData(FLAT).turnRate) < 15 * DEG && !fm.state.stalled) stopped = t;
      if (stopped >= 0) { c.rudder = 0; c.elevator = 0; }
    });
    expect(stopped).toBeGreaterThan(0);
    expect(fm.state.crashed).toBe(false);
  });
});

describe('takeoff and climb', () => {
  it('full-throttle takeoff lifts off at 55-65 KIAS in 300-450 m and climbs 600-800 ft/min at Vy', () => {
    const fm = onRunway(true);
    const c = ctl({ throttle: 1, brakes: 1 });
    fly(fm, c, 4); // run-up against the brakes
    c.brakes = 0;
    const z0 = fm.state.position.z;
    let liftoffT = -1, liftoffIas = 0, liftoffDist = 0, airborneFor = 0, firstAir = -1, firstAirIas = 0, firstAirDist = 0;
    let thetaCmd = 0, pitchI = 0;
    let hold = makeSpeedHold(fm, 74 * KT, 0.15);
    let h1 = 0, t1 = -1;
    fly(fm, c, 150, (t) => {
      const d = fm.flightData(FLAT);
      const air = !fm.state.onGround;
      // directional control: rudder (and nose-wheel) hold the runway heading
      if (!air || liftoffT < 0) {
        c.rudder = clamp(-3 * wrapPi(d.heading) - 1.0 * d.turnRate);
        c.aileron = clamp(-2 * d.roll + 0.6 * fm.state.angularVelocity.z);
      } else levelWings(fm, c);
      if (liftoffT < 0) {
        // rotate at 55 KIAS to ~10 deg pitch
        if (d.ias > 55 * KT) {
          thetaCmd = Math.min(10 * DEG, thetaCmd + 5 * DEG * DT);
          pitchI = clamp(pitchI + 2 * (thetaCmd - d.pitch) * DT, 0, 1);
          c.elevator = clamp(pitchI + 6 * (thetaCmd - d.pitch) - 1.5 * fm.state.angularVelocity.x);
        } else c.elevator = 0;
        if (air) {
          if (firstAir < 0) { firstAir = t; firstAirIas = d.ias; firstAirDist = z0 - fm.state.position.z; }
          airborneFor += DT;
          if (airborneFor > 1) { liftoffT = firstAir; liftoffIas = firstAirIas; liftoffDist = firstAirDist; }
        } else { airborneFor = 0; firstAir = -1; }
      } else if (t < liftoffT + 8) {
        pitchI = clamp(pitchI + 2 * (9 * DEG - d.pitch) * DT, 0, 1);
        c.elevator = clamp(pitchI + 6 * (9 * DEG - d.pitch) - 1.5 * fm.state.angularVelocity.x);
      } else {
        if (t < liftoffT + 8 + DT) hold = makeSpeedHold(fm, 74 * KT, pitchI);
        hold(c);
        if (t1 < 0 && t > liftoffT + 40) { t1 = t; h1 = fm.state.position.y; }
      }
    });
    const roc = (fm.state.position.y - h1) / (150 - t1);
    const d = fm.flightData(FLAT);
    console.log(`takeoff: liftoff ${(liftoffIas / KT).toFixed(1)} KIAS after ${liftoffDist.toFixed(0)} m (${liftoffT.toFixed(1)} s); ` +
      `climb ${(roc / FPM).toFixed(0)} ft/min at ${(d.ias / KT).toFixed(1)} KIAS, ${d.rpm.toFixed(0)} RPM ${fm.crashReason}`);
    expect(fm.state.crashed).toBe(false);
    expect(liftoffIas / KT).toBeGreaterThan(55);
    expect(liftoffIas / KT).toBeLessThan(65);
    expect(liftoffDist).toBeGreaterThan(300);
    expect(liftoffDist).toBeLessThan(450);
    expect(roc / FPM).toBeGreaterThan(600);
    expect(roc / FPM).toBeLessThan(800);
    expect(Math.abs(d.ias / KT - 74)).toBeLessThan(3);
  });

  it('static thrust and RPM at full throttle are realistic', () => {
    const fm = onRunway(true);
    const c = ctl({ throttle: 1, brakes: 1 });
    fly(fm, c, 5);
    const thrust = fm.diagnostics.thrust;
    console.log(`static: ${fm.state.engineRPM.toFixed(0)} RPM, ${thrust.toFixed(0)} N`);
    expect(fm.state.engineRPM).toBeGreaterThan(2150);
    expect(fm.state.engineRPM).toBeLessThan(2450);
    expect(thrust).toBeGreaterThan(1900);
    expect(thrust).toBeLessThan(2700);
  });
});

describe('engine-out glide', () => {
  it('best glide ratio is about 9:1 near 65-70 KIAS with the prop windmilling', () => {
    let best = { kias: 0, ratio: 0 };
    for (const kias of [58, 62, 66, 70, 75, 80]) {
      const fm = airborne(kias, 2500, false);
      const tr = trimFlight(fm.flightData(FLAT).tas, fm.state.position.y, { engineRunning: false });
      const c = ctl({ throttle: 0, mixture: 0, elevatorTrim: tr.elevatorTrim });
      const hold = makeSpeedHold(fm, kias * KT);
      const pilot = (): void => { hold(c); levelWings(fm, c); };
      fly(fm, c, 20, pilot);
      const p0 = { ...fm.state.position };
      fly(fm, c, 60, pilot);
      const p1 = fm.state.position;
      const ratio = Math.hypot(p1.x - p0.x, p1.z - p0.z) / (p0.y - p1.y);
      expect(fm.state.engineRunning).toBe(false);
      expect(fm.state.engineRPM).toBeGreaterThan(300); // windmilling
      if (ratio > best.ratio) best = { kias, ratio };
    }
    console.log(`best glide ${best.ratio.toFixed(2)}:1 at ${best.kias} KIAS`);
    expect(best.ratio).toBeGreaterThan(8.2);
    expect(best.ratio).toBeLessThan(10.5);
    expect(best.kias).toBeGreaterThanOrEqual(58);
    expect(best.kias).toBeLessThanOrEqual(75);
  });

  it('engine quits on fuel exhaustion and on idle cut-off, and windmills', () => {
    const fm = airborne(90, 1500);
    const c = ctl({ throttle: 0.7 });
    fm.state.fuelKg = 0.02;
    fly(fm, c, 10, () => levelWings(fm, c));
    expect(fm.state.engineRunning).toBe(false);
    expect(fm.state.fuelKg).toBe(0);
    expect(fm.state.engineRPM).toBeGreaterThan(300);

    const g = airborne(90, 1500);
    const c2 = ctl({ throttle: 0.7, mixture: 0 });
    fly(g, c2, 3);
    expect(g.state.engineRunning).toBe(false);
    // restart with the starter once the mixture is rich again
    c2.mixture = 1;
    expect(g.startEngine(1)).toBe(true);
    fly(g, c2, 3);
    expect(g.state.engineRunning).toBe(true);
    expect(g.flightData(FLAT).fuelFlowKgPerHour).toBeGreaterThan(5);
  });
});

describe('ground handling, landing and crashes', () => {
  it('steers with the pedals, brakes to a stop, and grass rolls harder than tarmac', () => {
    const fm = onRunway(true);
    const c = ctl({ throttle: 0.35, rudder: 1 });
    fly(fm, c, 15);
    const h = fm.flightData(FLAT).heading;
    expect(wrapPi(h)).toBeGreaterThan(30 * DEG); // turned right
    expect(fm.state.crashed).toBe(false);
    c.throttle = 0; c.rudder = 0; c.brakes = 1;
    fly(fm, c, 10);
    expect(fm.flightData(FLAT).groundSpeed).toBeLessThan(0.3);

    const coast = (surface: SurfaceType): number => {
      const terr = flatTerrain(0, surface);
      const g = onRunway(true, terr);
      const cc = ctl({ throttle: 0.5 });
      fly(g, cc, 10, undefined, terr);
      return g.flightData(terr).groundSpeed;
    };
    expect(coast('runway')).toBeGreaterThan(coast('grass') + 1);
  });

  it('survives a normal flared landing and rolls to a stop', () => {
    const fm = airborne(65, 60);
    const c = ctl({ throttle: 0.15, flaps: 1 });
    fm.state.flapsActual = 1;
    const tr = trimFlight(fm.flightData(FLAT).tas, fm.state.position.y, { flaps: 1, gammaRad: -3 * DEG });
    c.elevatorTrim = tr.elevatorTrim; c.throttle = Math.max(0, tr.throttle);
    let touchdownVs = 0, touched = false, flareTheta: number | null = null, flareI = 0;
    const hold = makeSpeedHold(fm, 63 * KT, 0);
    fly(fm, c, 90, () => {
      const d = fm.flightData(FLAT);
      levelWings(fm, c);
      if (!touched) {
        if (d.altitudeAGL > 6) hold(c);
        else {
          // flare: pitch up to arrest the sink rate progressively, power to idle
          c.throttle = 0;
          if (flareTheta === null) flareTheta = d.pitch;
          const vsCmd = -0.25 - 0.3 * d.altitudeAGL;
          flareTheta = clamp(flareTheta + 0.08 * (vsCmd - d.verticalSpeed) * DT, -10 * DEG, 12 * DEG);
          const e = flareTheta + 0.04 * (vsCmd - d.verticalSpeed) - d.pitch;
          flareI = clamp(flareI + 1.0 * e * DT, -1, 1);
          c.elevator = clamp(c.elevator * 0 + flareI + 4 * e - 1.2 * fm.state.angularVelocity.x);
        }
        if (fm.state.onGround) { touched = true; touchdownVs = d.verticalSpeed; }
      } else {
        c.elevator = 0; c.throttle = 0; c.brakes = d.groundSpeed < 25 ? 1 : 0.3;
        c.rudder = clamp(-3 * wrapPi(d.heading) - 1.0 * d.turnRate);
      }
    });
    console.log(`landing: touchdown sink ${(touchdownVs / FPM).toFixed(0)} ft/min, crashed=${fm.state.crashed} ${fm.crashReason}`);
    expect(touched).toBe(true);
    expect(fm.state.crashed).toBe(false);
    expect(fm.state.onGround).toBe(true);
    expect(fm.flightData(FLAT).groundSpeed).toBeLessThan(0.5);
  });

  it('crashes in a steep dive into terrain', () => {
    const fm = airborne(110, 150);
    const c = ctl({ throttle: 1, elevator: -1 });
    let t = 0;
    fly(fm, c, 30, (tt) => { t = tt; return fm.state.crashed; });
    expect(fm.state.crashed).toBe(true);
    expect(fm.crashReason).not.toBe('');
    expect(t).toBeLessThan(30);
    // frozen afterwards
    const p = { ...fm.state.position };
    fly(fm, c, 1);
    expect(fm.state.position).toEqual(p);
  });

  it('a heavy vertical impact on the gear is a crash', () => {
    const fm = airborne(60, 0.6);
    fm.state.velocity.y = -6; // ~1200 ft/min onto the runway
    const c = ctl();
    fly(fm, c, 3);
    expect(fm.state.crashed).toBe(true);
  });
});

describe('flight data', () => {
  it('reports heading/attitude/AGL/nz in the contract conventions', () => {
    const fm = createFlightModel();
    fm.reset({ x: 10, z: -20, headingRad: Math.PI / 2, altitudeAGL: 0, airspeed: 0, engineRunning: true }, FLAT);
    let d = fm.flightData(FLAT);
    expect(d.heading).toBeCloseTo(Math.PI / 2, 2);
    expect(d.nz).toBeCloseTo(1, 2);
    expect(d.altitudeAGL).toBeLessThan(0.05);
    expect(d.ias).toBeLessThan(0.1);
    expect(d.rpm).toBeGreaterThan(500); // idling
    expect(d.temperature).toBeCloseTo(288.15, 0);

    // right bank turn -> positive roll and positive turn rate
    const a = airborne(90, 1000);
    const tr = trimFlight(a.flightData(FLAT).tas, a.state.position.y);
    const c = ctl({ throttle: tr.throttle, elevatorTrim: tr.elevatorTrim });
    fly(a, c, 12, (t) => {
      const dd = a.flightData(FLAT);
      c.aileron = clamp(2 * (30 * DEG - dd.roll) + 0.5 * a.state.angularVelocity.z);
      c.elevator = t > 2 ? 0.12 : 0;
    });
    d = a.flightData(FLAT);
    expect(d.roll).toBeGreaterThan(20 * DEG);
    expect(d.turnRate).toBeGreaterThan(2 * DEG);
    expect(d.nz).toBeGreaterThan(1.05);
    expect(d.heading).toBeGreaterThan(5 * DEG);
    expect(d.heading).toBeLessThan(180 * DEG);
    expect(Math.abs(d.slipBall)).toBeLessThan(1);
  });

  it('crosswind changes airspeed and sideslip but not ground physics', () => {
    const fm = airborne(90, 1000);
    const tr = trimFlight(fm.flightData(FLAT).tas, fm.state.position.y);
    const c = ctl({ throttle: tr.throttle, elevatorTrim: tr.elevatorTrim });
    const wind: Wind = { x: -10, y: 0, z: 0 }; // from the east, blowing west
    fm.step(DT, c, FLAT, wind);
    const d = fm.flightData(FLAT);
    expect(d.tas).toBeGreaterThan(d.groundSpeed);
    expect(d.sideslip).toBeGreaterThan(5 * DEG); // relative wind from the right
  });
});
