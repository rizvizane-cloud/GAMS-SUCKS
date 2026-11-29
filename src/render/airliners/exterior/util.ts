/**
 * Geometry + math helpers for the airliner exterior models (own copy; independent from the trainer's helpers).
 * Everything is procedural. Geometries produced here carry `position`, `normal`, `uv` and (for painted parts) the custom
 * attributes `rest` (rest-pose body-frame position) and `kind` (livery region id) used by the paint shader.
 */
import {
  BoxGeometry, BufferAttribute, BufferGeometry, CylinderGeometry, Float32BufferAttribute, Matrix4, Quaternion, Vector3,
} from 'three';

export type V3 = [number, number, number];
export const D2R = Math.PI / 180;
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
export const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const sstep = smooth;

/** Livery region ids (attribute `kind`). */
export const KIND = { FUSE: 0, WING: 1, NACELLE: 2, FIN: 3, STAB: 4, TIP: 5, NEUTRAL: 6, SPINNER: 7, CAVITY: 8, DOOR: 9, RUDDER: 10 } as const;

export interface GridOpts {
  wrap?: boolean; flip?: boolean;
  skip?: (i: number, j: number) => boolean;
  uv?: (i: number, j: number) => [number, number];
}

/** Indexed (nu x nv) grid surface; `pos(i, j)` with i in [0..nu] (around/along) and j in [0..nv]. Smooth normals. */
export function grid(nu: number, nv: number, pos: (i: number, j: number) => V3, o: GridOpts = {}): BufferGeometry {
  const cols = o.wrap ? nu : nu + 1;
  const rows = nv + 1;
  const P = new Float32Array(cols * rows * 3);
  const UV = new Float32Array(cols * rows * 2);
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const p = pos(i, j);
      const k = j * cols + i;
      P[k * 3] = p[0]; P[k * 3 + 1] = p[1]; P[k * 3 + 2] = p[2];
      if (o.uv) { const q = o.uv(i, j); UV[k * 2] = q[0]; UV[k * 2 + 1] = q[1]; } else { UV[k * 2] = i / nu; UV[k * 2 + 1] = j / nv; }
    }
  }
  const idx: number[] = [];
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      if (o.skip && o.skip(i, j)) continue;
      const i1 = o.wrap ? (i + 1) % nu : i + 1;
      const a = j * cols + i, b = j * cols + i1, c = (j + 1) * cols + i1, d = (j + 1) * cols + i;
      if (o.flip) idx.push(a, c, b, a, d, c); else idx.push(a, b, c, a, c, d);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(P, 3));
  g.setAttribute('uv', new Float32BufferAttribute(UV, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const ATTRS = ['position', 'normal', 'uv', 'rest', 'kind'] as const;
const SIZE: Record<string, number> = { position: 3, normal: 3, uv: 2, rest: 3, kind: 1 };

/** Merge indexed geometries (attributes: position, normal, uv, rest, kind - missing ones are zero filled when any part has them). */
export function mergeG(list: BufferGeometry[]): BufferGeometry {
  const parts = list.filter((g) => g && g.index && g.getAttribute('position').count > 0);
  let nV = 0, nI = 0;
  for (const g of parts) { nV += g.getAttribute('position').count; nI += g.index!.count; }
  const out = new BufferGeometry();
  for (const name of ATTRS) {
    if (name !== 'position' && name !== 'normal' && !parts.some((g) => g.getAttribute(name))) continue;
    const sz = SIZE[name];
    const arr = new Float32Array(nV * sz);
    let o = 0;
    for (const g of parts) {
      const a = g.getAttribute(name);
      const c = g.getAttribute('position').count;
      if (a) arr.set(a.array as Float32Array, o * sz);
      o += c;
    }
    out.setAttribute(name, new Float32BufferAttribute(arr, sz));
  }
  const idx = new Uint32Array(nI);
  let vo = 0, io = 0;
  for (const g of parts) {
    const ix = g.index!.array;
    for (let i = 0; i < ix.length; i++) idx[io + i] = ix[i] + vo;
    vo += g.getAttribute('position').count; io += ix.length;
  }
  out.setIndex(new BufferAttribute(nV > 65535 ? idx : new Uint16Array(idx), 1));
  return out;
}

/** Ensure a primitive geometry has the standard attribute set. */
export function std(g: BufferGeometry): BufferGeometry {
  if (!g.getAttribute('normal')) g.computeVertexNormals();
  if (!g.getAttribute('uv')) g.setAttribute('uv', new Float32BufferAttribute(new Float32Array(g.getAttribute('position').count * 2), 2));
  return g;
}

/** Mark a geometry as paintable: livery `kind` and rest position (position + restOffset). */
export function paint(g: BufferGeometry, kind: number, restOffset?: Vector3): BufferGeometry {
  const pos = g.getAttribute('position');
  const n = pos.count;
  const rest = new Float32Array(n * 3);
  const k = new Float32Array(n).fill(kind);
  const ox = restOffset?.x ?? 0, oy = restOffset?.y ?? 0, oz = restOffset?.z ?? 0;
  for (let i = 0; i < n; i++) { rest[i * 3] = pos.getX(i) + ox; rest[i * 3 + 1] = pos.getY(i) + oy; rest[i * 3 + 2] = pos.getZ(i) + oz; }
  g.setAttribute('rest', new Float32BufferAttribute(rest, 3));
  g.setAttribute('kind', new Float32BufferAttribute(k, 1));
  return g;
}

export function setKindWhere(g: BufferGeometry, kind: number, pred: (nx: number, ny: number, nz: number, i: number) => boolean) {
  const nor = g.getAttribute('normal'), k = g.getAttribute('kind') as BufferAttribute;
  for (let i = 0; i < nor.count; i++) if (pred(nor.getX(i), nor.getY(i), nor.getZ(i), i)) k.setX(i, kind);
  k.needsUpdate = true;
}

export function xform(g: BufferGeometry, m: Matrix4): BufferGeometry { g.applyMatrix4(m); return g; }
export function translate(g: BufferGeometry, x: number, y: number, z: number): BufferGeometry { g.translate(x, y, z); return g; }

export function boxG(sx: number, sy: number, sz: number, cx = 0, cy = 0, cz = 0): BufferGeometry {
  const g = new BoxGeometry(sx, sy, sz);
  g.translate(cx, cy, cz);
  return std(g);
}

/** Cylinder / cone between two points. */
export function cylBetween(a: Vector3, b: Vector3, r0: number, r1: number, seg = 10, open = false): BufferGeometry {
  const d = new Vector3().subVectors(b, a);
  const len = d.length();
  const g = new CylinderGeometry(r1, r0, len, seg, 1, open);
  const q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), d.clone().normalize());
  const m = new Matrix4().compose(new Vector3().addVectors(a, b).multiplyScalar(0.5), q, new Vector3(1, 1, 1));
  g.applyMatrix4(m);
  return std(g);
}

