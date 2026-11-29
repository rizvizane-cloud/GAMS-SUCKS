/**
 * Deterministic vegetation placement (pure; runs in the worker or the main thread).
 * Output: flat Float32Array of 8-float records
 *   [x, y, z, scale, yaw, tint, widthScale, species]
 * species: 0 spruce, 1 oak (broadleaf), 2 shrub, 3 rock, 4 pine, 5 poplar, 6 birch
 * (billboards: 0 and 4 use the conifer silhouette; 1, 5 and 6 the broadleaf one, narrowed through widthScale)
 */
import { Heightfield, newLandcover } from './heightfield';
import { hash01, pcgHash21, smoothstep } from './noise';
import { pavementSDF } from './airportLayout';
import { ROAD_HALF, ROAD_PX, ROAD_PZ, BLOCK_X, BLOCK_Z, STREET_HALF, ARTERIAL_HALF, ARTERIAL_EVERY, roadClass, roadWarpX, roadWarpZ } from './roads';

export const VEG_REC = 8;
export const CELL_TREE = 128; // tier A cell size (individual trees)
export const CELL_FAR = 512; // tier B cell size (forest clumps for far billboards)
export const CELL_UNDER = 128; // shrubs + rocks

export enum CellType { Trees = 0, Far = 1, Under = 2 }

const out: number[] = [];

function push(x: number, y: number, z: number, scale: number, yaw: number, tint: number, wscale: number, species: number) {
  out.push(x, y, z, scale, yaw, tint, wscale, species);
}

function finish(): Float32Array {
  const a = new Float32Array(out);
  out.length = 0;
  return a;
}

const nrm = { x: 0, y: 1, z: 0 };

export function generateVegCell(hf: Heightfield, type: CellType, ci: number, cj: number): Float32Array {
  out.length = 0;
  const seed = hf.seed;
  if (type === CellType.Trees) treesCell(hf, ci, cj, seed);
  else if (type === CellType.Far) farCell(hf, ci, cj, seed);
  else underCell(hf, ci, cj, seed);
  return finish();
}

function treesCell(hf: Heightfield, ci: number, cj: number, seed: number) {
  const n = 17;
  const sp = CELL_TREE / n;
  const x0 = ci * CELL_TREE;
  const z0 = cj * CELL_TREE;
  for (let b = 0; b < n; b++) {
    for (let a = 0; a < n; a++) {
      const ga = ci * n + a;
      const gb = cj * n + b;
      const x = x0 + (a + 0.5 + (hash01(ga, gb, seed + 1) - 0.5) * 0.92) * sp;
      const z = z0 + (b + 0.5 + (hash01(ga, gb, seed + 2) - 0.5) * 0.92) * sp;
      const h = hf.heightAt(x, z);
      if (h < 3 || h > 1750) continue;
      hf.normalAt(x, z, nrm, 2.0);
      const d = hf.forestAt(x, z, h, nrm.y);
      if (d <= 0.02) continue;
      if (hash01(ga, gb, seed + 3) > d) continue;
      const spc = pickSpecies(hf, x, z, h, hash01(ga, gb, seed + 4), hash01(ga, gb, seed + 9));
      const r5 = hash01(ga, gb, seed + 5);
      emitTree(spc, x, h, z, r5, hash01(ga, gb, seed + 6), hash01(ga, gb, seed + 7), hash01(ga, gb, seed + 8));
    }
  }
  lineTrees(hf, ci, cj, seed);
}

const lcT = newLandcover();

/** species by habitat: conifers (spruce high / pine dry), poplars in wet lowlands, birches in clearings, oaks elsewhere */
function pickSpecies(hf: Heightfield, x: number, z: number, h: number, r: number, r2: number): number {
  const con = hf.coniferAt(x, z, h);
  if (r < con) return h < 650 && r2 < 0.45 && hf.moistAt(x, z, h) < 0.5 ? 4 : 0;
  const m = hf.moistAt(x, z, h);
  if (m > 0.62 && r2 < 0.22) return 5;
  if (r2 > 0.78) return 6;
  return 1;
}

