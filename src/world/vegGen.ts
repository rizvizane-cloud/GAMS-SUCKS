/**
 * Deterministic vegetation placement (pure; runs in the worker or the main thread).
 * Output: flat Float32Array of 8-float records
 *   [x, y, z, scale, yaw, tint, widthScale, species]
 * species: 0 conifer, 1 broadleaf, 2 shrub, 3 rock
 */
import { Heightfield } from './heightfield';
import { hash01, smoothstep } from './noise';
import { pavementSDF } from './airportLayout';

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
      const isCon = hash01(ga, gb, seed + 4) < hf.coniferAt(x, z, h);
      const r5 = hash01(ga, gb, seed + 5);
      const scale = isCon ? 8.5 + r5 * r5 * 14 : 7 + r5 * 8;
      push(x, h - 0.25, z, scale, hash01(ga, gb, seed + 6) * 6.2832, hash01(ga, gb, seed + 7), 0.85 + 0.3 * hash01(ga, gb, seed + 8), isCon ? 0 : 1);
    }
  }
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
        const dens = 0.035 + 0.5 * f;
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
        const dens = 0.012 + 0.32 * rockish * rockish;
        if (hash01(ga, gb, seed + 33) > dens) continue;
        if (pavementSDF(x, z) < 60) continue;
        const big = hash01(ga, gb, seed + 34);
        const sc = (0.5 + 2.2 * big * big) * (1 + 1.2 * rockish);
        push(x, h - sc * 0.18, z, sc, hash01(ga, gb, seed + 35) * 6.2832, hash01(ga, gb, seed + 36), 0.8 + 0.7 * hash01(ga, gb, seed + 37), 3);
      }
    }
  }
}
