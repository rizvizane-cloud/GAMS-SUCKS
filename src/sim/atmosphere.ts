/**
 * International Standard Atmosphere (ISA, ICAO Doc 7488) — troposphere, tropopause and the
 * lower stratosphere up to 32 km geopotential altitude — plus airspeed conversions.
 *
 * All values SI: metres, Kelvin, Pascal, kg/m^3, m/s.
 */

/** Sea-level standard values. */
export const ISA_T0 = 288.15;       // K
export const ISA_P0 = 101325;       // Pa
export const ISA_RHO0 = 1.225;      // kg/m^3
export const R_AIR = 287.05287;     // J/(kg K) specific gas constant of dry air
export const GAMMA_AIR = 1.4;       // ratio of specific heats
export const G0 = 9.80665;          // m/s^2 standard gravity
export const ISA_A0 = Math.sqrt(GAMMA_AIR * R_AIR * ISA_T0); // 340.294 m/s

export interface Atmosphere {
  T: number;   // static temperature, K
  p: number;   // static pressure, Pa
  rho: number; // density, kg/m^3
  a: number;   // speed of sound, m/s
}

// Layer base values (geopotential altitude).
const L0 = -0.0065;                             // K/m troposphere lapse rate
const H1 = 11000, T1 = 216.65;                  // tropopause
const P1 = ISA_P0 * Math.pow(T1 / ISA_T0, -G0 / (L0 * R_AIR));      // 22632 Pa
const H2 = 20000;                               // start of the +1 K/km layer
const P2 = P1 * Math.exp((-G0 / (R_AIR * T1)) * (H2 - H1));         // 5474.9 Pa
const L2 = 0.001;                               // K/m 20–32 km lapse rate

/**
 * ISA state at a (geopotential) altitude in metres. Valid from below sea level up to ~32 km;
 * above that the 20–32 km layer is extrapolated.
 */
export function isaAtmosphere(altitudeM: number): Atmosphere {
  let T: number, p: number;
  const h = altitudeM;
  if (h <= H1) {
    T = ISA_T0 + L0 * h;
    p = ISA_P0 * Math.pow(T / ISA_T0, -G0 / (L0 * R_AIR));
  } else if (h <= H2) {
    T = T1;
    p = P1 * Math.exp((-G0 / (R_AIR * T1)) * (h - H1));
  } else {
    T = T1 + L2 * (h - H2);
    p = P2 * Math.pow(T / T1, -G0 / (L2 * R_AIR));
  }
  const rho = p / (R_AIR * T);
  return { T, p, rho, a: Math.sqrt(GAMMA_AIR * R_AIR * T) };
}

/** Density altitude (m): the ISA altitude whose density equals `rho` (troposphere inversion). */
export function densityAltitude(rho: number): number {
  const sigma = rho / ISA_RHO0;
  const n = -G0 / (L0 * R_AIR) - 1; // exponent of the density ratio law, ~4.2559
  const hTrop = (ISA_T0 / -L0) * (1 - Math.pow(sigma, 1 / n));
  if (hTrop <= H1) return hTrop;
  const rho1 = P1 / (R_AIR * T1);
  return H1 - Math.log(rho / rho1) * (R_AIR * T1) / G0;
}

/** Pressure altitude (m) for a static pressure (troposphere + isothermal layer). */
export function pressureAltitude(p: number): number {
  if (p >= P1) return (ISA_T0 / -L0) * (1 - Math.pow(p / ISA_P0, -L0 * R_AIR / G0));
  return H1 - Math.log(p / P1) * (R_AIR * T1) / G0;
}

/**
 * Calibrated airspeed (m/s) from true airspeed using the compressible pitot relation
 * (subsonic): impact pressure qc = p[(1 + 0.2 M^2)^3.5 - 1], CAS = a0 sqrt(5[(qc/p0 + 1)^(2/7) - 1]).
 * Instrument/position errors are not modelled, so IAS == CAS here.
 */
export function casFromTas(tas: number, atm: Atmosphere): number {
  if (tas <= 0) return 0;
  const M = tas / atm.a;
  const qc = atm.p * (Math.pow(1 + 0.2 * M * M, 3.5) - 1);
  return ISA_A0 * Math.sqrt(5 * (Math.pow(qc / ISA_P0 + 1, 2 / 7) - 1));
}

/** Equivalent airspeed (m/s): TAS * sqrt(rho/rho0). */
export function easFromTas(tas: number, rho: number): number {
  return tas * Math.sqrt(rho / ISA_RHO0);
}

/** Inverse of casFromTas (m/s), used to spawn at a given indicated airspeed. */
export function tasFromCas(cas: number, atm: Atmosphere): number {
  if (cas <= 0) return 0;
  const qc = ISA_P0 * (Math.pow(1 + 0.2 * (cas / ISA_A0) ** 2, 3.5) - 1);
  const M = Math.sqrt(5 * (Math.pow(qc / atm.p + 1, 2 / 7) - 1));
  return M * atm.a;
}
