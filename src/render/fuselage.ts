/**
 * Lofted fuselage of the Sparrow GS-1: superelliptic cross-sections interpolated along the length, with window openings
 * cut out of the skin (cells omitted on exact grid lines so the edges are crisp), separate glass panes, window seals,
 * a double-sided interior shell and the cowling/spinner.
 *
 * Aircraft frame: nose -Z, right +X, up +Y, origin at the CG. Length ~8.3 m.
 */
import { BufferGeometry, Color, Float32BufferAttribute, Group, Material, Mesh, MeshStandardMaterial, BackSide, Vector3 } from 'three';
import { P3, gridGeometry, tubeGeometry, lerp, clamp } from './geom';

export interface Station { z: number; w: number; top: number; bot: number; n: number }

export const STATIONS: Station[] = [
  { z: -2.42, w: 0.50, top: 0.26, bot: -0.54, n: 2.3 },
  { z: -2.15, w: 0.56, top: 0.34, bot: -0.60, n: 2.45 },
  { z: -1.70, w: 0.60, top: 0.40, bot: -0.66, n: 2.7 },
  { z: -1.25, w: 0.62, top: 0.46, bot: -0.70, n: 3.0 },
  { z: -0.55, w: 0.67, top: 0.98, bot: -0.72, n: 3.5 },
  { z: 0.40, w: 0.68, top: 1.00, bot: -0.72, n: 3.5 },
  { z: 1.50, w: 0.62, top: 0.95, bot: -0.68, n: 3.3 },
  { z: 2.10, w: 0.52, top: 0.78, bot: -0.60, n: 3.0 },
  { z: 3.00, w: 0.38, top: 0.50, bot: -0.46, n: 2.7 },
  { z: 4.00, w: 0.24, top: 0.28, bot: -0.32, n: 2.4 },
  { z: 4.90, w: 0.12, top: 0.14, bot: -0.20, n: 2.2 },
  { z: 5.30, w: 0.05, top: 0.07, bot: -0.11, n: 2.0 },
];

export interface WindowRect { name: string; z0: number; z1: number; t0: number; t1: number }
const D2R = Math.PI / 180;
export const WINDOWS: WindowRect[] = [
  { name: 'windscreen', z0: -1.18, z1: -0.58, t0: 52, t1: 128 },
  { name: 'doorR', z0: -0.50, z1: 0.28, t0: 8, t1: 56 },
  { name: 'doorL', z0: -0.50, z1: 0.28, t0: 124, t1: 172 },
  { name: 'rearR', z0: 0.46, z1: 1.44, t0: 10, t1: 54 },
  { name: 'rearL', z0: 0.46, z1: 1.44, t0: 126, t1: 170 },
  { name: 'back', z0: 1.58, z1: 2.04, t0: 66, t1: 114 },
];

function stationAt(z: number): Station {
  const zc = clamp(z, STATIONS[0].z, STATIONS[STATIONS.length - 1].z);
  let i = 0;
  while (i < STATIONS.length - 2 && zc > STATIONS[i + 1].z) i++;
  const a = STATIONS[i], b = STATIONS[i + 1];
  const t = (zc - a.z) / (b.z - a.z);
  return { z: zc, w: lerp(a.w, b.w, t), top: lerp(a.top, b.top, t), bot: lerp(a.bot, b.bot, t), n: lerp(a.n, b.n, t) };
}

/** Surface point at angle theta (radians, 0 = right side, +90 deg = top) and longitudinal position z. `k` scales radially (inset). */
export function fusePoint(theta: number, z: number, k = 1): P3 {
  const s = stationAt(z);
  const c = Math.cos(theta), sn = Math.sin(theta);
  const e = 2 / s.n;
  const x = s.w * Math.sign(c) * Math.pow(Math.abs(c), e);
  const y = sn >= 0 ? s.top * Math.pow(sn, e) : s.bot * Math.pow(-sn, e);
  return [x * k, y * k, z];
}

