/** Pure dial-scale mappings and simulated engine-monitor values (no DOM; unit-tested). */
import type { AircraftState, FlightData } from '../contract';
import { clamp } from './dynamics';
import { PA_TO_INHG, M_TO_FT, MS_TO_KT } from './warnings';

/** ---- Airspeed indicator: slightly nonlinear dial (low speeds compressed, like a real pitot-capsule dial). */
export const ASI_MAX_KT = 180;
export const ASI_A0 = -150;
export const ASI_A1 = 150;
const ASI_EXP = 1.45;
export function asiAngle(kt: number): number {
  const f = Math.pow(clamp(kt, 0, ASI_MAX_KT + 12) / ASI_MAX_KT, ASI_EXP);
  return ASI_A0 + (ASI_A1 - ASI_A0) * f;
}

/** ---- Altimeter */
export const STD_BARO_INHG = 29.92;
export const inHgToHpa = (inHg: number): number => inHg * 33.8639;
/** Indicated altitude in feet for a given true MSL altitude (m) and Kollsman setting (inHg). */
export function indicatedAltitudeFt(altMslM: number, baroInHg: number): number {
  return altMslM * M_TO_FT + (baroInHg - STD_BARO_INHG) * 1000;
}
/** Needle angles (deg, clockwise from 12 o'clock) of the 100/1000/10000 ft hands. */
export function altimeterHands(altFt: number): { h100: number; h1000: number; h10000: number } {
  return { h100: ((altFt / 1000) % 1) * 360, h1000: ((altFt / 10000) % 1) * 360, h10000: ((altFt / 100000) % 1) * 360 };
}

/** ---- Vertical speed indicator: 0 at 9 o'clock, +-2000 fpm, mildly compressed towards the ends. */
export const VSI_MAX = 2000;
export function vsiAngle(fpm: number): number {
  const f = Math.pow(clamp(Math.abs(fpm), 0, VSI_MAX * 1.1) / VSI_MAX, 0.8);
  const sweep = 162 * f;
  return fpm >= 0 ? -90 + sweep : -90 - sweep;
}

/** ---- Tachometer 0..3500 rpm, 270 deg sweep */
export const TACH_MAX = 3500;
export function tachAngle(rpm: number): number {
  return -135 + 270 * (clamp(rpm, 0, TACH_MAX * 1.03) / TACH_MAX);
}

/** ---- Turn coordinator: airplane symbol tilt (deg, +right) = 20 deg at standard rate (3 deg/s). */
export function turnTiltDeg(turnRateRadS: number): number {
  const degS = (turnRateRadS * 180) / Math.PI;
  return clamp((degS / 3) * 20, -48, 48);
}

/** ---- Generic helper: map value in [lo,hi] linearly to [a0,a1] degrees. */
export function lin(v: number, lo: number, hi: number, a0: number, a1: number): number {
  return a0 + ((clamp(v, lo, hi) - lo) / (hi - lo)) * (a1 - a0);
}

/** ---- Engine monitor values simulated from FlightData */
export interface EngineTargets {
  oilTempF: number;
  oilPressPsi: number;
  egtF: number;
  mpInHg: number;
  amps: number;
  volts: number;
  fuelFlowGph: number;
  powerFrac: number;
}
export const RPM_REDLINE = 2700;

export function engineTargets(d: FlightData, s: AircraftState, timeForNoise = 0): EngineTargets {
  const ambientF = (d.temperature - 273.15) * 1.8 + 32;
  const mpInHg = d.manifoldPressure * PA_TO_INHG;
  const rpmF = clamp(d.rpm / RPM_REDLINE, 0, 1.3);
  const running = s.engineRunning && d.rpm > 300;
  const power = running ? clamp((mpInHg / 29.92) * rpmF, 0, 1.2) : 0;
  const cooling = clamp(1 - d.ias * MS_TO_KT / 70, 0, 1);
  const oilTempF = running ? ambientF + 38 + 120 * power + 18 * cooling * power : ambientF;
  const hot = Math.max(0, oilTempF - 170);
  const oilPressPsi = running || d.rpm > 150 ? clamp(22 + 62 * Math.min(rpmF, 1.0) - 0.18 * hot, 0, 110) * clamp(d.rpm / 500, 0, 1) : 0;
  const egtF = running ? ambientF + 770 + 640 * power : ambientF;
  const idleLow = d.rpm < 900;
  const amps = running ? (idleLow ? -2 + (d.rpm - 500) * 0.012 : 6 + 7 * rpmF + 0.5 * Math.sin(timeForNoise * 0.7)) : -9;
  const volts = running && !idleLow ? 14.1 : 12.2;
  const fuelFlowGph = d.fuelFlowKgPerHour / 2.72; // kg/h -> US gal/h (avgas ~0.72 kg/L)
  return { oilTempF, oilPressPsi, egtF, mpInHg, amps, volts, fuelFlowGph, powerFrac: power };
}
