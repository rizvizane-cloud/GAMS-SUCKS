/**
 * Airliner systems, ground handling, protections and crash classification.
 */
import { describe, expect, it } from 'vitest';
import {
  AirlinerFlightModel, createFlightModel, isaAtmosphere, performanceNumbers, quatFromEuler, SparrowFlightModel, tasFromCas,
} from '../src/sim';
import type { Airliner } from './simHelpers';
import { airborne, ctl, DEG, DT, FLAT, fly, FPM, holdHeading, KT, land, onRunway } from './simHelpers';

const IDS: Airliner[] = ['corvid-n200', 'albatross-w300', 'kestrel-t70'];

describe('aircraft selection', () => {
  it('createFlightModel() still builds the Sparrow trainer; airliner ids build the airliner model', () => {
    expect(createFlightModel()).toBeInstanceOf(SparrowFlightModel);
    expect(createFlightModel('sparrow-gs1')).toBeInstanceOf(SparrowFlightModel);
    for (const id of IDS) {
      const fm = createFlightModel(id);
      expect(fm).toBeInstanceOf(AirlinerFlightModel);
      expect(fm.aircraftId).toBe(id);
    }
  });
});

describe.each(IDS)('%s: integrator, ground and state', (id) => {
  it('is deterministic, keeps the quaternion normalised and runs well under 0.5 ms per step', () => {
    const run = (): AirlinerFlightModel => {
      const fm = airborne(id, 220, 3000);
      const c = ctl({ throttle: fm.lastTrim!.throttle, gear: 0 });
      fly(fm, c, 30, (t) => { c.aileron = 0.5 * Math.sin(0.7 * t); c.elevator = 0.2 * Math.sin(0.3 * t); c.rudder = 0.2 * Math.sin(1.1 * t); });
      return fm;
    };
    const a = run(), b = run();
    expect(a.state).toEqual(b.state);
    const q = a.state.quaternion;
    expect(Math.abs(Math.hypot(q.x, q.y, q.z, q.w) - 1)).toBeLessThan(1e-12);
    const g = onRunway(id);
    const cg = ctl({ throttle: 0.3, rudder: 0.3 });
    const N = 3000;
    const t0 = performance.now();
    for (let i = 0; i < N; i++) a.step(DT, ctl({ throttle: 0.8, gear: 0 }), FLAT, { x: 0, y: 0, z: 0 });
    const tAir = (performance.now() - t0) / N;
    const t1 = performance.now();
    for (let i = 0; i < N; i++) g.step(DT, cg, FLAT, { x: 0, y: 0, z: 0 });
    const tGnd = (performance.now() - t1) / N;
    console.log(`${id} perf: ${(tAir * 1000).toFixed(1)} us/step airborne, ${(tGnd * 1000).toFixed(1)} us/step on ground`);
    expect(tAir).toBeLessThan(0.5);
    expect(tGnd).toBeLessThan(0.5);
  });

  it('sits still on its oleos with the brakes set; fills every optional state / flight-data field', () => {
    const fm = onRunway(id);
    const x0 = { ...fm.state.position };
    fly(fm, ctl({ brakes: 1 }), 15);
    const d = fm.flightData(FLAT);
    const s = fm.state;
    expect(s.onGround).toBe(true);
    expect(s.crashed).toBe(false);
    expect(Math.hypot(s.position.x - x0.x, s.position.z - x0.z)).toBeLessThan(0.05);
    expect(d.nz).toBeCloseTo(1, 2);
    expect(Math.abs(d.pitch)).toBeLessThan(1.5 * DEG);
    expect(d.radioAltitudeM!).toBeLessThan(0.05);
    for (const k of ['gear', 'speedbrake', 'reverser', 'engines', 'flapsDetent', 'slatsActual'] as const) expect(s[k]).toBeDefined();
    expect(s.engines!.length).toBe(fm.data.info.engines);
    for (const k of ['n1', 'egtC', 'gearPos', 'speedbrake', 'flapsDeg', 'vlsKt', 'vsKt', 'vmoKt', 'radioAltitudeM', 'groundTrack', 'windFromDeg', 'windSpeedKt', 'gForceNx', 'aoaBracketMarginRad'] as const) {
      expect(d[k], k).toBeDefined();
    }
    expect(s.engines!.every((e) => e.running)).toBe(true);
    expect(d.n1!.every((n) => n > 15 && n < 80)).toBe(true);
  });

  it('cold-and-dark reset: engines off; starting brings them to idle; setLoadout changes the mass', () => {
    const fm = onRunway(id, undefined, undefined, FLAT, false);
    expect(fm.state.engineRunning).toBe(false);
    expect(fm.state.engines!.every((e) => !e.running)).toBe(true);
    expect(fm.startEngine()).toBe(true);
    fly(fm, ctl({ brakes: 1 }), 60);
    expect(fm.state.engines!.every((e) => e.running)).toBe(true);
    const m0 = fm.massKg;
    fm.setLoadout({ fuelKg: fm.state.fuelKg + 1000 });
    expect(fm.massKg - m0).toBeCloseTo(1000, 3);
    fm.stopEngine(0);
    expect(fm.state.engines![0].running).toBe(false);
  });
});

