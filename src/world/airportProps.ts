/**
 * Static airport buildings and ground equipment, merged into one mesh per airport. LOCAL airport coordinates, y = 0 on the
 * plateau. Material ids follow propMaterial.ts. Everything is fictional and procedural.
 */
import { Mesher, V3 } from './mesher';
import { hash01 } from './noise';
import { HOME_STAND_X, HOME_STAND_Z, SECOND_STAND_X, SECOND_STAND_Z } from './airportLayout';
import { JET_KINDS } from './jets';

export interface JetPlacement { kind: number; x: number; z: number; yaw: number; livery: number }
export interface CarPlacement { x: number; z: number; yaw: number; color: number }

const PAL_LIVERY: V3[] = [
  [0.06, 0.2, 0.55], [0.7, 0.1, 0.1], [0.05, 0.45, 0.32], [0.9, 0.55, 0.05], [0.35, 0.12, 0.5], [0.08, 0.08, 0.1], [0.1, 0.5, 0.7], [0.85, 0.85, 0.88],
];
export const LIVERY_COLORS = PAL_LIVERY;
const CAR_COLORS: V3[] = [[0.7, 0.7, 0.72], [0.05, 0.05, 0.06], [0.55, 0.1, 0.08], [0.1, 0.2, 0.45], [0.8, 0.8, 0.82], [0.3, 0.32, 0.35], [0.12, 0.35, 0.2], [0.75, 0.62, 0.2]];
export const CAR_PALETTE = CAR_COLORS;

// ---------------------------------------------------------------------------------------------------------------------
function gableHangar(m: Mesher, cx: number, cz: number, lenX: number, widZ: number, wallH: number, ridgeH: number, wall: V3, roof: V3, doorWest: boolean) {
  const x0 = cx - lenX / 2, x1 = cx + lenX / 2, z0 = cz - widZ / 2, z1 = cz + widZ / 2;
  const y0 = 0;
  const yw = y0 + wallH, yr = y0 + wallH + ridgeH;
  const zm = cz;
  const ov = 0.5;
  m.box(cx, y0, cz, lenX + 0.6, 0.35, widZ + 0.6, [0.45, 0.45, 0.43], 4, 4);
  m.quad([x0, y0 + 0.3, z1], [x1, y0 + 0.3, z1], [x1, yw, z1], [x0, yw, z1], wall, 1);
  m.quad([x1, y0 + 0.3, z0], [x0, y0 + 0.3, z0], [x0, yw, z0], [x1, yw, z0], wall, 1);
  const mkEnd = (x: number, dir: number, door: boolean) => {
    const a: V3 = dir > 0 ? [x, y0 + 0.3, z1] : [x, y0 + 0.3, z0];
    const b: V3 = dir > 0 ? [x, y0 + 0.3, z0] : [x, y0 + 0.3, z1];
    const c: V3 = dir > 0 ? [x, yw, z0] : [x, yw, z1];
    const d: V3 = dir > 0 ? [x, yw, z1] : [x, yw, z0];
    m.quad(a, b, c, d, wall, 1);
    m.tri(d, c, [x, yr, zm], wall, 1, [[0, 0], [widZ, 0], [widZ / 2, ridgeH]]);
    if (door) {
      const dw = widZ * 0.82, dh = wallH + ridgeH * 0.35;
      const za = zm + dw / 2, zb = zm - dw / 2;
      const ox = x + dir * 0.06;
      const dark: V3 = [0.32, 0.34, 0.36];
      const zs = dir > 0 ? za : zb, ze = dir > 0 ? zb : za;
      m.quad([ox, y0 + 0.3, zs], [ox, y0 + 0.3, ze], [ox, y0 + dh, ze], [ox, y0 + dh, zs], dark, 5, [[0, 0], [dw, 0], [dw, dh], [0, dh]]);
    }
  };
  mkEnd(x1, +1, !doorWest);
  mkEnd(x0, -1, doorWest);
  const zo0 = z0 - ov, zo1 = z1 + ov;
  const slope = Math.hypot(widZ / 2 + ov, ridgeH);
  m.quad([x0 - ov, yw - 0.15, zo1], [x1 + ov, yw - 0.15, zo1], [x1 + ov, yr, zm], [x0 - ov, yr, zm], roof, 1, [[0, 0], [lenX + 2 * ov, 0], [lenX + 2 * ov, slope], [0, slope]]);
  m.quad([x1 + ov, yw - 0.15, zo0], [x0 - ov, yw - 0.15, zo0], [x0 - ov, yr, zm], [x1 + ov, yr, zm], roof, 1, [[0, 0], [lenX + 2 * ov, 0], [lenX + 2 * ov, slope], [0, slope]]);
  m.box(cx, yr - 0.05, cz, lenX + 2 * ov, 0.22, 0.5, [0.5, 0.5, 0.5], 1, 1);
}

