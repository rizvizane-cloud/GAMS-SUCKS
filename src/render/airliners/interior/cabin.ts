/**
 * Procedural passenger cabin: pressure-shell lining with window openings + shades, overhead bins, ceiling light strips, aisle
 * carpet, instanced seats (hundreds of seats = 2 draw calls), galley / lavatory / door modules, curtains and floor lighting.
 */
import { Color, DoubleSide, Group, InstancedMesh, Material, Matrix4, Mesh, PlaneGeometry, Quaternion, Vector3 } from 'three';
import { Batch } from './batch';
import { InteriorLighting, carpetTexture } from './materials';
import { Labels } from './labels';
import { cabinLayout, interiorSpec, type AirlinerId, type CabinLayout, type Zone } from './layout';

export interface CabinMats { matte: Material; semi: Material; metal: Material; fabric: Material }
export interface CabinRig {
  group: Group;
  layout: CabinLayout;
  windowCount: number;
  seatCount: number;
  /** Shade closure per window (0 open .. 1 closed), instance order matches `shades`. */
  shades: InstancedMesh;
  setShadeClosure(index: number, closure: number): void;
  windowIndexNearest(side: -1 | 1, z: number): number;
  stats(): { meshes: number; triangles: number };
}

const COL = {
  wall: 0xc9c3b7, wallLow: 0xa39d92, ceil: 0xdedbd3, bin: 0xd2cec4, binUnder: 0xe0dcd2, reveal: 0xdcd9d1, shadeFrame: 0xcfcac0,
  carpetAisle: 0x6a7388, carpetSeat: 0x4a5266, seatEco: 0x2f4f86, seatPrem: 0x6a2c3a, seatHead: 0xc9ccd4, seatFrame: 0x2b2d31, arm: 0x383a3f, tray: 0xcdd0d5,
  galley: 0xc7cad0, galleyDark: 0x80858d, door: 0xbbb6ab, curtain: 0x23366b, curtainPrem: 0x5b2432,
};

