/**
 * Pure animation logic for the airliner exteriors (no Three.js objects): flap / slat kinematics, gear sequencing, strut
 * compression, spoiler logic, engine speed mapping, light logic. Unit-tested in tests/exterior.test.ts.
 */
import type { AircraftState, ControlInputs } from '../../../contract';
import { clamp, lerp, smooth, D2R } from './util';

/** Flap surface angle (deg) from the continuous 0..1 lever/actual position and the detent table (detent i at i/(n-1)). */
export function flapAngleDeg(detents: number[], pos: number): number {
  const n = detents.length;
  if (n < 2) return 0;
  const p = clamp(pos, 0, 1) * (n - 1);
  const i = Math.min(n - 2, Math.floor(p));
  return lerp(detents[i], detents[i + 1], p - i);
}

/** Slat deployment 0..1 from the flap position (slats come out with the first detent: ~65% at detent 1, full from detent 2). */
export function slatDeploy(pos: number, nDetents: number, explicit?: number): number {
  if (explicit !== undefined && Number.isFinite(explicit)) return clamp(explicit, 0, 1);
  if (nDetents < 2) return 0;
  const p = clamp(pos, 0, 1) * (nDetents - 1);
  if (p <= 0) return 0;
  if (p <= 1) return 0.65 * smooth(0, 1, p);
  return lerp(0.65, 1, smooth(1, 2, p));
}

/**
 * Fowler flap: translation along the chord (aft) and down (in chord-fraction units of the local chord) plus rotation.
 * The flap first runs aft nearly straight (small deflections), then drops and rotates.
 */
export function flapKinematics(deltaDeg: number, chord: number, maxDeg: number): { aft: number; down: number; rot: number } {
  const x = clamp(deltaDeg / Math.max(1e-3, maxDeg), 0, 1);
  const aft = chord * 0.20 * (1 - Math.pow(1 - x, 1.6));
  const down = chord * (0.010 * x + 0.085 * x * x);
  return { aft, down, rot: deltaDeg * D2R };
}

/** Slat: translates forward + down along its track and rotates nose-down. `deploy` 0..1. */
export function slatKinematics(deploy: number, chord: number): { fwd: number; down: number; rot: number } {
  const d = clamp(deploy, 0, 1);
  return { fwd: chord * 0.045 * d, down: chord * 0.028 * d, rot: 0.40 * d };
}

/** Gear sequencing from the actual extension g (0 = up and locked, 1 = down and locked). */
export function gearSequence(g: number): { leg: number; doors: number } {
  const x = clamp(g, 0, 1);
  const leg = smooth(0.10, 0.90, x);                                   // 0 = stowed, 1 = extended
  const doors = smooth(0.0, 0.10, x) * (1 - smooth(0.90, 1.0, x));       // opens before the leg moves, closes after it locks
  return { leg, doors };
}

/**
 * Leg retraction geometry: the leg pivots at the attach point; strut axis points straight down when extended and toward the
 * bay point when retracted; the strut shortens when the bay is nearer than the extended axle distance.
 */
export function legRetraction(attach: [number, number, number], bay: [number, number, number], axleDist: number): { angle: number; axis: [number, number, number]; shortenTo: number } {
  const d: [number, number, number] = [bay[0] - attach[0], bay[1] - attach[1], bay[2] - attach[2]];
  const len = Math.hypot(d[0], d[1], d[2]) || 1;
  const u: [number, number, number] = [d[0] / len, d[1] / len, d[2] / len];
  // rotation taking (0,-1,0) to u: axis = down x u = (-uz, 0, ux)
  const cross: [number, number, number] = [-u[2], 0, u[0]];
  const cl = Math.hypot(cross[0], cross[1], cross[2]);
  const angle = Math.atan2(cl, -u[1]);
  const axis: [number, number, number] = cl > 1e-6 ? [cross[0] / cl, cross[1] / cl, cross[2] / cl] : [1, 0, 0];
  return { angle, axis, shortenTo: Math.min(axleDist, len) };
}