function shed(m: Mesher, cx: number, cz: number, lx: number, lz: number, h: number, col: V3, docksWest: boolean) {
  m.box(cx, 0, cz, lx, h, lz, col, 1, 3, [0.4, 0.4, 0.42]);
  // loading dock doors on the apron side
  const x = cx + (docksWest ? -lx / 2 - 0.05 : lx / 2 + 0.05);
  const n = Math.floor(lz / 14);
  for (let i = 0; i < n; i++) {
    const z = cz - lz / 2 + (i + 0.5) * (lz / n);
    const a: V3 = [x, 0.6, z + 2.2], b: V3 = [x, 0.6, z - 2.2], c: V3 = [x, 5.2, z - 2.2], d: V3 = [x, 5.2, z + 2.2];
    if (docksWest) m.quad(b, a, d, c, [0.3, 0.32, 0.36], 5, [[0, 0], [4.4, 0], [4.4, 4.6], [0, 4.6]]);
    else m.quad(a, b, c, d, [0.3, 0.32, 0.36], 5, [[0, 0], [4.4, 0], [4.4, 4.6], [0, 4.6]]);
  }
  m.box(cx, h, cz, lx * 0.9, 0.5, lz * 0.9, [0.45, 0.45, 0.47], 3, 3);
}

function tower(m: Mesher, cx: number, cz: number, shaftH: number, scale: number) {
  const conc: V3 = [0.7, 0.69, 0.66];
  m.box(cx, 0, cz, 16 * scale, 8, 14 * scale, [0.72, 0.7, 0.66], 6, 3, [0.3, 0.3, 0.3]);
  m.cylinder(cx, 8, cz, 3.3 * scale, shaftH, 12, conc, 0, 3);
  m.cylinder(cx, 8 + shaftH * 0.55, cz, 3.45 * scale, 1.6, 12, [0.7, 0.1, 0.08], 0, 3);
  m.cylinder(cx, 8 + shaftH * 0.72, cz, 3.45 * scale, 1.6, 12, [0.7, 0.1, 0.08], 0, 3);
  const cabY = 8 + shaftH;
  const r0 = 5.0 * scale, r1 = 6.6 * scale, hh = 3.6 * scale;
  m.frustum(cx, cabY - 1.4, cz, 4.2 * scale, 6.0 * scale, 1.4, 12, [0.55, 0.55, 0.55], 0);
  const seg = 12;
  for (let i = 0; i < seg; i++) {
    const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
    const p = (a: number, r: number, y: number): V3 => [cx + Math.cos(a) * r, cabY + y, cz + Math.sin(a) * r];
    m.quad(p(a0, r0, 0), p(a1, r0, 0), p(a1, r1, hh), p(a0, r1, hh), [1, 1, 1], 2);
  }
  m.cylinder(cx, cabY + hh, cz, r1 + 0.6, 0.5, 12, [0.55, 0.55, 0.58], 0, 3);
  m.cylinder(cx, cabY + hh + 0.5, cz, 2.0 * scale, 1.2, 8, [0.5, 0.5, 0.5], 0, 3);
  m.cylinder(cx, cabY + hh + 1.7, cz, 0.12, 7 * scale, 6, [0.85, 0.85, 0.85], 7, 7);
  m.frustum(cx + 3 * scale, cabY + hh + 0.5, cz - 3 * scale, 1.2, 0.0, 1.6, 8, [0.9, 0.9, 0.92], 7);
  m.box(cx - 3.5 * scale, cabY + hh + 0.5, cz + 2.5 * scale, 0.2, 2.8 * scale, 0.2, [0.7, 0.7, 0.7], 7, 7);
}

