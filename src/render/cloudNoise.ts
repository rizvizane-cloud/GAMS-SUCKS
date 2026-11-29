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

/** Periodic gradient (Perlin) noise in [-1,1] with integer period `per`. */
function perlinPeriodic(x: number, y: number, z: number, per: number, seed: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
  const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
  const w = zf * zf * zf * (zf * (zf * 6 - 15) + 10);
  let acc = 0;
  const corner = (dx: number, dy: number, dz: number) => {
    const cx = mod(xi + dx, per), cy = mod(yi + dy, per), cz = mod(zi + dz, per);
    // gradient: random direction from three hashes
    let gx = ihash(cx, cy, cz, seed) * 2 - 1;
    let gy = ihash(cx, cy, cz, seed + 101) * 2 - 1;
    let gz = ihash(cx, cy, cz, seed + 202) * 2 - 1;
    const l = Math.hypot(gx, gy, gz) || 1;
    gx /= l; gy /= l; gz /= l;
    return gx * (xf - dx) + gy * (yf - dy) + gz * (zf - dz);
  };
  const c000 = corner(0, 0, 0), c100 = corner(1, 0, 0), c010 = corner(0, 1, 0), c110 = corner(1, 1, 0);
  const c001 = corner(0, 0, 1), c101 = corner(1, 0, 1), c011 = corner(0, 1, 1), c111 = corner(1, 1, 1);
  const x00 = c000 + (c100 - c000) * u, x10 = c010 + (c110 - c010) * u;
  const x01 = c001 + (c101 - c001) * u, x11 = c011 + (c111 - c011) * u;
  const y0 = x00 + (x10 - x00) * v, y1 = x01 + (x11 - x01) * v;
  acc = y0 + (y1 - y0) * w;
  return acc * 1.15;
}

/** Periodic Worley F1 distance, normalised to roughly [0,1] (1 at cell centres after inversion by caller). */
function worleyPeriodic(x: number, y: number, z: number, per: number, seed: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  let best = 10;
  for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const cx = xi + dx, cy = yi + dy, cz = zi + dz;
    const hx = mod(cx, per), hy = mod(cy, per), hz = mod(cz, per);
    const px = cx + ihash(hx, hy, hz, seed), py = cy + ihash(hx, hy, hz, seed + 31), pz = cz + ihash(hx, hy, hz, seed + 67);
    const d = (px - x) * (px - x) + (py - y) * (py - y) + (pz - z) * (pz - z);
    if (d < best) best = d;
  }
  return Math.min(1, Math.sqrt(best));
}

export const CLOUD_NOISE_SIZE = 64;

export function generateCloudNoise(size = CLOUD_NOISE_SIZE): Data3DTexture {
  const data = new Uint8Array(size * size * size * 4);
  const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
  let o = 0;
  for (let k = 0; k < size; k++) {
    for (let j = 0; j < size; j++) {
      for (let i = 0; i < size; i++) {
        const x = i / size, y = j / size, z = k / size;
        // R: perlin fbm (3 octaves, periods 4/8/16) remapped by inverted worley fbm
        const p = 0.5 + 0.5 * (perlinPeriodic(x * 4, y * 4, z * 4, 4, 1) * 0.6 + perlinPeriodic(x * 8, y * 8, z * 8, 8, 2) * 0.28 + perlinPeriodic(x * 16, y * 16, z * 16, 16, 3) * 0.12);
        const w4 = 1 - worleyPeriodic(x * 4, y * 4, z * 4, 4, 11);
        const w8 = 1 - worleyPeriodic(x * 8, y * 8, z * 8, 8, 12);
        const wf = w4 * 0.625 + w8 * 0.375;
        const pw = clamp01((p - (1 - wf) * 0.9) / (1 - (1 - wf) * 0.9 + 1e-4));
        // G, B, A: worley fbm at increasing frequency (inverted: bright blobs)
        const g = 1 - worleyPeriodic(x * 4, y * 4, z * 4, 4, 21);
        const b = 1 - worleyPeriodic(x * 8, y * 8, z * 8, 8, 22);
        const a = 1 - worleyPeriodic(x * 16, y * 16, z * 16, 16, 23);
        data[o++] = Math.round(clamp01(pw * 0.5 + p * 0.5) * 255);
        data[o++] = Math.round(clamp01(g) * 255);
        data[o++] = Math.round(clamp01(b) * 255);
        data[o++] = Math.round(clamp01(a) * 255);
      }
    }
  }
  const tex = new Data3DTexture(data, size, size, size);
  tex.format = RGBAFormat;
  tex.type = UnsignedByteType;
  tex.minFilter = LinearFilter;
  tex.magFilter = LinearFilter;
  tex.wrapS = tex.wrapT = tex.wrapR = RepeatWrapping;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}
