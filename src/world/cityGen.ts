/**
 * Deterministic building placement for settlements (pure; runs in the worker or on the main thread).
 * Output: flat Float32Array of CITY_REC-float records
 *   [x, y, z, rotY, w, h, d, type, seed, mat, lit, found]
 *   type: 0 flat-roofed box, 1 gable roof (ridge along local x)
 *   mat : 0 concrete office, 1 glass curtain wall, 2 brick, 3 house stucco, 4 industrial metal, 5 bridge / civil
 *   y = ground - found; h = wall height + found (so the foundation hides slopes)
 * Buildings sit on the world-aligned street grid defined in roads.ts, so the terrain shader's streets and the CPU agree.
 */
import { Heightfield, newLandcover, type Landcover } from './heightfield';
import type { Settlement } from './settlements';
import { AIRPORT_SPECS } from './airportLayout';
import { pcgHash21, smoothstep } from './noise';
import { BLOCK_X, BLOCK_Z, STREET_HALF, ARTERIAL_HALF, ARTERIAL_EVERY, ROAD_PX, ROAD_PZ, ROAD_HALF, roadClass, roadWarpX, roadWarpZ } from './roads';

export const CITY_REC = 12;
export const CELL_NEAR_BX = 8; // blocks per near cell (x)
export const CELL_NEAR_BZ = 10;
export const CELL_NEAR_X = CELL_NEAR_BX * BLOCK_X; // 832
export const CELL_NEAR_Z = CELL_NEAR_BZ * BLOCK_Z; // 840
export const FAR_MULT = 3;
export const CELL_FAR_X = CELL_NEAR_X * FAR_MULT;
export const CELL_FAR_Z = CELL_NEAR_Z * FAR_MULT;
export const TALL_MIN = 34; // far cells only contain buildings at least this tall

export enum CityCellType { Near = 0, Far = 1 }

const out: number[] = [];
const lc: Landcover = newLandcover();
const lc2: Landcover = newLandcover();

function rec(x: number, ground: number, z: number, rot: number, w: number, hWall: number, d: number, type: number, seed: number, mat: number, lit: number, found = 3) {
  out.push(x, ground - found, z, rot, w, hWall + found, d, type, seed, mat, lit, found);
}

function streetHalf(k: number): number {
  return ((k % ARTERIAL_EVERY) + ARTERIAL_EVERY) % ARTERIAL_EVERY === 0 ? ARTERIAL_HALF : STREET_HALF;
}

/** zone ids shared with docs/tests */
export const Zone = { None: 0, Park: 1, Suburb: 2, Mid: 3, Down: 4, Industrial: 5, Village: 6 } as const;
export type Zone = (typeof Zone)[keyof typeof Zone];

export function zoneOf(r1: number, core: number, kind: number): Zone {
  if (r1 < 0.06 && core < 0.7) return Zone.Park;
  if (r1 > 0.9 && core < 0.5 && core > 0.05 && kind >= 2) return Zone.Industrial;
  if (kind >= 3 && core > 0.66) return Zone.Down;
  if (kind >= 2 && core > 0.74) return Zone.Down;
  if (core > 0.3 && kind >= 2) return Zone.Mid;
  if (core > 0.45 && kind === 1) return Zone.Mid;
  return kind === 0 ? Zone.Village : Zone.Suburb;
}

