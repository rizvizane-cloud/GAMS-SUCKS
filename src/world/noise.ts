/**
 * Own implementation of coherent noise (no third-party code):
 *  - seeded permutation-table 2D gradient (Perlin-style) noise with analytic derivatives
 *  - 2D simplex noise
 *  - fBm, derivative-damped ("eroded") fBm, ridged multifractal, domain warping helpers
 * Everything is deterministic for a given seed and allocation-free in the hot path.
 */

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Integer hash -> [0,1). Pure, seedable. */
export function hash01(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** PCG hash identical to GLSL pcg_()/hash21_() in glslCommon.ts (so CPU and shader agree on cell ids). */
export function pcg(v: number): number {
  const s = (Math.imul(v >>> 0, 747796405) + 2891336453) >>> 0;
  const w = Math.imul(((s >>> ((s >>> 28) + 4)) ^ s) >>> 0, 277803737) >>> 0;
  return ((w >>> 22) ^ w) >>> 0;
}
export function pcgHash21(x: number, y: number): number {
  return pcg(((x | 0) >>> 0) + pcg((y | 0) >>> 0)) / 4294967295;
}

export function clamp(x: number, a: number, b: number): number {
  return x < a ? a : x > b ? b : x;
}
export function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}
export function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

const GRAD_X = new Float64Array(16);
const GRAD_Y = new Float64Array(16);
for (let i = 0; i < 16; i++) {
  const a = (i / 16) * Math.PI * 2 + 0.19;
  GRAD_X[i] = Math.cos(a);
  GRAD_Y[i] = Math.sin(a);
}

const F2 = 0.5 * (Math.sqrt(3) - 1);
const G2 = (3 - Math.sqrt(3)) / 6;

export class Noise2 {
  private perm = new Uint8Array(512);
  /** x / y derivative of the last gradient() call (valid until the next call). */
  dx = 0;
  dy = 0;

