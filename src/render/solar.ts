/**
 * Pure celestial-geometry helpers (no Three.js dependency, unit-tested in tests/render.test.ts).
 *
 * World frame (src/contract.ts): +X East, +Y Up, +Z South (North = -Z).
 * Hour angle convention: H = (hours - 12) * 15 deg, so H < 0 in the morning (sun in the east).
 */

export interface Location {
  /** Geographic latitude in degrees (+north). */
  latitudeDeg: number;
  /** Solar declination in degrees (+23.44 at June solstice, 0 at equinox, -23.44 at December solstice). */
  declinationDeg: number;
}

/** Default: 38 N latitude, late-spring sun (declination +12 deg) => ~14 h day, noon elevation ~64 deg. */
export const DEFAULT_LOCATION: Location = { latitudeDeg: 38, declinationDeg: 12 };

const D2R = Math.PI / 180;

export type V3 = [number, number, number];

/** Wrap hours into [0, 24). */
export function wrapHours(h: number): number {
  return ((h % 24) + 24) % 24;
}

/**
 * Direction (unit vector, world frame) to a body at hour angle `haDeg` and declination `decDeg`
 * seen from latitude `latDeg`. East = +X, Up = +Y, North = -Z.
 */
export function equatorialToWorld(haDeg: number, decDeg: number, latDeg: number): V3 {
  const H = haDeg * D2R;
  const d = decDeg * D2R;
  const p = latDeg * D2R;
  const east = -Math.cos(d) * Math.sin(H);
  const north = Math.sin(d) * Math.cos(p) - Math.cos(d) * Math.cos(H) * Math.sin(p);
  const up = Math.sin(d) * Math.sin(p) + Math.cos(d) * Math.cos(H) * Math.cos(p);
  return [east, up, -north];
}

/** Sun direction (unit, world frame) for a local solar time in hours (0..24, 12 = solar noon). */
export function sunDirection(hours: number, loc: Location = DEFAULT_LOCATION): V3 {
  return equatorialToWorld((wrapHours(hours) - 12) * 15, loc.declinationDeg, loc.latitudeDeg);
}

/** Sun elevation above the horizon in radians. */
export function sunElevation(hours: number, loc: Location = DEFAULT_LOCATION): number {
  return Math.asin(Math.max(-1, Math.min(1, sunDirection(hours, loc)[1])));
}

/**
 * Moon direction. `phase` 0 = new, 0.25 = first quarter, 0.5 = full, 0.75 = last quarter.
 * Simplified model: the moon trails/leads the sun by phase*360 deg of hour angle and its declination
 * swings between +/- the sun's declination (a good-enough ecliptic approximation for a game sky).
 */
export function moonDirection(hours: number, phase: number, loc: Location = DEFAULT_LOCATION): V3 {
  const H = (wrapHours(hours) - 12) * 15 - 360 * phase;
  const dec = loc.declinationDeg * Math.cos(2 * Math.PI * phase) - 5 * Math.sin(2 * Math.PI * phase);
  return equatorialToWorld(H, dec, loc.latitudeDeg);
}

/**
 * Rotation (column-major 3x3, as an array of 9) taking world-frame directions into the "star frame" in which the
 * star catalogue is fixed. The sky rotates about the celestial pole (elevation = latitude, towards North = -Z)
 * once per sidereal day. `dayOfYear` offsets the sky by ~1 deg/day.
 */
export function starRotation(hours: number, latDeg: number, dayOfYear = 150): number[] {
  const theta = -((wrapHours(hours) * 15 + dayOfYear * 0.9856) * D2R);
  const p = latDeg * D2R;
  const ax = 0, ay = Math.sin(p), az = -Math.cos(p); // celestial pole
  const c = Math.cos(theta), s = Math.sin(theta), t = 1 - c;
  // Rodrigues rotation matrix, written column-major for GLSL mat3.
  return [
    t * ax * ax + c, t * ax * ay + s * az, t * ax * az - s * ay,
    t * ax * ay - s * az, t * ay * ay + c, t * ay * az + s * ax,
    t * ax * az + s * ay, t * ay * az - s * ax, t * az * az + c,
  ];
}

/** Elevation-based "how night is it" factor: 0 in full day (sun > +4 deg), 1 deep night (sun < -14 deg). */
export function nightFactor(sunElevRad: number): number {
  const e = sunElevRad / D2R;
  const t = Math.max(0, Math.min(1, (4 - e) / 18));
  return t * t * (3 - 2 * t);
}

/** Smooth-step helper shared by logic and tests. */
export function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
