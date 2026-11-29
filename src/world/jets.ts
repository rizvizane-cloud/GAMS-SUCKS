/**
 * Cheap procedural low-poly airliner silhouettes for parked aircraft (clearly fictional shapes, no real type or livery).
 * Model frame: nose at -Z, up +Y, right wing +X, origin on the ground under the fuselage centre line, mid length.
 * Vertex colour encodes shader hints for prop material 10: g = belly flag, b = window row (>0.5) / cheat line (0.3).
 */
import * as THREE from 'three';
import { Mesher, V3 } from './mesher';

export interface JetSpec {
  len: number;
  rad: number;
  span: number;
  sweep: number; // radians
  rootChord: number;
  tipChord: number;
  engines: 2 | 4 | 0;
  belly: number; // belly clearance
  tailH: number;
  propeller?: boolean;
}

export const JET_KINDS: JetSpec[] = [
  { len: 38.5, rad: 1.98, span: 34.3, sweep: 0.44, rootChord: 6.6, tipChord: 1.5, engines: 2, belly: 1.3, tailH: 11.6 }, // narrowbody
  { len: 63.5, rad: 3.05, span: 60.3, sweep: 0.55, rootChord: 11.5, tipChord: 2.6, engines: 2, belly: 1.9, tailH: 17.2 }, // widebody
  { len: 26.5, rad: 1.38, span: 27.0, sweep: 0.04, rootChord: 3.6, tipChord: 1.7, engines: 2, belly: 1.1, tailH: 7.9, propeller: true }, // regional turboprop
];

function slab(m: Mesher, pts: V3[], thick: number, color: V3, mat: number) {
  // pts: 4 corners of a planar-ish quad in order; extruded +-thick/2 in y
  const top = pts.map((p) => [p[0], p[1] + thick / 2, p[2]] as V3);
  const bot = pts.map((p) => [p[0], p[1] - thick / 2, p[2]] as V3);
  m.quad(top[0], top[3], top[2], top[1], color, mat);
  m.quad(bot[0], bot[1], bot[2], bot[3], color, mat);
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    m.quad(top[j], top[i], bot[i], bot[j], color, mat);
  }
}

function cylZ(m: Mesher, cx: number, cy: number, cz: number, r0: number, r1: number, len: number, seg: number, color: V3, mat: number) {
  for (let i = 0; i < seg; i++) {
    const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
    const p = (a: number, r: number, z: number): V3 => [cx + Math.cos(a) * r, cy + Math.sin(a) * r, z];
    m.quad(p(a1, r0, cz - len / 2), p(a0, r0, cz - len / 2), p(a0, r1, cz + len / 2), p(a1, r1, cz + len / 2), color, mat);
  }
  // front intake dark disc
  for (let i = 0; i < seg; i++) {
    const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
    m.tri([cx, cy, cz - len / 2 - 0.01], [cx + Math.cos(a0) * r0 * 0.85, cy + Math.sin(a0) * r0 * 0.85, cz - len / 2 - 0.01], [cx + Math.cos(a1) * r0 * 0.85, cy + Math.sin(a1) * r0 * 0.85, cz - len / 2 - 0.01], [0.04, 0.04, 0.05], 15);
  }
}

