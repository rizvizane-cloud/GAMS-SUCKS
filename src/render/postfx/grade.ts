/**
 * Pure maths for the post stack (no three.js, unit-tested in tests/fx.test.ts): filmic tone curve, procedural colour grade
 * (white-balance gain, lift/gamma/gain, saturation, contrast) with day / golden / twilight / night variants, Halton jitter,
 * dynamic-resolution controller, depth helpers. The GLSL in composite.ts mirrors these formulas 1:1.
 */

export type RGB = [number, number, number];
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (a: number, b: number, x: number) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
export const luma = (c: RGB) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

// ---------------------------------------------------------------------------------------------------------------------
// Tone mapping: Stephen Hill's ACES RRT+ODT fit with a highlight-desaturation tail (filmic shoulder that rolls hot colours to white
// instead of clipping them to saturated primaries).
// ---------------------------------------------------------------------------------------------------------------------
const ACES_IN = [[0.59719, 0.35458, 0.04823], [0.07600, 0.90834, 0.01566], [0.02840, 0.13383, 0.83777]];
const ACES_OUT = [[1.60475, -0.53108, -0.07367], [-0.10208, 1.10813, -0.00605], [-0.00327, -0.07276, 1.07602]];
const m3 = (m: number[][], v: RGB): RGB => [
  m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
  m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
  m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
];
function rrtOdt(v: number): number {
  const a = v * (v + 0.0245786) - 0.000090537;
  const b = v * (0.983729 * v + 0.432951) + 0.238081;
  return a / b;
}
/** Exposed linear scene colour -> display linear [0,1]. Matches `filmic()` in composite.ts. */
export function filmic(c: RGB, shoulder = 0.35): RGB {
  const x = m3(ACES_IN, [c[0] / 0.6, c[1] / 0.6, c[2] / 0.6]);
  let y = m3(ACES_OUT, [rrtOdt(x[0]), rrtOdt(x[1]), rrtOdt(x[2])]);
  y = [clamp01(y[0]), clamp01(y[1]), clamp01(y[2])];
  // highlight desaturation: very bright inputs drift to white
  const peak = Math.max(c[0], c[1], c[2]);
  const w = smooth(2.5, 14, peak) * shoulder;
  const l = luma(y);
  return [mix(y[0], l + (1 - l) * 0.9, w), mix(y[1], l + (1 - l) * 0.9, w), mix(y[2], l + (1 - l) * 0.9, w)];
}

// ---------------------------------------------------------------------------------------------------------------------
// Colour grade
// ---------------------------------------------------------------------------------------------------------------------
export interface GradeParams {
  /** per-channel white-balance gain (warm > 1 on R) */
  gain: RGB;
  /** per-channel black lift (added in the shadows) */
  lift: RGB;
  gamma: number;
  saturation: number;
  /** contrast about mid grey (0.18) */
  contrast: number;
}
export const NEUTRAL_GRADE: GradeParams = { gain: [1, 1, 1], lift: [0, 0, 0], gamma: 1, saturation: 1, contrast: 1 };

const GRADE_DAY: GradeParams = { gain: [1.0, 0.995, 0.975], lift: [0.000, 0.001, 0.003], gamma: 1.0, saturation: 1.10, contrast: 1.07 };
const GRADE_GOLDEN: GradeParams = { gain: [1.05, 0.995, 0.92], lift: [0.007, 0.003, 0.010], gamma: 1.0, saturation: 1.14, contrast: 1.10 };
const GRADE_TWILIGHT: GradeParams = { gain: [0.97, 0.995, 1.06], lift: [0.002, 0.003, 0.008], gamma: 1.02, saturation: 1.0, contrast: 1.05 };
const GRADE_NIGHT: GradeParams = { gain: [0.90, 0.99, 1.14], lift: [0.0006, 0.0010, 0.0035], gamma: 1.02, saturation: 0.80, contrast: 1.0 };

function mixGrade(a: GradeParams, b: GradeParams, t: number): GradeParams {
  return {
    gain: [mix(a.gain[0], b.gain[0], t), mix(a.gain[1], b.gain[1], t), mix(a.gain[2], b.gain[2], t)],
    lift: [mix(a.lift[0], b.lift[0], t), mix(a.lift[1], b.lift[1], t), mix(a.lift[2], b.lift[2], t)],
    gamma: mix(a.gamma, b.gamma, t), saturation: mix(a.saturation, b.saturation, t), contrast: mix(a.contrast, b.contrast, t),
  };
}