function emitTree(sp: number, x: number, h: number, z: number, r5: number, yaw: number, tint: number, wr: number) {
  let scale: number, ws: number;
  switch (sp) {
    case 0: scale = 8.5 + r5 * r5 * 16; ws = 0.8 + 0.3 * wr; break;
    case 4: scale = 9 + r5 * 9; ws = 0.9 + 0.3 * wr; break;
    case 5: scale = 11 + r5 * 8; ws = 0.4 + 0.12 * wr; break;
    case 6: scale = 8 + r5 * 5; ws = 0.55 + 0.2 * wr; break;
    default: scale = 7 + r5 * 9; ws = 0.85 + 0.35 * wr;
  }
  push(x, h - 0.25, z, scale, yaw * 6.2832, tint, ws, sp);
}

function worldXOfLine(n: number, z: number) { return n * ROAD_PX - (roadWarpX(0, z)); }
function worldZOfLine(m: number, x: number) { return m * ROAD_PZ - (roadWarpZ(x, 0)); }

/** Tree-lined country roads and street trees in suburbs (deterministic from the road lattice / street grid). */
function lineTrees(hf: Heightfield, ci: number, cj: number, seed: number) {
  const x0 = ci * CELL_TREE, z0 = cj * CELL_TREE, x1 = x0 + CELL_TREE, z1 = z0 + CELL_TREE;
  // rural: along local + main roads inside farmland
  if (Math.hypot(x0, z0) > 2800) {
    const n0 = Math.floor((x0 - 300) / ROAD_PX), n1 = Math.ceil((x1 + 300) / ROAD_PX);
    for (let n = n0; n <= n1; n++) {
      const cls = roadClass(n, 0);
      if (cls === 2) continue;
      const half = ROAD_HALF[cls] + 3.2;
      const k0 = Math.floor(z0 / 13), k1 = Math.ceil(z1 / 13);
      for (let k = k0; k < k1; k++) {
        const z = k * 13 + 6 * pcgHash21(k, n);
        if (z < z0 || z >= z1) continue;
        for (const side of [-1, 1]) {
          if (pcgHash21(k * 2 + side, n + 77) > 0.62) continue;
          const x = worldXOfLine(n, z) + side * (half + (pcgHash21(k, n + 5) - 0.5));
          roadTree(hf, x, z, x0, z0, x1, z1, k * 3 + side, n, seed);
        }
      }
    }
    const m0 = Math.floor((z0 - 300) / ROAD_PZ), m1 = Math.ceil((z1 + 300) / ROAD_PZ);
    for (let m = m0; m <= m1; m++) {
      const cls = roadClass(m, 1);
      if (cls === 2) continue;
      const half = ROAD_HALF[cls] + 3.2;
      const k0 = Math.floor(x0 / 13), k1 = Math.ceil(x1 / 13);
      for (let k = k0; k < k1; k++) {
        const x = k * 13 + 6 * pcgHash21(k, m + 50);
        if (x < x0 || x >= x1) continue;
        for (const side of [-1, 1]) {
          if (pcgHash21(k * 2 + side, m + 177) > 0.62) continue;
          const z = worldZOfLine(m, x) + side * (half + (pcgHash21(k, m + 6) - 0.5));
          roadTree(hf, x, z, x0, z0, x1, z1, k * 3 + side, m + 1000, seed);
        }
      }
    }
  }
  // urban: street trees along the street grid (not downtown)
  if (hf.sitesNear((x0 + x1) / 2, (z0 + z1) / 2).length > 0) {
    const kx0 = Math.floor(x0 / BLOCK_X), kx1 = Math.ceil(x1 / BLOCK_X);
    for (let kx = kx0; kx <= kx1; kx++) {
      const hw = (((kx % ARTERIAL_EVERY) + ARTERIAL_EVERY) % ARTERIAL_EVERY === 0 ? ARTERIAL_HALF : STREET_HALF) + 1.7;
      const kz0 = Math.floor(z0 / 17), kz1 = Math.ceil(z1 / 17);
      for (let k = kz0; k < kz1; k++) {
        const z = k * 17 + 8;
        if (z < z0 || z >= z1) continue;
        for (const side of [-1, 1]) {
          const x = kx * BLOCK_X + side * hw;
          if (x < x0 || x >= x1) continue;
          streetTree(hf, x, z, k * 2 + side, kx, seed);
        }
      }
    }
    const kz0b = Math.floor(z0 / BLOCK_Z), kz1b = Math.ceil(z1 / BLOCK_Z);
    for (let kz = kz0b; kz <= kz1b; kz++) {
      const hw = (((kz % ARTERIAL_EVERY) + ARTERIAL_EVERY) % ARTERIAL_EVERY === 0 ? ARTERIAL_HALF : STREET_HALF) + 1.7;
      const kx0b = Math.floor(x0 / 19), kx1b = Math.ceil(x1 / 19);
      for (let k = kx0b; k < kx1b; k++) {
        const x = k * 19 + 9;
        if (x < x0 || x >= x1) continue;
        for (const side of [-1, 1]) {
          const z = kz * BLOCK_Z + side * hw;
          if (z < z0 || z >= z1) continue;
          streetTree(hf, x, z, k * 2 + side, kz + 5000, seed);
        }
      }
    }
  }
}