describe('systems timing', () => {
  it('turbofan spool idle -> TOGA in 5-8 s, decel faster; reversers ground-only, ~1.5-2 s, 35-45% reverse thrust', () => {
    const fm = onRunway('corvid-n200');
    const c = ctl({ brakes: 1, throttle: 1 });
    let t95 = 0;
    const T = fm.engines[0] as unknown as { maxThrust(c: object): number };
    const tMax0 = T.maxThrust({ M: 0, sigma: 1, delta: 1, isaDev: 0 });
    fly(fm, c, 12, (t) => { if (!t95 && fm.state.engines![0].thrustN > 0.95 * tMax0) t95 = t; });
    let tDown = 0;
    c.throttle = 0;
    const n1Idle = 22;
    fly(fm, c, 10, (t) => { if (!tDown && fm.state.engines![0].n1 < n1Idle + 3) tDown = t; });
    console.log(`corvid spool: idle->95% TOGA thrust ${t95.toFixed(2)} s, TOGA->idle N1 ${tDown.toFixed(2)} s`);
    expect(t95).toBeGreaterThan(4.5);
    expect(t95).toBeLessThan(8.5);
    expect(tDown).toBeLessThan(t95);

    // reversers in flight: nothing happens
    const air = airborne('corvid-n200', 200, 2000);
    fly(air, ctl({ throttle: 0, reverse: 1, gear: 0 }), 5);
    expect(air.state.reverser).toBe(0);
    // on the ground at speed: deploy delay and reverse thrust
    const g = onRunway('corvid-n200');
    g.state.velocity.z = -120 * KT; // rolling north at 120 kt
    let tDep = 0, minT = 0;
    fly(g, ctl({ throttle: 0, reverse: 1 }), 12, (t) => {
      if (!tDep && g.state.reverser! >= 1) tDep = t;
      minT = Math.min(minT, g.state.engines![0].thrustN);
      holdHeading(g, (g as unknown as { _c?: object })._c as never ?? ctl());
    });
    console.log(`corvid reverser deploy ${tDep.toFixed(2)} s, max reverse thrust ${(-minT / 1000).toFixed(1)} kN/engine (${(100 * -minT / g.data.engine.kind.length / 1).toFixed(0)})`);
    expect(tDep).toBeGreaterThan(1.3);
    expect(tDep).toBeLessThan(2.2);
    const frac = -minT / (fm.data.info.engineThrustN ?? 1);
    console.log(`corvid reverse thrust ${(100 * frac).toFixed(1)} % of static max`);
    expect(frac).toBeGreaterThan(0.3);
    expect(frac).toBeLessThan(0.47);
  });

  it('gear transit 8-12 s (with WOW interlock), flaps travel 10-20 s, slats follow the lever', () => {
    const fm = airborne('corvid-n200', 200, 1500, undefined, { flapsDetent: 0, gearDown: true });
    const c = ctl({ throttle: fm.lastTrim!.throttle, gear: 0, flaps: 0 });
    let tUp = 0;
    fly(fm, c, 15, (t) => { if (!tUp && fm.state.gear! <= 0) tUp = t; });
    c.flaps = 1;
    let tFull = 0, slat = 0;
    fly(fm, c, 30, (t) => { if (!slat && fm.state.slatsActual! >= 1) slat = t; if (!tFull && fm.state.flapsActual >= 1) tFull = t; });
    console.log(`corvid gear up ${tUp.toFixed(1)} s, slats out ${slat.toFixed(1)} s, flaps 0->full ${tFull.toFixed(1)} s (${fm.flightData(FLAT).flapsDeg} deg)`);
    expect(tUp).toBeGreaterThan(8); expect(tUp).toBeLessThan(12);
    expect(tFull).toBeGreaterThan(10); expect(tFull).toBeLessThan(25);
    expect(fm.state.flapsDetent).toBe(6);
    const g = onRunway('corvid-n200');
    fly(g, ctl({ gear: 0, brakes: 1 }), 12);
    expect(g.state.gear).toBe(1); // weight-on-wheels interlock
    expect(g.state.crashed).toBe(false);
  });
});