export function generateCityCell(hf: Heightfield, type: CityCellType, ci: number, cj: number): Float32Array {
  out.length = 0;
  const far = type === CityCellType.Far;
  const cw = far ? CELL_FAR_X : CELL_NEAR_X, ch = far ? CELL_FAR_Z : CELL_NEAR_Z;
  const x0 = ci * cw, z0 = cj * ch;
  const bx0 = Math.floor(x0 / BLOCK_X), bx1 = Math.ceil((x0 + cw) / BLOCK_X);
  const bz0 = Math.floor(z0 / BLOCK_Z), bz1 = Math.ceil((z0 + ch) / BLOCK_Z);
  let any = false;
  // quick reject: no settlement influence in this cell
  if (hf.sitesNear(x0 + cw / 2, z0 + ch / 2).length > 0 || hf.sitesNear(x0, z0).length > 0 || hf.sitesNear(x0 + cw, z0 + ch).length > 0 || hf.sitesNear(x0 + cw, z0).length > 0 || hf.sitesNear(x0, z0 + ch).length > 0) any = true;
  if (any) {
    for (let kz = bz0; kz < bz1; kz++) {
      for (let kx = bx0; kx < bx1; kx++) {
        const cx = (kx + 0.5) * BLOCK_X, cz = (kz + 0.5) * BLOCK_Z;
        if (cx < x0 || cx >= x0 + cw || cz < z0 || cz >= z0 + ch) continue;
        hf.urbanInfo(cx, cz, lc);
        if (lc.urban < 0.14) continue;
        block(hf, kx, kz, cx, cz, lc.core, lc.site - 1, lc.urban, far);
      }
    }
  }
  if (!far) {
    farmsteads(hf, x0, z0, cw, ch);
    bridges(hf, x0, z0, cw, ch);
    pylonLines(hf, x0, z0, cw, ch);
  }
  const a = new Float32Array(out);
  out.length = 0;
  return a;
}

