/**
 * Corvid N200 (narrowbody twin-jet) performance verification. Every number EMERGES from the force
 * and moment model; the "pilots" are simple feedback loops on the normal ControlInputs.
 */
import { describe, expect, it } from 'vitest';
import { createFlightModel, isaAtmosphere, performanceNumbers, tasFromCas, trimFlight } from '../src/sim';
import {
  airborne, clamp, ctl, DEG, DT, FLAT, fly, FPM, FT, holdHeading, KT, land, makePitchPilot, onRunway, takeoff,
} from './simHelpers';

const ID = 'corvid-n200' as const;

/** Slow deceleration at idle holding altitude (direct law, so the stall is reachable): 1-g stall speed. */
export function measureStall(id: Parameters<typeof airborne>[0], massKg: number, landing: boolean): { vs: number; alphaMax: number } {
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

describe('Corvid N200: low-speed aerodynamics', () => {
  it('1-g stall speeds match the catalog (at max landing weight) and stall alpha is ~16 deg clean', () => {
    const info = createFlightModel(ID).data.info;
    const clean = measureStall(ID, info.maxLandingKg, false);
    const ldg = measureStall(ID, info.maxLandingKg, true);
    const clean70 = measureStall(ID, 70_000, false);
    console.log(`corvid Vs1g @MLW clean ${clean.vs.toFixed(1)} kt (cat ${info.vs1}), landing ${ldg.vs.toFixed(1)} kt (cat ${info.vs0}); ` +
      `@70t clean ${clean70.vs.toFixed(1)} kt; alpha at break clean ${(clean.alphaMax / DEG).toFixed(1)} landing ${(ldg.alphaMax / DEG).toFixed(1)} deg`);
    expect(Math.abs(clean.vs - info.vs1)).toBeLessThan(7);
    expect(Math.abs(ldg.vs - info.vs0)).toBeLessThan(6);
    const D = createFlightModel(ID);
    D.reset({ x: 0, z: 0, headingRad: 0, altitudeAGL: 1000, airspeed: 120, engineRunning: true }, FLAT);
    const aStall = D.diagnostics.alphaStall / DEG;
    expect(aStall).toBeGreaterThan(14.5);
    expect(aStall).toBeLessThan(17.5);
  });
});

describe('Corvid N200: take-off at 70 t, sea level ISA, flaps 5, TOGA', () => {
  const fm = onRunway(ID, 70_000);
  const P = performanceNumbers(ID, 70_000);
  const r = takeoff(fm, fm.data.info.vr, 1, 15, 120, undefined, P.v2 + 10);
  it('rotates at VR and lifts off within a realistic ground roll; climbs ~2,500-3,500 fpm', () => {
    console.log(`corvid T/O 70t: rotate ${r.rotateKias.toFixed(0)} kt, lift-off ${r.liftoffKias.toFixed(0)} kt after ${r.liftoffDist.toFixed(0)} m, ` +
      `initial climb ${r.climbFpm.toFixed(0)} fpm at ${r.v2Kias.toFixed(0)} KIAS (perf V2 ${P.v2.toFixed(0)}, VR ${P.vr.toFixed(0)})`);
    expect(r.crashed).toBe(false);
    expect(r.tailStrike).toBe(false);
    expect(Math.abs(r.rotateKias - fm.data.info.vr)).toBeLessThan(3);
    expect(r.liftoffDist).toBeGreaterThan(1300);
    expect(r.liftoffDist).toBeLessThan(2400);
    expect(r.liftoffKias).toBeGreaterThan(145);
    expect(r.liftoffKias).toBeLessThan(165);
    expect(r.climbFpm).toBeGreaterThan(2300);
    expect(r.climbFpm).toBeLessThan(3600);
  });

  it('engine failure at V1: still climbs at V2 with >1.5% gradient, controllable with the normal law', () => {
    const f = onRunway(ID, 70_000);
    const rr = takeoff(f, f.data.info.vr, 1, 12, 160, { atKias: f.data.info.vr - 6, engine: 1 }, P.v2 + 3);
    const d = f.flightData(FLAT);
    const grad = (100 * d.verticalSpeed) / d.tas;
    console.log(`corvid OEI: lift-off ${rr.liftoffDist.toFixed(0)} m, gradient at ${(d.ias / KT).toFixed(0)} KIAS ${grad.toFixed(2)} %, ` +
      `heading ${(((d.heading / DEG + 180) % 360) - 180).toFixed(1)} deg, rudder ${(f.diagnostics.dr / DEG).toFixed(1)} deg, bank ${(d.roll / DEG).toFixed(1)}`);
    expect(rr.crashed).toBe(false);
    expect(grad).toBeGreaterThan(1.5);
    expect(Math.abs(((d.heading / DEG + 180) % 360) - 180)).toBeLessThan(10);
    expect(f.state.engines![1].running).toBe(false);
    expect(f.state.engines![1].failed).toBe(true);
  });
});

describe('Corvid N200: cruise FL350 M0.78', () => {
  it('trims at ~62 t with throttle 75-85% and 1,000-1,400 kg/h per engine, and flies hands-off', () => {
    const alt = 35_000 * FT;
    const tas = 0.78 * isaAtmosphere(alt).a;
    const tr = trimFlight(tas, alt, { aircraft: ID, massKg: 62_000 });
    console.log(`corvid cruise FL350 M0.78 62t: throttle ${tr.throttle.toFixed(3)}, FF/engine ${(tr.fuelFlowKgH / 2).toFixed(0)} kg/h, ` +
      `alpha ${(tr.alpha / DEG).toFixed(2)} deg, stab ${(tr.stabRad / DEG).toFixed(2)} deg, L/D ${(62_000 * 9.80665 / tr.thrustN).toFixed(1)}`);
    expect(tr.converged).toBe(true);
    expect(tr.throttle).toBeGreaterThan(0.72);
    expect(tr.throttle).toBeLessThan(0.87);
    expect(tr.fuelFlowKgH / 2).toBeGreaterThan(1000);
    expect(tr.fuelFlowKgH / 2).toBeLessThan(1400);

    const kias = tasFromCas(1, isaAtmosphere(alt)); void kias;
    const fm = createFlightModel(ID);
    fm.setLoadout({ fuelKg: 8000, payloadKg: 62_000 - fm.data.mass.oew - 8000 });
    fm.reset({ x: 0, z: 0, headingRad: 0, altitudeAGL: alt, airspeed: tas, engineRunning: true }, FLAT);
    const c = ctl({ throttle: fm.lastTrim!.throttle, gear: 0, flaps: 0 });
    const m0 = fm.massKg, a0 = fm.state.position.y;
    fly(fm, c, 180);
    const d = fm.flightData(FLAT);
    console.log(`corvid hands-off 180 s: dAlt ${(d.altitudeMSL - a0).toFixed(1)} m, M ${d.mach.toFixed(3)}, bank ${(d.roll / DEG).toFixed(2)}, ` +
      `fuel burnt ${(m0 - fm.massKg).toFixed(1)} kg, N1 ${d.n1!.map((n) => n.toFixed(1)).join('/')}, EGT ${d.egtC!.map((n) => n.toFixed(0)).join('/')}`);
    expect(Math.abs(d.altitudeMSL - a0)).toBeLessThan(30);
    expect(Math.abs(d.mach - 0.78)).toBeLessThan(0.01);
    expect(Math.abs(d.roll)).toBeLessThan(2 * DEG);
    expect(m0 - fm.massKg).toBeGreaterThan(100);   // ~2.4 t/h -> ~120 kg in 3 min
    expect(m0 - fm.massKg).toBeLessThan(140);
  });
});

describe('Corvid N200: approach and landing', () => {
  const m = 62_000;
  const P = performanceNumbers(ID, m);
  const approach = (opts: Parameters<typeof land>[1]) => {
    const fm = createFlightModel(ID);
    fm.setLoadout({ fuelKg: 4000, payloadKg: m - fm.data.mass.oew - 4000 });
    const h = 450;
    fm.reset({ x: 0, z: h / Math.tan(3 * DEG), headingRad: 0, altitudeAGL: h, airspeed: tasFromCas(P.vapp * KT, isaAtmosphere(h)), engineRunning: true },
      FLAT, { flapsDetent: fm.data.info.flapDetentsDeg.length - 1, gearDown: true });
    return { fm, r: land(fm, opts) };
  };

  it('VREF ~130-138 kt; stabilised 3 deg approach; landing roll with spoilers + reversers + autobrake LO 1,100-1,700 m', () => {
    const { fm, r } = approach({ vapp: P.vapp, autobrake: 1, reverse: true, flareFt: 40 });
    console.log(`corvid landing 62t: VREF ${P.vref.toFixed(0)} kt, touchdown ${r.touchdownKias.toFixed(0)} kt ${r.touchdownFpm.toFixed(0)} fpm ` +
      `(${r.landing}), roll ${r.rollDist.toFixed(0)} m, peak decel ${r.maxDecel.toFixed(2)} m/s2`);
    expect(P.vref).toBeGreaterThan(128);
    expect(P.vref).toBeLessThan(138);
    expect(r.crashed).toBe(false);
    expect(r.stopped).toBe(true);
    expect(r.touchdownFpm).toBeLessThan(600);
    expect(['normal', 'firm']).toContain(r.landing);
    expect(r.rollDist).toBeGreaterThan(1100);
    expect(r.rollDist).toBeLessThan(1700);
    expect(fm.state.reverser).toBe(0); // auto-stowed below 60 kt
  });

  it('autobrake MED stops shorter than LO; without any deceleration devices the roll is much longer', () => {
    const med = approach({ vapp: P.vapp, autobrake: 2, reverse: true, flareFt: 40 }).r;
    const bare = approach({ vapp: P.vapp, autobrake: 0, reverse: false, spoilers: false, flareFt: 40, seconds: 400 }).r;
    console.log(`corvid landing roll: autobrake MED+rev ${med.rollDist.toFixed(0)} m (peak ${med.maxDecel.toFixed(2)} m/s2), no brakes/rev/spoilers ${bare.rollDist.toFixed(0)} m`);
    expect(med.rollDist).toBeLessThan(1150);
    expect(med.maxDecel).toBeGreaterThan(2.5);
    expect(bare.rollDist).toBeGreaterThan(2500);
  });
});

describe('Corvid N200: hands-off stability at approach speed', () => {
  it('holds flight path and wings level for 60 s after a gust-like disturbance', () => {
    const fm = airborne(ID, 160, 900, 62_000, { flapsDetent: 3, gearDown: false });
    const c = ctl({ throttle: fm.lastTrim!.throttle, flaps: 3 / 6, gear: 0 });
    fm.state.angularVelocity.z = -0.08; // ~4.6 deg/s roll kick
    fm.state.angularVelocity.x = 0.03;
    fly(fm, c, 60);
    const d = fm.flightData(FLAT);
    console.log(`corvid hands-off after kick: bank ${(d.roll / DEG).toFixed(2)} deg, VS ${(d.verticalSpeed / FPM).toFixed(0)} fpm, IAS ${(d.ias / KT).toFixed(1)}`);
    expect(Math.abs(d.roll)).toBeLessThan(12 * DEG); // neutral stick holds the bank it was left at (<33 deg)
    expect(Math.abs(fm.state.angularVelocity.z)).toBeLessThan(0.01);
    expect(Math.abs(d.verticalSpeed)).toBeLessThan(700 * FPM);
  });
});