const smoothstepJS = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

function uniqueSorted(a: number[], eps = 1e-6): number[] {
  a.sort((p, q) => p - q);
  const out: number[] = [];
  for (const v of a) if (!out.length || v - out[out.length - 1] > eps) out.push(v);
  return out;
}

function buildGrids() {
  const thetaDeg: number[] = [];
  for (let d = 0; d < 360; d += 6) thetaDeg.push(d);
  for (const w of WINDOWS) thetaDeg.push(w.t0, w.t1);
  const thetas = uniqueSorted(thetaDeg).map((d) => d * D2R);
  const zs: number[] = [];
  for (const s of STATIONS) zs.push(s.z);
  for (const w of WINDOWS) zs.push(w.z0, w.z1);
  // refine so no cell is longer than 0.16 m
  const base = uniqueSorted(zs);
  const out: number[] = [];
  for (let i = 0; i < base.length - 1; i++) {
    const n = Math.max(1, Math.ceil((base[i + 1] - base[i]) / 0.16));
    for (let k = 0; k < n; k++) out.push(lerp(base[i], base[i + 1], k / n));
  }
  out.push(base[base.length - 1]);
  return { thetas, zs: out };
}

export interface FuselageParts {
  group: Group;
  skin: Mesh;
  /** Window panes (glass material) - added to GLASS draw order by caller. */
  glass: Mesh[];
}

