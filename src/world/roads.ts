/**
 * Rural road lattice + urban street grid, shared by the CPU (tree exclusion, bridges, tests) and the terrain shader
 * (which draws the same roads as pavement decals). Pure maths on world X/Z; no randomness beyond integer hashes.
 */
import { pcgHash21 } from './noise';

export const ROAD_PX = 2400; // spacing of the (warped) N-S roads
export const ROAD_PZ = 2000; // spacing of the (warped) E-W roads
/** half widths (m) per road class 0 local, 1 main, 2 highway */
export const ROAD_HALF = [3.4, 5.6, 10.5] as const;

// urban street grid (world aligned)
export const BLOCK_X = 104;
export const BLOCK_Z = 84;
export const STREET_HALF = 5.0;
export const ARTERIAL_HALF = 9.5;
export const ARTERIAL_EVERY = 4;

export function roadWarpX(x: number, z: number): number {
  return x + 160 * Math.sin(z / 1900 + 1.3) + 70 * Math.sin(z / 640 + 0.4);
}
export function roadWarpZ(x: number, z: number): number {
  return z + 140 * Math.sin(x / 1700 + 2.1) + 60 * Math.sin(x / 590);
}

export function roadClass(n: number, axis: number): 0 | 1 | 2 {
  const h = pcgHash21(n + 311, axis + 311);
  return h < 0.16 ? 2 : h < 0.55 ? 1 : 0;
}

export interface RoadHit {
  /** distance (m) from the road centreline, <= half width means on the road */
  dist: number;
  half: number;
  cls: number;
  /** 0 = N-S road (constant warped x), 1 = E-W road */
  axis: number;
}

/** Distance to the nearest rural road (either axis). out is overwritten. */
export function roadAt(x: number, z: number, out: RoadHit): RoadHit {
  const wx = roadWarpX(x, z);
  const wz = roadWarpZ(x, z);
  const nx = Math.round(wx / ROAD_PX);
  const nz = Math.round(wz / ROAD_PZ);
  const dx = Math.abs(wx - nx * ROAD_PX);
  const dz = Math.abs(wz - nz * ROAD_PZ);
  const cx = roadClass(nx, 0);
  const cz = roadClass(nz, 1);
  const hx = ROAD_HALF[cx];
  const hz = ROAD_HALF[cz];
  if (dx - hx < dz - hz) { out.dist = dx; out.half = hx; out.cls = cx; out.axis = 0; }
  else { out.dist = dz; out.half = hz; out.cls = cz; out.axis = 1; }
  return out;
}

/** GLSL: float roadDist_(vec2 p, out float half_, out float cls_) mirroring roadAt (no airport masking). */
export function roadsGlsl(): string {
  return /* glsl */ `
float roadClassF_(float n, float axis){
  float h = hash21_(vec2(n, axis) + 311.0);
  return h < 0.16 ? 2.0 : (h < 0.55 ? 1.0 : 0.0);
}
float roadHalfF_(float c){ return c > 1.5 ? ${ROAD_HALF[2].toFixed(2)} : (c > 0.5 ? ${ROAD_HALF[1].toFixed(2)} : ${ROAD_HALF[0].toFixed(2)}); }
vec2 roadWarp_(vec2 p){
  return vec2(p.x + 160.0 * sin(p.y / 1900.0 + 1.3) + 70.0 * sin(p.y / 640.0 + 0.4),
              p.y + 140.0 * sin(p.x / 1700.0 + 2.1) + 60.0 * sin(p.x / 590.0));
}
// returns (distance, half width, class, axis)
vec4 roadLattice_(vec2 p){
  vec2 w = roadWarp_(p);
  float nx = floor(w.x / ${ROAD_PX.toFixed(1)} + 0.5), nz = floor(w.y / ${ROAD_PZ.toFixed(1)} + 0.5);
  float dx = abs(w.x - nx * ${ROAD_PX.toFixed(1)}), dz = abs(w.y - nz * ${ROAD_PZ.toFixed(1)});
  float cx = roadClassF_(nx, 0.0), cz = roadClassF_(nz, 1.0);
  float hx = roadHalfF_(cx), hz = roadHalfF_(cz);
  return (dx - hx < dz - hz) ? vec4(dx, hx, cx, 0.0) : vec4(dz, hz, cz, 1.0);
}
`;
}