/** Capsule-ish thick tube along a polyline: constant radius, rounded by sphere-less ends (cheap). */
export function polyTube(pts: Vector3[], r: number | number[], seg = 8): BufferGeometry {
  const parts: BufferGeometry[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const r0 = Array.isArray(r) ? r[i] : r, r1 = Array.isArray(r) ? r[i + 1] : r;
    parts.push(cylBetween(pts[i], pts[i + 1], r0, r1, seg));
  }
  return mergeG(parts);
}

/**
 * Surface of revolution about the Z axis. profile = [z, r] pairs. Angle 0 = +Y (top), +90deg = +X.
 * Faces point AWAY from the axis for profiles advancing along +z; `flip: true` makes them face the axis (inner walls).
 * `skip(i, j)` can omit quads (i around, j along). Optional per-point radial scale in X (`xs`) for flattened sections.
 */
export function revolveZ(profile: [number, number][], seg = 32, o: { skip?: (i: number, j: number) => boolean; flip?: boolean; xs?: number; ys?: number; cx?: number; cy?: number } = {}): BufferGeometry {
  const n = profile.length - 1;
  const xs = o.xs ?? 1, ys = o.ys ?? 1, cx = o.cx ?? 0, cy = o.cy ?? 0;
  return grid(seg, n, (i, j) => {
    const a = (i / seg) * Math.PI * 2;
    const [z, r] = profile[j];
    return [cx + Math.sin(a) * r * xs, cy + Math.cos(a) * r * ys, z];
  }, { wrap: true, flip: !o.flip, skip: o.skip, uv: (i, j) => [i / seg, j / n] });
}

/** Surface of revolution about the X axis (wheels): profile = [x, r]. */
export function revolveX(profile: [number, number][], seg = 32, flip = false): BufferGeometry {
  const n = profile.length - 1;
  return grid(seg, n, (i, j) => {
    const a = (i / seg) * Math.PI * 2;
    const [x, r] = profile[j];
    return [x, Math.cos(a) * r, Math.sin(a) * r];
  }, { wrap: true, flip, uv: (i, j) => [i / seg, j / n] });
}

/** Flat disc (fan) in the XY plane facing +Z (flip -> -Z), at z. */
export function discZ(r0: number, r1: number, z: number, seg = 24, flip = false): BufferGeometry {
  return grid(seg, 1, (i, j) => { const a = (i / seg) * Math.PI * 2, r = lerp(r0, r1, j); return [Math.sin(a) * r, Math.cos(a) * r, z]; }, { wrap: true, flip, uv: (i, j) => [i / seg, j] });
}

/** Piecewise-linear interpolation through (x, y) keys. */
export function pwl(keys: [number, number][], x: number): number {
  if (x <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    if (x <= keys[i][0]) { const t = (x - keys[i - 1][0]) / (keys[i][0] - keys[i - 1][0]); return lerp(keys[i - 1][1], keys[i][1], t); }
  }
  return keys[keys.length - 1][1];
}

export function uniqueSorted(a: number[], eps = 1e-5): number[] {
  const s = a.slice().sort((x, y) => x - y);
  const out: number[] = [];
  for (const v of s) if (!out.length || v - out[out.length - 1] > eps) out.push(v);
  return out;
}

/** Count triangles of an object subtree (instances counted). */
export function triCount(root: import('three').Object3D): number {
  let t = 0;
  root.traverse((o) => {
    const m = o as import('three').Mesh;
    if (!m.isMesh || !m.visible) return;
    const g = m.geometry;
    const n = (g.index ? g.index.count : g.getAttribute('position').count) / 3;
    t += n * ((o as import('three').InstancedMesh).isInstancedMesh ? (o as import('three').InstancedMesh).count : 1);
  });
  return Math.round(t);
}
