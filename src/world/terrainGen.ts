/**
 * Terrain chunk mesh generation (pure, runs in a Web Worker or on the main thread).
 *
 * A chunk is an (N+1)x(N+1) vertex grid covering a square of `size` metres, plus a skirt on all four
 * edges. Per-vertex data (all Float32):
 *   position (3)  chunk-local x/z (centre = 0), absolute y (MSL)
 *   normal   (3)  from the heightfield at the grid scale
 *   mat      (4)  grass, dirt, rock, snow weights
 *   env      (4)  morph dy (height of the coarser parent LOD minus own height), lod size, forest, farm
 *   misc     (2)  skirt drop, occlusion
 * The topology (index buffer) is identical for every chunk and built once by buildChunkIndices().
 */
import { Heightfield, Landcover, newLandcover } from './heightfield';

export const CHUNK_N = 32; // quads per side
export const VERTS_GRID = (CHUNK_N + 1) * (CHUNK_N + 1);
export const VERTS_TOTAL = VERTS_GRID + 4 * (CHUNK_N + 1);

export interface ChunkData {
  size: number;
  x0: number; // world corner
  z0: number;
  position: Float32Array;
  normal: Float32Array;
  mat: Float32Array;
  env: Float32Array;
  misc: Float32Array;
  minY: number;
  maxY: number;
}

export function buildChunkIndices(): Uint16Array {
  const N = CHUNK_N;
  const idx: number[] = [];
  const vi = (i: number, j: number) => j * (N + 1) + i;
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const a = vi(i, j), b = vi(i + 1, j), c = vi(i, j + 1), d = vi(i + 1, j + 1);
      idx.push(a, c, d, a, d, b);
    }
  }
  // skirts. Edge sequences (grid vertex indices) ordered so that the outward normal = d x down.
  const edges: number[][] = [[], [], [], []];
  for (let i = 0; i <= N; i++) edges[0].push(vi(i, 0)); // north: west -> east
  for (let j = 0; j <= N; j++) edges[1].push(vi(N, j)); // east: north -> south
  for (let i = N; i >= 0; i--) edges[2].push(vi(i, N)); // south: east -> west
  for (let j = N; j >= 0; j--) edges[3].push(vi(0, j)); // west: south -> north
  for (let e = 0; e < 4; e++) {
    const base = VERTS_GRID + e * (N + 1);
    for (let k = 0; k < N; k++) {
      const e0 = edges[e][k], e1 = edges[e][k + 1];
      const s0 = base + k, s1 = base + k + 1;
      idx.push(e0, e1, s0, e1, s1, s0);
    }
  }
  return new Uint16Array(idx);
}

/** Grid-vertex index of the skirt vertex that belongs to edge e position k (same order as above). */
function skirtSource(e: number, k: number): number {
  const N = CHUNK_N;
  const vi = (i: number, j: number) => j * (N + 1) + i;
  switch (e) {
    case 0: return vi(k, 0);
    case 1: return vi(N, k);
    case 2: return vi(N - k, N);
    default: return vi(0, N - k);
  }
}

export interface ChunkParams {
  size: number;
  x0: number;
  z0: number;
}

const lc: Landcover = newLandcover();

export function generateChunk(hf: Heightfield, p: ChunkParams): ChunkData {
  const N = CHUNK_N;
  const size = p.size;
  const step = size / N;
  const M = N + 3; // 1-ring border for normals
  const H = new Float64Array(M * M);
  for (let j = 0; j < M; j++) {
    const z = p.z0 + (j - 1) * step;
    for (let i = 0; i < M; i++) {
      const x = p.x0 + (i - 1) * step;
      H[j * M + i] = hf.heightAt(x, z);
    }
  }
  const hAt = (i: number, j: number) => H[(j + 1) * M + (i + 1)];

  const position = new Float32Array(VERTS_TOTAL * 3);
  const normal = new Float32Array(VERTS_TOTAL * 3);
  const mat = new Float32Array(VERTS_TOTAL * 4);
  const env = new Float32Array(VERTS_TOTAL * 4);
  const misc = new Float32Array(VERTS_TOTAL * 2);

  const half = size / 2;
  let minY = Infinity;
  let maxY = -Infinity;

  for (let j = 0; j <= N; j++) {
    for (let i = 0; i <= N; i++) {
      const v = j * (N + 1) + i;
      const h = hAt(i, j);
      if (h < minY) minY = h;
      if (h > maxY) maxY = h;
      const wx = p.x0 + i * step;
      const wz = p.z0 + j * step;
      position[v * 3] = i * step - half;
      position[v * 3 + 1] = h;
      position[v * 3 + 2] = j * step - half;
      // normal from central differences at the grid scale
      const dhx = hAt(i - 1, j) - hAt(i + 1, j);
      const dhz = hAt(i, j - 1) - hAt(i, j + 1);
      const ny = 2 * step;
      const il = 1 / Math.sqrt(dhx * dhx + ny * ny + dhz * dhz);
      normal[v * 3] = dhx * il;
      normal[v * 3 + 1] = ny * il;
      normal[v * 3 + 2] = dhz * il;
      // cavity / occlusion from the Laplacian
      const lap = (hAt(i - 1, j) + hAt(i + 1, j) + hAt(i, j - 1) + hAt(i, j + 1)) * 0.25 - h;
      const cav = Math.max(-1, Math.min(1, lap / (step * 0.55)));
      misc[v * 2 + 1] = 1 - 0.38 * Math.max(0, cav) + 0.12 * Math.max(0, -cav);
      // morph target: height the parent (2x coarser) LOD would have at this vertex
      let target = h;
      const oi = i & 1;
      const oj = j & 1;
      if (oi === 1 && oj === 0) target = 0.5 * (hAt(i - 1, j) + hAt(i + 1, j));
      else if (oi === 0 && oj === 1) target = 0.5 * (hAt(i, j - 1) + hAt(i, j + 1));
      else if (oi === 1 && oj === 1) target = 0.5 * (hAt(i - 1, j - 1) + hAt(i + 1, j + 1));
      // land cover
      hf.landcover(wx, wz, h, normal[v * 3 + 1], lc);
      mat[v * 4] = lc.grass;
      mat[v * 4 + 1] = lc.dirt;
      mat[v * 4 + 2] = lc.rock;
      mat[v * 4 + 3] = lc.snow;
      env[v * 4] = target - h;
      env[v * 4 + 1] = size;
      env[v * 4 + 2] = lc.forest;
      env[v * 4 + 3] = lc.farm;
    }
  }

  // skirts
  const drop = step * 1.1 + 1.0;
  for (let e = 0; e < 4; e++) {
    for (let k = 0; k <= N; k++) {
      const src = skirtSource(e, k);
      const dst = VERTS_GRID + e * (N + 1) + k;
      position[dst * 3] = position[src * 3];
      position[dst * 3 + 1] = position[src * 3 + 1] - drop;
      position[dst * 3 + 2] = position[src * 3 + 2];
      normal.copyWithin(dst * 3, src * 3, src * 3 + 3);
      mat.copyWithin(dst * 4, src * 4, src * 4 + 4);
      env.copyWithin(dst * 4, src * 4, src * 4 + 4);
      misc[dst * 2] = drop;
      misc[dst * 2 + 1] = misc[src * 2 + 1];
    }
  }
  return { size, x0: p.x0, z0: p.z0, position, normal, mat, env, misc, minY, maxY };
}