export interface CompressionState { x: number; v: number }
/** Oleo compression (m) spring-damper towards the static value; `impulse` adds a touchdown kick (m/s). Returns new state. */
export function stepOleo(st: CompressionState, target: number, stroke: number, dt: number, impulse = 0): CompressionState {
  let { x, v } = st;
  v += impulse;
  const n = Math.max(1, Math.ceil(dt / 0.004)), h = dt / n;
  for (let i = 0; i < n; i++) {
    v += (-260 * (x - target) - 22 * v) * h;
    x += v * h;
    if (x < 0) { x = 0; v = Math.max(0, v); }
    if (x > stroke) { x = stroke; v = Math.min(0, v); }
  }
  return { x, v };
}

/** Spoiler deployment target 0..1 given the lever, auto ground spoilers, reversers and roll demand (`side` = -1 left, +1 right). */
export function spoilerTarget(lever: number, armed: boolean, onGround: boolean, throttle: number, groundSpeed: number, reverser: number): number {
  const ground = onGround && ((armed && throttle < 0.2 && groundSpeed > 15) || reverser > 0.15 || (groundSpeed > 25 && lever > 0.5));
  return Math.max(clamp(lever, 0, 1), ground ? 1 : 0);
}
export function rollSpoiler(aileron: number, side: number, outboard: number): number {
  // aileron + = roll right: right wing spoilers rise
  const demand = side > 0 ? aileron : -aileron;
  return clamp((demand - 0.25) / 0.75, 0, 1) * outboard * 0.55;
}

/** N1 (%) per engine from the state with fallbacks for trainer-style states. */
export function engineN1(s: AircraftState, c: ControlInputs, i: number, kind: 'turbofan' | 'turboprop'): number {
  const e = s.engines?.[i];
  if (e) return e.running ? e.n1 : Math.max(0, e.n1);
  if (c.engineCut?.[i]) return 0;
  if (!s.engineRunning) return 0;
  if (kind === 'turboprop') return clamp((s.engineRPM > 0 ? s.engineRPM / 10.2 : 60 + c.throttle * 40), 0, 110);
  return 22 + c.throttle * 70;
}

/** Strobe double flash (period 1.2 s) and beacon (period 1.3 s). */
export function strobeOn(t: number): number { const p = ((t % 1.2) + 1.2) % 1.2; return (p < 0.07 || (p > 0.2 && p < 0.27)) ? 1 : 0; }
export function beaconOn(t: number): number { const p = ((t % 1.3) + 1.3) % 1.3; return p < 0.42 ? 1 : 0; }

export interface LightLogic { nav: boolean; strobe: boolean; beacon: boolean; landing: boolean; taxi: boolean; turnoff: boolean; logo: boolean; wing: boolean }
export const TEN_THOUSAND_FT_M = 3048;
export function lightLogic(c: ControlInputs, s: AircraftState, gear: number, groundSpeed: number): LightLogic {
  const running = !!s.engineRunning || (s.engines?.some((e) => e.running) ?? false);
  const below10k = s.position.y < TEN_THOUSAND_FT_M;
  const gearDown = gear > 0.6;
  const landing = running && gearDown && ((!s.onGround && below10k) || (s.onGround && (c.throttle > 0.55 || groundSpeed > 30)));
  const taxi = running && gearDown && s.onGround;
  const turnoff = running && s.onGround && groundSpeed < 30;
  return {
    nav: running, strobe: running && (!s.onGround || groundSpeed > 2 || c.throttle > 0.4), beacon: running,
    landing, taxi, turnoff, logo: running && (s.onGround || below10k), wing: running && below10k,
  };
}

/** Ground speed from the velocity vector. */
export function groundSpeedOf(s: AircraftState): number { return Math.hypot(s.velocity.x, s.velocity.z); }
