/**
 * Procedural, tileable 3D noise volume used by the cloud shader (generated at start-up, no image data).
 *
 * Channels (RGBA8, 3D texture, repeat-wrapped):
 *   R  Perlin-Worley "base shape" (low frequency billows with cauliflower cells)
 *   G  Worley fbm frequency 1 (medium detail)
 *   B  Worley fbm frequency 2 (fine detail)
 *   A  Worley fbm frequency 4 (finest detail)
 * Cell/lattice hashes are integer based so the result is deterministic across platforms.
 */
import { Data3DTexture, LinearFilter, RepeatWrapping, RGBAFormat, UnsignedByteType } from 'three';

function ihash(x: number, y: number, z: number, s: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(z | 0, 0x9e3779b1) ^ Math.imul(s | 0, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

const mod = (a: number, n: number) => ((a % n) + n) % n;

/** Lattice tables (period p): random gradient (xyz) / random feature point (xyz) per cell, built once. */
function gradTable(per: number, seed: number): Float32Array {
  const t = new Float32Array(per * per * per * 3);
  for (let z = 0; z < per; z++) for (let y = 0; y < per; y++) for (let x = 0; x < per; x++) {
    let gx = ihash(x, y, z, seed) * 2 - 1, gy = ihash(x, y, z, seed + 101) * 2 - 1, gz = ihash(x, y, z, seed + 202) * 2 - 1;
    const l = Math.hypot(gx, gy, gz) || 1;
    const o = ((z * per + y) * per + x) * 3;
    t[o] = gx / l; t[o + 1] = gy / l; t[o + 2] = gz / l;
  }
  return t;
}
function pointTable(per: number, seed: number): Float32Array {
  const t = new Float32Array(per * per * per * 3);
  for (let z = 0; z < per; z++) for (let y = 0; y < per; y++) for (let x = 0; x < per; x++) {
    const o = ((z * per + y) * per + x) * 3;
    t[o] = ihash(x, y, z, seed); t[o + 1] = ihash(x, y, z, seed + 31); t[o + 2] = ihash(x, y, z, seed + 67);
  }
  return t;
}

/** Periodic gradient (Perlin) noise in about [-1,1] with integer period `per` (gradient table lookup). */
function perlinPeriodic(x: number, y: number, z: number, per: number, g: Float32Array): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
  const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
  const w = zf * zf * zf * (zf * (zf * 6 - 15) + 10);
  const x0 = mod(xi, per), y0 = mod(yi, per), z0 = mod(zi, per);
  const x1 = (x0 + 1) % per, y1 = (y0 + 1) % per, z1 = (z0 + 1) % per;
  const c = (cx: number, cy: number, cz: number, dx: number, dy: number, dz: number) => {
    const o = ((cz * per + cy) * per + cx) * 3;
    return g[o] * (xf - dx) + g[o + 1] * (yf - dy) + g[o + 2] * (zf - dz);
  };
  const x00 = c(x0, y0, z0, 0, 0, 0), x10 = c(x1, y0, z0, 1, 0, 0), x01 = c(x0, y1, z0, 0, 1, 0), x11 = c(x1, y1, z0, 1, 1, 0);
  const x02 = c(x0, y0, z1, 0, 0, 1), x12 = c(x1, y0, z1, 1, 0, 1), x03 = c(x0, y1, z1, 0, 1, 1), x13 = c(x1, y1, z1, 1, 1, 1);
  const a0 = x00 + (x10 - x00) * u, a1 = x01 + (x11 - x01) * u, a2 = x02 + (x12 - x02) * u, a3 = x03 + (x13 - x03) * u;
  const b0 = a0 + (a1 - a0) * v, b1 = a2 + (a3 - a2) * v;
  return (b0 + (b1 - b0) * w) * 1.15;
}

/** Periodic Worley F1 distance (feature-point table lookup), clamped to [0,1]. */
function worleyPeriodic(x: number, y: number, z: number, per: number, pts: Float32Array): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  let best = 10;
  for (let dz = -1; dz <= 1; dz++) {
    const cz = zi + dz, hz = mod(cz, per);
    for (let dy = -1; dy <= 1; dy++) {
      const cy = yi + dy, hy = mod(cy, per);
      for (let dx = -1; dx <= 1; dx++) {
        const cx = xi + dx;
        const o = ((hz * per + hy) * per + mod(cx, per)) * 3;
        const px = cx + pts[o] - x, py = cy + pts[o + 1] - y, pz = cz + pts[o + 2] - z;
        const d = px * px + py * py + pz * pz;
        if (d < best) best = d;
      }
    }
  }
  return Math.min(1, Math.sqrt(best));
}

