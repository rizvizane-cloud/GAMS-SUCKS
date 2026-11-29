/**
 * Fuselage: lofted superelliptic hull (nose cone, constant section, upswept tail cone) with gear-bay cut-outs, wing-body belly
 * fairing, instanced cabin windows, cockpit windscreen panes + frames, antennae/probes/static ports/drains, APU exhaust.
 */
import {
  BufferGeometry, Color, Float32BufferAttribute, InstancedMesh, Matrix4, Mesh, Shape, ShapeGeometry, Vector3, type Material,
} from 'three';
import { orientOutward } from '../../surfaces';
import { bayPlan, hullCutHalfDeg } from './bays';
import type { Spec } from './spec';
import {
  D2R, KIND, boxG, clamp, cylBetween, discZ, grid, lerp, mergeG, paint, pwl, smooth, std, uniqueSorted, type V3,
} from './util';

export class Hull {
  readonly R: number; readonly L: number; readonly cg: number;
  constructor(public spec: Spec) { this.R = spec.info.fuselageDiameterM / 2; this.L = spec.info.lengthM; this.cg = spec.cg; }
  f(s: number): number {
    const F = this.spec.fus;
    if (s < F.noseLen) { const t = clamp(s / F.noseLen, 0, 1); return Math.sqrt(1 - Math.pow(1 - t, 2.15)); }
    if (s > F.tailStart) { const u = clamp((s - F.tailStart) / (this.L - F.tailStart), 0, 1); return 1 - (1 - F.fEnd) * Math.pow(u, 1.55); }
    return 1;
  }
  yc(s: number): number {
    const F = this.spec.fus;
    if (s < F.noseLen) { const t = clamp(s / F.noseLen, 0, 1); return F.yc - F.droop * this.R * Math.pow(1 - t, 2); }
    if (s > F.tailStart) { const u = clamp((s - F.tailStart) / (this.L - F.tailStart), 0, 1); return F.yc + F.up * this.R * u * u; }
    return F.yc;
  }
  /** Surface point (body frame). th = angle from the top, + towards +X (radians). */
  point(s: number, th: number): V3 {
    const f = this.f(s), e = 2 / this.spec.fus.superN;
    const sn = Math.sin(th), cs = Math.cos(th);
    const x = this.R * f * Math.sign(sn) * Math.pow(Math.abs(sn), e);
    const y = this.yc(s) + this.R * f * Math.sign(cs) * Math.pow(Math.abs(cs), e);
    return [x, y, s - this.cg];
  }
  normal(s: number, th: number): Vector3 {
    const e1 = 0.02, e2 = 0.01;
    const a = this.point(s + e1, th), b = this.point(s - e1, th), c = this.point(s, th + e2), d = this.point(s, th - e2);
    const ds = new Vector3(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    const dt = new Vector3(c[0] - d[0], c[1] - d[1], c[2] - d[2]);
    const n = new Vector3().crossVectors(dt, ds).normalize();
    const p = this.point(s, th);
    const out = new Vector3(p[0], p[1] - this.yc(s), 0);
    if (n.dot(out) < 0) n.negate();
    return n;
  }
  v3(s: number, th: number, off = 0): Vector3 {
    const p = this.point(s, th);
    const v = new Vector3(p[0], p[1], p[2]);
    if (off) v.addScaledVector(this.normal(s, th), off);
    return v;
  }
}

/** Wing-body (belly) fairing: lofted in (station, u) with u in [-1, 1] across; `h` < 0 bulges upwards (high-wing). */
export class Fairing {
  constructor(public spec: Spec) {}
  private env(s: number) {
    const F = this.spec.fus.fairing!;
    return smooth(F.s0, F.sMid0, s) * (1 - smooth(F.sMid1, F.s1, s));
  }
  width(s: number) { return this.spec.fus.fairing!.w * Math.pow(this.env(s), 0.75); }
  point(s: number, u: number): V3 {
    const F = this.spec.fus.fairing!;
    const e = Math.pow(this.env(s), 0.7);
    const x = this.width(s) * u;
    const q = Math.pow(Math.max(0, 1 - Math.pow(Math.abs(u), 4)), 0.25);
    return [x, F.top - F.h * e * q, s - this.spec.cg];
  }
}

export interface FuselageResult {
  hull: Mesh; fairing: Mesh | null; glass: Mesh; frames: Mesh; windows: InstancedMesh; surrounds: InstancedMesh;
  details: Mesh[];             // static small parts (metal / dark / paint)
  hideInside: Object3DLike[];  // things hidden by setInteriorView(true)
  hullObj: Hull; fairingObj: Fairing | null;
}
type Object3DLike = { visible: boolean };

export interface FuselageMats {
  paint: Material; glass: Material; frame: Material; window: Material; surround: Material; metal: Material; dark: Material; hot: Material;
  plastic: Material;
}

function roundedRectShape(w: number, h: number, r: number): Shape {
  const s = new Shape();
  const x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.absarc(x + w - r, y + r, r, -Math.PI / 2, 0, false);
  s.lineTo(x + w, y + h - r); s.absarc(x + w - r, y + h - r, r, 0, Math.PI / 2, false);
  s.lineTo(x + r, y + h); s.absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(x, y + r); s.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5, false);
  return s;
}

