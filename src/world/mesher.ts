/** Tiny procedural mesh builder (positions, normals, colours, metre-space UVs, tangents, material ids). */
import * as THREE from 'three';

export type V3 = [number, number, number];

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

export class Mesher {
  pos: number[] = [];
  nor: number[] = [];
  col: number[] = [];
  uv: number[] = [];
  tan: number[] = [];
  mat: number[] = [];
  idx: number[] = [];

  /** Quad p0..p3 counter-clockwise seen from outside. uv in metres along (p0->p1, p0->p3) unless overridden. */
  quad(p0: V3, p1: V3, p2: V3, p3: V3, color: V3, mat: number, uvs?: [number, number][]) {
    const e1 = sub(p1, p0);
    const e3 = sub(p3, p0);
    const n = norm(cross(e1, e3));
    const t = norm(e1);
    const l1 = Math.hypot(e1[0], e1[1], e1[2]);
    const l3 = Math.hypot(e3[0], e3[1], e3[2]);
    const base = this.pos.length / 3;
    const u: [number, number][] = uvs ?? [[0, 0], [l1, 0], [l1, l3], [0, l3]];
    [p0, p1, p2, p3].forEach((p, i) => {
      this.pos.push(p[0], p[1], p[2]);
      this.nor.push(n[0], n[1], n[2]);
      this.col.push(color[0], color[1], color[2]);
      this.uv.push(u[i][0], u[i][1]);
      this.tan.push(t[0], t[1], t[2]);
      this.mat.push(mat);
    });
    this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  tri(p0: V3, p1: V3, p2: V3, color: V3, mat: number, uvs?: [number, number][]) {
    const e1 = sub(p1, p0);
    const e2 = sub(p2, p0);
    const n = norm(cross(e1, e2));
    const t = norm(e1);
    const base = this.pos.length / 3;
    const u: [number, number][] = uvs ?? [[0, 0], [Math.hypot(...e1), 0], [0, Math.hypot(...e2)]];
    [p0, p1, p2].forEach((p, i) => {
      this.pos.push(p[0], p[1], p[2]);
      this.nor.push(n[0], n[1], n[2]);
      this.col.push(color[0], color[1], color[2]);
      this.uv.push(u[i][0], u[i][1]);
      this.tan.push(t[0], t[1], t[2]);
      this.mat.push(mat);
    });
    this.idx.push(base, base + 1, base + 2);
  }

  /** Axis aligned box. mats: [sides, top]. Returns nothing. Bottom face omitted. */
  box(cx: number, y0: number, cz: number, sx: number, sy: number, sz: number, color: V3, matSide = 0, matTop = 3, topColor?: V3) {
    const x0 = cx - sx / 2, x1 = cx + sx / 2, z0 = cz - sz / 2, z1 = cz + sz / 2, y1 = y0 + sy;
    // +z (south) face, outward normal +z: viewed from +z, x runs left->right
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], color, matSide);
    // -z face
    this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], color, matSide);
    // +x face
    this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], color, matSide);
    // -x face
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], color, matSide);
    // top
    this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], topColor ?? color, matTop, [[x0, z1], [x1, z1], [x1, z0], [x0, z0]]);
  }

  /** Vertical cylinder (smooth shaded) with a flat top. */
  cylinder(cx: number, y0: number, cz: number, r: number, h: number, seg: number, color: V3, mat = 0, topMat = 3) {
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2;
      const a1 = ((i + 1) / seg) * Math.PI * 2;
      const p = (a: number, y: number): V3 => [cx + Math.cos(a) * r, y, cz + Math.sin(a) * r];
      const base = this.pos.length / 3;
      const corners = [p(a0, y0), p(a1, y0), p(a1, y0 + h), p(a0, y0 + h)];
      const nrm = [[Math.cos(a0), 0, Math.sin(a0)], [Math.cos(a1), 0, Math.sin(a1)], [Math.cos(a1), 0, Math.sin(a1)], [Math.cos(a0), 0, Math.sin(a0)]];
      const arc = r * (a1 - a0);
      const us = [i * arc, (i + 1) * arc, (i + 1) * arc, i * arc];
      const vs = [0, 0, h, h];
      corners.forEach((c, k) => {
        this.pos.push(c[0], c[1], c[2]);
        this.nor.push(nrm[k][0], nrm[k][1], nrm[k][2]);
        this.col.push(color[0], color[1], color[2]);
        this.uv.push(us[k], vs[k]);
        this.tan.push(-nrm[k][2], 0, nrm[k][0]);
        this.mat.push(mat);
      });
      // outward = counter clockwise seen from outside when going a0->a1 with +y up: (c0,c1,c2) has normal ~ outward
      this.idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
      // top fan
      this.tri([cx, y0 + h, cz], [cx + Math.cos(a1) * r, y0 + h, cz + Math.sin(a1) * r], [cx + Math.cos(a0) * r, y0 + h, cz + Math.sin(a0) * r], color, topMat);
    }
  }

  /** Box rotated by yaw (rad, about +Y, counter clockwise seen from above) around its base centre. */
  obox(cx: number, y0: number, cz: number, sx: number, sy: number, sz: number, yaw: number, color: V3, matSide = 0, matTop = 3, topColor?: V3) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const rot = (lx: number, lz: number): [number, number] => [cx + lx * c + lz * s, cz - lx * s + lz * c];
    const hx = sx / 2, hz = sz / 2, y1 = y0 + sy;
    const [ax, az] = rot(-hx, hz), [bx, bz] = rot(hx, hz), [dx, dz] = rot(hx, -hz), [ex, ez] = rot(-hx, -hz);
    this.quad([ax, y0, az], [bx, y0, bz], [bx, y1, bz], [ax, y1, az], color, matSide);
    this.quad([dx, y0, dz], [ex, y0, ez], [ex, y1, ez], [dx, y1, dz], color, matSide);
    this.quad([bx, y0, bz], [dx, y0, dz], [dx, y1, dz], [bx, y1, bz], color, matSide);
    this.quad([ex, y0, ez], [ax, y0, az], [ax, y1, az], [ex, y1, ez], color, matSide);
    this.quad([ax, y1, az], [bx, y1, bz], [dx, y1, dz], [ex, y1, ez], topColor ?? color, matTop, [[0, 0], [sx, 0], [sx, sz], [0, sz]]);
  }

  /** Frustum / cone (vertical), smooth shaded. r1 = 0 gives a cone. */
  frustum(cx: number, y0: number, cz: number, r0: number, r1: number, h: number, seg: number, color: V3, mat = 0) {
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
      const slope = (r0 - r1) / h;
      const nl = Math.hypot(1, slope);
      const nrm = (a: number) => [Math.cos(a) / nl, slope / nl, Math.sin(a) / nl];
      const pts: V3[] = [
        [cx + Math.cos(a0) * r0, y0, cz + Math.sin(a0) * r0], [cx + Math.cos(a1) * r0, y0, cz + Math.sin(a1) * r0],
        [cx + Math.cos(a1) * r1, y0 + h, cz + Math.sin(a1) * r1], [cx + Math.cos(a0) * r1, y0 + h, cz + Math.sin(a0) * r1],
      ];
      const nn = [nrm(a0), nrm(a1), nrm(a1), nrm(a0)];
      const arc = r0 * (a1 - a0);
      const us = [i * arc, (i + 1) * arc, (i + 1) * arc, i * arc];
      const vs = [0, 0, h, h];
      const base = this.pos.length / 3;
      for (let k = 0; k < 4; k++) {
        this.pos.push(pts[k][0], pts[k][1], pts[k][2]);
        this.nor.push(nn[k][0], nn[k][1], nn[k][2]);
        this.col.push(color[0], color[1], color[2]);
        this.uv.push(us[k], vs[k]);
        this.tan.push(-nn[k][2], 0, nn[k][0]);
        this.mat.push(mat);
      }
      this.idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('aTan', new THREE.Float32BufferAttribute(this.tan, 3));
    g.setAttribute('aMatId', new THREE.Float32BufferAttribute(this.mat, 1));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}
