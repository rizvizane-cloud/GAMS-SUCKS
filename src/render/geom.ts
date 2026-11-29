/**
 * Parametric geometry helpers for the procedural aircraft: lofted grids, airfoil sections, tubes, ellipsoid shells.
 * Everything is generated from equations; no external data.
 */
import { BufferAttribute, BufferGeometry, Float32BufferAttribute, Vector3 } from 'three';

export type P3 = [number, number, number];

/**
 * Build an indexed (nu x nv) grid surface.
 *  - `pos(u, v)` returns the point for u in [0,1] (around / along) and v in [0,1].
 *  - `wrapU`: the u direction is a closed ring (last column joins the first).
 *  - `skip(iu, iv)` may omit a quad (used to cut window holes).
 * Normals are smooth (accumulated face normals over shared vertices, including across the wrap seam).
 * `flip` reverses the winding.
 */
export function gridGeometry(
  nu: number, nv: number, pos: (u: number, v: number) => P3,
  opts: { wrapU?: boolean; flip?: boolean; skip?: (iu: number, iv: number) => boolean; uvScale?: [number, number] } = {},
): BufferGeometry {
  const wrap = !!opts.wrapU;
  const cols = wrap ? nu : nu + 1;
  const rows = nv + 1;
  const positions = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  const [su, sv] = opts.uvScale ?? [1, 1];
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const p = pos(i / nu, j / nv);
      const o = (j * cols + i) * 3;
      positions[o] = p[0]; positions[o + 1] = p[1]; positions[o + 2] = p[2];
      uvs[(j * cols + i) * 2] = (i / nu) * su; uvs[(j * cols + i) * 2 + 1] = (j / nv) * sv;
    }
  }
  const idx: number[] = [];
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      if (opts.skip && opts.skip(i, j)) continue;
      const i1 = wrap ? (i + 1) % nu : i + 1;
      const a = j * cols + i, b = j * cols + i1, c = (j + 1) * cols + i1, d = (j + 1) * cols + i;
      if (opts.flip) idx.push(a, c, b, a, d, c);
      else idx.push(a, b, c, a, c, d);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Merge several BufferGeometries (all indexed, same attribute set) into one. */
export function mergeGeometries(list: BufferGeometry[]): BufferGeometry {
  let nVert = 0, nIdx = 0;
  for (const g of list) { nVert += g.getAttribute('position').count; nIdx += g.index!.count; }
  const pos = new Float32Array(nVert * 3), nor = new Float32Array(nVert * 3), uv = new Float32Array(nVert * 2);
  const idx = new Uint32Array(nIdx);
  let vo = 0, io = 0;
  for (const g of list) {
    const p = g.getAttribute('position'), n = g.getAttribute('normal'), u = g.getAttribute('uv');
    pos.set(p.array as Float32Array, vo * 3);
    nor.set(n.array as Float32Array, vo * 3);
    if (u) uv.set(u.array as Float32Array, vo * 2);
    const ix = g.index!.array;
    for (let i = 0; i < ix.length; i++) idx[io + i] = ix[i] + vo;
    vo += p.count; io += ix.length;
  }
  const out = new BufferGeometry();
  out.setAttribute('position', new Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new Float32BufferAttribute(nor, 3));
  out.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  out.setIndex(new BufferAttribute(nVert > 65535 ? idx : new Uint16Array(idx), 1));
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Airfoils (NACA 4-digit family, published thickness & camber equations)
// ---------------------------------------------------------------------------------------------------------------------

/** Thickness half-distribution yt(x) for a NACA 4-digit section of thickness ratio t (closed trailing edge). */
export function nacaThickness(x: number, t: number): number {
  return 5 * t * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4);
}
/** Mean camber line y_c(x) and slope for max camber m at position p. */
export function nacaCamber(x: number, m: number, p: number): { yc: number; dyc: number } {
  if (m === 0) return { yc: 0, dyc: 0 };
  if (x < p) return { yc: (m / (p * p)) * (2 * p * x - x * x), dyc: ((2 * m) / (p * p)) * (p - x) };
  return { yc: (m / ((1 - p) ** 2)) * (1 - 2 * p + 2 * p * x - x * x), dyc: ((2 * m) / ((1 - p) ** 2)) * (p - x) };
}

/**
 * Airfoil contour points (x/c, y/c) from trailing edge over the upper surface to the leading edge and back along the
 * lower surface to the trailing edge, with cosine spacing. Points are ordered so the loop runs TE -> upper -> LE -> lower -> TE.
 * `x0..x1` restricts to a chordwise window (used to split main wing / flap) - returns an OPEN polyline in that case.
 */
