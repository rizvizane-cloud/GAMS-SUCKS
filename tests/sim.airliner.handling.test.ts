/**
 * Airliner ground handling, rejected take-off, engine controls, Mach effects and hot-day thrust.
 */
import { describe, expect, it } from 'vitest';
import { createFlightModel, isaAtmosphere, trimFlight } from '../src/sim';
import { aeroCoefficients, makeAeroOut } from '../src/sim/airliner/aero';
import { airborne, ctl, DEG, FLAT, flatTerrain, fly, FT, holdHeading, KT, onRunway } from './simHelpers';

describe('ground handling', () => {
  it('nose-wheel tiller turns the Corvid tightly at taxi speed; authority fades with speed', () => {
    const fm = onRunway('corvid-n200', 60_000);
    const c = ctl({ throttle: 0.25 });
    fly(fm, c, 40, () => { c.throttle = fm.flightData(FLAT).groundSpeed > 10 * KT ? 0.05 : 0.3; });
    c.nwSteer = 1;
    fly(fm, c, 20, () => { c.throttle = fm.flightData(FLAT).groundSpeed > 10 * KT ? 0.05 : 0.3; });
    const d = fm.flightData(FLAT);
    const radius = d.groundSpeed / Math.abs(d.turnRate);
    console.log(`corvid tiller turn at ${(d.groundSpeed / KT).toFixed(1)} kt: radius ${radius.toFixed(1)} m`);
    expect(radius).toBeGreaterThan(10);
    expect(radius).toBeLessThan(45);
    expect(fm.state.crashed).toBe(false);
  });

  it('six-wheel bogies scrub: the widebody needs more power to keep moving in a tight turn', () => {
    const run = (steer: number): number => {
      const fm = onRunway('albatross-w300', 180_000);
      const c = ctl({ throttle: 0.3, nwSteer: 0 });
      fly(fm, c, 30, () => { c.throttle = fm.flightData(FLAT).groundSpeed > 8 * KT ? 0.0 : 0.35; });
      c.nwSteer = steer;
      let thr = 0, n = 0;
      fly(fm, c, 30, () => { c.throttle = fm.flightData(FLAT).groundSpeed > 8 * KT ? 0.0 : 0.35; thr += c.throttle; n++; });
      return thr / n;
    };
    const straight = run(0), turning = run(0.8);
    console.log(`albatross mean taxi throttle straight ${straight.toFixed(3)}, turning ${turning.toFixed(3)}`);
    expect(turning).toBeGreaterThan(straight);
  });

  it('grass is draggier than the runway', () => {
    const roll = (s: 'runway' | 'grass'): number => {
      const t = flatTerrain(0, s);
      const fm = onRunway('kestrel-t70', 21_000, undefined, t);
      fly(fm, ctl({ throttle: 1, flaps: 0.5 }), 15, () => { holdHeading(fm, ctl(), t); }, t);
      return fm.flightData(t).groundSpeed;
    };
    expect(roll('grass')).toBeLessThan(roll('runway'));
  });

  it('rejected take-off with autobrake RTO: ground spoilers + max braking, stops within ~1.2 km of the abort', () => {
    const fm = onRunway('corvid-n200', 70_000);
    const c = ctl({ throttle: 1, flaps: 1 / 6, autobrake: 3, speedbrakeArmed: true });
    let zAbort = 0, peak = 0, prev = 0;
    fly(fm, c, 90, () => {
      const d = fm.flightData(FLAT);
      holdHeading(fm, c);
      if (!zAbort && d.ias / KT > 130) { zAbort = fm.state.position.z; c.throttle = 0; c.reverse = 1; }
      if (zAbort) { peak = Math.max(peak, (prev - d.groundSpeed) * 120); if (d.groundSpeed < 0.5) return true; }
      prev = d.groundSpeed;
    });
    const dist = zAbort - fm.state.position.z;
    console.log(`corvid RTO from 130 kt: stop distance ${dist.toFixed(0)} m, peak decel ${peak.toFixed(2)} m/s2, spoilers ${fm.diagnostics.groundSpoilers}`);
    expect(fm.diagnostics.groundSpoilers).toBe(true);
    expect(dist).toBeLessThan(1200);
    expect(peak).toBeGreaterThan(4);
  });
});