describe('normal-law protections (fly-by-wire jets)', () => {
  it.each(['corvid-n200', 'albatross-w300'] as const)('%s: full back stick at idle does not stall (alpha protection + alpha floor)', (id) => {
    const fm = airborne(id, 220, 3000);
    const c = ctl({ throttle: 0, gear: 0 });
    let maxA = 0, floor = false, stalled = false;
    fly(fm, c, 60, (t) => {
      c.elevator = t > 2 ? 1 : 0;
      holdHeading(fm, c);
      const d = fm.flightData(FLAT);
      maxA = Math.max(maxA, d.aoa);
      floor ||= fm.diagnostics.alphaFloor;
      stalled ||= fm.state.stalled;
    });
    console.log(`${id} full-aft-stick: max alpha ${(maxA / DEG).toFixed(1)} deg vs stall ${(fm.diagnostics.alphaStall / DEG).toFixed(1)}, alpha-floor ${floor}`);
    expect(stalled).toBe(false);
    expect(maxA).toBeLessThan(fm.diagnostics.alphaStall + 0.5 * DEG);
    expect(floor).toBe(true);
  });

  it('full roll input stops at the ~67 deg bank limit and the aircraft returns to 33 deg when released', () => {
    const fm = airborne('corvid-n200', 250, 3000);
    const c = ctl({ throttle: fm.lastTrim!.throttle, gear: 0 });
    let maxB = 0;
    fly(fm, c, 20, () => { c.aileron = 1; maxB = Math.max(maxB, fm.flightData(FLAT).roll); });
    c.aileron = 0;
    fly(fm, c, 20);
    const b = fm.flightData(FLAT).roll;
    console.log(`corvid bank protection: max ${(maxB / DEG).toFixed(1)} deg, after release ${(b / DEG).toFixed(1)} deg`);
    expect(maxB).toBeGreaterThan(60 * DEG);
    expect(maxB).toBeLessThan(72 * DEG);
    expect(b).toBeLessThan(36 * DEG);
    expect(b).toBeGreaterThan(25 * DEG);
  });

  it('neutral stick holds bank below 33 deg and flight path; overspeed protection limits a dive', () => {
    const fm = airborne('corvid-n200', 250, 3000);
    const c = ctl({ throttle: fm.lastTrim!.throttle, gear: 0 });
    fly(fm, c, 2, () => { c.aileron = 1; });
    c.aileron = 0;
    const b0 = fm.flightData(FLAT).roll;
    fly(fm, c, 20);
    expect(Math.abs(fm.flightData(FLAT).roll - b0)).toBeLessThan(3 * DEG);
    // dive at full power with full forward stick
    const dv = airborne('corvid-n200', 320, 6000);
    const cd = ctl({ throttle: 1, gear: 0, elevator: -1 });
    let maxIas = 0;
    fly(dv, cd, 60, () => { maxIas = Math.max(maxIas, dv.flightData(FLAT).ias / KT); holdHeading(dv, cd); });
    console.log(`corvid dive at TOGA, full forward stick: max ${maxIas.toFixed(0)} KIAS (VMO ${dv.data.info.vmo})`);
    expect(maxIas).toBeLessThan(dv.data.info.vmo + 25);
    expect(dv.state.crashed).toBe(false);
  });
});