function officeTower(m: Mesher, cx: number, cz: number, sx: number, sz: number, h: number, col: V3) {
  m.box(cx, 0, cz, sx, h, sz, col, 13, 3, [0.35, 0.35, 0.37]);
  m.box(cx, h, cz, sx * 0.5, 4, sz * 0.5, [0.55, 0.55, 0.57], 0, 3);
  m.box(cx + sx * 0.15, h + 4, cz, 0.3, 6, 0.3, [0.8, 0.1, 0.1], 7, 7);
}

function fuelTanks(m: Mesher, cx: number, cz: number, n: number, r: number, h: number) {
  const cols = Math.ceil(n / 2);
  for (let i = 0; i < n; i++) {
    const x = cx + (i % cols - (cols - 1) / 2) * (r * 2.8), z = cz + (Math.floor(i / cols) - 0.5) * (r * 2.9);
    m.cylinder(x, 0, z, r, h, 24, i % 3 === 0 ? [0.85, 0.85, 0.83] : [0.78, 0.8, 0.84], 7, 7);
    m.frustum(x, h, z, r, r * 0.88, 0.8, 24, [0.7, 0.7, 0.72], 7);
    m.box(x, 0, z, r * 2 + 1, 0.4, r * 2 + 1, [0.4, 0.4, 0.4], 4, 4);
    m.box(x + r + 0.5, 0, z, 0.4, h + 0.6, 0.8, [0.45, 0.45, 0.45], 7, 7);
  }
  m.box(cx, 0, cz + 20 + r, r * 2 * cols, 3.0, 5, [0.7, 0.14, 0.1], 0, 3);
}

function floodMast(m: Mesher, x: number, z: number, h: number) {
  m.cylinder(x, 0, z, 0.3, h, 8, [0.6, 0.6, 0.6], 7, 7);
  m.box(x, h, z, 4.4, 0.5, 1.4, [0.3, 0.3, 0.3], 4, 4);
  for (let i = -1; i <= 1; i++) for (const dz of [-0.55, 0.55]) m.box(x + i * 1.35, h - 0.55, z + dz, 1.0, 0.6, 0.15, [1.0, 0.95, 0.82], 8, 8);
}

function sign(m: Mesher, x: number, z: number, yaw: number, kind: number) {
  const cols: V3[] = [[1.0, 0.78, 0.04], [0.85, 0.05, 0.04], [0.05, 0.05, 0.06]];
  const col = cols[kind % 3];
  m.obox(x, 0, z, 0.2, 0.9, 0.2, yaw, [0.4, 0.4, 0.4], 7, 7);
  const c = Math.cos(yaw), s = Math.sin(yaw);
  void c; void s;
  m.obox(x, 0.9, z, 3.0, 1.05, 0.16, yaw, col, 11, 11);
}