function roadTree(hf: Heightfield, x: number, z: number, x0: number, z0: number, x1: number, z1: number, a: number, b: number, seed: number) {
  if (x < x0 || x >= x1 || z < z0 || z >= z1) return;
  const h = hf.heightAt(x, z);
  if (h < 6 || h > 600 || hf.lastRiver > 0.0) return;
  if (hf.urbanAt(x, z) > 0.05) return;
  hf.normalAt(x, z, nrm, 2.0);
  if (nrm.y < 0.95) return;
  if (pavementSDF(x, z) < 60) return;
  const r = hash01(a, b, seed + 61);
  const sp = r < 0.55 ? 5 : r < 0.8 ? 1 : 6;
  emitTree(sp, x, h, z, hash01(a, b, seed + 62), hash01(a, b, seed + 63), hash01(a, b, seed + 64), hash01(a, b, seed + 65));
}

function streetTree(hf: Heightfield, x: number, z: number, a: number, b: number, seed: number) {
  hf.urbanInfo(x, z, lcT);
  if (lcT.urban < 0.25 || lcT.core > 0.55) return;
  if (hash01(a, b, seed + 71) > 0.72) return;
  // keep clear of both street axes (no trees in intersections / cross streets)
  const kx = Math.round(x / BLOCK_X), kz = Math.round(z / BLOCK_Z);
  const hx = (((kx % ARTERIAL_EVERY) + ARTERIAL_EVERY) % ARTERIAL_EVERY === 0 ? ARTERIAL_HALF : STREET_HALF);
  const hz = (((kz % ARTERIAL_EVERY) + ARTERIAL_EVERY) % ARTERIAL_EVERY === 0 ? ARTERIAL_HALF : STREET_HALF);
  if (Math.abs(x - kx * BLOCK_X) < hx + 0.9 && Math.abs(z - kz * BLOCK_Z) < hz + 6) return;
  if (Math.abs(z - kz * BLOCK_Z) < hz + 0.9 && Math.abs(x - kx * BLOCK_X) < hx + 6) return;
  if (Math.abs(x - kx * BLOCK_X) < hx + 0.9 || Math.abs(z - kz * BLOCK_Z) < hz + 0.9) { /* along the kerb: fine */ }
  const h = hf.heightAt(x, z);
  if (h < 4) return;
  const r = hash01(a, b, seed + 72);
  emitTree(r < 0.3 ? 5 : r < 0.5 ? 6 : 1, x, h, z, 0.15 + 0.35 * hash01(a, b, seed + 73), hash01(a, b, seed + 74), hash01(a, b, seed + 75), hash01(a, b, seed + 76));
}