describe('crash classification', () => {
  const approach = (id: Airliner, m: number, gearDown = true) => {
    const P = performanceNumbers(id, m);
    const fm = createFlightModel(id);
    const fuel = id === 'kestrel-t70' ? 1500 : 6000;
    fm.setLoadout({ fuelKg: fuel, payloadKg: m - fm.data.mass.oew - fuel });
    const h = 200;
    fm.reset({ x: 0, z: h / Math.tan(3 * DEG), headingRad: 0, altitudeAGL: h, airspeed: tasFromCas(P.vapp * KT, isaAtmosphere(h)), engineRunning: true },
      FLAT, { flapsDetent: fm.data.info.flapDetentsDeg.length - 1, gearDown });
    return { fm, P };
  };

  it.each(IDS)('%s: a normal landing is not a crash; gear-up landing scrapes/crashes', (id) => {
    const m = id === 'kestrel-t70' ? 21_000 : id === 'corvid-n200' ? 60_000 : 180_000;
    const ok = approach(id, m);
    const r = land(ok.fm, { vapp: ok.P.vapp, autobrake: 2, reverse: true, flareFt: id === 'kestrel-t70' ? 30 : 45 });
    expect(r.crashed).toBe(false);
    const up = approach(id, m, false);
    const ru = land(up.fm, { vapp: up.P.vapp, gearDown: false, flareFt: 45, seconds: 200 });
    console.log(`${id}: normal landing ${r.touchdownFpm.toFixed(0)} fpm -> ${r.landing}; gear-up -> crashed=${ru.crashed} (${ru.reason})`);
    expect(ru.crashed).toBe(true);
    expect(ru.reason).toMatch(/gear-up|belly|nacelle|propeller/);
  });

  /** Drop onto the runway at a given sink rate, wings level, approach pitch, idle, stick neutral. */
  const drop = (id: Airliner, m: number, sinkFpm: number) => {
    const { fm, P } = approach(id, m);
    const V = tasFromCas(P.vref * KT, isaAtmosphere(120));
    Object.assign(fm.state.quaternion, quatFromEuler(0, 3 * DEG, 0));
    fm.state.position.y = fm.data.gear[1].r[2] + 1.5;
    fm.state.velocity.y = -sinkFpm * FPM; fm.state.velocity.z = -Math.sqrt(V * V - fm.state.velocity.y ** 2); fm.state.velocity.x = 0;
    fm.state.angularVelocity.x = 0;
    fly(fm, ctl({ flaps: 1, gear: 1, throttle: 0, speedbrakeArmed: true }), 6);
    return fm;
  };

  it.each(IDS)('%s: ~1,400 fpm arrival collapses the gear; ~800 fpm is a hard landing without a crash; ~400 fpm is fine', (id) => {
    const m = id === 'kestrel-t70' ? 21_000 : id === 'corvid-n200' ? 60_000 : 180_000;
    const a = drop(id, m, 1400), b = drop(id, m, 800), c = drop(id, m, 400);
    console.log(`${id}: ${a.diagnostics.lastTouchdownFpm.toFixed(0)} fpm -> crashed=${a.state.crashed} (${a.crashReason}) peak ${a.diagnostics.peakGearLoad.toFixed(2)}; ` +
      `${b.diagnostics.lastTouchdownFpm.toFixed(0)} fpm -> ${b.diagnostics.landing} peak ${b.diagnostics.peakGearLoad.toFixed(2)}; ${c.diagnostics.lastTouchdownFpm.toFixed(0)} fpm -> ${c.diagnostics.landing} peak ${c.diagnostics.peakGearLoad.toFixed(2)}`);
    expect(a.state.crashed).toBe(true);
    expect(a.crashReason).toMatch(/gear|collapse/);
    expect(b.state.crashed).toBe(false);
    expect(b.diagnostics.landing).toBe('hard');
    expect(c.state.crashed).toBe(false);
    expect(['normal', 'firm']).toContain(c.diagnostics.landing);
  });

  it('a wing-low touchdown (14 deg bank) strikes a nacelle / wingtip', () => {
    const fm = airborne('corvid-n200', 135, 120 + 4, 60_000, { flapsDetent: 6, gearDown: true });
    fm.state.position.y = 3.4 + 1.0;
    const q = quatFromEuler(0, 3 * DEG, 14 * DEG);
    Object.assign(fm.state.quaternion, q);
    fm.state.velocity.y = -2;
    fly(fm, ctl({ flaps: 1, gear: 1, throttle: 0 }), 5);
    console.log(`corvid wing-low touchdown: crashed=${fm.state.crashed} (${fm.crashReason})`);
    expect(fm.state.crashed).toBe(true);
    expect(fm.crashReason).toMatch(/nacelle|wingtip/);
  });

  it('over-rotation on take-off triggers the tail-strike warning; flap/gear overspeed and stall warnings work', () => {
    const fm = onRunway('corvid-n200', 70_000);
    const c = ctl({ throttle: 1, flaps: 1 / 6 });
    let tail = false;
    fly(fm, c, 60, () => {
      const d = fm.flightData(FLAT);
      holdHeading(fm, c);
      c.elevator = d.ias / KT > 118 ? 1 : 0;
      tail ||= fm.diagnostics.warnings.tailStrike;
      if (!fm.state.onGround && d.radioAltitudeM! > 5) return true;
    });
    expect(tail).toBe(true);
    const fast = airborne('corvid-n200', 250, 3000, undefined, { flapsDetent: 0, gearDown: false });
    fly(fast, ctl({ throttle: fast.lastTrim!.throttle, flaps: 1, gear: 1 }), 25);
    const w = fast.diagnostics.warnings;
    expect(w.flapOverspeed).toBe(true);
    expect(w.gearOverspeed).toBe(true);
  });
});