/** hub-scale jet bridge from the terminal face (x = faceX) to the aircraft door */
function jetBridge(m: Mesher, faceX: number, z: number, len: number) {
  const x0 = faceX - len;
  m.box((faceX + x0) / 2, 4.2, z, len, 2.9, 3.0, [0.82, 0.83, 0.82], 0, 3, [0.7, 0.7, 0.7]);
  m.box((faceX + x0) / 2, 5.1, z, len - 1, 0.5, 3.05, [0.12, 0.2, 0.28], 2, 2);
  m.box(x0 - 0.6, 3.9, z, 1.8, 3.2, 3.4, [0.18, 0.18, 0.2], 12, 12);
  m.box(x0 + len * 0.35, 0, z, 0.7, 4.2, 0.7, [0.85, 0.75, 0.1], 0, 3);
  m.box(x0 + len * 0.35, 0, z, 1.4, 0.4, 2.4, [0.15, 0.15, 0.16], 4, 4);
}

// ---- ground support equipment (small oriented boxes) ----------------------------------------------------------------
function tug(m: Mesher, x: number, z: number, yaw: number) {
  m.obox(x, 0.35, z, 2.6, 1.0, 1.5, yaw, [0.9, 0.7, 0.1], 0, 3);
  const c = Math.cos(yaw), s = Math.sin(yaw);
  m.obox(x - 0.3 * c, 1.35, z + 0.3 * s, 1.3, 0.9, 1.4, yaw, [0.9, 0.7, 0.1], 0, 3);
  void s;
}
function baggageTrain(m: Mesher, x: number, z: number, yaw: number, carts: number) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  tug(m, x, z, yaw);
  for (let i = 1; i <= carts; i++) {
    const d = 3.0 + i * 3.1;
    m.obox(x + d * c, 0.35, z - d * s, 3.0, 0.5, 1.7, yaw, [0.25, 0.27, 0.3], 4, 4);
    m.obox(x + d * c, 0.85, z - d * s, 2.9, 1.05, 1.6, yaw, [0.55, 0.57, 0.6], 1, 3);
  }
}
function fuelTruck(m: Mesher, x: number, z: number, yaw: number) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  m.obox(x, 0.45, z, 9.0, 0.7, 2.5, yaw, [0.2, 0.2, 0.22], 4, 4);
  m.obox(x - 0.8 * c, 1.1, z + 0.8 * s, 6.6, 2.0, 2.4, yaw, [0.92, 0.92, 0.9], 7, 7);
  m.obox(x + 3.5 * c, 0.9, z - 3.5 * s, 2.0, 2.0, 2.4, yaw, [0.85, 0.12, 0.08], 0, 3);
}
function cateringTruck(m: Mesher, x: number, z: number, yaw: number) {
  m.obox(x, 0.4, z, 8.0, 1.0, 2.5, yaw, [0.22, 0.22, 0.24], 4, 4);
  m.obox(x, 1.4, z, 6.6, 2.9, 2.5, yaw, [0.88, 0.88, 0.86], 0, 3);
}
function bus(m: Mesher, x: number, z: number, yaw: number) {
  m.obox(x, 0.35, z, 12.0, 2.9, 2.55, yaw, [0.82, 0.83, 0.85], 6, 3);
  m.obox(x, 2.4, z, 11.8, 0.5, 2.6, yaw, [0.1, 0.15, 0.2], 2, 2);
}
function van(m: Mesher, x: number, z: number, yaw: number, col: V3) {
  m.obox(x, 0.4, z, 4.6, 1.5, 1.9, yaw, col, 0, 3);
}
function stairs(m: Mesher, x: number, z: number, yaw: number) {
  m.obox(x, 0.5, z, 5.4, 1.2, 1.9, yaw, [0.85, 0.85, 0.82], 0, 3);
  m.obox(x + 1.2, 1.7, z, 2.0, 1.7, 1.9, yaw, [0.75, 0.75, 0.72], 0, 3);
}