function block(hf: Heightfield, kx: number, kz: number, cx: number, cz: number, core: number, kind: number, urban: number, far: boolean) {
  const r1 = pcgHash21(kx + 17, kz + 17);
  const r2 = pcgHash21(kx + 71, kz + 71);
  const r3 = pcgHash21(kx + 133, kz + 29);
  const zone = zoneOf(r1, core, kind);
  if (zone === Zone.Park || zone === Zone.None) return;
  if (far && zone !== Zone.Down) return;
  // block interior (between sidewalks)
  const xa = kx * BLOCK_X + streetHalf(kx) + 2.6, xb = (kx + 1) * BLOCK_X - streetHalf(kx + 1) - 2.6;
  const za = kz * BLOCK_Z + streetHalf(kz) + 2.6, zb = (kz + 1) * BLOCK_Z - streetHalf(kz + 1) - 2.6;
  const W = xb - xa, D = zb - za;
  const g = hf.heightAt(cx, cz);
  if (g < 3.5) return;
  const kscale = kind >= 3 ? 1.0 : kind === 2 ? 0.55 : 0.25;
  const lit = 0.35 + 0.5 * r3;
  if (zone === Zone.Down) {
    // 1 or 2 lots (split in x), podium + tower (+ setback crown)
    const lots = r2 < 0.45 ? 1 : 2;
    for (let i = 0; i < lots; i++) {
      const lw = W / lots - 3, lcx = xa + (W / lots) * (i + 0.5);
      const rr = pcgHash21(kx * 3 + i + 5, kz * 7 + 11);
      const rg = pcgHash21(kx * 5 + i + 9, kz * 3 + 2);
      const podH = 8 + 10 * rr;
      const mat = rg < 0.55 ? 1 : rg < 0.8 ? 0 : 2;
      const seed = pcgHash21(kx * 11 + i, kz * 13);
      const gl = hf.heightAt(lcx, cz);
      if (!far) rec(lcx, gl, cz, 0, lw, podH, D - 3, 0, seed, mat === 1 ? 0 : mat, lit);
      const tH = Math.max(TALL_MIN + 2, 26 + 300 * Math.pow(core, 2.0) * kscale * (0.22 + 0.78 * Math.pow(rr, 1.3)));
      const tw = lw * (0.55 + 0.3 * rg), td = (D - 3) * (0.55 + 0.3 * rr);
      rec(lcx + (rr - 0.5) * (lw - tw) * 0.5, gl + (far ? 0 : podH), cz + (rg - 0.5) * (D - td) * 0.5, 0, tw, tH - (far ? 0 : podH), td, 0, seed, mat, lit, far ? 3 : 0.2);
      if (!far && tH > 90 && rr > 0.3) rec(lcx, gl + tH, cz, 0, tw * 0.6, 7 + 14 * rg, td * 0.6, 0, seed, mat, lit, 0.2);
    }
  } else if (zone === Zone.Mid) {
    const nx = r2 < 0.5 ? 2 : 3, nz = 2;
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const rr = pcgHash21(kx * 7 + i, kz * 9 + j);
      if (rr < 0.12) continue;
      const lw = W / nx - 5, ld = D / nz - 5;
      const lcx = xa + (W / nx) * (i + 0.5), lcz = za + (D / nz) * (j + 0.5);
      const gl = hf.heightAt(lcx, lcz);
      const floors = 3 + Math.floor((2 + 8 * (0.3 + 0.7 * core)) * rr * kscale * 1.4 + 2 * pcgHash21(i + 5, j + 3));
      const mat = rr < 0.5 ? 2 : rr < 0.8 ? 0 : 1;
      rec(lcx, gl, lcz, 0, lw * (0.85 + 0.15 * rr), floors * 3.3, ld * (0.85 + 0.15 * rr), 0, pcgHash21(kx + i, kz + j * 3), mat, lit);
    }
  } else if (zone === Zone.Industrial) {
    const n = r2 < 0.5 ? 1 : 2;
    for (let i = 0; i < n; i++) {
      const lw = (W - 6) / n, ld = D * (0.5 + 0.3 * pcgHash21(i + 1, kz));
      const lcx = xa + (W / n) * (i + 0.5), lcz = za + D * (0.35 + 0.3 * pcgHash21(i + 2, kx));
      const gl = hf.heightAt(lcx, lcz);
      rec(lcx, gl, lcz, 0, lw, 9 + 4 * r3, ld, 1, pcgHash21(kx + i, kz), 4, 0.25 * lit);
      if (r3 > 0.7) rec(lcx + lw * 0.3, gl, lcz - ld * 0.6, 0, 3.5, 24, 3.5, 0, r3, 5, 0.0);
    }
  } else if (zone === Zone.Suburb || zone === Zone.Village) {
    // two rows of detached houses facing the streets, occasional apartment block
    if (kind >= 1 && r2 > 0.92 && core > 0.15) {
      const gl = hf.heightAt(cx, cz);
      rec(cx, gl, cz, 0, W * 0.7, 3 * 3.3, D * 0.55, 0, r3, 2, lit);
      return;
    }
    const sp = 17.5 + 3 * r2;
    const nx = Math.max(2, Math.floor(W / sp));
    const rowsZ = [za + 9, zb - 9];
    const skipRow = zone === Zone.Village && r2 > 0.5 ? 1 : -1;
    for (let row = 0; row < 2; row++) {
      if (row === skipRow) continue;
      for (let i = 0; i < nx; i++) {
        const hr = pcgHash21(kx * 31 + i * 7 + row, kz * 17 + row * 3);
        if (hr < 0.06) continue;
        const hx = xa + (W / nx) * (i + 0.5) + (hr - 0.5) * 1.5;
        const hz = rowsZ[row] + (pcgHash21(i + 4, kz + row) - 0.5) * 2.0;
        const gl = hf.heightAt(hx, hz);
        const hw = 10 + 4 * hr, hd = 8.5 + 4 * pcgHash21(i, row + kx);
        rec(hx, gl, hz, 0, hw, 5.5 + 3 * hr, hd, 1, hr, 3, lit * (0.6 + 0.8 * hr), 2);
        if (hr > 0.78) rec(hx + (i < nx / 2 ? 1 : -1) * (hw * 0.5 + 0.5), gl, hz + (row === 0 ? 1 : -1) * hd * 0.7, 0, 4.5, 2.8, 5.5, 0, hr, 3, 0.2, 1.5); // garage
      }
    }
    if (zone === Zone.Village && core > 0.5 && r3 > 0.55) {
      // church: nave + tower
      const gl = hf.heightAt(cx, cz);
      rec(cx, gl, cz, 0, 9, 8, 22, 1, r3, 2, 0.1);
      rec(cx, gl, cz + 12, 0, 5, 20, 5, 0, r3, 2, 0.1);
    }
  }
  void urban;
}