describe('engine controls', () => {
  it('fuel cut-off shuts an engine down; releasing it while windmilling relights it', () => {
    const fm = airborne('corvid-n200', 250, 4000);
    const c = ctl({ throttle: fm.lastTrim!.throttle, gear: 0, engineCut: [true, false] });
    fly(fm, c, 5);
    expect(fm.state.engines![0].running).toBe(false);
    expect(fm.state.engines![1].running).toBe(true);
    c.engineCut = [false, false];
    fly(fm, c, 40);
    expect(fm.state.engines![0].running).toBe(true);
  });

  it('flat rating: full thrust up to ISA+15, then it falls off on a hot day', () => {
    const t = (dev: number): number => {
      const fm = onRunway('corvid-n200');
      fm.isaDevK = dev;
      fly(fm, ctl({ throttle: 1, brakes: 1 }), 10);
      return fm.state.engines![0].thrustN;
    };
    const isa = t(0), warm = t(15), hot = t(30);
    console.log(`corvid static TOGA thrust ISA ${(isa / 1000).toFixed(1)} kN, ISA+15 ${(warm / 1000).toFixed(1)} kN, ISA+30 ${(hot / 1000).toFixed(1)} kN`);
    expect(warm / isa).toBeGreaterThan(0.995);
    expect(hot / isa).toBeLessThan(0.9);
  });
});

describe('transonic effects', () => {
  it('drag rises steeply beyond Mcrit, Mach tuck pitches nose-down and buffet appears near Mmo', () => {
    const alt = 35_000 * FT, a = isaAtmosphere(alt).a;
    const at = (M: number) => trimFlight(M * a, alt, { aircraft: 'corvid-n200', massKg: 62_000, throttle: 0.6 });
    const t78 = trimFlight(0.78 * a, alt, { aircraft: 'corvid-n200', massKg: 62_000 });
    const t85 = trimFlight(0.85 * a, alt, { aircraft: 'corvid-n200', massKg: 62_000 });
    const cd = (tr: typeof t78) => tr.dragN / (0.5 * isaAtmosphere(alt).rho * (tr.mach * a) ** 2 * 122);
    console.log(`corvid CD M0.78 ${cd(t78).toFixed(4)} -> M0.85 ${cd(t85).toFixed(4)}; stab ${(t78.stabRad / DEG).toFixed(2)} -> ${(t85.stabRad / DEG).toFixed(2)} deg; thr ${t78.throttle.toFixed(2)} -> ${t85.throttle.toFixed(2)}`);
    void at;
    // Mach tuck: at the same AoA and configuration the pitching moment goes nose-down past Mcrit
    const D = createFlightModel('corvid-n200').data;
    const cfg = { fL: 0, fD: 0, slat: 0, gear: 0, spoiler: 0, rollSp: 0, de: 0, ih: 0, da: 0, dr: 0, geLift: 1, geInd: 1 };
    const cm = (M: number) => aeroCoefficients(D.aero, 1 * DEG, 0, M, 0, 0, 0, cfg, makeAeroOut());
    const m70 = cm(0.7), m86 = cm(0.86);
    console.log(`corvid Mcrit at CL ${m70.CL.toFixed(2)}: ${m70.mcrit.toFixed(3)}; Cm(alpha 1 deg) M0.70 ${m70.Cm.toFixed(4)} vs M0.86 ${m86.Cm.toFixed(4)}`);
    console.log(`corvid CD(alpha 1 deg) M0.70 ${m70.CD.toFixed(4)} -> M0.86 ${m86.CD.toFixed(4)}`);
    expect(m86.CD).toBeGreaterThan(m70.CD + 0.003);
    expect(m70.mcrit).toBeGreaterThan(0.76);
    expect(m70.mcrit).toBeLessThan(0.82);
    expect(m86.Cm - (D.aero.Cma * 1 * DEG + D.aero.Cm0)).toBeLessThan(m70.Cm - (D.aero.Cma * 1 * DEG + D.aero.Cm0) - 0.003);
    const fm = createFlightModel('corvid-n200');
    fm.reset({ x: 0, z: 0, headingRad: 0, altitudeAGL: alt, airspeed: 0.88 * a, engineRunning: true }, FLAT);
    fly(fm, ctl({ throttle: fm.lastTrim!.throttle, gear: 0 }), 1);
    expect(fm.diagnostics.buffet).toBeGreaterThan(0.1);
    expect(fm.diagnostics.warnings.overspeed).toBe(true);
  });
});