// ---------------------------------------------------------------------------------------------------------------------
function standGSE(m: Mesher, x: number, z: number, wide: boolean, seed: number) {
  const r = (k: number) => hash01(Math.round(x), Math.round(z), seed + k);
  const rx = x - (wide ? 26 : 16);
  if (r(1) > 0.3) fuelTruck(m, rx + 6, z + (wide ? 11 : 9), Math.PI / 2 + (r(2) - 0.5) * 0.3);
  if (r(3) > 0.35) baggageTrain(m, rx - 6, z + (wide ? 14 : 11), -Math.PI / 2 + 0.05, 2 + Math.floor(r(4) * 3));
  if (r(5) > 0.5) cateringTruck(m, rx - 4, z - (wide ? 10 : 8), 0.1);
  if (r(6) > 0.6) stairs(m, rx - 12, z - 8, 0.2);
  if (r(7) > 0.5) van(m, rx + 8, z - 6, 0.8, [0.9, 0.9, 0.9]);
  if (r(8) > 0.6) tug(m, x + 2.0, z - 0.3, Math.PI / 2);
}

export interface PropsResult { mesher: Mesher; jets: JetPlacement[]; cars: CarPlacement[]; floodlights: [number, number, number][]; windsocks: [number, number][] }

/** Home airport (3600 m runway, hub terminal) */
export function buildHubProps(): PropsResult {
  const m = new Mesher();
  const jets: JetPlacement[] = [];
  const cars: CarPlacement[] = [];
  const FX = HOME_STAND_X + 10; // terminal airside face x = 700
  // ---- terminal complex
  const tZ0 = -290, tZ1 = 430, tCz = (tZ0 + tZ1) / 2, tLen = tZ1 - tZ0;
  m.box(FX + 30, 0, tCz, 60, 15, tLen, [0.78, 0.77, 0.74], 0, 3, [0.3, 0.3, 0.32]);       // concourse body
  // airside curtain wall + landside facade (glass bands)
  m.quad([FX - 0.06, 1.0, tZ1], [FX - 0.06, 1.0, tZ0], [FX - 0.06, 13.5, tZ0], [FX - 0.06, 13.5, tZ1], [1, 1, 1], 13);
  m.quad([FX + 60.06, 1.0, tZ0], [FX + 60.06, 1.0, tZ1], [FX + 60.06, 13.5, tZ1], [FX + 60.06, 13.5, tZ0], [1, 1, 1], 13);
  m.box(FX - 8, 11.2, tCz, 16, 0.7, tLen + 4, [0.82, 0.82, 0.84], 0, 3, [0.35, 0.35, 0.37]);     // apron-side canopy
  for (let z = tZ0 + 20; z < tZ1; z += 60) m.box(FX - 14, 0, z, 0.8, 11.2, 0.8, [0.7, 0.7, 0.72], 7, 7); // canopy posts
  // head house (taller, central) with glass front and a curved-look stepped roof
  m.box(FX + 44, 0, 70, 74, 26, 200, [0.74, 0.75, 0.78], 13, 3, [0.3, 0.3, 0.32]);
  m.box(FX + 44, 26, 70, 74, 3, 200, [0.5, 0.5, 0.53], 0, 3);
  m.box(FX + 66, 29, 70, 26, 7, 120, [0.6, 0.6, 0.62], 0, 3);
  // landside entrance canopy + departures roadway deck
  m.box(FX + 74, 0, 70, 20, 8, 160, [0.3, 0.3, 0.32], 4, 3);
  m.box(FX + 78, 8, 70, 32, 0.8, 190, [0.6, 0.6, 0.62], 0, 3);
  // roof plant on the wings
  for (let i = 0; i < 18; i++) {
    const z = tZ0 + 20 + (i / 17) * (tLen - 40);
    if (z > -40 && z < 180) continue;
    m.box(FX + 18 + hash01(i, 3, 5) * 28, 15, z, 4 + hash01(i, 4, 5) * 6, 2.2, 5 + hash01(i, 5, 5) * 6, [0.62, 0.62, 0.64], 1, 3);
  }
  // jet bridges + stands
  HOME_STAND_Z.forEach((zs, i) => {
    const h = hash01(i, 77, 3);
    const wide = h > 0.78 && i % 2 === 0;
    const occ = h < 0.8;
    const kind = wide ? 1 : h < 0.12 ? 2 : 0;
    const spec = JET_KINDS[kind];
    const noseX = HOME_STAND_X - 4;
    jets.push({ kind, x: noseX - spec.len / 2, z: zs, yaw: -Math.PI / 2, livery: Math.floor(hash01(i, 12, 3) * 8) });
    if (!occ) jets.pop();
    // bridge to the forward port door (north side = -z for an east-facing aircraft)
    jetBridge(m, FX, zs - spec.rad - 1.0, 13.5);
    if (occ) standGSE(m, noseX - spec.len, zs, wide, 40 + i);
  });
  // ---- tower
  tower(m, FX + 48, -332, 52, 1.0);
  // ---- hangar row (north apron) + cargo sheds (south apron)
  for (const z of [-478, -424, -370]) gableHangar(m, 690, z, 58, 50, 12, 4.0, z === -424 ? [0.78, 0.8, 0.82] : [0.7, 0.74, 0.8], z === -370 ? [0.42, 0.3, 0.26] : [0.5, 0.53, 0.58], true);
  shed(m, 662, 570, 46, 120, 12, [0.72, 0.75, 0.8], true);
  shed(m, 662, 720, 46, 120, 12, [0.78, 0.74, 0.68], true);
  for (let i = 0; i < 4; i++) van(m, 640, 520 + i * 36, Math.PI / 2, [0.9, 0.9, 0.9]);
  for (let i = 0; i < 3; i++) fuelTruck(m, 580 + i * 14, 640, 0);
  // ---- fuel farm
  fuelTanks(m, 1030, 770, 6, 11, 13);
  // ---- fire station + services near the taxiway links
  m.box(330, 0, 740, 24, 7, 36, [0.8, 0.78, 0.74], 6, 3, [0.3, 0.3, 0.3]);
  for (let i = 0; i < 3; i++) m.obox(330 - 12.1, 0, 728 + i * 12, 0.2, 5, 5, 0, [0.7, 0.08, 0.06], 5, 5);
  m.obox(300, 0.4, 740, 9, 3.0, 2.6, 0.0, [0.8, 0.07, 0.05], 0, 3);
  // ---- landside buildings
  officeTower(m, 905, 40, 34, 34, 58, [0.5, 0.58, 0.64]);
  officeTower(m, 905, -230, 30, 40, 42, [0.62, 0.62, 0.64]);
  officeTower(m, 960, 320, 40, 30, 30, [0.55, 0.5, 0.45]);
  m.box(1100, 0, 80, 70, 12, 40, [0.72, 0.7, 0.66], 6, 3, [0.3, 0.3, 0.3]);
  m.box(1100, 0, -60, 60, 10, 40, [0.7, 0.72, 0.74], 6, 3, [0.3, 0.3, 0.3]);
  m.box(1180, 0, 200, 90, 8, 60, [0.62, 0.64, 0.68], 1, 3, [0.35, 0.35, 0.37]);
  // multi-storey car park
  m.box(950, 0, -110, 50, 17, 110, [0.66, 0.65, 0.62], 0, 3, [0.4, 0.4, 0.42]);
  for (let f = 0; f < 4; f++) m.box(950, 3.6 + f * 3.6, -110, 50.4, 0.9, 110.4, [0.4, 0.4, 0.42], 4, 4);
  // ---- floodlight masts around the apron
  const floods: [number, number, number][] = [];
  for (const x of [530, 600]) for (const z of [-200, 0, 200, 400]) { floodMast(m, x, z, 28); floods.push([x, 28, z]); }
  for (const z of [520, 650, 790]) { floodMast(m, 500, z, 26); floods.push([500, 26, z]); }
  // ---- taxiway signs (yellow location/direction, red hold) near the runway exits and links
  const signZ = [-1812, -1000, -400, 0, 350, 700, 1000, 1812];
  signZ.forEach((z, i) => { sign(m, 160 + (i % 2) * 5, z + 16, 0, i % 3 === 1 ? 1 : 0); sign(m, 40, z + 14, 0.0, 1); });
  for (const z of [-1500, -700, 700, 1500]) sign(m, 168, z, 0, 2);
  // ---- hold-short runway guard signs
  // ---- cars in the car park (instanced separately)
  const carRows = [768, 780, 794, 806, 822, 834];
  carRows.forEach((x, ri) => {
    for (let k = 0; k < 88; k++) {
      const z = -290 + k * 7.1;
      if (hash01(ri, k, 91) < 0.38) continue;
      cars.push({ x: x + (hash01(k, ri, 3) - 0.5) * 0.4, z: z + (hash01(ri, k, 4) - 0.5) * 0.6, yaw: Math.PI / 2 * 0 + (ri % 2 === 0 ? 0 : 0), color: Math.floor(hash01(ri, k, 5) * 8) });
    }
  });
  const windsocks: [number, number][] = [[-70, 1560], [-70, -1560], [600, 470]];
  return { mesher: m, jets, cars, floodlights: floods, windsocks };
}

