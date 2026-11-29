/**
 * Geometry batching for the airliner interiors: many small primitives (boxes, chamfered boxes, cylinders, quads...) are
 * transformed into one vertex-coloured BufferGeometry per material so a whole flight deck costs a handful of draw calls.
 * Everything is generated from equations - no external data.
 */
import {
  BoxGeometry, BufferAttribute, BufferGeometry, Color, CylinderGeometry, Euler, Material, Matrix3, Matrix4, Mesh, Quaternion, SphereGeometry, Vector3,
} from 'three';

export type RGB = number | Color;
const _c = new Color();
const _m = new Matrix4();
const _nm = new Matrix3();
const _v = new Vector3();
const _q = new Quaternion();
const _e = new Euler();

export interface Xf { pos?: [number, number, number]; rot?: [number, number, number]; scale?: [number, number, number] }

export function xfMatrix(t: Xf, out = new Matrix4()): Matrix4 {
  _e.set(t.rot?.[0] ?? 0, t.rot?.[1] ?? 0, t.rot?.[2] ?? 0, 'XYZ');
  _q.setFromEuler(_e);
  return out.compose(
    new Vector3(t.pos?.[0] ?? 0, t.pos?.[1] ?? 0, t.pos?.[2] ?? 0), _q,
    new Vector3(t.scale?.[0] ?? 1, t.scale?.[1] ?? 1, t.scale?.[2] ?? 1),
  );
}