export interface GradeInputs {
  /** Sun elevation in degrees (negative = below the horizon). */
  sunElevDeg: number;
  /** 0 clear .. 1 fully overcast / storm clouds */
  overcast?: number;
  fog?: number;
  rain?: number;
}
/** Procedural grade for the time of day and weather; continuous in every argument. */
export function gradeFor(inp: GradeInputs): GradeParams {
  const e = inp.sunElevDeg;
  // anchors: noon(>=30) -> golden(~3) -> twilight(-6) -> night(<=-16)
  let g: GradeParams;
  if (e >= 3) g = mixGrade(GRADE_GOLDEN, GRADE_DAY, smooth(3, 28, e));
  else if (e >= -6) g = mixGrade(GRADE_TWILIGHT, GRADE_GOLDEN, smooth(-6, 3, e));
  else g = mixGrade(GRADE_NIGHT, GRADE_TWILIGHT, smooth(-16, -6, e));
  const oc = clamp01(inp.overcast ?? 0), fg = clamp01(inp.fog ?? 0), rn = clamp01(inp.rain ?? 0);
  const grey = clamp01(Math.max(oc * 0.8, rn));
  const out: GradeParams = {
    gain: [g.gain[0] * mix(1, 0.97, grey), g.gain[1] * mix(1, 1.0, grey), g.gain[2] * mix(1, 1.04, grey)],
    lift: [g.lift[0] + 0.020 * fg, g.lift[1] + 0.022 * fg, g.lift[2] + 0.024 * fg],
    gamma: g.gamma,
    saturation: g.saturation * mix(1, 0.84, grey) * mix(1, 0.86, fg),
    contrast: g.contrast * mix(1, 0.94, grey) * mix(1, 0.90, fg),
  };
  return out;
}

/** Apply the grade to a display-linear colour. Matches `applyGrade()` in composite.ts. */
export function applyGrade(c: RGB, p: GradeParams, strength = 1): RGB {
  const o: RGB = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    let v = c[i] * p.gain[i] + p.lift[i] * (1 - c[i]);
    v = Math.pow(Math.max(v, 0), 1 / p.gamma);
    o[i] = v;
  }
  const l = luma(o);
  for (let i = 0; i < 3; i++) o[i] = l + (o[i] - l) * p.saturation;
  const pivot = 0.18;
  for (let i = 0; i < 3; i++) o[i] = clamp01(pivot * Math.pow(Math.max(o[i], 0) / pivot, p.contrast));
  return [mix(c[0], o[0], strength), mix(c[1], o[1], strength), mix(c[2], o[2], strength)];
}

// ---------------------------------------------------------------------------------------------------------------------
// Temporal AA helpers
// ---------------------------------------------------------------------------------------------------------------------
/** Halton low-discrepancy sequence value for index i (1-based) in `base`. */
export function halton(i: number, base: number): number {
  let f = 1, r = 0;
  while (i > 0) { f /= base; r += f * (i % base); i = Math.floor(i / base); }
  return r;
}
/** Sub-pixel jitter offset in [-0.5, 0.5]^2 for frame index n using an 8-sample Halton(2,3) pattern. */
export function taaJitter(n: number, period = 8): [number, number] {
  const i = (n % period) + 1;
  return [halton(i, 2) - 0.5, halton(i, 3) - 0.5];
}

// ---------------------------------------------------------------------------------------------------------------------
// Dynamic resolution controller
// ---------------------------------------------------------------------------------------------------------------------
export interface DynResState { scale: number; avgMs: number; cooldown: number }
export interface DynResOptions { targetMs: number; minScale: number; maxScale: number; step?: number }
/**
 * Feed one frame time; returns the new state. The scale only changes in discrete `step`s (render-target reallocation is not free),
 * after a cooldown, drops quickly when over budget and recovers slowly when there is >15 % headroom (hysteresis, no oscillation).
 */
export function dynResStep(s: DynResState, frameMs: number, o: DynResOptions): DynResState {
  const step = o.step ?? 0.05;
  const avg = s.avgMs <= 0 ? frameMs : mix(s.avgMs, Math.min(frameMs, 4 * o.targetMs), 0.08);
  let scale = s.scale, cooldown = Math.max(0, s.cooldown - 1);
  if (cooldown === 0) {
    if (avg > o.targetMs * 1.08) {
      // proportional drop: area scales with scale^2
      const want = s.scale * Math.sqrt(o.targetMs / avg);
      scale = Math.max(o.minScale, Math.min(s.scale - step, Math.round(want / step) * step));
      cooldown = 20;
    } else if (avg < o.targetMs * 0.82 && s.scale < o.maxScale) {
      scale = Math.min(o.maxScale, s.scale + step);
      cooldown = 90;
    }
  }
  return { scale, avgMs: avg, cooldown };
}

// ---------------------------------------------------------------------------------------------------------------------
// Depth helpers (CPU twins of the shader's linearDepth)
// ---------------------------------------------------------------------------------------------------------------------
/** View-space distance along the camera axis from a depth-buffer value. A,B are projection elements [10] and [14]. */
export function linearDepth(d: number, mode: 'standard' | 'reversed' | 'log', A: number, B: number, far = 4e5): number {
  if (mode === 'log') return Math.pow(2, d * Math.log2(far + 1)) - 1;
  const nz = mode === 'reversed' ? d : d * 2 - 1;
  return B / (nz + A);
}

/** Sun-visibility smoothing (exponential approach, frame-rate independent). */
export function approach(cur: number, target: number, rate: number, dt: number): number {
  return cur + (target - cur) * (1 - Math.exp(-rate * dt));
}