export function buildJet(spec: JetSpec): THREE.BufferGeometry {
  const m = new Mesher();
  const { len, rad, span, belly } = spec;
  const cy = belly + rad;
  const white: V3 = [1, 1, 1];
  // ---- fuselage loft
  const stations = 22;
  const seg = 14;
  const noseL = rad * 2.4, tailL = len * 0.26;
  const rings: { pos: number[][]; nor: number[][]; arc: number[]; z: number; r: number }[] = [];
  for (let s = 0; s <= stations; s++) {
    const t = s / stations;
    const z = -len / 2 + t * len;
    let r = rad, yoff = 0;
    const zn = z + len / 2;
    if (zn < noseL) { const k = 1 - zn / noseL; r = rad * Math.sqrt(Math.max(0, 1 - k * k)) * 0.98 + 0.02; yoff = -rad * 0.12 * k; }
    else if (zn > len - tailL) { const k = (zn - (len - tailL)) / tailL; r = rad * (1 - 0.88 * Math.pow(k, 1.4)); yoff = rad * 0.95 * k * k; }
    const pos: number[][] = [], nor: number[][] = [], arc: number[] = [];
    for (let i = 0; i < seg; i++) {
      const a = (i / seg) * Math.PI * 2; // 0 = right (+x), counter clockwise seen from the front (+z looking back): use sin for y
      const nx = Math.cos(a), ny = Math.sin(a);
      pos.push([nx * r, cy + yoff + ny * r, z]);
      nor.push([nx, ny, 0]);
      arc.push(((a + Math.PI / 2) % (Math.PI * 2)) * rad); // belly = -y => a = -pi/2 -> 0
    }
    rings.push({ pos, nor, arc, z, r });
  }
  for (let s = 0; s < stations; s++) {
    const A = rings[s], B = rings[s + 1];
    // per-vertex colours: belly flag via g, window / cheat via b
    for (let i = 0; i < seg; i++) {
      const j = (i + 1) % seg;
      const a = (i / seg) * Math.PI * 2;
      const ny = Math.sin(a);
      const winSide = Math.abs(Math.cos(a)) > 0.8 && ny > 0.1 && ny < 0.45;
      const cheat = Math.abs(Math.cos(a)) > 0.8 && ny > -0.35 && ny <= 0.1;
      const zMid = (A.z + B.z) / 2;
      const inWin = winSide && zMid > -len / 2 + rad * 2.5 && zMid < len / 2 - len * 0.2;
      const belowCheat = ny < -0.35;
      const col: V3 = [1, belowCheat ? 0.25 : 1, inWin ? 0.8 : cheat ? 0.3 : 0];
      const base = m.pos.length / 3;
      const pts = [A.pos[i], A.pos[j], B.pos[j], B.pos[i]];
      const nors = [A.nor[i], A.nor[j], B.nor[j], B.nor[i]];
      for (let k = 0; k < 4; k++) {
        m.pos.push(pts[k][0], pts[k][1], pts[k][2]);
        m.nor.push(nors[k][0], nors[k][1], nors[k][2]);
        m.col.push(col[0], col[1], col[2]);
        m.uv.push(pts[k][2] + len / 2, (k === 0 || k === 3) ? A.arc[i] : A.arc[j]);
        m.tan.push(0, 0, 1);
        m.mat.push(10);
      }
      m.idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
    }
  }
  // nose cap + tail cap (tiny discs)
  // ---- wings (swept, tapered, slight dihedral)
  const wz = -len * 0.02; // wing root leading edge z offset
  const halfSpan = span / 2;
  const wy = belly + rad * 0.55;
  for (const sx of [-1, 1]) {
    const rootLE: V3 = [sx * rad * 0.85, wy, wz - spec.rootChord * 0.4];
    const rootTE: V3 = [sx * rad * 0.85, wy, wz + spec.rootChord * 0.6];
    const tipLE: V3 = [sx * halfSpan, wy + halfSpan * 0.06, rootLE[2] + Math.tan(spec.sweep) * (halfSpan - rad)];
    const tipTE: V3 = [sx * halfSpan, wy + halfSpan * 0.06, tipLE[2] + spec.tipChord];
    slab(m, sx > 0 ? [rootLE, tipLE, tipTE, rootTE] : [rootLE, rootTE, tipTE, tipLE], 0.45, [0.78, 0.79, 0.81], 0);
    // winglet
    if (!spec.propeller) slab(m, [[tipLE[0], tipLE[1], tipLE[2] + spec.tipChord * 0.2], [tipLE[0] + sx * 0.25, tipLE[1] + 1.6, tipTE[2] - 0.2], [tipTE[0] + sx * 0.25, tipTE[1] + 1.6, tipTE[2]], [tipTE[0], tipTE[1], tipTE[2]]], 0.12, [0.8, 0.8, 0.82], 0);
    // engines
    const ex = spec.engines === 2 ? [0.3] : [0.3, 0.62];
    for (const f of ex) {
      const x = sx * (rad + (halfSpan - rad) * f) * (spec.propeller ? 0.95 : 1);
      const z = wz + Math.tan(spec.sweep) * (halfSpan - rad) * f - (spec.propeller ? 0.0 : spec.rootChord * 0.55);
      const er = spec.propeller ? rad * 0.36 : rad * 0.44;
      const el = spec.propeller ? 3.6 : rad * 3.0;
      cylZ(m, x, wy - er * 1.15, z, er, er * 0.92, el, 10, [0.78, 0.79, 0.82], 15);
      if (spec.propeller) {
        // propeller disc (dark translucent look)
        for (let i = 0; i < 10; i++) {
          const a0 = (i / 10) * Math.PI * 2, a1 = ((i + 1) / 10) * Math.PI * 2;
          m.tri([x, wy - er * 1.15, z - el / 2 - 0.08], [x + Math.cos(a0) * 1.9, wy - er * 1.15 + Math.sin(a0) * 1.9, z - el / 2 - 0.08], [x + Math.cos(a1) * 1.9, wy - er * 1.15 + Math.sin(a1) * 1.9, z - el / 2 - 0.08], [0.08, 0.08, 0.09], 15);
        }
      }
    }
  }
  // ---- tail: fin (livery colour, mat 9), tailplane
  const finZ = len / 2 - tailL * 1.05;
  const finTop = cy + spec.tailH - rad - belly;
  // vertical fin as a thin double sided slab (x thickness)
  {
    const a: V3 = [0.15, cy + rad * 0.6, finZ - 0.6], b: V3 = [0.15, cy + rad * 0.6, finZ + len * 0.14], c: V3 = [0.15, cy + finTop, finZ + len * 0.14 + len * 0.05], d: V3 = [0.15, cy + finTop, finZ + len * 0.1 - 0.2 + len * 0.03];
    m.quad(a, b, c, d, [1, 1, 1], 9);
    m.quad([-0.15, a[1], a[2]], [-0.15, d[1], d[2]], [-0.15, c[1], c[2]], [-0.15, b[1], b[2]], [1, 1, 1], 9);
  }
  for (const sx of [-1, 1]) {
    const rootLE: V3 = [sx * 0.3, cy + rad * 0.55, len / 2 - tailL * 0.95];
    const rootTE: V3 = [sx * 0.3, cy + rad * 0.55, len / 2 - 0.3];
    const tipLE: V3 = [sx * span * 0.19, cy + rad * 0.62, len / 2 - tailL * 0.45];
    const tipTE: V3 = [sx * span * 0.19, cy + rad * 0.62, len / 2 + 0.2];
    slab(m, sx > 0 ? [rootLE, tipLE, tipTE, rootTE] : [rootLE, rootTE, tipTE, tipLE], 0.25, [0.78, 0.79, 0.81], 0);
  }
  // ---- landing gear (stubs) + wheels
  const gear: V3 = [0.15, 0.15, 0.16];
  m.box(0, 0, -len * 0.38, 0.14, belly + rad * 0.2, 0.14, gear, 15, 15);
  m.box(0, 0, -len * 0.38, 0.9, 0.55, 0.6, [0.05, 0.05, 0.05], 12, 12);
  for (const sx of [-1, 1]) {
    m.box(sx * rad * 0.95, 0, wz + spec.rootChord * 0.9, 0.2, belly + rad * 0.3, 0.2, gear, 15, 15);
    m.box(sx * rad * 0.95, 0, wz + spec.rootChord * 0.9, 1.3, 1.05, 1.9, [0.05, 0.05, 0.05], 12, 12);
  }
  return m.build();
}