export function airfoilLoop(n: number, m: number, p: number, t: number, x0 = 0, x1 = 1): { x: number; y: number }[] {
  const upper: { x: number; y: number }[] = [];
  const lower: { x: number; y: number }[] = [];
  // sample u in [0,1] with cosine spacing mapped to [x0, x1]
  for (let i = 0; i <= n; i++) {
    const beta = (i / n) * Math.PI;
    const xc = x0 + (x1 - x0) * 0.5 * (1 - Math.cos(beta));
    const { yc, dyc } = nacaCamber(xc, m, p);
    const yt = nacaThickness(xc, t);
    const th = Math.atan(dyc);
    upper.push({ x: xc - yt * Math.sin(th), y: yc + yt * Math.cos(th) });
    lower.push({ x: xc + yt * Math.sin(th), y: yc - yt * Math.cos(th) });
  }
  // upper TE->LE is reverse of upper (x ascending from x0..x1) ; lower LE->TE is ascending
  const loop = upper.slice().reverse().concat(x0 > 0 ? lower : lower.slice(1));
  return loop;
}

// ---------------------------------------------------------------------------------------------------------------------
// Misc shapes
// ---------------------------------------------------------------------------------------------------------------------

/** Tube along a polyline with per-point radii (elliptical via rx, ry in the local frame given by `side` vector). */
export function tubeGeometry(path: P3[], radii: ([number, number] | number)[], seg = 14, side: P3 = [1, 0, 0]): BufferGeometry {
  const n = path.length;
  const sideV = new Vector3(...side);
  const T = new Vector3(), N = new Vector3(), B = new Vector3();
  const frames: { n: Vector3; b: Vector3 }[] = [];
  for (let i = 0; i < n; i++) {
    const a = new Vector3(...path[Math.max(0, i - 1)]), b = new Vector3(...path[Math.min(n - 1, i + 1)]);
    T.subVectors(b, a).normalize();
    N.copy(sideV).addScaledVector(T, -sideV.dot(T)).normalize();
    if (N.lengthSq() < 1e-6) N.set(0, 1, 0);
    B.crossVectors(T, N).normalize();
    frames.push({ n: N.clone(), b: B.clone() });
  }
  return gridGeometry(seg, n - 1, (u, v) => {
    const fi = v * (n - 1);
    const i0 = Math.min(n - 2, Math.floor(fi)), f = fi - i0;
    const p0 = path[i0], p1 = path[i0 + 1];
    const r0 = radii[i0], r1 = radii[i0 + 1];
    const rx = (Array.isArray(r0) ? r0[0] : r0) * (1 - f) + (Array.isArray(r1) ? r1[0] : r1) * f;
    const ry = (Array.isArray(r0) ? r0[1] : r0) * (1 - f) + (Array.isArray(r1) ? r1[1] : r1) * f;
    const fa = frames[i0], fb = frames[i0 + 1];
    const nn = fa.n.clone().lerp(fb.n, f).normalize(), bb = fa.b.clone().lerp(fb.b, f).normalize();
    const ang = u * Math.PI * 2;
    const c = Math.cos(ang) * rx, s = Math.sin(ang) * ry;
    return [
      p0[0] + (p1[0] - p0[0]) * f + nn.x * c + bb.x * s,
      p0[1] + (p1[1] - p0[1]) * f + nn.y * c + bb.y * s,
      p0[2] + (p1[2] - p0[2]) * f + nn.z * c + bb.z * s,
    ];
  }, { wrapU: true });
}

/** Ellipsoid shell, optionally cutting the bottom `cutBottom` fraction of the polar range (for wheel spats). */
export function ellipsoidGeometry(rx: number, ry: number, rz: number, seg = 24, rings = 14, cutBottom = 0): BufferGeometry {
  return gridGeometry(seg, rings, (u, v) => {
    const th = v * (Math.PI * (1 - cutBottom)); // polar angle from +Y
    const ph = u * Math.PI * 2;
    return [rx * Math.sin(th) * Math.cos(ph), ry * Math.cos(th), rz * Math.sin(th) * Math.sin(ph)];
  }, { wrapU: true });
}

/** Disc with a radial profile (annulus from r0 to r1) facing +Z, for propeller blur / lens glows. */
export function annulusGeometry(r0: number, r1: number, seg = 48, rings = 2): BufferGeometry {
  return gridGeometry(seg, rings, (u, v) => {
    const a = u * Math.PI * 2, r = r0 + (r1 - r0) * v;
    return [Math.cos(a) * r, Math.sin(a) * r, 0];
  }, { wrapU: true });
}

/** Rotate a point by Euler angles (about X then Y then Z). */
export function rotP(p: P3, rx: number, ry: number, rz: number): P3 {
  let [x, y, z] = p;
  let c = Math.cos(rx), s = Math.sin(rx);
  [y, z] = [y * c - z * s, y * s + z * c];
  c = Math.cos(ry); s = Math.sin(ry);
  [x, z] = [x * c + z * s, -x * s + z * c];
  c = Math.cos(rz); s = Math.sin(rz);
  [x, y] = [x * c - y * s, x * s + y * c];
  return [x, y, z];
}

export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
export const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