/** Rounded ("chamfered") box with 44 triangles: 6 face quads, 12 edge strips, 8 corner triangles; smooth-looking normals. */
export function chamferBoxGeometry(w: number, h: number, d: number, c: number): BufferGeometry {
  const hx = w / 2, hy = h / 2, hz = d / 2;
  c = Math.min(c, hx * 0.95, hy * 0.95, hz * 0.95);
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], idx: number[] = [];
  const half = [hx, hy, hz];
  // face f: axis a (0..2), sign s; the two other axes (b, c2) in cyclic order
  const faceVerts: number[][][] = []; // [face][corner] -> vertex index list base
  const faces: { a: number; s: number; b: number; c: number }[] = [];
  for (let a = 0; a < 3; a++) for (const s of [1, -1]) faces.push({ a, s, b: (a + 1) % 3, c: (a + 2) % 3 });
  const vid: number[][] = []; // vid[f][k] where k = (sb>0?1:0)*2 + (sc>0?1:0)
  faces.forEach((f, fi) => {
    vid[fi] = [];
    for (const sb of [-1, 1]) for (const sc of [-1, 1]) {
      const p = [0, 0, 0]; p[f.a] = f.s * half[f.a]; p[f.b] = sb * (half[f.b] - c); p[f.c] = sc * (half[f.c] - c);
      const n = [0, 0, 0]; n[f.a] = f.s;
      vid[fi][(sb > 0 ? 2 : 0) + (sc > 0 ? 1 : 0)] = pos.length / 3;
      pos.push(p[0], p[1], p[2]); nor.push(n[0], n[1], n[2]);
      uv.push(0.5 + p[0] / Math.max(w, 1e-4), 0.5 + p[1] / Math.max(h, 1e-4));
    }
  });
  const P = (i: number) => new Vector3(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
  const tri = (a: number, b: number, cc: number) => {
    const pa = P(a), pb = P(b), pc = P(cc);
    const n = new Vector3().subVectors(pb, pa).cross(new Vector3().subVectors(pc, pa));
    const cen = pa.clone().add(pb).add(pc).multiplyScalar(1 / 3);
    if (n.dot(cen) < 0) idx.push(a, cc, b); else idx.push(a, b, cc);
  };
  const quad = (a: number, b: number, cc: number, dd: number) => { tri(a, b, cc); tri(a, cc, dd); };
  // face quads
  faces.forEach((_f, fi) => quad(vid[fi][0], vid[fi][1], vid[fi][3], vid[fi][2]));
  // edge strips: faces sharing an edge along the third axis
  const key = (f: { a: number; s: number }) => f.a * 2 + (f.s > 0 ? 0 : 1);
  for (let a1 = 0; a1 < 3; a1++) for (let a2 = a1 + 1; a2 < 3; a2++) for (const s1 of [1, -1]) for (const s2 of [1, -1]) {
    const f1 = faces[key({ a: a1, s: s1 })], f2 = faces[key({ a: a2, s: s2 })];
    const i1 = key({ a: a1, s: s1 }), i2 = key({ a: a2, s: s2 });
    const third = 3 - a1 - a2;
    // pick the two verts of each face at the edge: coordinate along axis a2 (for f1) / a1 (for f2) = s * (half-c)
    const sel = (f: typeof f1, fi: number, axis: number, sgn: number) => {
      const out: { v: number; t: number }[] = [];
      for (let k = 0; k < 4; k++) {
        const v = P(vid[fi][k]);
        const comp = axis === 0 ? v.x : axis === 1 ? v.y : v.z;
        if (Math.sign(comp) === sgn) out.push({ v: vid[fi][k], t: third === 0 ? v.x : third === 1 ? v.y : v.z });
      }
      return out.sort((p, q) => p.t - q.t);
    };
    const A = sel(f1, i1, a2, s2), B = sel(f2, i2, a1, s1);
    quad(A[0].v, A[1].v, B[1].v, B[0].v);
  }
  // corner triangles
  for (const sx of [1, -1]) for (const sy of [1, -1]) for (const sz of [1, -1]) {
    const pick = (a: number, s: number) => {
      const fi = key({ a, s });
      for (let k = 0; k < 4; k++) {
        const v = P(vid[fi][k]);
        if (Math.sign(v.x) === (a === 0 ? s : sx) && Math.sign(v.y) === (a === 1 ? s : sy) && Math.sign(v.z) === (a === 2 ? s : sz)) return vid[fi][k];
      }
      return vid[fi][0];
    };
    tri(pick(0, sx), pick(1, sy), pick(2, sz));
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  g.setIndex(idx);
  return g;
}

export class Batch {
  private pos: number[] = [];
  private nor: number[] = [];
  private uv: number[] = [];
  private col: number[] = [];
  private idx: number[] = [];
  get triangles() { return this.idx.length / 3; }
  get empty() { return this.idx.length === 0; }

  /** Append a (indexed) geometry transformed by `m`, tinted with `color` (multiplied into the vertex colour). */
  add(g: BufferGeometry, m: Matrix4 | null, color: RGB = 0xffffff): this {
    const p = g.getAttribute('position'), n = g.getAttribute('normal'), u = g.getAttribute('uv');
    const base = this.pos.length / 3;
    _c.set(color as number);
    if (m) _nm.getNormalMatrix(m);
    for (let i = 0; i < p.count; i++) {
      _v.fromBufferAttribute(p, i); if (m) _v.applyMatrix4(m);
      this.pos.push(_v.x, _v.y, _v.z);
      if (n) { _v.fromBufferAttribute(n, i); if (m) _v.applyMatrix3(_nm).normalize(); this.nor.push(_v.x, _v.y, _v.z); } else this.nor.push(0, 1, 0);
      this.uv.push(u ? u.getX(i) : 0, u ? u.getY(i) : 0);
      this.col.push(_c.r, _c.g, _c.b);
    }
    const ix = g.index;
    if (ix) for (let i = 0; i < ix.count; i++) this.idx.push(ix.getX(i) + base);
    else for (let i = 0; i < p.count; i++) this.idx.push(i + base);
    return this;
  }

  box(w: number, h: number, d: number, color: RGB, t: Xf = {}): this { return this.add(new BoxGeometry(w, h, d), xfMatrix(t, _m), color); }
  chamfer(w: number, h: number, d: number, c: number, color: RGB, t: Xf = {}): this { return this.add(chamferBoxGeometry(w, h, d, c), xfMatrix(t, _m), color); }
  cyl(rTop: number, rBot: number, h: number, seg: number, color: RGB, t: Xf = {}, openEnded = false): this {
    return this.add(new CylinderGeometry(rTop, rBot, h, seg, 1, openEnded), xfMatrix(t, _m), color);
  }
  sphere(r: number, color: RGB, t: Xf = {}, ws = 10, hs = 7): this { return this.add(new SphereGeometry(r, ws, hs), xfMatrix(t, _m), color); }

  /** Box along the segment a->b (w x h cross-section, `up` picks the roll). */
  beam(a: [number, number, number], b: [number, number, number], w: number, h: number, color: RGB, up: [number, number, number] = [0, 1, 0], chamfer = 0): this {
    const A = new Vector3(...a), B = new Vector3(...b);
    const dir = B.clone().sub(A); const len = dir.length(); if (len < 1e-6) return this; dir.normalize();
    const u = new Vector3(...up); if (Math.abs(u.dot(dir)) > 0.95) u.set(1, 0, 0);
    const x = u.clone().cross(dir).normalize(); const y = dir.clone().cross(x).normalize();
    _m.makeBasis(x, y, dir).setPosition(A.clone().add(B).multiplyScalar(0.5));
    return this.add(chamfer > 0 ? chamferBoxGeometry(w, h, len, chamfer) : new BoxGeometry(w, h, len), _m.clone(), color);
  }

  /** A flat polygon fan/strip from explicit points (convex), facing `nHint` (winding is fixed up automatically). uv in metres. */
  poly(pts: [number, number, number][], color: RGB, nHint: [number, number, number], uvScale = 1): this {
    const base = this.pos.length / 3;
    const n = new Vector3(...nHint).normalize();
    _c.set(color as number);
    // choose a tangent frame for uvs
    const tU = Math.abs(n.y) < 0.9 ? new Vector3(0, 1, 0).cross(n).normalize() : new Vector3(1, 0, 0);
    const tV = n.clone().cross(tU).normalize();
    for (const p of pts) {
      this.pos.push(p[0], p[1], p[2]); this.nor.push(n.x, n.y, n.z);
      _v.set(p[0], p[1], p[2]);
      this.uv.push(_v.dot(tU) * uvScale, _v.dot(tV) * uvScale);
      this.col.push(_c.r, _c.g, _c.b);
    }
    for (let i = 1; i + 1 < pts.length; i++) {
      const a = new Vector3(...pts[0]), b = new Vector3(...pts[i]), c = new Vector3(...pts[i + 1]);
      const fn = b.sub(a).cross(c.sub(a));
      if (fn.dot(n) >= 0) this.idx.push(base, base + i, base + i + 1); else this.idx.push(base, base + i + 1, base + i);
    }
    return this;
  }
  quad(a: [number, number, number], b: [number, number, number], c: [number, number, number], d: [number, number, number], color: RGB, nHint: [number, number, number], uvScale = 1): this {
    return this.poly([a, b, c, d], color, nHint, uvScale);
  }

  /** Quad with explicit uvs (used for texture-atlas labels). Corners in order a,b,c,d; uvs likewise. */
  quadUV(pts: [number, number, number][], uvs: [number, number][], color: RGB, nHint: [number, number, number]): this {
    const base = this.pos.length / 3;
    const n = new Vector3(...nHint).normalize();
    _c.set(color as number);
    for (let i = 0; i < 4; i++) {
      this.pos.push(pts[i][0], pts[i][1], pts[i][2]); this.nor.push(n.x, n.y, n.z);
      this.uv.push(uvs[i][0], uvs[i][1]); this.col.push(_c.r, _c.g, _c.b);
    }
    const a = new Vector3(...pts[0]), b = new Vector3(...pts[1]), c = new Vector3(...pts[2]);
    const fn = b.sub(a).cross(c.sub(a));
    if (fn.dot(n) >= 0) this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3); else this.idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
    return this;
  }

  toGeometry(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nor), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(this.uv), 2));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3));
    const n = this.pos.length / 3;
    g.setIndex(new BufferAttribute(n > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx), 1));
    g.computeBoundingSphere(); g.computeBoundingBox();
    return g;
  }
  build(material: Material, name: string, opts: { cast?: boolean; receive?: boolean } = {}): Mesh {
    const m = new Mesh(this.toGeometry(), material);
    m.name = name; m.castShadow = !!opts.cast; m.receiveShadow = opts.receive !== false;
    return m;
  }
}

export const hex = (r: number, g: number, b: number) => (Math.round(r * 255) << 16) | (Math.round(g * 255) << 8) | Math.round(b * 255);
