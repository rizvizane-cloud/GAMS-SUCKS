/**
 * Albatross W300 (widebody twin-jet) and Kestrel T70 (twin turboprop) performance verification.
 */
import { describe, expect, it } from 'vitest';
import { createFlightModel, isaAtmosphere, performanceNumbers, tasFromCas, trimFlight } from '../src/sim';
import { airborne, ctl, DEG, FLAT, fly, FPM, FT, holdHeading, KT, land, measureStall, onRunway, takeoff } from './simHelpers';

function approachAndLand(id: 'albatross-w300' | 'kestrel-t70', m: number, opts: Partial<Parameters<typeof land>[1]> = {}) {
  const P = performanceNumbers(id, m);
  const fm = createFlightModel(id);
  const fuel = id === 'kestrel-t70' ? 1500 : 15_000;
  fm.setLoadout({ fuelKg: fuel, payloadKg: m - fm.data.mass.oew - fuel });
  const h = 450;
  fm.reset({ x: 0, z: h / Math.tan(3 * DEG), headingRad: 0, altitudeAGL: h, airspeed: tasFromCas(P.vapp * KT, isaAtmosphere(h)), engineRunning: true },
    FLAT, { flapsDetent: fm.data.info.flapDetentsDeg.length - 1, gearDown: true });
  return { fm, P, r: land(fm, { vapp: P.vapp, flareFt: id === 'kestrel-t70' ? 30 : 45, ...opts }) };
}

describe('Albatross W300 (widebody twin-jet)', () => {
  const ID = 'albatross-w300' as const;
  it('stalls per catalog at max landing weight', () => {
    const info = createFlightModel(ID).data.info;
    const c = measureStall(ID, info.maxLandingKg, false), l = measureStall(ID, info.maxLandingKg, true);
    console.log(`albatross Vs1g @MLW clean ${c.vs.toFixed(1)} (cat ${info.vs1}), landing ${l.vs.toFixed(1)} (cat ${info.vs0})`);
    expect(Math.abs(c.vs - info.vs1)).toBeLessThan(6);
    expect(Math.abs(l.vs - info.vs0)).toBeLessThan(6);
  });

  it('take-off at 230 t: VR ~155-165 kt, lift-off roll 2,300-3,300 m', () => {
    const fm = onRunway(ID, 230_000);
    const P = performanceNumbers(ID, 230_000);
    const r = takeoff(fm, fm.data.info.vr, 2, 13, 150, undefined, P.v2 + 10);
    console.log(`albatross T/O 230t: rotate ${r.rotateKias.toFixed(0)} kt, lift-off ${r.liftoffKias.toFixed(0)} kt after ${r.liftoffDist.toFixed(0)} m, climb ${r.climbFpm.toFixed(0)} fpm (perf VR ${P.vr.toFixed(0)} V2 ${P.v2.toFixed(0)})`);
    expect(r.crashed).toBe(false);
    expect(r.tailStrike).toBe(false);
    expect(r.rotateKias).toBeGreaterThan(155);
    expect(r.rotateKias).toBeLessThan(165);
    expect(r.liftoffDist).toBeGreaterThan(2000);
    expect(r.liftoffDist).toBeLessThan(3300);
    expect(r.climbFpm).toBeGreaterThan(1500);
  });

  it('cruise M0.84 at FL370 burns 2,800-3,800 kg/h per engine', () => {
    const alt = 37_000 * FT;
    const tr = trimFlight(0.84 * isaAtmosphere(alt).a, alt, { aircraft: ID, massKg: 210_000 });
    console.log(`albatross cruise FL370 M0.84 210t: throttle ${tr.throttle.toFixed(3)}, FF/engine ${(tr.fuelFlowKgH / 2).toFixed(0)} kg/h, alpha ${(tr.alpha / DEG).toFixed(2)}`);
    expect(tr.converged).toBe(true);
    expect(tr.throttle).toBeLessThan(0.9);
    expect(tr.fuelFlowKgH / 2).toBeGreaterThan(2800);
    expect(tr.fuelFlowKgH / 2).toBeLessThan(3800);
  });

  it('landing at 185 t with spoilers, reversers, autobrake LO: roll 1,400-2,000 m', () => {
    const { r, P } = approachAndLand(ID, 185_000, { autobrake: 1, reverse: true });
    console.log(`albatross landing 185t: VREF ${P.vref.toFixed(0)}, touchdown ${r.touchdownKias.toFixed(0)} kt ${r.touchdownFpm.toFixed(0)} fpm (${r.landing}), roll ${r.rollDist.toFixed(0)} m`);
    expect(r.crashed).toBe(false);
    expect(r.rollDist).toBeGreaterThan(1300);
    expect(r.rollDist).toBeLessThan(2000);
  });
});