/** Second (regional) airport, 2800 m runway */
export function buildRegionalProps(): PropsResult {
  const m = new Mesher();
  const jets: JetPlacement[] = [];
  const cars: CarPlacement[] = [];
  const FX = SECOND_STAND_X + 10; // ~382
  m.box(FX + 18, 0, 20, 30, 9, 280, [0.8, 0.78, 0.72], 0, 3, [0.3, 0.3, 0.32]);
  m.quad([FX - 0.06, 1.0, 160], [FX - 0.06, 1.0, -120], [FX - 0.06, 8.0, -120], [FX - 0.06, 8.0, 160], [1, 1, 1], 13);
  m.box(FX - 5, 6.2, 20, 10, 0.5, 284, [0.82, 0.82, 0.84], 0, 3);
  m.box(FX + 25, 0, 30, 24, 15, 90, [0.74, 0.75, 0.78], 13, 3, [0.3, 0.3, 0.32]);
  SECOND_STAND_Z.forEach((zs, i) => {
    const h = hash01(i, 71, 3);
    if (h < 0.7) {
      const kind = h < 0.25 ? 2 : 0;
      const spec = JET_KINDS[kind];
      jets.push({ kind, x: SECOND_STAND_X - 4 - spec.len / 2, z: zs, yaw: -Math.PI / 2, livery: Math.floor(hash01(i, 14, 3) * 8) });
      standGSE(m, SECOND_STAND_X - 4 - spec.len, zs, false, 70 + i);
    }
    jetBridge(m, FX, zs - 3.3, 11);
  });
  tower(m, FX + 22, -150, 24, 0.8);
  for (const z of [-250, -215]) gableHangar(m, 310, z, 44, 32, 9, 3.2, [0.74, 0.76, 0.8], [0.5, 0.52, 0.56], true);
  fuelTanks(m, 560, 150, 3, 8, 10);
  officeTower(m, 540, -40, 24, 24, 24, [0.6, 0.6, 0.62]);
  for (const z of [-90, 20, 130]) { floodMast(m, 300, z, 24); }
  const floods: [number, number, number][] = [[300, 24, -90], [300, 24, 20], [300, 24, 130]];
  for (let i = 0; i < 6; i++) { sign(m, 125, -700 + i * 280, 0, i % 3); }
  [472, 484, 498].forEach((x, ri) => {
    for (let k = 0; k < 36; k++) {
      if (hash01(ri, k, 191) < 0.45) continue;
      cars.push({ x, z: -120 + k * 7.0, yaw: 0, color: Math.floor(hash01(ri, k, 7) * 8) });
    }
  });
  const windsocks: [number, number][] = [[-70, 1250], [330, 160]];
  return { mesher: m, jets, cars, floodlights: floods, windsocks };
}
