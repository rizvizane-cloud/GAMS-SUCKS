/**
 * Procedural airliner flight deck (generic modern glass cockpit): opaque inner shell with windscreen + side-window openings,
 * glareshield + FCU, main panel with the catalog displays as real meshes, overhead panel, centre pedestal with moving thrust /
 * flap / speedbrake levers, gear lever + lights, sidesticks or yokes, rudder pedals, seats, jumpseat, door and small details.
 * Everything is generated from equations; nothing is copied from a real aircraft.
 */
import {
  CanvasTexture, Color, Group, Material, Mesh, MeshBasicMaterial, Object3D, PlaneGeometry, SRGBColorSpace, Texture, Vector3,
} from 'three';
import type { AircraftState, ControlInputs } from '../../../contract';
import { SCREEN_ASPECT, type ScreenName } from '../../../aircraft/catalog';
import { Batch, xfMatrix } from './batch';
import { InteriorLighting, hasDOM } from './materials';
import { Labels, type LabelFrame } from './labels';
import {
  flapLeverAngle, gearAnnunciators, interiorSpec, num, pedalOffsets, screenSlots, sidestickAngles, speedbrakeAngle, throttleAngle, tillerValue, yokeMotion,
  type AirlinerId,
} from './layout';

export interface FlightDeckMats {
  matte: Material; semi: Material; gloss: Material; metal: Material; fabric: Material;
}

export interface FlightDeckRig {
  group: Group;
  screens: Partial<Record<ScreenName, Mesh>>;
  setScreenTexture(name: ScreenName, tex: Texture): void;
  update(c: ControlInputs, s: AircraftState, dt: number): void;
  captainEye: Vector3; foEye: Vector3; jumpseat: Vector3;
  /** Number of mesh draw calls this deck adds (for budgeting/tests). */
  stats(): { meshes: number };
}

type V3t = [number, number, number];
const C = {
  wall: 0x80838a, wallLow: 0x5d6067, ceil: 0xa9abaf, floor: 0x3b3f46, trim: 0x4b4f56, dark: 0x30343a, glare: 0x25272c, panel: 0x3a3e45,
  metal: 0xb4b8bd, metalDark: 0x5c6066, seat: 0x3d4047, seatAcc: 0x8a5a3c, red: 0xb8221c, amber: 0xe8a020, green: 0x2ec76a, white: 0xe8e8e0, blue: 0x3a8bd8,
};