export function buildFuselage(spec: Spec, m: FuselageMats): FuselageResult {
  const hull = new Hull(spec);
  const F = spec.fus;
  const L = hull.L, R = hull.R;
  const bays = bayPlan(spec);

  // ---- hull grid ---------------------------------------------------------------------------------------------------
  const hullBays = bays.filter((b) => b.host === 'hull');
  const sList: number[] = [];
  for (let i = 0; i <= 26; i++) sList.push(F.noseLen * Math.pow(i / 26, 1.75));
  const bodyLen = F.tailStart - F.noseLen;
  const nBody = Math.max(6, Math.ceil(bodyLen / 1.2));
  for (let i = 1; i < nBody; i++) sList.push(F.noseLen + (bodyLen * i) / nBody);
  const tailLen = L - F.tailStart;
  const nTail = 24;
  for (let i = 0; i <= nTail; i++) sList.push(F.tailStart + tailLen * (1 - Math.pow(1 - i / nTail, 1.25)));
  for (const b of hullBays) { sList.push(b.s0, b.s1); }
  const sArr = uniqueSorted(sList, 1e-3);
  const NU = 72;
  const cuts = hullBays.map((b) => {
    const d = hullCutHalfDeg(spec, b);
    return { s0: b.s0, s1: b.s1, t0: 180 - d, t1: 180 + d };
  });
  const hullGeo = grid(NU, sArr.length - 1, (i, j) => hull.point(sArr[j], (i / NU) * Math.PI * 2), {
    wrap: true,
    uv: (i, j) => [i / NU, sArr[j] / L],
    skip: (i, j) => {
      const sm = (sArr[j] + sArr[j + 1]) / 2, tm = ((i + 0.5) / NU) * 360;
      return cuts.some((c) => sm > c.s0 - 1e-3 && sm < c.s1 + 1e-3 && tm > c.t0 - 1e-3 && tm < c.t1 + 1e-3);
    },
  });
  orientOutward(hullGeo, new Vector3(0, F.yc, 0));
  paint(hullGeo, KIND.FUSE);
  const hullMesh = new Mesh(hullGeo, m.paint);
  hullMesh.name = 'hull'; hullMesh.castShadow = true; hullMesh.receiveShadow = true;

  // ---- belly / wing-body fairing -----------------------------------------------------------------------------------
  let fairingMesh: Mesh | null = null;
  let fairingObj: Fairing | null = null;
  if (F.fairing) {
    fairingObj = new Fairing(spec);
    const fb = bays.filter((b) => b.host === 'fairing');
    const Fp = F.fairing;
    const fs: number[] = [];
    const nF = 44;
    for (let i = 0; i <= nF; i++) fs.push(Fp.s0 + ((Fp.s1 - Fp.s0) * i) / nF);
    for (const b of fb) fs.push(b.s0, b.s1);
    const fArr = uniqueSorted(fs, 1e-3);
    const NUF = 56;
    const geo = grid(NUF, fArr.length - 1, (i, j) => fairingObj!.point(fArr[j], (i / NUF) * 2 - 1), {
      skip: (i, j) => {
        const sm = (fArr[j] + fArr[j + 1]) / 2;
        const um = ((i + 0.5) / NUF) * 2 - 1;
        const x = Math.abs(um * fairingObj!.width(sm));
        return fb.some((b) => sm > b.s0 && sm < b.s1 && x > Math.abs(b.cx) - b.hw && x < Math.abs(b.cx) + b.hw);
      },
    });
    orientOutward(geo, new Vector3(0, Fp.top - Fp.h * 0.4, 0));
    paint(geo, KIND.FUSE);
    let fgeo: BufferGeometry = geo;
    if (Fp.h > 0) {
      // lid: closes the canoe at its top line so nothing is visible through it aft of the wing
      const lid = grid(NUF, fArr.length - 1, (i, j) => { const p = fairingObj!.point(fArr[j], (i / NUF) * 2 - 1); return [p[0], Fp.top + 0.004, p[2]]; });
      orientOutward(lid, new Vector3(0, Fp.top - 2, 0));
      fgeo = mergeG([std(geo), std(paint(lid, KIND.FUSE))]);
    }
    fairingMesh = new Mesh(fgeo, m.paint);
    fairingMesh.name = 'wing-body-fairing'; fairingMesh.castShadow = true; fairingMesh.receiveShadow = true;
  }

  // ---- windscreen panes + frames -----------------------------------------------------------------------------------
  const paneGeo = (ps0: number, ps1: number, t0: number, t1: number, off: number, left: boolean, nS = 6, nT = 6, slant = 0): BufferGeometry => {
    const s0 = ps0 * F.noseLen, s1 = ps1 * F.noseLen;
    const a = (left ? -t1 : t0) * D2R, b = (left ? -t0 : t1) * D2R;
    // slanted pane: inner edge sits further forward than the outer edge
    const g = grid(nT, nS, (i, j) => {
      const tt = i / nT;
      const th = lerp(a, b, tt);
      const s = lerp(s0, s1, j / nS) + slant * (left ? 1 - tt : tt) * (s1 - s0);
      return hull.v3(s, th, off).toArray() as V3;
    });
    orientOutward(g, new Vector3(0, hull.yc((s0 + s1) / 2), 0));
    return g;
  };
  const glassParts: BufferGeometry[] = [];
  const frameParts: BufferGeometry[] = [];
  const C = F.cockpit;
  for (const left of [false, true]) {
    glassParts.push(paneGeo(C.front[0], C.front[1], C.front[2], C.front[3], 0.020, left, 12, 14, 0.45));
    frameParts.push(paneGeo(C.front[0] - 0.02, C.front[1] + 0.02, C.front[2] - 1.8, C.front[3] + 1.8, 0.011, left, 10, 12, 0.45));
    glassParts.push(paneGeo(C.side[0], C.side[1], C.side[2], C.side[3], 0.020, left, 10, 8, 0.15));
    frameParts.push(paneGeo(C.side[0] - 0.02, C.side[1] + 0.02, C.side[2] - 1.8, C.side[3] + 1.8, 0.011, left, 10, 8, 0.15));
    glassParts.push(paneGeo(C.aft[0], C.aft[1], C.aft[2], C.aft[3], 0.020, left, 6, 6));
    frameParts.push(paneGeo(C.aft[0] - 0.02, C.aft[1] + 0.02, C.aft[2] - 1.4, C.aft[3] + 1.4, 0.011, left, 6, 6));
  }
  // centre post between the front panes (thin dark strip)
  frameParts.push(paneGeo(C.front[0] - 0.02, C.front[1] + 0.02, -2.0, 2.0, 0.016, false, 10, 2, 0.0));
  const glass = new Mesh(mergeG(glassParts.map(std)), m.glass);
  glass.name = 'windscreen-glass'; glass.renderOrder = 0;
  const frames = new Mesh(mergeG(frameParts.map(std)), m.frame);
  frames.name = 'windscreen-frames';

  // ---- cabin windows (instanced) -----------------------------------------------------------------------------------
  const cabin0 = (spec.info.cabinStartZ ?? -10) + spec.cg, cabin1 = (spec.info.cabinEndZ ?? 10) + spec.cg;
  const winGeo = new ShapeGeometry(roundedRectShape(F.winW, F.winH, F.winW * 0.4), 6);
  const surGeo = new ShapeGeometry(roundedRectShape(F.winW + 0.075, F.winH + 0.075, (F.winW + 0.075) * 0.42), 6);
  const mats4: { m: Matrix4; col: Color }[] = [];
  const surMats: Matrix4[] = [];
  const yWin = F.yc + F.winY;
  const rng = (i: number) => { const x = Math.sin(i * 91.7 + 12.3) * 43758.5453; return x - Math.floor(x); };
  let wi = 0;
  for (const side of [1, -1]) {
    for (let s = cabin0 + 0.25; s < cabin1 - 0.2; s += F.pitch) {
      const inDoor = F.doors.some((d) => (d.side === side || d.side === 0) && s > d.s0 - 0.25 && s < d.s1 + 0.25 && d.y1 > 0.8);
      if (inDoor) continue;
      const f = hull.f(s);
      if (f < 0.62) continue;
      const v = (yWin - hull.yc(s)) / (R * f);
      if (Math.abs(v) > 0.95) continue;
      const th = Math.acos(v) * side;
      const n = hull.normal(s, th);
      const p = hull.v3(s, th);
      const xAx = new Vector3(0, 0, 1).addScaledVector(n, -n.z).normalize();
      const yAx = new Vector3().crossVectors(n, xAx).normalize();
      const mt = new Matrix4().makeBasis(xAx, yAx, n);
      const mg = mt.clone().setPosition(p.clone().addScaledVector(n, 0.010));
      const ms = mt.clone().setPosition(p.clone().addScaledVector(n, 0.006));
      const r = rng(wi++);
      const warm = 0.35 + 0.65 * r;
      const col = new Color(warm, warm * (0.86 + 0.1 * rng(wi + 7)), warm * (0.62 + 0.3 * rng(wi + 3)));
      if (r < 0.1) col.multiplyScalar(0.2);           // blind drawn
      mats4.push({ m: mg, col }); surMats.push(ms);
    }
  }
  const windows = new InstancedMesh(winGeo, m.window, mats4.length);
  const surrounds = new InstancedMesh(surGeo, m.surround, surMats.length);
  mats4.forEach((w, i) => { windows.setMatrixAt(i, w.m); windows.setColorAt(i, w.col); });
  surMats.forEach((mm, i) => surrounds.setMatrixAt(i, mm));
  windows.instanceMatrix.needsUpdate = true; surrounds.instanceMatrix.needsUpdate = true;
  windows.name = 'cabin-windows'; surrounds.name = 'window-surrounds';
  windows.frustumCulled = false; surrounds.frustumCulled = false;

  // ---- skin details --------------------------------------------------------------------------------------------------
  const metalParts: BufferGeometry[] = [];
  const darkParts: BufferGeometry[] = [];
  const plasticParts: BufferGeometry[] = [];
  const paintParts: BufferGeometry[] = [];
  const tube = (a: Vector3, b: Vector3, r0: number, r1: number, seg = 8) => cylBetween(a, b, r0, r1, seg);
  const sN = F.noseLen;
  const nz = (s: number) => s - spec.cg;
  // pitot tubes (3) + AoA vanes (2) + static ports + TAT, mirrored
  for (const side of [-1, 1]) {
    const th = side * 78 * D2R;
    const s = sN * 0.80;
    const p = hull.v3(s, th, -0.01);
    const n = hull.normal(s, th);
    metalParts.push(tube(p.clone(), p.clone().addScaledVector(n, 0.05).add(new Vector3(0, 0, -0.35)), 0.012, 0.007));
    // AoA vane
    const sv = sN * 0.62;
    const pv = hull.v3(sv, side * 72 * D2R, 0.0);
    const nv = hull.normal(sv, side * 72 * D2R);
    metalParts.push(boxG(0.012, 0.12, 0.12, 0, 0, 0).applyMatrix4(new Matrix4().makeTranslation(pv.x + nv.x * 0.07, pv.y + nv.y * 0.07, pv.z)));
    darkParts.push(tube(pv.clone(), pv.clone().addScaledVector(nv, 0.05), 0.02, 0.02, 10));
    // static ports (flat dark discs) near the nose and aft of the cabin
    for (const sp of [sN * 0.95, sN * 1.2, L * 0.08 + sN]) {
      const ps = hull.v3(sp, side * 100 * D2R, 0.002);
      const ns = hull.normal(sp, side * 100 * D2R);
      const d = cylBetween(ps.clone(), ps.clone().addScaledVector(ns, 0.004), 0.045, 0.045, 14);
      darkParts.push(d);
    }
  }
  // centre pitot on the right
  {
    const p = hull.v3(sN * 0.78, 88 * D2R, 0), n = hull.normal(sN * 0.78, 88 * D2R);
    metalParts.push(tube(p.clone().addScaledVector(n, -0.01), p.clone().addScaledVector(n, 0.04).add(new Vector3(0, 0, -0.38)), 0.014, 0.008));
  }
  // top + belly antennae and the satcom blister
  const antBlade = (s: number, th: number, hgt: number, len: number, lean = 0.5) => {
    const p = hull.v3(s, th, -0.02);
    const g = boxG(0.018, hgt, len);
    g.translate(0, hgt * 0.5, 0);
    g.applyMatrix4(new Matrix4().makeShear(0, 0, 0, 0, 0, lean * 0));
    g.translate(p.x, p.y, p.z);
    return g;
  };
  const topY = (s: number) => hull.yc(s) + R * hull.f(s);
  void topY;
  paintParts.push(antBlade(L * 0.30, 0, 0.22, 0.38));
  darkParts.push(antBlade(L * 0.52, 0, 0.17, 0.3));
  darkParts.push(antBlade(L * 0.38, Math.PI, 0.20, 0.34));
  darkParts.push(antBlade(L * 0.60, Math.PI, 0.17, 0.3));
  {
    const s = L * 0.42;
    const p = hull.v3(s, 0, -0.03);
    const sat = grid(14, 6, (i, j) => {
      const a = (i / 14) * Math.PI * 2, t = (j / 6) * (Math.PI / 2);
      return [p.x + Math.sin(a) * Math.cos(t) * 0.55, p.y + Math.sin(t) * 0.17, p.z + Math.cos(a) * Math.cos(t) * 1.0];
    }, { wrap: true });
    orientOutward(sat, new Vector3(p.x, p.y - 0.3, p.z));
    paintParts.push(sat);
  }
  // drain mast + ice detector + belly vent
  {
    const s = L * 0.56;
    const p = hull.v3(s, Math.PI, -0.01);
    metalParts.push(tube(p, p.clone().add(new Vector3(0, -0.28, 0.12)), 0.025, 0.016));
    const q = hull.v3(sN * 1.1, 52 * D2R, 0);
    darkParts.push(tube(q, q.clone().add(hull.normal(sN * 1.1, 52 * D2R).multiplyScalar(0.12)), 0.012, 0.012));
  }
  // APU exhaust tube at the tail end
  {
    const te = hull.point(L, 0);
    const yEnd = hull.yc(L);
    const r = R * F.fEnd * 1.0;
    const a = new Vector3(0, yEnd, te[2] - 0.6), b = new Vector3(0, yEnd + 0.02, te[2] + 0.001);
    metalParts.push(cylBetween(a, b, r * 1.02, r * 0.88, 16, true));
    darkParts.push(cylBetween(new Vector3(0, yEnd, te[2] - 0.45), new Vector3(0, yEnd, te[2] - 0.02), r * 0.86, r * 0.86, 14));
  }
  // red anti-collision beacon housings (top + belly) - lenses are in lights.ts; here just the plastic bases
  plasticParts.push(cylBetween(hull.v3(L * 0.40, 0, -0.02), hull.v3(L * 0.40, 0, 0.04), 0.14, 0.12, 14));

  const mk = (parts: BufferGeometry[], mat: Material, name: string, cast = false, kind = -1): Mesh => {
    const g = mergeG(parts.map(std));
    if (kind >= 0) paint(g, kind);
    const mesh = new Mesh(g, mat);
    mesh.name = name; mesh.castShadow = cast; mesh.receiveShadow = true;
    return mesh;
  };
  const details: Mesh[] = [
    mk(metalParts, m.metal, 'skin-metal'),
    mk(darkParts, m.dark, 'skin-dark'),
    mk(plasticParts, m.plastic, 'skin-plastic'),
    mk(paintParts, m.paint, 'skin-paint', false, KIND.FUSE),
  ];
  const cap = (() => {
    const te = hull.point(L, 0);
    const c = discZ(0, R * F.fEnd * 1.02, te[2], 16, false);
    c.translate(0, hull.yc(L), 0);
    orientOutward(c, new Vector3(0, hull.yc(L), te[2] - 2));
    return paint(c, KIND.FUSE);
  })();
  const capMesh = new Mesh(cap, m.paint);
  capMesh.name = 'tail-cap';
  details.push(capMesh);

  return { hull: hullMesh, fairing: fairingMesh, glass, frames, windows, surrounds, details, hideInside: [hullMesh, glass, frames, windows, surrounds, capMesh, ...details.filter((d) => d.name !== 'skin-plastic')], hullObj: hull, fairingObj };
}

void pwl; void Float32BufferAttribute;