export function buildCabin(id: AirlinerId, L: InteriorLighting, M: CabinMats): CabinRig {
  const spec = interiorSpec(id);
  const layout = cabinLayout(id);
  const F = spec.floorY, Cy = spec.ceilY, R = spec.innerR;
  const z0 = layout.z0, z1 = layout.z1;
  const xwall = (y: number) => Math.sqrt(Math.max(0.01, R * R - y * y));
  const win = spec.cabin.window;
  const sill = F + win.sill, wTop = sill + win.h;
  const ya = sill - 0.075, yb = wTop + 0.075;
  const yBin = F + spec.cabin.binBottom;
  const xIn = xwall(yBin) - spec.cabin.binDepth;
  const group = new Group(); group.name = 'cabin';

  const shell = new Batch(), metal = new Batch(), fabricB = new Batch(), lit = new Batch(), floorLit = new Batch(), carpet = new Batch(), curtains = new Batch();
  const labels = new Labels();

  // ---- cross-section lining (right side; mirrored) -------------------------------------------------------------------
  type P2 = [number, number];
  const prof: { p: P2; col: number }[] = [
    { p: [xwall(F), F], col: COL.wallLow },
    { p: [xwall(F + 0.28), F + 0.28], col: COL.wall },
    { p: [xwall(ya), ya], col: COL.wall },       // -> window band (special)
    { p: [xwall(yb), yb], col: COL.wall },
    { p: [xwall(yBin), yBin], col: COL.wall },
  ];
  const binProf: { p: P2; col: number }[] = [
    { p: [xwall(yBin), yBin], col: COL.binUnder },
    { p: [xIn, yBin], col: COL.binUnder },
    { p: [xIn - 0.025, yBin + 0.05], col: COL.bin },
    { p: [xIn - 0.04, Cy - 0.12], col: COL.bin },
    { p: [xIn - 0.20, Cy - 0.005], col: COL.bin },
    { p: [0, Cy + 0.045], col: COL.ceil },
  ];
  const loftSeg = (a: P2, b: P2, col: number, za: number, zb: number, sd: number) => {
    const A: [number, number, number] = [sd * a[0], a[1], za], B: [number, number, number] = [sd * b[0], b[1], za];
    const C2: [number, number, number] = [sd * b[0], b[1], zb], D: [number, number, number] = [sd * a[0], a[1], zb];
    // normal faces the cabin interior
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const tan = [b[0] - a[0], b[1] - a[1]];
    let nx = -tan[1], ny = tan[0];
    if (nx * (0 - mid[0]) + ny * (0.3 - mid[1]) < 0) { nx = -nx; ny = -ny; }
    // Long thin quads (the cabin is 25-50 m) crack near the camera (clipping / interpolation of huge triangles): tile them.
    const n = Math.max(1, Math.ceil((zb - za) / 0.9));
    for (let i = 0; i < n; i++) {
      const t0 = za + (zb - za) * i / n, t1 = za + (zb - za) * (i + 1) / n;
      shell.quad([A[0], A[1], t0], [B[0], B[1], t0], [B[0], B[1], t1], [A[0], A[1], t1], col, [sd * nx, ny, 0], 1);
    }
  };
  // wall rows 0->1, 1->2 and 3->4 run the full length; the window band (row 2->3) is cut per window below
  for (const sd of [-1, 1]) {
    loftSeg(prof[0].p, prof[1].p, prof[0].col, z0, z1, sd);
    loftSeg(prof[1].p, prof[2].p, prof[1].col, z0, z1, sd);
    loftSeg(prof[3].p, prof[4].p, prof[3].col, z0, z1, sd);
    for (let i = 0; i + 1 < binProf.length; i++) loftSeg(binProf[i].p, binProf[i + 1].p, binProf[i + 1].col, z0, z1, sd);
  }
  // ceiling centre strip: from the mirrored bin edge
  // (covered by the last bin segments meeting at x=0)

  // ---- window band: solid wall segments between windows + one ring per window ---------------------------------------------
  const cw = win.w + 0.17;
  interface Cell { z: number; sd: -1 | 1; idx: number }
  const cells: Cell[] = [];
  const winSorted = [...layout.windows].sort((a, b) => a.z - b.z);
  winSorted.forEach((w) => cells.push({ z: w.z, sd: w.side, idx: -1 }));
  const wallPt = (sd: number, y: number, z: number, out = 0): [number, number, number] => [sd * (xwall(y) + out), y, z];
  const nIn = (sd: number, y: number): [number, number, number] => { const x = xwall(y); return [-sd * x / R, -y / R, 0]; };
  const r = Math.min(0.085, win.w * 0.32);
  for (const sd of [-1, 1] as const) {
    const mine = cells.filter((c) => c.sd === sd).sort((a, b) => a.z - b.z);
    // gap fill
    // The wall is an arc, so the straight edge of a gap quad would sit inside the arc points of the window ring (up to ~2 cm: a see-through
    // crack). Split the gap quads at the same heights as the ring's outer vertices so the shared edges match exactly.
    const bandYs = [ya, sill + r, wTop - r, yb];
    const solid = (za: number, zb: number) => {
      if (zb - za < 1e-3) return;
      for (let k = 0; k + 1 < bandYs.length; k++) shell.quad(wallPt(sd, bandYs[k], za), wallPt(sd, bandYs[k], zb), wallPt(sd, bandYs[k + 1], zb), wallPt(sd, bandYs[k + 1], za), COL.wall, nIn(sd, (bandYs[k] + bandYs[k + 1]) / 2));
    };
    let zc = z0;
    for (const c of mine) { solid(zc, c.z - cw / 2); zc = c.z + cw / 2; }
    solid(zc, z1);
    for (const c of mine) {
      const zl = c.z - win.w / 2, zr = c.z + win.w / 2, zo0 = c.z - cw / 2, zo1 = c.z + cw / 2;
      const n = nIn(sd, (sill + wTop) / 2);
      const H: [number, number][] = [[zl + r, sill], [zr - r, sill], [zr, sill + r], [zr, wTop - r], [zr - r, wTop], [zl + r, wTop], [zl, wTop - r], [zl, sill + r]];
      const O: [number, number][] = [[zl + r, ya], [zr - r, ya], [zo1, sill + r], [zo1, wTop - r], [zr - r, yb], [zl + r, yb], [zo0, wTop - r], [zo0, sill + r]];
      for (let i = 0; i < 8; i++) {
        const j = (i + 1) % 8;
        shell.quad(wallPt(sd, H[i][1], H[i][0]), wallPt(sd, H[j][1], H[j][0]), wallPt(sd, O[j][1], O[j][0]), wallPt(sd, O[i][1], O[i][0]), COL.wall, n);
      }
      // corner triangles
      shell.poly([wallPt(sd, ya, zr - r), wallPt(sd, ya, zo1), wallPt(sd, sill + r, zo1)], COL.wall, n);
      shell.poly([wallPt(sd, wTop - r, zo1), wallPt(sd, yb, zo1), wallPt(sd, yb, zr - r)], COL.wall, n);
      shell.poly([wallPt(sd, yb, zl + r), wallPt(sd, yb, zo0), wallPt(sd, wTop - r, zo0)], COL.wall, n);
      shell.poly([wallPt(sd, sill + r, zo0), wallPt(sd, ya, zo0), wallPt(sd, ya, zl + r)], COL.wall, n);
      // reveal (recess toward the outside)
      const depth = 0.075;
      for (let i = 0; i < 8; i++) {
        const j = (i + 1) % 8;
        const cxm = (H[i][0] + H[j][0]) / 2 - c.z, cym = (H[i][1] + H[j][1]) / 2 - (sill + wTop) / 2;
        const nn: [number, number, number] = [0, -cym, -cxm];
        shell.quad(wallPt(sd, H[i][1], H[i][0]), wallPt(sd, H[i][1], H[i][0], depth), wallPt(sd, H[j][1], H[j][0], depth), wallPt(sd, H[j][1], H[j][0]), COL.reveal, nn);
      }
    }
  }

  // ---- end bulkheads (closed cross-section) + front door -------------------------------------------------------------------
  const ring: P2[] = [];
  for (const sd of [1]) {
    ring.push([sd * prof[0].p[0], prof[0].p[1]]);
    for (const q of [prof[1], prof[2], prof[3], prof[4]]) ring.push([sd * q.p[0], q.p[1]]);
    for (const q of binProf.slice(1)) ring.push([sd * q.p[0], q.p[1]]);
  }
  const ringAll: P2[] = [...ring.slice(0, ring.length), ...ring.slice(0, ring.length - 1).reverse().map((p): P2 => [-p[0], p[1]])];
  const cap = (z: number, nz: number, col: number) => {
    const c: [number, number, number] = [0, F + 0.9, z];
    for (let i = 0; i + 1 < ringAll.length; i++) shell.poly([c, [ringAll[i][0], ringAll[i][1], z], [ringAll[i + 1][0], ringAll[i + 1][1], z]], col, [0, 0, nz]);
    shell.poly([c, [ringAll[ringAll.length - 1][0], ringAll[ringAll.length - 1][1], z], [ringAll[0][0], ringAll[0][1], z]], col, [0, 0, nz]);
  };
  cap(z0 + 0.0, 1, COL.wall);   // forward bulkhead, seen from inside the cabin (faces aft)
  cap(z1, -1, COL.wall);
  // cockpit door in the forward bulkhead (cabin side)
  {
    const dz = z0 + 0.01;
    shell.box(0.84, 1.9, 0.03, COL.galleyDark, { pos: [0, F + 0.95, dz + 0.012] });
    shell.box(0.74, 1.8, 0.02, 0x8c9096, { pos: [0, F + 0.95, dz + 0.03] });
    metal.box(0.03, 0.1, 0.02, 0xc8ccd2, { pos: [0.28, F + 0.95, dz + 0.05] });
    lit.box(0.04, 0.02, 0.006, 0x44ff88, { pos: [0.28, F + 1.12, dz + 0.045] });
  }

  // ---- floor + carpet -----------------------------------------------------------------------------------------------------------
  const xf = xwall(F);
  const nFloor = Math.max(1, Math.ceil((z1 - z0) / 1.5));
  const fz = (i: number) => z0 + (z1 - z0) * i / nFloor;
  for (let i = 0; i < nFloor; i++) carpet.quad([-xf, F, fz(i)], [xf, F, fz(i)], [xf, F, fz(i + 1)], [-xf, F, fz(i + 1)], COL.carpetSeat, [0, 1, 0], 2);
  for (const ax of layout.aisleXs) {
    const hw = spec.cabin.aisleW / 2;
    for (let i = 0; i < nFloor; i++) carpet.quad([ax - hw, F + 0.002, fz(i)], [ax + hw, F + 0.002, fz(i)], [ax + hw, F + 0.002, fz(i + 1)], [ax - hw, F + 0.002, fz(i + 1)], COL.carpetAisle, [0, 1, 0], 2);
    // aisle edge lights
    for (const r of layout.rows) for (const e of [-1, 1]) floorLit.box(0.012, 0.01, 0.12, 0xffd8a0, { pos: [ax + e * (hw + 0.005), F + 0.012, r.z + 0.0] });
  }

  // ---- ceiling light strips + PSU + signs ---------------------------------------------------------------------------------------
  for (const sd of [-1, 1]) {
    for (let z = z0 + 0.6; z < z1 - 1.0; z += 1.3) lit.box(0.035, 0.012, 1.0, 0xfff1da, { pos: [sd * (xIn - 0.012), yBin - 0.005, z + 0.5] });
  }
  for (let z = z0 + 1.0; z < z1 - 1.5; z += 2.6) lit.box(0.22, 0.01, 0.7, 0xf6f3ec, { pos: [0, Cy + 0.04, z + 0.35] });
  for (const rw of layout.rows) {
    for (const sd of [-1, 1]) {
      const ws = rw.seatXs.filter((x) => Math.sign(x) === sd);
      if (!ws.length) continue;
      const cx = sd * (xIn - 0.03);
      shell.box(0.08, 0.03, 0.34, 0xc9c5bb, { pos: [cx, yBin - 0.012, rw.z] });
      lit.box(0.015, 0.006, 0.02, 0x77ddff, { pos: [cx - sd * 0.02, yBin - 0.029, rw.z - 0.06] });
      lit.box(0.015, 0.006, 0.02, 0xffdd88, { pos: [cx + sd * 0.01, yBin - 0.029, rw.z + 0.06] });
    }
    // bin hatch seams
    for (const sd of [-1, 1]) shell.quad([sd * (xIn - 0.041), yBin + 0.06, rw.z - rw.pitch / 2], [sd * (xIn - 0.041), yBin + 0.06, rw.z - rw.pitch / 2 + 0.008], [sd * (xIn - 0.041), Cy - 0.13, rw.z - rw.pitch / 2 + 0.008], [sd * (xIn - 0.041), Cy - 0.13, rw.z - rw.pitch / 2], 0x4b4a47, [-sd, 0, 0]);
  }
  // PA/seat-belt sign boxes over the aisle at the zone ends
  for (const zn of layout.zones) {
    lit.box(0.3, 0.06, 0.05, 0xdcdcd0, { pos: [0, Cy - 0.02, zn.z0 + 0.4] });
    labels.put('FASTEN SEAT BELT', [0, Cy - 0.02, zn.z0 + 0.4 - 0.026], 0.032, { right: [1, 0, 0], up: [0, 1, 0] }, 0x203040);
  }

  // ---- modules: galleys, lavatories, doors, closets ------------------------------------------------------------------------------
  const modH = spec.cabin.binBottom - 0.02;
  const depthMod = id === 'kestrel-t70' ? 0.82 : 1.05;
  const xOuter = xwall(F);
  const addBox = (b: Batch, x0: number, x1: number, y0: number, y1: number, za: number, zb: number, col: number) => b.box(Math.abs(x1 - x0), y1 - y0, zb - za, col, { pos: [(x0 + x1) / 2, (y0 + y1) / 2, (za + zb) / 2] });
  const galley = (sd: number, za: number, zb: number) => {
    const xi = sd * (xwall(F + 1.0) - depthMod);
    addBox(shell, sd * xOuter, xi, F, F + modH, za, zb, COL.galley);
    // counter + panels
    addBox(metal, sd * (xOuter), xi - sd * 0.03, F + 0.9, F + 0.94, za + 0.02, zb - 0.02, 0xb4b8bd);
    for (let k = 0; k < 4; k++) shell.box(0.01, 0.012, zb - za - 0.1, COL.galleyDark, { pos: [xi - sd * 0.006, F + 0.2 + k * 0.38, (za + zb) / 2] });
    for (let k = 0; k < Math.floor((zb - za) / 0.34); k++) shell.box(0.012, modH - 0.1, 0.008, COL.galleyDark, { pos: [xi - sd * 0.006, F + modH / 2, za + 0.17 + k * 0.34] });
    // handles + lit hot-cup indicator
    for (let k = 0; k < Math.floor((zb - za) / 0.34); k++) metal.box(0.02, 0.1, 0.012, 0x5a5e64, { pos: [xi - sd * 0.02, F + 0.6, za + 0.17 + k * 0.34 + 0.12] });
    lit.box(0.012, 0.02, 0.05, 0x55dd88, { pos: [xi - sd * 0.008, F + 1.12, (za + zb) / 2] });
    metal.cyl(0.05, 0.05, 0.22, 10, 0x2a2c30, { pos: [sd * (xi * 0 + (Math.abs(xi) + 0.2)), F + 1.04, (za + zb) / 2] });
  };
  const lav = (sd: number, za: number, zb: number) => {
    const xi = sd * (xwall(F + 1.0) - depthMod + 0.1);
    addBox(shell, sd * xOuter, xi, F, F + modH, za, zb, COL.door);
    shell.box(0.012, modH - 0.15, zb - za - 0.14, 0xe6e2d8, { pos: [xi - sd * 0.006, F + modH / 2 - 0.02, (za + zb) / 2] });
    metal.box(0.02, 0.05, 0.1, 0x6b7076, { pos: [xi - sd * 0.014, F + 0.98, za + 0.18] });
    lit.box(0.012, 0.05, 0.1, 0x2cd05d, { pos: [xi - sd * 0.016, F + 1.3, za + 0.18] });
    labels.put('LAV', [xi - sd * 0.011, F + 1.58, (za + zb) / 2], 0.07, { right: [0, 0, sd], up: [0, 1, 0] }, 0x38404a);
  };
  const doorMod = (sd: number, za: number, zb: number) => {
    const xi = sd * (xwall(F + 1.0) - 0.035);
    const zm = (za + zb) / 2, dw = Math.min(1.0, zb - za - 0.1);
    addBox(shell, sd * xOuter, xi, F, F + modH, za, zb, COL.wall);
    shell.box(0.04, 1.85, dw + 0.14, 0x9a968c, { pos: [xi - sd * 0.01, F + 0.92, zm] });
    shell.box(0.03, 1.78, dw, 0xd3cfc4, { pos: [xi - sd * 0.028, F + 0.9, zm] });
    metal.box(0.03, 0.04, 0.2, 0x6b7076, { pos: [xi - sd * 0.05, F + 1.0, zm + dw * 0.3] });
    lit.box(0.012, 0.09, 0.26, 0xff3a2c, { pos: [xi - sd * 0.04, F + 2.0, zm] });
    labels.put('EXIT', [xi - sd * 0.047, F + 2.0, zm], 0.065, { right: [0, 0, sd], up: [0, 1, 0] }, 0xffffff);
    // door window
    shell.box(0.01, 0.30, 0.20, 0x1a1c20, { pos: [xi - sd * 0.047, F + 1.45, zm - dw * 0.3] });
  };
  const closet = (sd: number, za: number, zb: number) => {
    const xi = sd * (xwall(F + 1.0) - 0.7);
    addBox(shell, sd * xOuter, xi, F, F + modH, za, zb, COL.door);
    shell.box(0.012, modH - 0.2, zb - za - 0.12, 0xcfcabf, { pos: [xi - sd * 0.006, F + modH / 2, (za + zb) / 2] });
    metal.box(0.02, 0.18, 0.02, 0x6b7076, { pos: [xi - sd * 0.016, F + 1.0, zb - 0.15] });
  };
  const place = (zone: Zone) => {
    const len = zone.z1 - zone.z0;
    if (zone.kind === 'front') {
      doorMod(-1, zone.z0, zone.z0 + Math.min(1.7, len * 0.55)); closet(-1, zone.z0 + Math.min(1.7, len * 0.55), zone.z1);
      galley(1, zone.z0, zone.z1);
    } else if (zone.kind === 'mid') {
      const t = len / 3;
      lav(-1, zone.z0, zone.z0 + t); doorMod(-1, zone.z0 + t, zone.z0 + 2 * t); lav(-1, zone.z0 + 2 * t, zone.z1);
      galley(1, zone.z0, zone.z0 + t); doorMod(1, zone.z0 + t, zone.z0 + 2 * t); galley(1, zone.z0 + 2 * t, zone.z1);
    } else if (zone.kind === 'aft') {
      const lw = Math.min(1.25, len / 2.6);
      lav(-1, zone.z0, zone.z0 + lw); lav(-1, zone.z0 + lw, zone.z0 + 2 * lw); closet(-1, zone.z0 + 2 * lw, zone.z1);
      galley(1, zone.z0, zone.z1 - 0.4);
    }
  };
  layout.zones.forEach((z) => place(z));

  // ---- curtains ---------------------------------------------------------------------------------------------------------------
  const curtain = (z: number, col: number, gapHalf: number) => {
    const xe = xwall(F + 1.2) - 0.02, yT = F + modH + 0.0, yB = F + 0.18;
    for (const sd of [-1, 1]) {
      const xa = sd * (gapHalf), xb = sd * xe;
      const n = 12;
      for (let i = 0; i < n; i++) {
        const t0 = i / n, t1 = (i + 1) / n;
        const f0 = Math.sin(t0 * Math.PI * 9) * 0.03, f1 = Math.sin(t1 * Math.PI * 9) * 0.03;
        const sh = 0.86 + 0.14 * Math.sin((i + 0.5) * 1.7);
        const c = new Color(col).multiplyScalar(sh).getHex();
        curtains.quad([xa + (xb - xa) * t0, yB, z + f0], [xa + (xb - xa) * t1, yB, z + f1], [xa + (xb - xa) * t1, yT, z + f1], [xa + (xb - xa) * t0, yT, z + f0], c, [0, 0, 1]);
        curtains.quad([xa + (xb - xa) * t0, yB, z + f0], [xa + (xb - xa) * t0, yT, z + f0], [xa + (xb - xa) * t1, yT, z + f1], [xa + (xb - xa) * t1, yB, z + f1], c, [0, 0, -1]);
      }
      metal.box(Math.abs(xb - xa), 0.02, 0.02, 0xb0b4ba, { pos: [(xa + xb) / 2, yT + 0.01, z] });
    }
  };
  for (const zn of layout.zones) {
    if (zn.kind === 'mid' && zn.index === 2) curtain(zn.z1 - 0.1, COL.curtainPrem, spec.cabin.aisleW / 2 + 0.35);
    if (zn.kind === 'aft') curtain(zn.z0 + 0.15, COL.curtain, spec.cabin.aisleW / 2 + 0.3);
  }

  // ---- seats (instanced) --------------------------------------------------------------------------------------------------------------
  const seatGeo = (cls: 'eco' | 'prem') => {
    const b = new Batch();
    const prem = cls === 'prem';
    const cloth = prem ? COL.seatPrem : COL.seatEco;
    const w = 0.46;
    b.chamfer(w, 0.10, prem ? 0.54 : 0.46, 0.035, cloth, { pos: [0, 0.40, prem ? -0.03 : 0] });
    b.chamfer(w, prem ? 0.62 : 0.52, 0.10, 0.04, cloth, { pos: [0, prem ? 0.77 : 0.73, 0.24], rot: [0.10, 0, 0] });
    b.chamfer(prem ? 0.38 : 0.30, 0.17, 0.075, 0.03, prem ? 0xd8c4b8 : COL.seatHead, { pos: [0, prem ? 1.17 : 1.07, 0.275], rot: [0.12, 0, 0] });
    if (prem) for (const e of [-1, 1]) b.box(0.06, 0.15, 0.10, cloth, { pos: [e * 0.19, 1.12, 0.25], rot: [0.12, 0, 0] });
    for (const e of [-1, 1]) b.box(0.035, 0.36, 0.30, COL.seatFrame, { pos: [e * 0.19, 0.18, 0.08] });
    for (const e of [-1, 1]) b.box(0.045, 0.04, 0.36, COL.arm, { pos: [e * 0.245, 0.60, 0.06] });
    b.box(0.31, 0.21, 0.012, COL.tray, { pos: [0, 0.76, 0.318], rot: [0.10, 0, 0] });
    b.box(0.29, 0.09, 0.018, 0x26282c, { pos: [0, 0.50, 0.33], rot: [0.10, 0, 0] });
    return b.toGeometry();
  };
  const geoEco = seatGeo('eco'), geoPrem = seatGeo('prem');
  const seatMat = L.standard({ roughness: 0.92, vertexColors: true, envMapIntensity: 0.3 });
  const mk = (cls: 'eco' | 'prem', geo: ReturnType<typeof seatGeo>) => {
    const seats = layout.seats.filter((s) => s.cls === cls);
    const im = new InstancedMesh(geo, seatMat, Math.max(1, seats.length));
    im.name = `seats-${cls}`; im.count = seats.length;
    const m = new Matrix4(), q = new Quaternion(), sc = new Vector3(), p = new Vector3();
    seats.forEach((s, i) => { p.set(s.x, F, s.z); sc.set(s.width / 0.5 + 0.02, 1, 1); m.compose(p, q, sc); im.setMatrixAt(i, m); });
    im.instanceMatrix.needsUpdate = true; im.castShadow = false; im.receiveShadow = true;
    im.computeBoundingSphere();
    return im;
  };
  const seatMeshes = [mk('eco', geoEco), mk('prem', geoPrem)].filter((m) => m.count > 0);

  // ---- window shades (instanced) -------------------------------------------------------------------------------------------------------
  const shadeGeo = new PlaneGeometry(1, 1).translate(0, -0.5, 0).rotateY(Math.PI / 2);
  const shadeMat = L.standard({ color: 0xe8e2d4, roughness: 0.95, vertexColors: false, side: DoubleSide, envMapIntensity: 0.3 });
  const shades = new InstancedMesh(shadeGeo, shadeMat, Math.max(1, winSorted.length));
  shades.name = 'window-shades'; shades.count = winSorted.length;
  const shadeInfo: { z: number; sd: number; closure: number }[] = [];
  {
    let seed = 5; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    winSorted.forEach((w, i) => {
      const t = rnd();
      shadeInfo.push({ z: w.z, sd: w.side, closure: t < 0.52 ? 0 : t < 0.72 ? 0.4 + rnd() * 0.25 : t < 0.88 ? 0.9 : 1 });
      shades.setColorAt(i, new Color().setHSL(0.1, 0.1, 0.78 + rnd() * 0.15));
    });
  }
  const mShade = new Matrix4(), qShade = new Quaternion(), pShade = new Vector3(), sShade = new Vector3();
  const nIdx = new Map<string, number>();
  winSorted.forEach((w, i) => nIdx.set(`${w.side}:${w.z.toFixed(3)}`, i));
  function setShadeClosure(i: number, closure: number) {
    const si = shadeInfo[i]; if (!si) return;
    si.closure = Math.min(1, Math.max(0, closure));
    const y = wTop + 0.012, x = xwall(y) - 0.012;
    const nx = si.sd < 0 ? x / R : -x / R, ny = -y / R;
    const gamma = Math.atan2(ny, nx);
    qShade.setFromAxisAngle(new Vector3(0, 0, 1), gamma);
    pShade.set(si.sd * x, y, si.z);
    // a closed shade covers the whole window; stays visible a little even when "open" (the pull tab)
    const h = Math.max(0.035, si.closure * (win.h + 0.03));
    sShade.set(1, h, win.w + 0.03);
    mShade.compose(pShade, qShade, sShade);
    shades.setMatrixAt(i, mShade); shades.instanceMatrix.needsUpdate = true;
  }
  shadeInfo.forEach((_, i) => setShadeClosure(i, shadeInfo[i].closure));
  shades.frustumCulled = false; shades.receiveShadow = false;

  // ---- finalise -----------------------------------------------------------------------------------------------------------------
  const carpetTex = carpetTexture();
  if (carpetTex) L.trackTexture(carpetTex);
  const carpetMat = L.standard({ roughness: 1, vertexColors: true, map: carpetTex, envMapIntensity: 0.2 });
  const labelMat = L.emissive({ color: 0xffffff, base: 0.9, kind: 'sign', vertexColors: true, map: labels.atlas.texture, alphaTest: 0.35 });
  labels.atlas.finish();
  if (labels.atlas.texture) L.trackTexture(labels.atlas.texture);
  const litMat = L.emissive({ color: 0xffffff, base: 1.0, kind: 'cabin', vertexColors: true });
  const floorMat = L.emissive({ color: 0xffffff, base: 0.9, kind: 'floor', vertexColors: true });
  const curtainMat = L.standard({ roughness: 1, vertexColors: true, side: DoubleSide, envMapIntensity: 0.2 });
  const parts: Mesh[] = [
    shell.build(M.matte, 'cabin-shell', { cast: true }),
    carpet.build(carpetMat, 'cabin-floor'),
    metal.build(M.metal, 'cabin-metal'),
    lit.build(litMat, 'cabin-lights', { receive: false }),
    floorLit.build(floorMat, 'cabin-floor-lights', { receive: false }),
    curtains.build(curtainMat, 'cabin-curtains'),
  ];
  if (!labels.batch.empty && labels.atlas.texture) parts.push(labels.batch.build(labelMat, 'cabin-labels', { receive: false }));
  parts.forEach((m) => group.add(m));
  seatMeshes.forEach((m) => group.add(m));
  group.add(shades);
  void fabricB; void M.fabric; void M.semi;

  return {
    group, layout, windowCount: winSorted.length, seatCount: layout.seats.length, shades, setShadeClosure,
    windowIndexNearest(side, z) {
      let best = -1, bd = 1e9;
      shadeInfo.forEach((s, i) => { if (s.sd === side && Math.abs(s.z - z) < bd) { bd = Math.abs(s.z - z); best = i; } });
      return best;
    },
    stats() {
      let meshes = 0, tris = 0;
      group.traverse((o) => {
        const m = o as Mesh; if (!m.isMesh) return; meshes++;
        const g = m.geometry; const n = g.index ? g.index.count / 3 : g.getAttribute('position').count / 3;
        tris += n * ((m as unknown as InstancedMesh).isInstancedMesh ? (m as unknown as InstancedMesh).count : 1);
      });
      return { meshes, triangles: tris };
    },
  };
}