function farCell(hf: Heightfield, ci: number, cj: number, seed: number) {
  const n = 22;
  const sp = CELL_FAR / n;
  const x0 = ci * CELL_FAR;
  const z0 = cj * CELL_FAR;
  for (let b = 0; b < n; b++) {
    for (let a = 0; a < n; a++) {
      const ga = ci * n + a;
      const gb = cj * n + b;
      const x = x0 + (a + 0.5 + (hash01(ga, gb, seed + 11) - 0.5) * 0.9) * sp;
      const z = z0 + (b + 0.5 + (hash01(ga, gb, seed + 12) - 0.5) * 0.9) * sp;
      const h = hf.heightAt(x, z);
      if (h < 3 || h > 1750) continue;
      hf.normalAt(x, z, nrm, 6.0);
      const d = hf.forestAt(x, z, h, nrm.y);
      if (d <= 0.04) continue;
      if (hash01(ga, gb, seed + 13) > smoothstep(0.0, 0.7, d)) continue;
      const isCon = hash01(ga, gb, seed + 14) < hf.coniferAt(x, z, h);
      const r5 = hash01(ga, gb, seed + 15);
      const scale = isCon ? 26 + r5 * 24 : 22 + r5 * 18;
      push(x, h - 0.5, z, scale, hash01(ga, gb, seed + 16) * 6.2832, hash01(ga, gb, seed + 17), 1.0 + 0.3 * hash01(ga, gb, seed + 18), isCon ? 0 : 1);
    }
  }
}

function underCell(hf: Heightfield, ci: number, cj: number, seed: number) {
  const x0 = ci * CELL_UNDER;
  const z0 = cj * CELL_UNDER;
  // shrubs
  {
    const n = 26;
    const sp = CELL_UNDER / n;
    for (let b = 0; b < n; b++) {
      for (let a = 0; a < n; a++) {
        const ga = ci * n + a;
        const gb = cj * n + b;
        const x = x0 + (a + 0.5 + (hash01(ga, gb, seed + 21) - 0.5) * 0.95) * sp;
        const z = z0 + (b + 0.5 + (hash01(ga, gb, seed + 22) - 0.5) * 0.95) * sp;
        const r = Math.sqrt(x * x + z * z);
        if (r < 500) continue;
        const h = hf.heightAt(x, z);
        if (h < 4 || h > 1600) continue;
        hf.normalAt(x, z, nrm, 2.0);
        if (nrm.y < 0.8) continue;
        const f = hf.forestAt(x, z, h, nrm.y);
        if (hf.urbanAt(x, z) > 0.1) continue;
        const dens = 0.025 + 0.55 * f + 0.05 * hf.moistAt(x, z, h);
        if (hash01(ga, gb, seed + 23) > dens) continue;
        if (pavementSDF(x, z) < 60) continue;
        const sc = 0.7 + 1.2 * hash01(ga, gb, seed + 24);
        push(x, h - 0.1, z, sc, hash01(ga, gb, seed + 25) * 6.2832, hash01(ga, gb, seed + 26), 0.9 + 0.6 * hash01(ga, gb, seed + 27), 2);
      }
    }
  }
  // rocks
  {
    const n = 20;
    const sp = CELL_UNDER / n;
    for (let b = 0; b < n; b++) {
      for (let a = 0; a < n; a++) {
        const ga = ci * n + a;
        const gb = cj * n + b;
        const x = x0 + (a + 0.5 + (hash01(ga, gb, seed + 31) - 0.5) * 0.95) * sp;
        const z = z0 + (b + 0.5 + (hash01(ga, gb, seed + 32) - 0.5) * 0.95) * sp;
        const r = Math.sqrt(x * x + z * z);
        if (r < 450) continue;
        const h = hf.heightAt(x, z);
        if (h < 1.5) continue;
        hf.normalAt(x, z, nrm, 2.0);
        const rockish = Math.max(1 - smoothstep(0.7, 0.92, nrm.y), 0.8 * smoothstep(1150, 1900, h));
        if (hf.urbanAt(x, z) > 0.1) continue;
        const dens = 0.014 + 0.34 * rockish * rockish;
        if (hash01(ga, gb, seed + 33) > dens) continue;
        if (pavementSDF(x, z) < 60) continue;
        const big = hash01(ga, gb, seed + 34);
        const sc = (0.5 + 2.2 * big * big) * (1 + 1.2 * rockish);
        push(x, h - sc * 0.18, z, sc, hash01(ga, gb, seed + 35) * 6.2832, hash01(ga, gb, seed + 36), 0.8 + 0.7 * hash01(ga, gb, seed + 37), 3);
      }
    }
  }
}