export function buildFlightDeck(id: AirlinerId, L: InteriorLighting, M: FlightDeckMats): FlightDeckRig {
  const spec = interiorSpec(id);
  const info = spec.info;
  const eyeC = info.eyePoint, eyeF = info.firstOfficerEye ?? { x: -info.eyePoint.x, y: info.eyePoint.y, z: info.eyePoint.z };
  const ex = Math.abs(eyeC.x), ey = eyeC.y, ez = eyeC.z;
  const F = spec.floorY, Cy = spec.ceilY, W = spec.deck.halfW, zR = spec.deck.zRear;
  const S = spec.deck.screenS;
  const group = new Group(); group.name = 'flightdeck';

  // ---- key datum lines (all relative to the eye) -------------------------------------------------------------------
  const yg = ey - 0.15;                          // glareshield top
  const zGf = ez - 1.10;                         // windscreen base (glareshield far edge)
  const yTop = Math.min(ey + 0.68, Cy - 0.14);   // windscreen top edge
  const zTop = ez - 0.80;
  const zFW = ez - 1.10;                         // front wall
  const yJ = Math.min(ey + 0.48, yTop - 0.12);   // wall joint (lower/upper)
  const zHdr = ez - 0.20;                        // where the roof starts to slope into the header
  const xw = (y: number) => (y <= yJ ? W - 0.12 * (yJ - y) / (yJ - F) : W - 0.20 * (y - yJ) / (Cy - yJ));
  const tau = 0.30;                              // main panel tilt
  const cpY = ey - 0.50, cpZ = ez - 0.74;
  const cs = Math.cos(tau), sn = Math.sin(tau);
  const PV = (x: number, v: number, d = 0): V3t => [x, cpY + v * cs + d * sn, cpZ - v * sn + d * cs];
  const PF: LabelFrame = { right: [1, 0, 0], up: [0, cs, -sn] };
  const PN: V3t = [0, sn, cs];
  const pedTop = ey - 0.42;
  const deskTop = ey - 0.42;

  const shell = new Batch(), trim = new Batch(), dark = new Batch(), metal = new Batch(), fabric = new Batch(), lit = new Batch();
  const labels = new Labels();

  // ---- SHELL -------------------------------------------------------------------------------------------------------
  const side = [-1, 1];
  // floor + carpet
  shell.quad([-(W - 0.12), F, zFW], [W - 0.12, F, zFW], [W - 0.12, F, zR], [-(W - 0.12), F, zR], C.floor, [0, 1, 0], 2);
  shell.quad([-(W - 0.12), F, zFW], [-(W - 0.12), F, zR], [W - 0.12, F, zR], [W - 0.12, F, zFW], C.floor, [0, 1, 0], 2);
  // roof + header
  const xc = W - 0.20, xt = xw(yTop);
  shell.quad([-xc, Cy, zR], [xc, Cy, zR], [xc, Cy, zHdr], [-xc, Cy, zHdr], C.ceil, [0, -1, 0]);
  shell.quad([-xc, Cy, zHdr], [xc, Cy, zHdr], [xt, yTop, zTop], [-xt, yTop, zTop], C.ceil, [0, -0.7, 0.7]);
  // front wall (below glareshield)
  shell.quad([-(W - 0.12), F, zFW], [W - 0.12, F, zFW], [W - 0.12, yg, zFW], [-(W - 0.12), yg, zFW], C.wallLow, [0, 0, 1]);
  // rear bulkhead (door wall)
  shell.quad([-(W - 0.12), F, zR], [W - 0.12, F, zR], [xw(yJ), yJ, zR], [-xw(yJ), yJ, zR], C.wall, [0, 0, -1]);
  shell.quad([-xw(yJ), yJ, zR], [xw(yJ), yJ, zR], [xc, Cy, zR], [-xc, Cy, zR], C.wall, [0, 0, -1]);

  // side walls with the side-window opening
  const hz0 = ez - 0.62, hz1 = ez + 0.38, hy0 = ey - 0.10, hy1 = ey + 0.40;       // opening (z, y)
  const zA = (y: number) => (y <= yg ? zFW : zGf + (zTop - zGf) * Math.min(1, (y - yg) / (yTop - yg)));
  for (const sd of side) {
    const P = (z: number, y: number): V3t => [sd * xw(y), y, z];
    const n: V3t = [-sd, 0, 0];
    const quadW = (pts: V3t[], col: number) => shell.poly(pts, col, n);
    // lower wall minus the window
    quadW([P(zFW, F), P(zR, F), P(zR, hy0), P(zFW, hy0)], C.wallLow);
    quadW([P(hz1, hy0), P(zR, hy0), P(zR, yJ), P(hz1, yJ)], C.wall);
    quadW([P(zA(hy0), hy0), P(hz0, hy0), P(hz0, yJ), P(zA(yJ), yJ)], C.wall);
    quadW([P(hz0, hy1), P(hz1, hy1), P(hz1, yJ), P(hz0, yJ)], C.wall);
    // upper wall
    quadW([P(zA(yJ), yJ), P(zR, yJ), P(zR, Cy), P(zHdr, Cy), P(zTop, yTop)], C.ceil);
    // frame around the opening + the sill (a recessed reveal toward the outside)
    const fr = 0.05;
    trim.beam([sd * xw(hy0), hy0, hz0], [sd * xw(hy0), hy0, hz1], 0.08, fr, C.trim, [1, 0, 0]);
    trim.beam([sd * xw(hy1), hy1, hz0], [sd * xw(hy1), hy1, hz1], 0.08, fr, C.trim, [1, 0, 0]);
    trim.beam([sd * xw(hy0), hy0, hz0], [sd * xw(hy1), hy1, hz0], 0.08, fr, C.trim, [1, 0, 0]);
    trim.beam([sd * xw(hy0), hy0, hz1], [sd * xw(hy1), hy1, hz1], 0.08, fr, C.trim, [1, 0, 0]);
    // wall-top trim + sill rail
    trim.beam([sd * xw(yJ), yJ, zR], [sd * xw(yJ), yJ, zA(yJ)], 0.05, 0.04, C.trim);
  }

  // ---- WINDSCREEN frame (the panes themselves are open: the world shows through) ----------------------------------------
  const post = (x0: number, x1: number, w: number) => trim.beam([x0, yg + 0.02, zGf], [x1, yTop, zTop], w, 0.06, C.dark, [1, 0, 0], 0.012);
  post(-xw(yg), -xw(yTop), 0.09); post(xw(yg), xw(yTop), 0.09);   // A-pillars
  post(0, 0, 0.05);                                                // centre post
  post(-xw(yg) * 0.52, -xw(yTop) * 0.52, 0.04); post(xw(yg) * 0.52, xw(yTop) * 0.52, 0.04);
  trim.beam([-xt, yTop, zTop], [xt, yTop, zTop], 0.07, 0.10, C.dark, [0, 1, 0], 0.015);                    // header beam
  dark.beam([-xt, yTop + 0.03, zTop + 0.06], [xt, yTop + 0.03, zTop + 0.06], 0.06, 0.05, C.glare);

  // ---- GLARESHIELD -------------------------------------------------------------------------------------------------
  const gl = W - 0.06;
  dark.chamfer(2 * gl, 0.075, zGf < 0 ? (ez - 0.78) - zGf : 0.32, 0.022, C.glare, { pos: [0, yg - 0.0375, (zGf + ez - 0.78) / 2], rot: [0.03, 0, 0] });

  // ---- MAIN PANEL ----------------------------------------------------------------------------------------------------
  const panelHalf = W - 0.13;
  trim.chamfer(2 * panelHalf, 0.70, 0.04, 0.012, C.panel, { pos: PV(0, -0.03, -0.02), rot: [-tau, 0, 0] });
  // kick panel / toe board + knee ledge
  
  const vBot = -0.36;
  const pb = PV(0, vBot, 0);
  trim.box(2 * panelHalf, 0.05, 0.50, C.panel, { pos: [0, pb[1] - 0.03, pb[2] - 0.19] });
  trim.box(2 * panelHalf, 0.40, 0.03, C.wallLow, { pos: [0, F + 0.20, zFW + 0.12] });

  const slots = screenSlots(spec, SCREEN_ASPECT);
  const screens: Partial<Record<ScreenName, Mesh>> = {};
  const glassB = new Batch();
  const screenMeshes: Mesh[] = [];
  const mkScreen = (name: ScreenName, x: number, v: number, w: number, h: number) => {
    // bezel + plate
    dark.chamfer(w + 0.03, h + 0.03, 0.02, 0.006, 0x0b0c0e, { pos: PV(x, v, 0.006), rot: [-tau, 0, 0] });
    const mat = L.emissive({ color: 0x05080b, base: 0.62, kind: 'screen' });
    const mesh = new Mesh(new PlaneGeometry(w, h), mat);
    mesh.name = `screen-${name}`;
    const p = PV(x, v, 0.0165);
    mesh.position.set(p[0], p[1], p[2]); mesh.rotation.x = -tau;
    group.add(mesh);
    screenMeshes.push(mesh);
    const gp = PV(x, v, 0.0185);
    glassB.quad([gp[0] - w / 2, gp[1] - h / 2 * cs, gp[2] + h / 2 * sn], [gp[0] + w / 2, gp[1] - h / 2 * cs, gp[2] + h / 2 * sn],
      [gp[0] + w / 2, gp[1] + h / 2 * cs, gp[2] - h / 2 * sn], [gp[0] - w / 2, gp[1] + h / 2 * cs, gp[2] - h / 2 * sn], 0xffffff, PN);
    return mesh;
  };
  for (const sl of slots) screens[sl.name] = mkScreen(sl.name, sl.x, sl.v, sl.w, sl.h);

  // standby instrument (decorative; also accepts a texture)
  const centreBottom = Math.min(...slots.filter((s) => s.name === 'eicas' || s.name === 'ecam').map((s) => s.v - s.h / 2), 0.0);
  const sbS = 0.105, sbV = centreBottom - 0.03 - sbS / 2 - 0.015;
  const standbyMesh = mkScreen('standby', 0, sbV, sbS, sbS);
  const standbyTex = hasDOM() ? drawStandby() : null;
  if (standbyTex) { L.trackTexture(standbyTex); const m = standbyMesh.material as MeshBasicMaterial; m.map = standbyTex; m.color.set(0xffffff); }
  const haveStandby = info.screens.includes('standby');
  if (haveStandby) screens.standby = standbyMesh;

  // blank-off / systems panels in the dead space (outboard of the PFDs, between ND and centre stack)
  const sw = (x: number, v: number, col: number, n = 1) => { for (let i = 0; i < n; i++) metal.box(0.012, 0.012, 0.02, col, { pos: PV(x + i * 0.028, v, 0.012), rot: [-tau, 0, 0] }); };
  const outer = ex + S / 2 + 0.035;
  for (const sd of side) {
    // outboard strip: switches + annunciators + clock
    const x0 = sd * (outer + 0.02), x1 = sd * (panelHalf - 0.03);
    const xm = (x0 + x1) / 2, wOut = Math.abs(x1 - x0);
    trim.chamfer(wOut, 0.52, 0.012, 0.004, 0x25282d, { pos: PV(xm, 0.02, 0.004), rot: [-tau, 0, 0] });
    for (let r = 0; r < 4; r++) for (let k = 0; k < Math.max(3, Math.floor(wOut / 0.05)); k++) {
      const x = xm - wOut / 2 + 0.03 + k * 0.045; if (x > xm + wOut / 2 - 0.02) break;
      const v = 0.18 - r * 0.07;
      const col = (r + k) % 5 === 0 ? C.amber : (r * 3 + k) % 4 === 0 ? C.green : C.white;
      if ((r + k) % 2 === 0) lit.box(0.026, 0.016, 0.006, col, { pos: PV(x, v, 0.012), rot: [-tau, 0, 0] });
      else metal.cyl(0.009, 0.009, 0.024, 8, C.metal, { pos: PV(x, v, 0.014), rot: [-tau + Math.PI / 2, 0, 0] });
    }
    // checklist holder + clock face
    trim.chamfer(0.15, 0.2, 0.015, 0.004, 0x1a1c20, { pos: PV(xm, -0.17, 0.012), rot: [-tau, 0, 0] });
    trim.box(0.13, 0.17, 0.004, 0xe9e6da, { pos: PV(xm, -0.17, 0.02), rot: [-tau, 0, 0] });
    for (let i = 0; i < 7; i++) trim.box(0.10, 0.004, 0.003, 0x55585e, { pos: PV(xm, -0.108 - i * 0.021, 0.0225), rot: [-tau, 0, 0] });
  }
  // centre column lower: autobrake/gear panel with gear lever
  const gearX = ex * 0.34, gearV0 = -0.20;
  trim.chamfer(0.36, 0.2, 0.012, 0.004, 0x25282d, { pos: PV(gearX, gearV0 - 0.02, 0.004), rot: [-tau, 0, 0] });
  dark.box(0.02, 0.16, 0.005, 0x050505, { pos: PV(gearX, gearV0 - 0.02, 0.012), rot: [-tau, 0, 0] });
  for (let i = 0; i < 5; i++) { sw(gearX - 0.17, gearV0 + 0.05 - i * 0.03, C.metal); }
  // centre console details: switches next to standby
  for (let i = 0; i < 6; i++) sw(-0.13 + i * 0.05, sbV, i % 3 === 0 ? C.amber : C.metal);
  for (const sd of side) {
    // master warning / caution lights at the glareshield ends
    const pz = ez - 0.78;
    lit.chamfer(0.05, 0.02, 0.04, 0.005, C.red, { pos: [sd * (ex + 0.28), yg + 0.012, pz - 0.06] });
    lit.chamfer(0.05, 0.02, 0.04, 0.005, C.amber, { pos: [sd * (ex + 0.36), yg + 0.012, pz - 0.05] });
    // autopilot / FD / A/THR buttons beside the FCU
  }

  // ---- FCU on the glareshield ----------------------------------------------------------------------------------------
  const phi = 0.92;
  const fcuW = spec.deck.screenS >= 0.2 ? 0.66 : 0.58, fcuH = fcuW / SCREEN_ASPECT.fcu;
  if (info.screens.includes('fcu')) {
    const fz = ez - 0.95, fy = yg + 0.012;
    // housing wedge
    trim.chamfer(fcuW + 0.30, 0.045, 0.27, 0.012, 0x14161a, { pos: [0, yg + 0.0, fz] });
    const fp = new Vector3(0, fy + 0.032, fz);
    const fcuMat = L.emissive({ color: 0x05080b, base: 0.62, kind: 'screen' });
    const fcu = new Mesh(new PlaneGeometry(fcuW, fcuH), fcuMat);
    fcu.name = 'screen-fcu'; fcu.position.copy(fp); fcu.rotation.x = -phi;
    group.add(fcu); screens.fcu = fcu; screenMeshes.push(fcu);
    dark.chamfer(fcuW + 0.02, fcuH + 0.02, 0.012, 0.004, 0x0a0b0d, { pos: [fp.x, fp.y - 0.0075 * Math.sin(phi), fp.z - 0.0075 * Math.cos(phi)], rot: [-phi, 0, 0] });
    const gN: V3t = [0, Math.sin(phi), Math.cos(phi)];
    const gy = Math.cos(phi) * fcuH / 2, gz = Math.sin(phi) * fcuH / 2;
    glassB.quad([-fcuW / 2, fp.y - gy + 0.003, fp.z + gz], [fcuW / 2, fp.y - gy + 0.003, fp.z + gz], [fcuW / 2, fp.y + gy + 0.003, fp.z - gz], [-fcuW / 2, fp.y + gy + 0.003, fp.z - gz], 0xffffff, gN);
    // knobs flanking the screen
    for (const sd of side) for (let i = 0; i < 2; i++) {
      const kx = sd * (fcuW / 2 + 0.05 + i * 0.07);
      metal.cyl(0.019, 0.021, 0.022, 14, 0x2a2c30, { pos: [kx, fy + 0.03, fz - 0.01], rot: [-phi + Math.PI / 2 - Math.PI / 2, 0, 0] });
      metal.box(0.004, 0.003, 0.02, C.white, { pos: [kx, fy + 0.043, fz - 0.01] });
      lit.box(0.03, 0.012, 0.02, i === 0 ? C.green : C.amber, { pos: [kx, fy + 0.026, fz + 0.06], rot: [-0.3, 0, 0] });
    }
    labels.put('FCU', [0, fy + 0.026, fz + 0.12], 0.016, { right: [1, 0, 0], up: [0, 0.2, -0.98] }, C.white);
  }

  // ---- PEDESTAL + thrust quadrant ------------------------------------------------------------------------------------------
  const pw = 0.19;
  dark.chamfer(2 * pw, pedTop - F, 1.2, 0.03, 0x25282d, { pos: [0, (pedTop + F) / 2 - 0.05, ez - 0.02] });
  trim.chamfer(2 * pw + 0.02, 0.06, 1.2, 0.02, 0x1b1d21, { pos: [0, pedTop - 0.03, ez - 0.02] });
  // CDU-style control panels (flat on the pedestal, front)
  const cduTex = hasDOM() ? drawCDU() : null;
  const cduMat = L.emissive({ color: cduTex ? 0xffffff : 0x05080b, base: 0.5, kind: 'screen', map: cduTex });
  if (cduTex) L.trackTexture(cduTex);
  const cduMeshes: Mesh[] = [];
  for (const sd of side) {
    const cx = sd * 0.085;
    dark.chamfer(0.15, 0.012, 0.25, 0.004, 0x0b0c0e, { pos: [cx, pedTop + 0.004, ez - 0.50], rot: [0.05, 0, 0] });
    const m = new Mesh(new PlaneGeometry(0.115, 0.085), cduMat);
    m.rotation.x = -Math.PI / 2 + 0.05; m.position.set(cx, pedTop + 0.0112, ez - 0.55); group.add(m); cduMeshes.push(m);
    for (let r = 0; r < 4; r++) for (let k = 0; k < 5; k++) metal.box(0.017, 0.007, 0.014, 0x2a2d32, { pos: [cx - 0.05 + k * 0.025, pedTop + 0.014, ez - 0.43 + r * 0.02] });
  }
  // radio / audio panel + switch rows (rear of the pedestal)
  for (let r = 0; r < 3; r++) for (let k = 0; k < 8; k++) {
    const x = -0.14 + k * 0.04;
    if ((r + k) % 3 === 0) metal.cyl(0.011, 0.012, 0.018, 12, 0x2a2c30, { pos: [x, pedTop + 0.012, ez + 0.20 + r * 0.06] });
    else lit.box(0.022, 0.006, 0.012, (r + k) % 4 === 0 ? C.green : C.white, { pos: [x, pedTop + 0.008, ez + 0.20 + r * 0.06] });
  }
  // lever slots
  const slot = (x: number, z0: number, z1: number) => dark.box(0.022, 0.004, z1 - z0, 0x020203, { pos: [x, pedTop + 0.002, (z0 + z1) / 2] });
  const levZ = ez - 0.10;
  slot(-0.025, ez - 0.22, ez + 0.02); slot(0.025, ez - 0.22, ez + 0.02);
  slot(-0.125, ez - 0.20, ez + 0.0); slot(0.125, ez - 0.20, ez + 0.0);
  // flap detent ladder
  const nDet = info.flapDetentsDeg.length;
  for (let i = 0; i < nDet; i++) {
    const t = i / (nDet - 1), z = ez - 0.17 + t * 0.19;
    metal.box(0.05, 0.003, 0.004, C.metal, { pos: [0.125, pedTop + 0.0025, z] });
    labels.put(String(info.flapDetentsDeg[i]), [0.163, pedTop + 0.004, z], 0.014, { right: [1, 0, 0], up: [0, 0, -1] }, C.white);
  }
  labels.put('FLAPS', [0.125, pedTop + 0.004, ez - 0.265], 0.017, { right: [1, 0, 0], up: [0, 0, -1] }, C.white);
  labels.put('SPD BRK', [-0.125, pedTop + 0.004, ez - 0.265], 0.017, { right: [1, 0, 0], up: [0, 0, -1] }, C.white);
  labels.put('THRUST', [0, pedTop + 0.004, ez - 0.265], 0.017, { right: [1, 0, 0], up: [0, 0, -1] }, C.white);
  labels.put('PARK BRK', [-0.115, pedTop + 0.004, ez + 0.455], 0.014, { right: [1, 0, 0], up: [0, 0, -1] }, C.white);
  labels.put('RADIO', [0, pedTop + 0.004, ez + 0.37], 0.014, { right: [1, 0, 0], up: [0, 0, -1] }, C.white);
  labels.put('AUDIO', [0, pedTop + 0.004, ez + 0.14], 0.014, { right: [1, 0, 0], up: [0, 0, -1] }, C.white);

  // moving parts ------------------------------------------------------------------------------------------------------------
  const moving: Object3D[] = [];
  const mkPivot = (name: string, pos: V3t, geo: Batch, mat: Material) => {
    const g = new Group(); g.name = name; g.position.set(...pos);
    const m = geo.build(mat, name + '-mesh', { cast: false, receive: true }); g.add(m); group.add(g); moving.push(g);
    return g;
  };
  const leverB = (len: number, colHandle: number, wide = 0.05) => {
    const b = new Batch();
    b.cyl(0.0085, 0.0085, len, 8, C.metal, { pos: [0, len / 2, 0] });
    b.chamfer(wide, 0.045, 0.07, 0.012, colHandle, { pos: [0, len + 0.02, -0.005] });
    b.box(wide - 0.012, 0.004, 0.02, 0x3a3c40, { pos: [0, len + 0.045, -0.02] });
    return b;
  };
  const thrust: Object3D[] = [];
  for (const sd of side) {
    const g = mkPivot('thrust-lever', [sd * 0.025, pedTop + 0.012, levZ], leverB(0.15, 0x1b1c1e, 0.04), M.semi);
    thrust.push(g);
  }
  const speedbrake = mkPivot('speedbrake-lever', [-0.125, pedTop + 0.012, levZ], leverB(0.12, 0x2a2c30, 0.036), M.semi);
  const flapLever = mkPivot('flap-lever', [0.125, pedTop + 0.012, levZ], leverB(0.12, 0x1b1c1e, 0.036), M.semi);
  // armed marker on speedbrake handle
  // parking brake (T handle), rear of pedestal
  const parkB = new Batch(); parkB.cyl(0.006, 0.006, 0.08, 8, C.metal, { pos: [0, 0.04, 0] }); parkB.chamfer(0.06, 0.02, 0.025, 0.008, C.red, { pos: [0, 0.09, 0] });
  const parkBrake = mkPivot('parking-brake', [-0.115, pedTop + 0.004, ez + 0.40], parkB, M.semi);
  // trim wheels on the pedestal flanks
  const trimWheels: Object3D[] = [];
  for (const sd of side) {
    const tw = new Batch();
    tw.cyl(0.085, 0.085, 0.03, 20, 0x15161a, { rot: [0, 0, Math.PI / 2] });
    tw.cyl(0.07, 0.07, 0.034, 20, 0x2b2d32, { rot: [0, 0, Math.PI / 2] });
    for (let i = 0; i < 10; i++) { const a = (i / 10) * Math.PI * 2; tw.box(0.034, 0.012, 0.016, C.white, { pos: [0, Math.sin(a) * 0.082, Math.cos(a) * 0.082], rot: [a, 0, 0] }); }
    trimWheels.push(mkPivot('trim-wheel', [sd * (pw + 0.004), pedTop - 0.12, ez + 0.02], tw, M.semi));
  }

  // ---- side desks, controls, seats ------------------------------------------------------------------------------------------
  const sticks: Object3D[] = [];
  const yokes: { col: Object3D; wheel: Object3D; z0: number }[] = [];
  const pedals: Object3D[] = [];   // [capL, capR, foL, foR]
  const seatPivot = ey - 0.78;     // cushion top y
  let tiller: Object3D | null = null;
  for (const sd of side) {
    const pex = sd < 0 ? eyeC.x : eyeF.x;
    // side desk + console
    const dxIn = pex + sd * 0.26, dxOut = sd * (W - 0.10);
    const dcx = (dxIn + dxOut) / 2, dw = Math.abs(dxOut - dxIn);
    dark.chamfer(dw, 0.05, 0.86, 0.015, 0x1f2125, { pos: [dcx, deskTop - 0.025, ez - 0.06] });
    dark.box(dw, deskTop - F - 0.05, 0.84, 0x2a2d32, { pos: [dcx, (deskTop - 0.05 + F) / 2, ez - 0.06] });
    // cup holder + small switches
    metal.cyl(0.04, 0.04, 0.02, 16, C.metalDark, { pos: [dcx, deskTop + 0.002, ez + 0.20] }, true);
    dark.cyl(0.036, 0.036, 0.006, 16, 0x050505, { pos: [dcx, deskTop - 0.004, ez + 0.20] });
    for (let k = 0; k < 4; k++) sw(dcx - 0.06 + k * 0.04, 0, C.metal);
    for (let k = 0; k < 4; k++) metal.box(0.012, 0.012, 0.02, k % 2 ? C.white : C.metal, { pos: [dcx - 0.06 + k * 0.04, deskTop + 0.008, ez + 0.02 - (k % 2) * 0.05] });
    // checklist / chart holder clipped to the wall
    trim.box(0.01, 0.20, 0.15, 0xe9e6da, { pos: [sd * (xw(deskTop + 0.2) - 0.012), deskTop + 0.2, ez + 0.14], rot: [0, 0, 0] });
    trim.box(0.014, 0.025, 0.07, 0x15161a, { pos: [sd * (xw(deskTop + 0.3) - 0.012), deskTop + 0.31, ez + 0.14] });

    if (spec.deck.sidestick) {
      const stx = sd * (Math.abs(pex) + 0.40), sty = deskTop + 0.002, stz = ez - 0.08;
      const sb = new Batch();
      sb.cyl(0.04, 0.058, 0.03, 14, 0x15161a, { pos: [0, 0.015, 0] });
      sb.cyl(0.016, 0.022, 0.07, 10, 0x2b2d32, { pos: [0, 0.062, 0] });
      sb.chamfer(0.042, 0.13, 0.056, 0.016, 0x181a1d, { pos: [sd * 0.002, 0.15, -0.012], rot: [-0.18, 0, sd * -0.1] });
      sb.box(0.012, 0.008, 0.01, C.red, { pos: [sd * -0.004, 0.2, -0.03] });
      sb.box(0.016, 0.012, 0.012, 0x4a4c50, { pos: [sd * 0.014, 0.17, -0.04] });
      const g = mkPivot(`sidestick-${sd < 0 ? 'L' : 'R'}`, [stx, sty, stz], sb, M.semi);
      sticks.push(g);
      // armrest pad
      fabric.chamfer(0.10, 0.04, 0.24, 0.012, C.seat, { pos: [stx - sd * 0.05, deskTop + 0.02, ez + 0.12] });
    } else {
      const col = new Group(); col.name = `yoke-${sd < 0 ? 'L' : 'R'}`; col.position.set(pex, ey - 0.60, ez - 0.74);
      const cb = new Batch();
      cb.cyl(0.026, 0.026, 0.40, 12, C.metal, { pos: [0, 0, 0.2], rot: [Math.PI / 2, 0, 0] });
      cb.cyl(0.045, 0.04, 0.10, 12, 0x15161a, { pos: [0, 0, 0.0], rot: [Math.PI / 2, 0, 0] });
      col.add(cb.build(M.semi, 'yoke-column')); group.add(col);
      const wh = new Group(); wh.position.set(0, 0.02, 0.40);
      const wb = new Batch();
      const R = 0.135;
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2, b = ((i + 1) / 24) * Math.PI * 2;
        const px = Math.cos(a) * R * 1.2, py = Math.sin(a) * R * 0.95, qx = Math.cos(b) * R * 1.2, qy = Math.sin(b) * R * 0.95;
        if (py < -R * 0.5 && Math.abs(px) < R * 0.5) continue;
        wb.beam([px, py, 0], [qx, qy, 0], 0.03, 0.032, 0x17181b, [0, 0, 1], 0.01);
      }
      wb.chamfer(0.07, 0.07, 0.05, 0.015, 0x25272b, { pos: [0, 0, 0] });
      wb.box(0.26, 0.026, 0.026, 0x17181b, { pos: [0, 0, 0] });
      wb.box(0.026, 0.14, 0.03, 0x17181b, { pos: [0, -0.07, 0] });
      wb.box(0.03, 0.012, 0.012, C.red, { pos: [sd * 0.14, 0.08, 0.018] });
      wh.add(wb.build(M.semi, 'yoke-wheel')); col.add(wh);
      yokes.push({ col, wheel: wh, z0: col.position.z });
    }

    // seats
    const sb2 = new Batch();
    seatBatch(sb2, sd);
    function seatBatch(b: Batch, _sd: number) {
      b.chamfer(0.50, 0.11, 0.52, 0.04, C.seat, { pos: [pex, seatPivot - 0.055, ez + 0.02], rot: [0.02, 0, 0] });
      b.chamfer(0.20, 0.30, 0.04, 0.01, C.seatAcc, { pos: [pex, seatPivot - 0.045, ez - 0.23] });   // accent roll
      b.chamfer(0.48, 0.66, 0.11, 0.045, C.seat, { pos: [pex, seatPivot + 0.34, ez + 0.28], rot: [0.20, 0, 0] });
      b.chamfer(0.24, 0.20, 0.09, 0.04, C.seat, { pos: [pex, seatPivot + 0.74, ez + 0.34], rot: [0.18, 0, 0] });
      for (const e of [-1, 1]) {
        b.chamfer(0.075, 0.05, 0.44, 0.015, C.seat, { pos: [pex + e * 0.275, seatPivot + 0.20, ez + 0.06] });
        b.chamfer(0.075, 0.18, 0.10, 0.02, C.seat, { pos: [pex + e * 0.24, seatPivot + 0.34, ez + 0.28], rot: [0.2, 0, 0] });
      }
      // pedestal base + rails
      b.chamfer(0.22, seatPivot + 0.11 - F - 0.04, 0.28, 0.03, 0x131416, { pos: [pex, (F + 0.04 + seatPivot - 0.11) / 2, ez + 0.04] });
      b.chamfer(0.36, 0.03, 0.60, 0.01, 0x1a1b1e, { pos: [pex, F + 0.025, ez + 0.02] });
    }
    group.add(sb2.build(M.fabric, `seat-${sd < 0 ? 'cap' : 'fo'}`, { cast: false }));

    // rudder pedals: two per pilot (left, right), pivot at the toe board
    for (const k of [-1, 1]) {
      const pg = new Group(); pg.name = `pedal-${sd < 0 ? 'cap' : 'fo'}-${k < 0 ? 'L' : 'R'}`;
      pg.position.set(pex + k * 0.12, F + 0.26, ez - 0.80);
      const pb2 = new Batch();
      pb2.chamfer(0.12, 0.17, 0.025, 0.008, 0x1b1c1f, { pos: [0, 0, 0], rot: [-0.55, 0, 0] });
      pb2.box(0.1, 0.012, 0.014, 0x5a5d62, { pos: [0, 0.02, 0.008], rot: [-0.55, 0, 0] });
      pb2.cyl(0.012, 0.012, 0.28, 8, C.metal, { pos: [0, 0.06, -0.12], rot: [Math.PI / 2 - 0.35, 0, 0] });
      pg.add(pb2.build(M.metal, 'pedal')); group.add(pg); pedals.push(pg);
    }
  }
  // tiller (captain)
  {
    const tb = new Batch();
    tb.cyl(0.012, 0.012, 0.07, 8, C.metal, { pos: [0, 0.035, 0] });
    tb.chamfer(0.12, 0.02, 0.026, 0.008, 0x15161a, { pos: [0, 0.075, 0] });
    tiller = mkPivot('tiller', [-(W - 0.20), deskTop + 0.002, ez - 0.30], tb, M.semi);
  }

  // ---- gear lever + lights + autobrake (panel-local) ---------------------------------------------------------------------------
  const gearPivot = new Group(); gearPivot.name = 'gear-lever';
  { const p = PV(gearX, gearV0 - 0.02, 0.012); gearPivot.position.set(p[0], p[1], p[2]); gearPivot.rotation.x = -tau; }
  const gb = new Batch();
  gb.cyl(0.007, 0.007, 0.05, 8, C.metal, { pos: [0, 0, 0.026], rot: [Math.PI / 2, 0, 0] });
  gb.cyl(0.03, 0.03, 0.02, 20, 0x1c1d20, { pos: [0, 0, 0.056], rot: [Math.PI / 2, 0, 0] });
  gb.cyl(0.024, 0.024, 0.022, 20, 0xb8b8b0, { pos: [0, 0, 0.058], rot: [Math.PI / 2, 0, 0] });
  gb.box(0.01, 0.036, 0.014, C.red, { pos: [0.0, 0.0, 0.07] });
  gearPivot.add(gb.build(M.semi, 'gear-lever-mesh')); group.add(gearPivot);
  const GEAR_V = 0.055; // half stroke
  const lightOff = L.emissive({ color: 0x151a17, base: 1, kind: 'panel' });
  const lightG = L.emissive({ color: 0x35ff85, base: 1.3, kind: 'sign' });
  const lightR = L.emissive({ color: 0xff3a22, base: 1.2, kind: 'sign' });
  const gearLights: Mesh[] = [];
  const glg = new PlaneGeometry(0.03, 0.03);
  [[-0.03, 0.03], [0.03, 0.03], [0, -0.01]].forEach(([dx, dv], i) => {
    dark.chamfer(0.042, 0.042, 0.012, 0.004, 0x070708, { pos: PV(gearX + 0.15 + dx, gearV0 + dv, 0.007), rot: [-tau, 0, 0] });
    const m = new Mesh(glg, lightOff); const p = PV(gearX + 0.15 + dx, gearV0 + dv, 0.0135);
    m.position.set(p[0], p[1], p[2]); m.rotation.x = -tau; m.name = `gear-light-${['L', 'R', 'N'][i]}`; group.add(m); gearLights.push(m);
  });
  const unlk = new Mesh(new PlaneGeometry(0.02, 0.014), lightOff);
  { const p = PV(gearX - 0.045, gearV0 - 0.02, 0.0135); unlk.position.set(p[0], p[1], p[2]); unlk.rotation.x = -tau; group.add(unlk); }
  labels.put('GEAR', PV(gearX, gearV0 + 0.065, 0.0125), 0.016, PF, C.white);
  labels.put('UP', PV(gearX + 0.035, gearV0 + 0.02, 0.0125), 0.012, PF, C.white);
  labels.put('DN', PV(gearX + 0.035, gearV0 - 0.06, 0.0125), 0.012, PF, C.white);
  labels.put('NOSE', PV(gearX + 0.15, gearV0 - 0.04, 0.0125), 0.011, PF, C.white);
  labels.put('L', PV(gearX + 0.12, gearV0 + 0.052, 0.0125), 0.011, PF, C.white);
  labels.put('R', PV(gearX + 0.18, gearV0 + 0.052, 0.0125), 0.011, PF, C.white);
  // standby + misc legends
  labels.put('STBY', PV(0, sbV + sbS / 2 + 0.014, 0.0125), 0.012, PF, C.white);
  const slotNames: Record<string, string> = { pfd1: 'PFD', nd1: 'ND', pfd2: 'PFD', nd2: 'ND', eicas: 'ENG', ecam: 'SYS' };
  for (const sl of slots) labels.put(slotNames[sl.name] ?? sl.name.toUpperCase(), PV(sl.x, sl.v + sl.h / 2 + 0.02, 0.0125), 0.012, PF, 0xa9b0b8);

  // ---- OVERHEAD PANEL ----------------------------------------------------------------------------------------------------------
  {
    const ow = Math.min(0.85, 2 * (W - 0.4)), oz0 = ez - 0.45, oz1 = ez + 0.75, oy = Cy - 0.01, od = 0.12;
    const ozc = (oz0 + oz1) / 2;
    trim.chamfer(ow, od, oz1 - oz0, 0.02, 0x1d2024, { pos: [0, oy - od / 2, ozc] });
    const fy = oy - od - 0.001;
    const OF: LabelFrame = { right: [1, 0, 0], up: [0, 0, -1] };
    const nCols = Math.max(4, Math.floor(ow / 0.075)), nRows = Math.floor((oz1 - oz0) / 0.11);
    const secName = ['ELEC', 'FUEL', 'HYD', 'AIR', 'ANTI ICE', 'LIGHTS', 'APU', 'FIRE', 'CABIN', 'NAV'];
    let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let r = 0; r < nRows; r++) for (let k = 0; k < nCols; k++) {
      const x = -ow / 2 + 0.05 + k * ((ow - 0.1) / Math.max(1, nCols - 1));
      const z = oz0 + 0.07 + r * 0.105;
      const q = (r * 7 + k * 3) % 5;
      if (q === 0) { metal.cyl(0.016, 0.018, 0.02, 12, 0x2b2d31, { pos: [x, fy - 0.01, z] }); metal.box(0.003, 0.004, 0.014, C.white, { pos: [x, fy - 0.021, z - 0.004] }); }
      else if (q === 1 || q === 2) { lit.box(0.032, 0.008, 0.026, [C.white, C.green, C.amber, C.blue][Math.floor(rnd() * 4)], { pos: [x, fy - 0.004, z] }); dark.box(0.038, 0.004, 0.032, 0x080808, { pos: [x, fy - 0.002, z] }); }
      else { metal.cyl(0.0055, 0.0055, 0.03, 8, C.metal, { pos: [x, fy - 0.014, z], rot: [0.5 * (rnd() > 0.5 ? 1 : -1), 0, 0] }); metal.box(0.022, 0.006, 0.014, 0x14151a, { pos: [x, fy - 0.003, z + 0.012] }); }
      if (k === 0) labels.put(secName[r % secName.length], [x - 0.02, fy - 0.0015, z + 0.045], 0.02, OF, C.white, 'l');
    }
    // fire handles
    for (const sd of side) metal.chamfer(0.04, 0.03, 0.05, 0.01, C.red, { pos: [sd * 0.12, fy - 0.018, oz0 + 0.1] });
    // dome lights
    lit.box(0.07, 0.01, 0.07, 0xfff0d0, { pos: [0, Cy - 0.004, zR + 0.22] });
  }

  // ---- SUN VISORS + door + rear wall details ----------------------------------------------------------------------------------
  for (const sd of side) {
    const pex = sd < 0 ? eyeC.x : eyeF.x;
    trim.chamfer(0.34, 0.015, 0.22, 0.006, 0x4a4c50, { pos: [pex, yTop + 0.015, zTop + 0.17], rot: [-0.3, 0, 0] });
    metal.cyl(0.006, 0.006, 0.08, 6, C.metal, { pos: [pex + 0.19, yTop + 0.02, zTop + 0.08], rot: [0, 0, Math.PI / 2] });
  }
  // cockpit door + keypad + peep-hole, circuit-breaker wall panels, extinguisher
  {
    const dz = zR + 0.012, dw = 0.74, dh = Math.min(1.78, yJ - F + 0.1);
    trim.chamfer(dw + 0.1, dh + 0.06, 0.03, 0.01, 0x1f2124, { pos: [0, F + dh / 2 + 0.03, dz + 0.008] });
    trim.chamfer(dw, dh, 0.025, 0.01, 0x6c6f74, { pos: [0, F + dh / 2 + 0.03, dz + 0.012] });
    metal.cyl(0.008, 0.008, 0.012, 10, C.metal, { pos: [0, F + dh * 0.82, dz + 0.03], rot: [Math.PI / 2, 0, 0] });
    metal.box(0.03, 0.03, 0.012, C.metal, { pos: [-0.28, F + dh * 0.5, dz + 0.034] });
    metal.box(0.14, 0.012, 0.012, C.metal, { pos: [0.27, F + dh * 0.46, dz + 0.034] });
    lit.box(0.03, 0.012, 0.004, C.green, { pos: [0.27, F + dh * 0.5, dz + 0.027] });
    lit.box(0.012, 0.012, 0.004, C.red, { pos: [0.31, F + dh * 0.5, dz + 0.027] });
    for (const sd of side) {
      const cx = sd * (dw / 2 + 0.34);
      if (Math.abs(cx) < W - 0.25) {
        dark.chamfer(0.34, 0.5, 0.05, 0.012, 0x23262a, { pos: [cx, F + 1.18, zR + 0.03] });
        for (let r = 0; r < 6; r++) for (let k = 0; k < 8; k++) metal.box(0.014, 0.014, 0.012, (r + k) % 7 === 0 ? C.amber : 0x6a6d72, { pos: [cx - 0.14 + k * 0.04, F + 1.02 + r * 0.05, zR + 0.06] });
      }
    }
    // extinguisher
    metal.cyl(0.06, 0.06, 0.32, 14, C.red, { pos: [-(W - 0.25), F + 0.36, zR - 0.1] });
    metal.cyl(0.025, 0.03, 0.06, 10, C.metal, { pos: [-(W - 0.25), F + 0.55, zR - 0.1] });
    // coat hooks / storage cabinet on the opposite side
    dark.chamfer(0.28, 0.9, 0.22, 0.02, 0x2f3236, { pos: [W - 0.3, F + 0.5, zR - 0.13] });
  }

  // ---- JUMPSEAT(S) -------------------------------------------------------------------------------------------------------------------
  const jumpZ = [ez + 1.05];
  if (zR - ez > 3.4) jumpZ.push(ez + 1.95);
  jumpZ.forEach((jz, i) => {
    const jx = i === 0 ? 0 : 0.35;
    const jy = F + 0.46;
    fabric.chamfer(0.46, 0.09, 0.44, 0.03, C.seat, { pos: [jx, jy, jz] });
    fabric.chamfer(0.44, 0.58, 0.08, 0.03, C.seat, { pos: [jx, jy + 0.34, jz + 0.22], rot: [0.12, 0, 0] });
    fabric.chamfer(0.22, 0.17, 0.07, 0.03, C.seat, { pos: [jx, jy + 0.72, jz + 0.25], rot: [0.12, 0, 0] });
    dark.box(0.4, 0.34, 0.3, 0x1a1b1e, { pos: [jx, F + 0.19, jz + 0.04] });
    // harness
    trim.box(0.05, 0.6, 0.008, C.amber, { pos: [jx - 0.12, jy + 0.35, jz + 0.17], rot: [0.12, 0, 0.12] });
    trim.box(0.05, 0.6, 0.008, C.amber, { pos: [jx + 0.12, jy + 0.35, jz + 0.17], rot: [0.12, 0, -0.12] });
  });
  // oxygen mask boxes + headset hooks beside the seats
  for (const sd of side) {
    const pex = sd < 0 ? eyeC.x : eyeF.x;
    metal.chamfer(0.12, 0.16, 0.07, 0.02, 0x0e0f10, { pos: [pex + sd * 0.45, ey - 0.38, ez + 0.5] });
    metal.cyl(0.032, 0.038, 0.012, 10, 0x1c8a3c, { pos: [pex + sd * 0.45, ey - 0.38, ez + 0.54], rot: [Math.PI / 2, 0, 0] });
  }

  // ---- finalise static meshes -----------------------------------------------------------------------------------------------------
  const labelMat = L.emissive({ color: 0xffffff, base: 0.78, kind: 'label', vertexColors: true, map: labels.atlas.texture, alphaTest: 0.35 });
  labels.atlas.finish();
  if (labels.atlas.texture) L.trackTexture(labels.atlas.texture);
  const litMat = L.emissive({ color: 0xffffff, base: 0.9, kind: 'panel', vertexColors: true });
  const statics: Mesh[] = [
    shell.build(M.matte, 'shell', { cast: true }),
    trim.build(M.semi, 'trim', { cast: true }),
    dark.build(M.matte, 'dark'),
    metal.build(M.metal, 'metal'),
    fabric.build(M.fabric, 'seats'),
    lit.build(litMat, 'lit'),
  ];
  if (!labels.batch.empty && labels.atlas.texture) { const lm = labels.batch.build(labelMat, 'labels', { receive: false }); lm.renderOrder = 2; statics.push(lm); }
  const glassMesh = glassB.build(L.glass(), 'screen-glass', { receive: false }); glassMesh.renderOrder = 21;
  statics.push(glassMesh);
  statics.forEach((m) => { m.castShadow = m.name === 'shell' || m.name === 'trim'; group.add(m); });
  void C; void xfMatrix;

  // ---- animation --------------------------------------------------------------------------------------------------------------------
  const lastVel = new Vector3();
  void lastVel;
  function update(c: ControlInputs, s: AircraftState, _dt: number) {
    const thr = num(c.throttle, 0), rev = num(c.reverse, 0);
    thrust[0].rotation.x = throttleAngle(thr, rev);
    thrust[1].rotation.x = throttleAngle(thr, rev);
    const cut = c.engineCut;
    if (cut && cut[0]) thrust[0].rotation.x = Math.max(thrust[0].rotation.x, 0) + 0.0;
    flapLever.rotation.x = flapLeverAngle(num(c.flaps, 0), info.flapDetentsDeg.length);
    speedbrake.rotation.x = speedbrakeAngle(num(c.speedbrake, 0), !!c.speedbrakeArmed);
    const gcmd = num(c.gear, 1);
    gearPivot.position.y = 0; // placeholder (set below in panel space)
    {
      const p = PV(gearX, gearV0 - 0.02 + (gcmd - 0.5) * 2 * GEAR_V, 0.012);
      gearPivot.position.set(p[0], p[1], p[2]);
    }
    const ann = gearAnnunciators(c.gear, s.gear);
    const lightsOf = [ann.left, ann.right, ann.nose];
    gearLights.forEach((m, i) => { m.material = lightsOf[i].green ? lightG : lightsOf[i].red ? lightR : lightOff; });
    unlk.material = ann.unlk ? lightR : lightOff;
    const speed = Math.hypot(s.velocity?.x ?? 0, s.velocity?.y ?? 0, s.velocity?.z ?? 0);
    const parked = !!s.onGround && num(c.brakes, 0) > 0.9 && speed < 1.5 && thr < 0.05;
    parkBrake.position.y = pedTop + 0.004 + (parked ? 0.05 : 0);
    parkBrake.rotation.x = parked ? -0.0 : 0;
    const trimA = num(c.elevatorTrim, 0) * 3.0;
    trimWheels.forEach((t, i) => { t.rotation.x = trimA * (i ? 1 : 1); });

    const { pitch, roll } = sidestickAngles(num(c.elevator, 0), num(c.aileron, 0));
    // sidestick on the captain's side mirrors the FO's (independent in reality; both follow the single pilot input here)
    sticks.forEach((g) => { g.rotation.set(pitch, 0, roll, 'XZY'); });
    const ym = yokeMotion(num(c.elevator, 0), num(c.aileron, 0));
    yokes.forEach((y) => { y.col.position.z = y.z0 + ym.slide; y.wheel.rotation.z = ym.wheel; });
    const po = pedalOffsets(num(c.rudder, 0));
    pedals.forEach((p, i) => { const left = i % 2 === 0; p.position.z = ez - 0.80 + (left ? po.left : po.right); });
    if (tiller) tiller.rotation.y = -tillerValue(c.nwSteer, num(c.rudder, 0)) * 1.1;
  }

  function setScreenTexture(name: ScreenName, tex: Texture) {
    const mesh = name === 'standby' ? standbyMesh : screens[name];
    if (!mesh) return;
    const m = mesh.material as MeshBasicMaterial;
    if (tex.colorSpace !== SRGBColorSpace) tex.colorSpace = SRGBColorSpace;
    m.map = tex; m.color.set(0xffffff); m.needsUpdate = true;
  }

  group.updateMatrixWorld(true);
  void Color; void CanvasTexture;
  return {
    group, screens, setScreenTexture, update,
    captainEye: new Vector3(eyeC.x, eyeC.y, eyeC.z), foEye: new Vector3(eyeF.x, eyeF.y, eyeF.z), jumpseat: new Vector3(0, ey - 0.12, jumpZ[0]),
    stats: () => { let n = 0; group.traverse((o) => { if ((o as Mesh).isMesh) n++; }); return { meshes: n }; },
  };
}