const hit = { x: 0, z: 0 };
void hit;

function toWorldX(n: number, z: number) { return n * ROAD_PX - (roadWarpX(0, z) - 0); }
function toWorldZ(m: number, x: number) { return m * ROAD_PZ - (roadWarpZ(x, 0) - 0); }

function farmsteads(hf: Heightfield, x0: number, z0: number, cw: number, ch: number) {
  // one farmstead per lattice block (60 %), beside a lattice road
  const n0 = Math.floor((x0 - 400) / ROAD_PX), n1 = Math.ceil((x0 + cw + 400) / ROAD_PX);
  const m0 = Math.floor((z0 - 400) / ROAD_PZ), m1 = Math.ceil((z0 + ch + 400) / ROAD_PZ);
  for (let m = m0; m <= m1; m++) {
    for (let n = n0; n <= n1; n++) {
      const r = pcgHash21(n * 13 + 3, m * 7 + 5);
      if (r > 0.6) continue;
      // position along the N-S road n at lattice z = (m + t) * PZ, on one side
      const t = 0.15 + 0.7 * pcgHash21(n + 21, m + 8);
      const z = (m + t) * ROAD_PZ;
      const side = pcgHash21(n + 2, m + 9) > 0.5 ? 1 : -1;
      const x = toWorldX(n, z) + side * (ROAD_HALF[roadClass(n, 0)] + 22 + 26 * pcgHash21(n, m + 14));
      if (x < x0 || x >= x0 + cw || z < z0 || z >= z0 + ch) continue;
      const g = hf.heightAt(x, z);
      if (g < 8 || g > 650) continue;
      const u = hf.urbanAt(x, z);
      if (u > 0.05) continue;
      hf.landcover(x, z, g, hf.normalAt(x, z, { x: 0, y: 1, z: 0 }).y, lc2, 0);
      if (lc2.forest > 0.3 || lc2.farm < 0.3 || lc2.rock > 0.3) continue;
      if (hf.lastRiver > 0.0) { /* heightAt above may have set lastRiver */ }
      const s = pcgHash21(n * 5, m * 3);
      const rot = side > 0 ? 0 : Math.PI;
      void rot;
      rec(x, g, z, 0, 11, 5.2, 8.5, 1, s, 3, 0.7, 1.5);                        // farmhouse
      rec(x + side * 20, hf.heightAt(x + side * 20, z + 6), z + 6, 0, 24, 7.5, 12, 1, s + 0.2, 4, 0.0, 1.5);   // barn
      rec(x + side * 12, hf.heightAt(x + side * 12, z - 14), z - 14, 0, 4.2, 15, 4.2, 0, s, 5, 0.0, 1);     // silo
      if (s > 0.5) rec(x - side * 4, hf.heightAt(x - side * 4, z + 16), z + 16, 0, 14, 4.5, 8, 1, s, 4, 0.0, 1);
    }
  }
}