export function buildFuselage(mats: { paint: Material; trim: MeshStandardMaterial; glass: Material; rubber: Material; dark: Material }): FuselageParts {
  const group = new Group();
  group.name = 'fuselage';
  const { thetas, zs } = buildGrids();
  const nu = thetas.length, nv = zs.length - 1;
  const inWindow = (iu: number, iv: number) => {
    const tm = ((thetas[iu] + thetas[(iu + 1) % nu] + (iu + 1 === nu ? Math.PI * 2 : 0)) / 2) / D2R;
    const zm = (zs[iv] + zs[iv + 1]) / 2;
    for (const w of WINDOWS) if (tm > w.t0 && tm < w.t1 && zm > w.z0 && zm < w.z1) return true;
    return false;
  };
  const geo = gridGeometry(nu, nv, (u, v) => fusePoint(thetas[Math.round(u * nu) % nu], zs[Math.round(v * nv)]), { wrapU: true, skip: inWindow });
  // interior vertex colours: light headliner on top, darker door cards / floor
  const pos = geo.getAttribute('position');
  const col = new Float32BufferAttribute(pos.count * 3, 3);
  const c = new Color();
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i), x = pos.getX(i), z = pos.getZ(i);
    // door cards / sill: dark charcoal; above the belt line a light beige headliner; floor area darkest
    const card = smoothstepJS(0.05, 0.38, y);       // 0 low (door card) .. 1 headliner
    const roof = smoothstepJS(0.7, 1.0, y);
    const floor = clamp((-y - 0.35) / 0.3, 0, 1);
    const lum = (0.045 + 0.40 * card + 0.20 * roof) * (1 - 0.55 * floor) * (1 - 0.06 * Math.abs(x));
    c.setRGB(lum * 1.0, lum * 0.97, lum * 0.90, 'srgb-linear');
    void z;
    col.setXYZ(i, c.r, c.g, c.b);
  }
  geo.setAttribute('color', col);
  const skin = new Mesh(geo, mats.paint);
  skin.name = 'skin'; skin.castShadow = true; skin.receiveShadow = true;
  group.add(skin);
  const inner = new Mesh(geo, mats.trim);
  mats.trim.side = BackSide; mats.trim.vertexColors = true;
  inner.name = 'interior-shell'; inner.receiveShadow = true;
  group.add(inner);

  // close the cowl face and tail tip
  const front = STATIONS[0];
  const faceGeo = gridGeometry(nu, 4, (u, v) => {
    const p = fusePoint(thetas[Math.round(u * nu) % nu], front.z);
    const k = 1 - v;
    return [p[0] * k, p[1] * k, p[2]];
  }, { wrapU: true, flip: true });
  const face = new Mesh(faceGeo, mats.paint);
  face.castShadow = true; face.name = 'cowl-face';
  group.add(face);

  // tail-cone end cap
  const rear = STATIONS[STATIONS.length - 1];
  const rearGeo = gridGeometry(nu, 3, (u, v) => {
    const p = fusePoint(thetas[Math.round(u * nu) % nu], rear.z);
    const k = 1 - v;
    return [p[0] * k, p[1] * k, p[2]];
  }, { wrapU: true });
  const rearCap = new Mesh(rearGeo, mats.paint);
  rearCap.castShadow = true; rearCap.name = 'tail-cap';
  group.add(rearCap);

  // air inlets on the cowl face
  for (const sx of [-1, 1]) {
    const inlet = new Mesh(new (class extends BufferGeometry {})(), mats.dark);
    inlet.geometry = gridGeometry(20, 2, (u, v) => {
      const a = u * Math.PI * 2;
      return [sx * 0.285 + Math.cos(a) * 0.11 * v, -0.30 + Math.sin(a) * 0.075 * v, front.z - 0.004];
    }, { wrapU: true });
    inlet.name = 'inlet';
    group.add(inlet);
  }

  // window glass + seals
  const glass: Mesh[] = [];
  for (const w of WINDOWS) {
    const t0 = w.t0 * D2R, t1 = w.t1 * D2R;
    const nuw = Math.max(4, Math.round((w.t1 - w.t0) / 5)), nvw = Math.max(4, Math.round((w.z1 - w.z0) / 0.1));
    const g = gridGeometry(nuw, nvw, (u, v) => fusePoint(lerp(t0, t1, u), lerp(w.z0, w.z1, v), 0.992), { flip: false });
    const pane = new Mesh(g, mats.glass);
    pane.name = `glass-${w.name}`;
    pane.renderOrder = 20;
    glass.push(pane);
    group.add(pane);
    // seal: four thin tubes along the rectangle edges (sitting a hair outside the skin)
    const edge = (f: (s: number) => P3, n = 14) => {
      const path: P3[] = [];
      for (let i = 0; i <= n; i++) path.push(f(i / n));
      return new Mesh(tubeGeometry(path, path.map(() => 0.011), 6), mats.rubber);
    };
    const seals = [
      edge((s) => fusePoint(lerp(t0, t1, s), w.z0, 1.004)),
      edge((s) => fusePoint(lerp(t0, t1, s), w.z1, 1.004)),
      edge((s) => fusePoint(t0, lerp(w.z0, w.z1, s), 1.004)),
      edge((s) => fusePoint(t1, lerp(w.z0, w.z1, s), 1.004)),
    ];
    for (const s of seals) { s.castShadow = false; group.add(s); }
  }
  return { group, skin, glass };
}

/** Streamlined spinner (ogive) at the nose; the prop hub attaches at z = -2.43. */
export function buildSpinner(mat: Material): Mesh {
  const R = 0.19, L = 0.46;
  const g = gridGeometry(32, 14, (u, v) => {
    const a = u * Math.PI * 2;
    const r = R * Math.pow(Math.max(0, 1 - Math.pow(v, 2.1)), 0.52);
    return [Math.cos(a) * r, Math.sin(a) * r, -L * v];
  }, { wrapU: true, flip: true });
  const m = new Mesh(g, mat);
  m.name = 'spinner'; m.castShadow = true;
  return m;
}

export function fuselageHalfExtents(z: number): { w: number; top: number; bot: number } {
  const s = stationAt(z);
  return { w: s.w, top: s.top, bot: s.bot };
}

export const _tmp = new Vector3();
