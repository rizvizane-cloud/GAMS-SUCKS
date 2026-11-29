import { describe, expect, it } from 'vitest';
import {
  casFromTas, densityAltitude, isaAtmosphere, pressureAltitude, tasFromCas,
} from '../src/sim';

describe('ISA atmosphere', () => {
  it('matches the standard table at 0 / 5000 / 11000 / 20000 m (geopotential)', () => {
    const table: [number, number, number, number, number][] = [
      // H,     T (K),  p (Pa),  rho,     a (m/s)
      [0, 288.15, 101325, 1.2250, 340.29],
      [5000, 255.65, 54020, 0.73612, 320.53],
      [11000, 216.65, 22632, 0.36392, 295.07],
      [20000, 216.65, 5474.9, 0.08803, 295.07],
    ];
    for (const [h, T, p, rho, a] of table) {
      const atm = isaAtmosphere(h);
      expect(atm.T).toBeCloseTo(T, 2);
      expect(atm.p / p).toBeCloseTo(1, 3);
      expect(atm.rho / rho).toBeCloseTo(1, 3);
      expect(atm.a).toBeCloseTo(a, 1);
    }
  });

  it('is continuous across the tropopause', () => {
    const lo = isaAtmosphere(10999.999), hi = isaAtmosphere(11000.001);
    expect(Math.abs(lo.p - hi.p)).toBeLessThan(0.01);
    expect(Math.abs(lo.T - hi.T)).toBeLessThan(1e-4);
  });

  it('inverts density and pressure altitude', () => {
    for (const h of [0, 1500, 3000, 8000, 11000, 14000]) {
      const atm = isaAtmosphere(h);
      expect(densityAltitude(atm.rho)).toBeCloseTo(h, 0);
      expect(pressureAltitude(atm.p)).toBeCloseTo(h, 0);
    }
  });

  it('IAS equals TAS at sea level and falls with altitude; tasFromCas inverts casFromTas', () => {
    const sl = isaAtmosphere(0);
    expect(casFromTas(50, sl)).toBeCloseTo(50, 6);
    const hi = isaAtmosphere(3000);
    const cas = casFromTas(60, hi);
    // CAS ~ TAS * sqrt(sigma) at low Mach
    expect(cas).toBeCloseTo(60 * Math.sqrt(hi.rho / 1.225), 0);
    expect(tasFromCas(cas, hi)).toBeCloseTo(60, 6);
  });
});