function bridges(hf: Heightfield, x0: number, z0: number, cw: number, ch: number) {
  const STEP = 14;
  // N-S roads (constant lattice x)
  const n0 = Math.floor((x0 - 300) / ROAD_PX), n1 = Math.ceil((x0 + cw + 300) / ROAD_PX);
  for (let n = n0; n <= n1; n++) {
    const half = ROAD_HALF[roadClass(n, 0)];
    let runStart = -1, endZ = 0;
    for (let z = z0 - STEP; z <= z0 + ch + STEP; z += STEP) {
      const x = toWorldX(n, z);
      const hgt = hf.heightAt(x, z);
      const inRiver = x > x0 - 60 && x < x0 + cw + 60 && hf.lastRiver > 0.3 && hgt > 3;
      if (inRiver) { if (runStart < 0) runStart = z; endZ = z; }
      else if (runStart >= 0) {
        emitBridge(hf, n, 0, runStart, endZ, half, x0, z0, cw, ch);
        runStart = -1;
      }
    }
  }
  const m0 = Math.floor((z0 - 300) / ROAD_PZ), m1 = Math.ceil((z0 + ch + 300) / ROAD_PZ);
  for (let m = m0; m <= m1; m++) {
    const half = ROAD_HALF[roadClass(m, 1)];
    let runStart = -1, endX = 0;
    for (let x = x0 - STEP; x <= x0 + cw + STEP; x += STEP) {
      const z = toWorldZ(m, x);
      const hgt = hf.heightAt(x, z);
      const inRiver = z > z0 - 60 && z < z0 + ch + 60 && hf.lastRiver > 0.3 && hgt > 3;
      if (inRiver) { if (runStart < 0) runStart = x; endX = x; }
      else if (runStart >= 0) {
        emitBridge(hf, m, 1, runStart, endX, half, x0, z0, cw, ch);
        runStart = -1;
      }
    }
  }
}

function emitBridge(hf: Heightfield, n: number, axis: number, a: number, b: number, half: number, x0: number, z0: number, cw: number, ch: number) {
  const pad = 26;
  const a2 = a - pad, b2 = b + pad;
  const mid = (a2 + b2) / 2, len = b2 - a2;
  let cx: number, cz: number, rot: number;
  if (axis === 0) { cz = mid; cx = toWorldX(n, cz); rot = Math.PI / 2; } else { cx = mid; cz = toWorldZ(n, cx); rot = 0; }
  if (cx < x0 || cx >= x0 + cw || cz < z0 || cz >= z0 + ch) return;
  // deck level: the higher bank end
  const ends: [number, number][] = axis === 0 ? [[toWorldX(n, a2), a2], [toWorldX(n, b2), b2]] : [[a2, toWorldZ(n, a2)], [b2, toWorldZ(n, b2)]];
  const level = Math.max(hf.heightAt(ends[0][0], ends[0][1]), hf.heightAt(ends[1][0], ends[1][1]), hf.heightAt(cx, cz) + 2.5);
  // box length runs along local x when rot = 0; along z needs rot = PI/2
  out.push(cx, level + 0.1, cz, rot, len, 1.3, half * 2 + 2.6, 0, 0.5, 5, 0, 0);
  // piers
  const piers = Math.max(1, Math.floor(len / 28));
  for (let i = 0; i <= piers; i++) {
    const t = (i / piers - 0.5) * (len - 6);
    const px = axis === 0 ? cx : cx + t, pz = axis === 0 ? cz + t : cz;
    const hg = hf.heightAt(px, pz);
    if (hg < level - 1.5) out.push(px, hg - 3, pz, rot, 2.2, level - hg + 3, half * 2 + 0.5, 0, 0.5, 5, 0, 0);
  }
  void smoothstep;
}

// ---------------------------------------------------------------------------------------------------------------------
// Power lines: a Prim-style network joining the settlements, lattice pylons every ~300 m and three conductors per span.
const lineCache = new WeakMap<Heightfield, [Settlement, Settlement][]>();

export function powerLineEdges(hf: Heightfield): [Settlement, Settlement][] {
  let e = lineCache.get(hf);
  if (e) return e;
  e = [];
  const nodes = hf.sites.filter((s) => s.kind >= 1);
  if (nodes.length > 1) {
    const inTree = [nodes.reduce((a, b) => (b.kind > a.kind ? b : a), nodes[0])];
    const rest = nodes.filter((n) => n !== inTree[0]);
    while (rest.length) {
      let best: { a: Settlement; b: Settlement; d: number; bi: number } | null = null;
      for (let bi = 0; bi < rest.length; bi++) for (const a of inTree) {
        const d = Math.hypot(rest[bi].x - a.x, rest[bi].z - a.z);
        if (!best || d < best.d) best = { a, b: rest[bi], d, bi };
      }
      if (!best) break;
      if (best.d < 32000) e.push([best.a, best.b]);
      inTree.push(best.b);
      rest.splice(best.bi, 1);
    }
  }
  lineCache.set(hf, e);
  return e;
}