// ---- small canvas drawings (procedural) ----------------------------------------------------------------------------------------------
function drawStandby(): CanvasTexture | null {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d'); if (!g) return null;
  g.fillStyle = '#25579c'; g.fillRect(0, 0, 256, 128); g.fillStyle = '#7a5230'; g.fillRect(0, 128, 256, 128);
  g.strokeStyle = '#fff'; g.lineWidth = 3; g.beginPath(); g.moveTo(0, 128); g.lineTo(256, 128); g.stroke();
  g.lineWidth = 2; for (let i = -3; i <= 3; i++) { if (!i) continue; const w = i % 2 ? 36 : 64; g.beginPath(); g.moveTo(128 - w / 2, 128 - i * 24); g.lineTo(128 + w / 2, 128 - i * 24); g.stroke(); }
  g.fillStyle = 'rgba(0,0,0,0.7)'; g.fillRect(0, 0, 30, 256); g.fillRect(226, 0, 30, 256);
  g.strokeStyle = '#ffd400'; g.lineWidth = 6; g.beginPath(); g.moveTo(70, 128); g.lineTo(112, 128); g.lineTo(128, 140); g.lineTo(144, 128); g.lineTo(186, 128); g.stroke();
  g.fillStyle = '#fff'; g.font = '700 20px sans-serif'; g.fillText('140', 2, 130); g.fillText('3500', 202, 130);
  const t = new CanvasTexture(c); t.colorSpace = SRGBColorSpace; return t;
}
function drawCDU(): CanvasTexture | null {
  const c = document.createElement('canvas'); c.width = 256; c.height = 192;
  const g = c.getContext('2d'); if (!g) return null;
  g.fillStyle = '#05100a'; g.fillRect(0, 0, 256, 192);
  g.fillStyle = '#69ff9a'; g.font = '700 17px monospace';
  const lines = ['  ACTIVE FLT PLAN', ' ORIGIN      DEST', ' RWY36       RWY18', ' CRZ FL350   ROUTE', ' <INIT       PERF>', ' <NAV        PROG>'];
  lines.forEach((l, i) => g.fillText(l, 6, 24 + i * 26));
  g.fillStyle = '#ffffff'; g.fillText('>>>>>>', 190, 24);
  const t = new CanvasTexture(c); t.colorSpace = SRGBColorSpace; return t;
}