export const CLOUD_NOISE_SIZE = 64;

export interface CloudNoiseHandle {
  texture: Data3DTexture;
  /** true once the volume is fully generated and uploaded. */
  readonly ready: boolean;
  /** Resolves when generation finished. */
  done: Promise<void>;
}

/**
 * Generate the volume incrementally (<= ~`budgetMs` of work per slice batch, scheduled with setTimeout) so start-up never
 * stalls a frame. The texture is usable immediately (all zero => no cloud) and is uploaded once when complete.
 * `sync = true` generates everything at once (tests / tools).
 */
export function generateCloudNoise(size = CLOUD_NOISE_SIZE, sync = false, budgetMs = 5): CloudNoiseHandle {
  const data = new Uint8Array(size * size * size * 4);
  const tex = new Data3DTexture(data, size, size, size);
  tex.format = RGBAFormat;
  tex.type = UnsignedByteType;
  tex.minFilter = LinearFilter;
  tex.magFilter = LinearFilter;
  tex.wrapS = tex.wrapT = tex.wrapR = RepeatWrapping;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;

  const g4 = gradTable(4, 1), g8 = gradTable(8, 2), g16 = gradTable(16, 3);
  const w4a = pointTable(4, 11), w8a = pointTable(8, 12), w4b = pointTable(4, 21), w8b = pointTable(8, 22), w16b = pointTable(16, 23);
  const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
  let k = 0;
  const handle: { ready: boolean } = { ready: false };

  const slice = (kk: number) => {
    let o = kk * size * size * 4;
    for (let j = 0; j < size; j++) {
      for (let i = 0; i < size; i++) {
        const x = i / size, y = j / size, z = kk / size;
        const p = 0.5 + 0.5 * (perlinPeriodic(x * 4, y * 4, z * 4, 4, g4) * 0.6 + perlinPeriodic(x * 8, y * 8, z * 8, 8, g8) * 0.28 + perlinPeriodic(x * 16, y * 16, z * 16, 16, g16) * 0.12);
        const wf = (1 - worleyPeriodic(x * 4, y * 4, z * 4, 4, w4a)) * 0.625 + (1 - worleyPeriodic(x * 8, y * 8, z * 8, 8, w8a)) * 0.375;
        const pw = clamp01((p - (1 - wf) * 0.9) / (1 - (1 - wf) * 0.9 + 1e-4));
        const g = 1 - worleyPeriodic(x * 4, y * 4, z * 4, 4, w4b);
        const b = 1 - worleyPeriodic(x * 8, y * 8, z * 8, 8, w8b);
        const a = 1 - worleyPeriodic(x * 16, y * 16, z * 16, 16, w16b);
        data[o++] = Math.round(clamp01(pw * 0.5 + p * 0.5) * 255);
        data[o++] = Math.round(clamp01(g) * 255);
        data[o++] = Math.round(clamp01(b) * 255);
        data[o++] = Math.round(clamp01(a) * 255);
      }
    }
  };

  let resolve!: () => void;
  const done = new Promise<void>((r) => { resolve = r; });
  const finish = () => { tex.needsUpdate = true; handle.ready = true; resolve(); };
  if (sync) {
    while (k < size) slice(k++);
    finish();
  } else {
    const tick = () => {
      const t0 = performance.now();
      while (k < size && performance.now() - t0 < budgetMs) slice(k++);
      if (k < size) setTimeout(tick, 0); else finish();
    };
    setTimeout(tick, 0);
  }
  return { texture: tex, get ready() { return handle.ready; }, done };
}