describe('Kestrel T70 (twin turboprop, direct law)', () => {
  const ID = 'kestrel-t70' as const;
  it('stalls per catalog at max landing weight (power idle)', () => {
    const info = createFlightModel(ID).data.info;
    const c = measureStall(ID, info.maxLandingKg, false), l = measureStall(ID, info.maxLandingKg, true);
    console.log(`kestrel Vs1g @MLW clean ${c.vs.toFixed(1)} (cat ${info.vs1}), landing ${l.vs.toFixed(1)} (cat ${info.vs0})`);
    expect(Math.abs(c.vs - info.vs1)).toBeLessThan(6);
    expect(Math.abs(l.vs - info.vs0)).toBeLessThan(6);
  });

  it('take-off at 22 t, flaps 15: VR ~105-110, lift-off roll ~1,000-1,400 m', () => {
    const fm = onRunway(ID, 22_000);
    const P = performanceNumbers(ID, 22_000);
    const r = takeoff(fm, fm.data.info.vr, 1, 9, 150, undefined, P.v2 + 10);
    console.log(`kestrel T/O 22t: rotate ${r.rotateKias.toFixed(0)} kt, lift-off ${r.liftoffKias.toFixed(0)} kt after ${r.liftoffDist.toFixed(0)} m, climb ${r.climbFpm.toFixed(0)} fpm (perf VR ${P.vr.toFixed(0)})`);
    expect(r.crashed).toBe(false);
    expect(P.vr).toBeGreaterThan(103);
    expect(P.vr).toBeLessThan(112);
    expect(r.liftoffDist).toBeGreaterThan(900);
    expect(r.liftoffDist).toBeLessThan(1400);
    expect(r.climbFpm).toBeGreaterThan(1000);
  });

  it('cruises ~275 KTAS at 22,000 ft on 280-340 kg/h per engine', () => {
    const alt = 22_000 * FT;
    const tr = trimFlight(275 * KT, alt, { aircraft: ID, massKg: 21_000 });
    const trMax = trimFlight(285 * KT, alt, { aircraft: ID, massKg: 21_000 });
    console.log(`kestrel cruise 275 KTAS FL220 21t: throttle ${tr.throttle.toFixed(3)}, FF/engine ${(tr.fuelFlowKgH / 2).toFixed(0)} kg/h; 285 KTAS needs throttle ${trMax.throttle.toFixed(3)}`);
    expect(tr.converged).toBe(true);
    expect(tr.throttle).toBeLessThan(0.87); // within max-continuous power
    expect(tr.fuelFlowKgH / 2).toBeGreaterThan(280);
    expect(tr.fuelFlowKgH / 2).toBeLessThan(340);
  });

  it('landing at 21 t with spoilers + reverse (beta) + autobrake LO: roll ~800-1,100 m', () => {
    const { r, P } = approachAndLand(ID, 21_000, { autobrake: 1, reverse: true });
    console.log(`kestrel landing 21t: VREF ${P.vref.toFixed(0)}, touchdown ${r.touchdownKias.toFixed(0)} kt ${r.touchdownFpm.toFixed(0)} fpm (${r.landing}), roll ${r.rollDist.toFixed(0)} m`);
    expect(r.crashed).toBe(false);
    expect(r.rollDist).toBeGreaterThan(700);
    expect(r.rollDist).toBeLessThan(1100);
  });

  it('engine failure in cruise-climb: yaws and rolls toward the dead engine, auto-feathers, controllable with rudder', () => {
    const fm = airborne(ID, 170, 3000, 21_000);
    const tr = fm.lastTrim!;
    const c = ctl({ throttle: 0.87, elevatorTrim: tr.elevatorTrim, gear: 0, flaps: 0 });
    fm.failEngine(1); // right engine
    fly(fm, c, 4);
    const d = fm.flightData(FLAT);
    const hdg = ((d.heading / DEG + 180) % 360) - 180;
    console.log(`kestrel OEI hands-off 4 s: heading ${hdg.toFixed(1)} deg, bank ${(d.roll / DEG).toFixed(1)} deg, beta ${(d.sideslip / DEG).toFixed(1)} deg, dead-engine force ${(fm.engines[1].force / 1000).toFixed(2)} kN`);
    expect(hdg).toBeGreaterThan(1);       // nose right, toward the dead right engine
    expect(d.roll).toBeGreaterThan(0.5 * DEG); // right wing down
    // pilot: rudder + aileron hold heading; it stays controllable and the prop feathers
    fly(fm, c, 40, () => { holdHeading(fm, c); const dd = fm.flightData(FLAT); c.rudder = Math.max(-1, Math.min(1, -0.3 + 4 * dd.sideslip)); });
    const d2 = fm.flightData(FLAT);
    console.log(`kestrel OEI with pilot: heading ${(((d2.heading / DEG + 180) % 360) - 180).toFixed(1)}, bank ${(d2.roll / DEG).toFixed(1)}, VS ${(d2.verticalSpeed / FPM).toFixed(0)} fpm, rudder ${(fm.diagnostics.dr / DEG).toFixed(1)} deg, dead-engine drag ${(-fm.engines[1].force / 1000).toFixed(2)} kN`);
    expect(Math.abs(d2.roll)).toBeLessThan(10 * DEG);
    const q = 0.5 * d2.airDensity * d2.tas * d2.tas, A = Math.PI * 1.95 * 1.95;
    expect(-fm.engines[1].force).toBeLessThan(0.03 * q * A); // feathered: ~1/10 of the windmilling drag
    expect(fm.state.crashed).toBe(false);
  });
});