const PYLON_SPACING = 300;
const PYLON_H = 40;

function pylonLines(hf: Heightfield, x0: number, z0: number, cw: number, ch: number) {
  const edges = powerLineEdges(hf);
  const pad = 400;
  for (const [A, B] of edges) {
    // quick bbox reject
    if (Math.max(A.x, B.x) < x0 - pad || Math.min(A.x, B.x) > x0 + cw + pad || Math.max(A.z, B.z) < z0 - pad || Math.min(A.z, B.z) > z0 + ch + pad) continue;
    const dx = B.x - A.x, dz = B.z - A.z, len = Math.hypot(dx, dz);
    const ux = dx / len, uz = dz / len;
    const n = Math.floor(len / PYLON_SPACING);
    const startOff = A.r * 1.05; // start outside the settlement
    const rotLine = Math.atan2(-dz, dx);
    const rotCross = Math.atan2(-dx, -dz);
    let prev: { x: number; z: number; g: number } | null = null;
    for (let k = 0; k <= n; k++) {
      const t = k * PYLON_SPACING;
      if (t < startOff || t > len - B.r * 1.05) { prev = null; continue; }
      const x = A.x + ux * t, z = A.z + uz * t;
      const ok = x >= x0 && x < x0 + cw && z >= z0 && z < z0 + ch;
      const g = hf.heightAt(x, z);
      let skip = g < 6 || hf.lastRiver > 0 || hf.urbanAt(x, z) > 0.05;
      for (const ap of AIRPORT_SPECS) if (Math.hypot(x - ap.x, z - ap.z) < ap.plateauR + 800) skip = true;
      if (skip) { prev = null; continue; }
      if (ok) {
        const sd = pcgHash21(k + A.id * 31, B.id * 17);
        const f = 1.0;
        // two stages of four legs + girts + cross arms
        for (const [h0, h1, half] of [[0, 17, 2.7], [17, 29, 1.7], [29, 38, 0.9]] as const) {
          for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
            const lx = sx * half, lz = sz * half;
            // local frame of the line: x along the line, z across
            const wx = x + lx * Math.cos(rotLine) + lz * Math.sin(rotLine), wz = z - lx * Math.sin(rotLine) + lz * Math.cos(rotLine);
            out.push(wx, g + h0 - 0.5, wz, rotLine, 0.45, h1 - h0 + 0.5, 0.45, 0, sd, 6, 0, 0);
          }
          out.push(x, g + h1 - 0.2, z, rotLine, half * 2, 0.35, half * 2, 0, sd, 6, 0, 0); // girt ring
        }
        out.push(x, g + 31, z, rotCross, 16, 0.5, 0.5, 0, sd, 6, 0, 0);   // lower cross arm
        out.push(x, g + 35.5, z, rotCross, 9, 0.5, 0.5, 0, sd, 6, 0, 0);  // top arm
        void f;
      }
      // conductors from the previous pylon (belongs to the cell of the current pylon)
      if (ok && prev) {
        const mx = (prev.x + x) / 2, mz = (prev.z + z) / 2;
        const span = Math.hypot(x - prev.x, z - prev.z);
        const gm = (prev.g + g) / 2;
        for (const [off, hh] of [[-8, 31], [0, 31], [8, 31], [0, 35.5]] as const) {
          // horizontal offset across the line
          const ox = -uz * off, oz = ux * off;
          out.push(mx + ox, gm + hh - 2.6, mz + oz, rotLine, span, 0.14, 0.14, 0, 0.5, 6, 0, 0);
        }
      }
      prev = { x, z, g };
    }
  }
}