  constructor(seed = 1) {
    const rnd = mulberry32(seed * 2654435761 + 12345);
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const t = p[i];
      p[i] = p[j];
      p[j] = t;
    }
    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255];
  }

  /**
   * Gradient noise, range about [-1, 1], quintic fade, analytic derivative in this.dx / this.dy.
   */
  gradient(x: number, y: number): number {
    const xf = Math.floor(x);
    const yf = Math.floor(y);
    const fx = x - xf;
    const fy = y - yf;
    const xi = xf & 255;
    const yi = yf & 255;
    const perm = this.perm;
    const p0 = perm[xi];
    const p1 = perm[xi + 1];
    const g00 = perm[p0 + yi] & 15;
    const g01 = perm[p0 + yi + 1] & 15;
    const g10 = perm[p1 + yi] & 15;
    const g11 = perm[p1 + yi + 1] & 15;
    const g00x = GRAD_X[g00], g00y = GRAD_Y[g00];
    const g10x = GRAD_X[g10], g10y = GRAD_Y[g10];
    const g01x = GRAD_X[g01], g01y = GRAD_Y[g01];
    const g11x = GRAD_X[g11], g11y = GRAD_Y[g11];
    const a = g00x * fx + g00y * fy;
    const b = g10x * (fx - 1) + g10y * fy;
    const c = g01x * fx + g01y * (fy - 1);
    const d = g11x * (fx - 1) + g11y * (fy - 1);
    const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
    const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const du = 30 * fx * fx * (fx - 1) * (fx - 1);
    const dv = 30 * fy * fy * (fy - 1) * (fy - 1);
    const k0 = a;
    const k1 = b - a;
    const k2 = c - a;
    const k4 = a - b - c + d;
    const S = 1.4142;
    this.dx =
      S * (g00x + du * k1 + u * (g10x - g00x) + v * (g01x - g00x) + du * v * k4 + u * v * (g00x - g10x - g01x + g11x));
    this.dy =
      S * (g00y + dv * k2 + u * (g10y - g00y) + v * (g01y - g00y) + u * dv * k4 + u * v * (g00y - g10y - g01y + g11y));
    return S * (k0 + u * k1 + v * k2 + u * v * k4);
  }

  /** 2D simplex noise, range about [-1, 1]. */
  simplex(x: number, y: number): number {
    const s = (x + y) * F2;
    const i = Math.floor(x + s);
    const j = Math.floor(y + s);
    const t = (i + j) * G2;
    const x0 = x - (i - t);
    const y0 = y - (j - t);
    const i1 = x0 > y0 ? 1 : 0;
    const j1 = 1 - i1;
    const x1 = x0 - i1 + G2;
    const y1 = y0 - j1 + G2;
    const x2 = x0 - 1 + 2 * G2;
    const y2 = y0 - 1 + 2 * G2;
    const ii = i & 255;
    const jj = j & 255;
    const perm = this.perm;
    let n = 0;
    let t0 = 0.5 - x0 * x0 - y0 * y0;
    if (t0 > 0) {
      const g = perm[ii + perm[jj]] & 15;
      t0 *= t0;
      n += t0 * t0 * (GRAD_X[g] * x0 + GRAD_Y[g] * y0);
    }
    let t1 = 0.5 - x1 * x1 - y1 * y1;
    if (t1 > 0) {
      const g = perm[ii + i1 + perm[jj + j1]] & 15;
      t1 *= t1;
      n += t1 * t1 * (GRAD_X[g] * x1 + GRAD_Y[g] * y1);
    }
    let t2 = 0.5 - x2 * x2 - y2 * y2;
    if (t2 > 0) {
      const g = perm[ii + 1 + perm[jj + 1]] & 15;
      t2 *= t2;
      n += t2 * t2 * (GRAD_X[g] * x2 + GRAD_Y[g] * y2);
    }
    return 70 * n;
  }

  /** Plain fBm of gradient noise, normalised to about [-1, 1]. */
  fbm(x: number, y: number, octaves: number, lacunarity = 2.0, gain = 0.5): number {
    let sum = 0;
    let amp = 1;
    let norm = 0;
    let fx = x;
    let fy = y;
    for (let o = 0; o < octaves; o++) {
      sum += amp * this.gradient(fx, fy);
      norm += amp;
      amp *= gain;
      // rotate + scale to break axis alignment
      const nx = (fx * 0.8 - fy * 0.6) * lacunarity + 17.3;
      fy = (fx * 0.6 + fy * 0.8) * lacunarity - 9.1;
      fx = nx;
    }
    return sum / norm;
  }

  /**
   * Derivative-damped fBm ("eroded" look): slopes accumulated from lower octaves suppress detail
   * on steep areas, leaving smooth slopes and crisp valleys. Normalised to about [-1, 1].
   */
  fbmEroded(x: number, y: number, octaves: number, damp = 1.0, lacunarity = 2.0, gain = 0.5): number {
    let sum = 0;
    let amp = 1;
    let norm = 0;
    let sx = 0;
    let sy = 0;
    // coordinate frame: p' = M p, with M = (rot * lacunarity)^k
    let m00 = 1, m01 = 0, m10 = 0, m11 = 1;
    const c = 0.8 * lacunarity;
    const s = 0.6 * lacunarity;
    for (let o = 0; o < octaves; o++) {
      const px = m00 * x + m01 * y + o * 17.3;
      const py = m10 * x + m11 * y - o * 9.1;
      const n = this.gradient(px, py);
      // gradient wrt original x,y = M^T * grad'
      sx += amp * (m00 * this.dx + m10 * this.dy);
      sy += amp * (m01 * this.dx + m11 * this.dy);
      sum += (amp * n) / (1 + damp * (sx * sx + sy * sy));
      norm += amp;
      amp *= gain;
      // M = R*lac * M ; R = [[0.8,-0.6],[0.6,0.8]]
      const n00 = c * m00 - s * m10;
      const n01 = c * m01 - s * m11;
      const n10 = s * m00 + c * m10;
      const n11 = s * m01 + c * m11;
      m00 = n00; m01 = n01; m10 = n10; m11 = n11;
    }
    return sum / norm;
  }

  /** Ridged multifractal (Musgrave-style), roughly [0, 1]. Sharp crests, broad valleys. */
  ridged(x: number, y: number, octaves: number, lacunarity = 2.03, gain = 0.5, sharp = 2.0): number {
    let sum = 0;
    let amp = 0.5;
    let weight = 1;
    let norm = 0;
    let fx = x;
    let fy = y;
    for (let o = 0; o < octaves; o++) {
      let sig = 1 - Math.abs(this.gradient(fx, fy));
      sig *= sig;
      sig *= weight;
      weight = clamp(sig * sharp, 0, 1);
      sum += sig * amp;
      norm += amp;
      amp *= gain;
      const nx = (fx * 0.8 - fy * 0.6) * lacunarity + 31.7;
      fy = (fx * 0.6 + fy * 0.8) * lacunarity + 12.3;
      fx = nx;
    }
    return sum / norm;
  }
}
