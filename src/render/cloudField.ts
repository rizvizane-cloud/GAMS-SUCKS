/**
 * Deterministic cumulus-field layout (pure logic, no Three.js): a jittered world-aligned grid whose cells
 * each may hold one cloud ellipsoid. Clouds are identified by integer cell coordinates in a frame that drifts
 * with the wind, so they move smoothly and never pop as the camera moves.
 */
export interface CloudInst {
  x: number; y: number; z: number;   // centre (world, y = MSL)
  rx: number; ry: number; rz: number; // ellipsoid radii (m)
  seed: number;                       // 0..1 per-cloud noise offset
  density: number;                    // 0.6..1 optical thickness multiplier
}

export interface CloudFieldParams {
  coverage: number;   // 0..1
  baseAltitude: number; // MSL, metres: flat cloud bases sit here
  cellSize: number;   // metres
}

export const DEFAULT_CLOUD_PARAMS: CloudFieldParams = { coverage: 0.45, baseAltitude: 2000, cellSize: 1900 };

function ihash2(i: number, j: number, s: number): number {
  let h = Math.imul(i | 0, 0x27d4eb2d) ^ Math.imul(j | 0, 0x165667b1) ^ Math.imul(s | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

/** The cloud (if any) living in grid cell (i, j) of the wind-drifted frame. Returns null for an empty cell. */
export function cloudInCell(i: number, j: number, p: CloudFieldParams, windX: number, windZ: number): CloudInst | null {
  const present = ihash2(i, j, 1);
  // Coverage-weighted presence with mild spatial clustering from a coarse hash so clouds clump into groups.
  const cluster = ihash2(Math.floor(i / 4), Math.floor(j / 4), 7);
  const prob = Math.min(1, p.coverage * (0.08 + 2.3 * Math.pow(cluster, 1.6)));
  if (present > prob) return null;
  const S = p.cellSize;
  const jx = ihash2(i, j, 2) - 0.5, jz = ihash2(i, j, 3) - 0.5;
  const hs = ihash2(i, j, 4);
  const size = 0.24 + 0.52 * hs * hs + 0.16 * hs;
  const rx = S * size * (0.8 + 0.55 * p.coverage);
  const rz = rx * (0.7 + 0.6 * ihash2(i, j, 5));
  const tall = ihash2(i, j, 6) > 0.88 ? 1.7 : 1.0;
  const ry = rx * (0.36 + 0.3 * ihash2(i, j, 8)) * tall;
  return {
    x: (i + 0.5 + jx * 0.75) * S + windX,
    y: p.baseAltitude + 0.45 * ry + (ihash2(i, j, 9) - 0.5) * 150,
    z: (j + 0.5 + jz * 0.75) * S + windZ,
    rx, ry, rz,
    seed: ihash2(i, j, 10),
    density: 0.7 + 0.3 * ihash2(i, j, 11),
  };
}

/** Collect all clouds within `radius` (m) of (cx, cz). `windX/Z` are the accumulated drift offsets. */
export function collectClouds(cx: number, cz: number, radius: number, p: CloudFieldParams, windX: number, windZ: number, out: CloudInst[] = []): CloudInst[] {
  out.length = 0;
  const S = p.cellSize;
  const fx = cx - windX, fz = cz - windZ;
  const i0 = Math.floor((fx - radius) / S), i1 = Math.floor((fx + radius) / S);
  const j0 = Math.floor((fz - radius) / S), j1 = Math.floor((fz + radius) / S);
  const r2 = (radius + S) * (radius + S);
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const c = cloudInCell(i, j, p, windX, windZ);
      if (!c) continue;
      const dx = c.x - cx, dz = c.z - cz;
      if (dx * dx + dz * dz > r2) continue;
      out.push(c);
    }
  }
  return out;
}

/**
 * Fraction of direct sunlight (0 = fully shadowed .. 1 = sunlit) reaching the ground point (x, z, groundY)
 * given the sun direction (unit, y up). Projects along the sun ray to the cloud layer and tests the ellipsoids.
 */
export function cloudShadowAt(
  x: number, z: number, groundY: number, sunDir: [number, number, number],
  p: CloudFieldParams, windX: number, windZ: number,
): number {
  if (sunDir[1] < 0.05) return 1;
  const layerY = p.baseAltitude + 150;
  const t = (layerY - groundY) / sunDir[1];
  const px = x + sunDir[0] * t, pz = z + sunDir[2] * t;
  const S = p.cellSize;
  const fx = px - windX, fz = pz - windZ;
  const ci = Math.floor(fx / S), cj = Math.floor(fz / S);
  let trans = 1;
  for (let j = cj - 1; j <= cj + 1; j++) for (let i = ci - 1; i <= ci + 1; i++) {
    const c = cloudInCell(i, j, p, windX, windZ);
    if (!c) continue;
    const ux = (px - c.x) / c.rx, uz = (pz - c.z) / c.rz;
    const r = Math.sqrt(ux * ux + uz * uz);
    if (r >= 1) continue;
    const a = (1 - r * r) ** 0.8 * Math.min(1, c.density * 1.3);
    trans *= 1 - Math.min(0.92, a * 1.05);
  }
  return trans;
}
