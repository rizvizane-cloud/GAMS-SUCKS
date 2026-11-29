import { it } from 'vitest';
import { Mesh } from 'three';
import { buildAirlinerInterior } from '../src/render/airliners/interior';
it('coverage of left wall', () => {
  const m = buildAirlinerInterior('corvid-n200');
  const shell = m.group.getObjectByName('cabin-shell') as Mesh;
  const g = shell.geometry; const p = g.getAttribute('position'), ix = g.index!;
  const z0 = -11, z1 = 14.5, y0 = -0.1, y1 = 1.3, res = 0.01;
  const W = Math.ceil((z1 - z0) / res), H = Math.ceil((y1 - y0) / res);
  const cov = new Uint8Array(W * H);
  for (let i = 0; i < ix.count; i += 3) {
    const a = ix.getX(i), b = ix.getX(i + 1), c = ix.getX(i + 2);
    const P = [a, b, c].map((k) => [p.getX(k), p.getY(k), p.getZ(k)]);
    if (!P.every((q) => q[0] < -1.0)) continue; // left wall region only
    const zs = P.map((q) => q[2]), ys = P.map((q) => q[1]);
    const iz0 = Math.max(0, Math.floor((Math.min(...zs) - z0) / res)), iz1 = Math.min(W - 1, Math.ceil((Math.max(...zs) - z0) / res));
    const iy0 = Math.max(0, Math.floor((Math.min(...ys) - y0) / res)), iy1 = Math.min(H - 1, Math.ceil((Math.max(...ys) - y0) / res));
    const [A, B, C] = P;
    const den = (B[1] - C[1]) * (A[2] - C[2]) + (C[2] - B[2]) * (A[1] - C[1]);
    if (Math.abs(den) < 1e-12) continue;
    for (let iy = iy0; iy <= iy1; iy++) for (let iz = iz0; iz <= iz1; iz++) {
      const z = z0 + (iz + 0.5) * res, y = y0 + (iy + 0.5) * res;
      const l1 = ((B[1] - C[1]) * (z - C[2]) + (C[2] - B[2]) * (y - C[1])) / den;
      const l2 = ((C[1] - A[1]) * (z - C[2]) + (A[2] - C[2]) * (y - C[1])) / den;
      const l3 = 1 - l1 - l2;
      if (l1 >= -1e-6 && l2 >= -1e-6 && l3 >= -1e-6) cov[iy * W + iz] = 1;
    }
  }
  // list uncovered cells grouped by z column; ignore columns inside window holes (uncovered in the band only)
  const cols: string[] = [];
  for (let iz = 0; iz < W; iz++) { let n = 0, ymin = 9, ymax = -9; for (let iy = 0; iy < H; iy++) if (!cov[iy * W + iz]) { n++; ymin = Math.min(ymin, y0 + iy * res); ymax = Math.max(ymax, y0 + iy * res); } if (n > 0 && (ymax - ymin) > 0.55) cols.push(`${(z0 + iz * res).toFixed(2)}:${n}`); }
  console.log('tall-uncovered columns', cols.length, cols.slice(0, 40).join(' '));
}, 60000);
