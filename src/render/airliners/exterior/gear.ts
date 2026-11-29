/**
 * Landing gear: articulated legs built from the catalog (oleo strut with compression, torque links, steering fork on the nose
 * leg, tilting bogie on 6-wheel mains, tyres with tread grooves, hubs with bolt circle), retraction with shortening, bay doors,
 * gear wells (cut-outs in the host surface with dark liners) and a small gear-pod fairing for the turboprop.
 */
import { BackSide, BufferGeometry, Group, Material, Matrix4, Mesh, Object3D, Quaternion, Vector3, MeshStandardMaterial } from 'three';
import type { GearLeg } from '../../../aircraft/catalog';
import type { ControlInputs, AircraftState } from '../../../contract';
import { bayPlan, hullCutHalfDeg, type Bay } from './bays';
import type { Fairing, Hull } from './fuselage';
import { gearSequence, legRetraction, stepOleo, type CompressionState } from './kin';
import type { Spec } from './spec';
import { D2R, KIND, boxG, clamp, cylBetween, grid, lerp, mergeG, paint, revolveX, revolveZ, std, uniqueSorted, type V3 } from './util';

export interface GearMats { paint: Material; paintDouble: Material; rubber: Material; hub: Material; chrome: Material; dark: Material; metal: Material; liner: Material }

interface DoorRig { pivot: Group; side: number; mode: 'outer' | 'inner'; maxDeg: number }
export interface LegRig {
  index: number; id: string; info: GearLeg;
  root: Group;                  // pivot at the attach point
  steer: Group | null;
  lower: Group;                 // piston + wheels (moves with compression / shortening)
  bogie: Group | null;
  wheelSpin: Group[];           // groups spun about +X
  wheelR: number; axleDist: number; stroke: number;
  doors: DoorRig[];
  links: { up: Mesh; lo: Mesh; yBarrel: number; yPiston: number; zOff: number; len: number };
  brace: { m1: Mesh; m2: Mesh; anchor: Vector3; bend: Vector3; local: Vector3; l: number; r: number };
  retract: { angle: number; axis: Vector3; shortenTo: number };
  oleo: CompressionState;
  tilt: number;
  steerAngle: number;
  spinAngle: number;
}
export interface GearRig {
  group: Group; legs: LegRig[]; wells: Mesh | null; pods: Mesh | null;
  wheelAngle: number;
  update(c: ControlInputs, s: AircraftState, g: number, groundSpeed: number, dt: number): void;
  contactY(i: number): number;
}

// ---------------------------------------------------------------------------------------------------------------------
function tyreGeometry(R: number, W: number, seg = 36): { tyre: BufferGeometry; hubOuter: BufferGeometry } {
  const rim = R * 0.60;
  const h = W / 2;
  const prof: [number, number][] = [];
  prof.push([-h * 0.86, rim], [-h * 0.99, rim + (R - rim) * 0.18], [-h * 1.0, rim + (R - rim) * 0.45], [-h * 0.96, R * 0.86], [-h * 0.84, R * 0.965]);
  const groove = (c: number) => { prof.push([c - W * 0.045, R], [c - W * 0.03, R - 0.012], [c + W * 0.03, R - 0.012], [c + W * 0.045, R]); };
  prof.push([-h * 0.68, R * 0.995]);
  groove(-W * 0.22); groove(0); groove(W * 0.22);
  prof.push([h * 0.68, R * 0.995], [h * 0.84, R * 0.965], [h * 0.96, R * 0.86], [h * 1.0, rim + (R - rim) * 0.45], [h * 0.99, rim + (R - rim) * 0.18], [h * 0.86, rim]);
  const tyre = revolveX(prof, seg);
  // hub (outer side only, facing +X): dished disc with a raised centre cap and bolt circle
  const hp: [number, number][] = [[h * 0.78, rim * 1.0], [h * 0.9, rim * 0.93], [h * 0.9, rim * 0.62], [h * 0.82, rim * 0.5], [h * 0.95, rim * 0.36], [h * 1.02, rim * 0.22], [h * 1.02, 0]];
  const disc = revolveX(hp, 36, false);
  const bolts: BufferGeometry[] = [];
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    const c = cylBetween(new Vector3(h * 0.9, Math.cos(a) * rim * 0.56, Math.sin(a) * rim * 0.56), new Vector3(h * 0.97, Math.cos(a) * rim * 0.56, Math.sin(a) * rim * 0.56), rim * 0.045, rim * 0.04, 6);
    bolts.push(c);
  }
  const hubOuter = mergeG([std(disc), ...bolts.map(std)]);
  return { tyre, hubOuter };
}

/** Build a pair (or single) of wheels on an axle line along X, centred at the origin; returns tyre + hub geometries. */
function axleWheels(R: number, W: number, nWheels: number): { tyre: BufferGeometry; hub: BufferGeometry; half: number } {
  const { tyre, hubOuter } = tyreGeometry(R, W);
  const tyres: BufferGeometry[] = [], hubs: BufferGeometry[] = [];
  const off = nWheels === 1 ? [0] : [-(W / 2 + 0.06), W / 2 + 0.06];
  off.forEach((x, k) => {
    const t = tyre.clone(); t.translate(x, 0, 0); tyres.push(std(t));
    const outerSign = nWheels === 1 ? 1 : (k === 0 ? -1 : 1);
    const hb = hubOuter.clone();
    if (outerSign < 0) hb.applyMatrix4(new Matrix4().makeScale(-1, 1, 1)), flipWinding(hb);
    hb.translate(x, 0, 0); hubs.push(std(hb));
  });
  return { tyre: mergeG(tyres), hub: mergeG(hubs), half: nWheels === 1 ? W / 2 : W + 0.06 };
}
function flipWinding(g: BufferGeometry) {
  const idx = g.index!;
  for (let i = 0; i < idx.count; i += 3) { const b = idx.getX(i + 1), c = idx.getX(i + 2); idx.setX(i + 1, c); idx.setX(i + 2, b); }
  g.computeVertexNormals();
}

// ---------------------------------------------------------------------------------------------------------------------
export function buildGear(spec: Spec, m: GearMats, hull: Hull, fairing: Fairing | null): GearRig {
  const group = new Group(); group.name = 'landing-gear';
  const legs: LegRig[] = [];
  const bays = bayPlan(spec);
  const linerParts: BufferGeometry[] = [];
  const doorsAll: Group[] = [];
  void doorsAll;

  spec.info.gear.forEach((gi, idx) => {
    const wr = gi.wheelDiameterM / 2;
    const isNose = idx === 0;
    const axleDist = gi.attach.y - (gi.contact.y + wr);
    const stroke = isNose ? 0.30 : 0.42;
    const tw = Math.max(0.16, gi.wheelDiameterM * 0.34);
    const rb = gi.wheelDiameterM * (isNose ? 0.066 : 0.085), rp = rb * 0.66;
    const root = new Group(); root.name = `gear-${gi.id}`;
    root.position.set(gi.attach.x, gi.attach.y, gi.attach.z);
    group.add(root);
    // pivot parts (stay with the airframe-side of the leg)
    const barrelBottom = -axleDist * 0.52;
    const upper: BufferGeometry[] = [];
    upper.push(cylBetween(new Vector3(0, 0.06, 0), new Vector3(0, barrelBottom, 0), rb, rb * 0.96, 18));
    upper.push(cylBetween(new Vector3(0, -0.02, 0), new Vector3(0, -0.20, 0), rb * 1.45, rb * 1.28, 18));
    upper.push(cylBetween(new Vector3(0, barrelBottom + 0.02, 0), new Vector3(0, barrelBottom - 0.08, 0), rb * 1.18, rb * 1.12, 18));
    // trunnion pin along the retraction axis
    const rt = legRetraction([gi.attach.x, gi.attach.y, gi.attach.z], [gi.bay.x, gi.bay.y, gi.bay.z], axleDist);
    const ax = new Vector3(...rt.axis);
    upper.push(cylBetween(ax.clone().multiplyScalar(-rb * 1.7), ax.clone().multiplyScalar(rb * 1.7), rb * 0.55, rb * 0.55, 12));
    const upperG = mergeG(upper.map(std));
    paint(upperG, KIND.NEUTRAL);
    const upperMesh = new Mesh(upperG, m.paint); upperMesh.castShadow = true; upperMesh.name = 'strut-barrel';
    // steering collar for the nose leg: root -> steer -> lower
    let steer: Group | null = null;
    let parentForLower: Group = root;
    if (isNose) { steer = new Group(); steer.name = 'nose-steer'; root.add(steer); parentForLower = steer; }
    root.add(upperMesh);
    const lower = new Group(); lower.name = 'strut-lower'; parentForLower.add(lower);
    const lowGeo: BufferGeometry[] = [];
    lowGeo.push(cylBetween(new Vector3(0, barrelBottom + 0.25 * axleDist, 0), new Vector3(0, -axleDist, 0), rp, rp * 0.95, 14));
    const lowMesh = new Mesh(mergeG(lowGeo.map(std)), m.chrome); lowMesh.name = 'strut-piston'; lowMesh.castShadow = true;
    lower.add(lowMesh);
    // axle + fork / bogie
    const nPer = gi.wheels >= 6 ? 2 : gi.wheels;       // wheels per axle (2 side by side) - a nose/main leg with 2 wheels has one axle
    const nAxles = gi.wheels >= 6 ? 3 : 1;
    const spacing = wr * 2 * 1.12;
    const dark: BufferGeometry[] = [];
    const wheelSpin: Group[] = [];
    let bogie: Group | null = null;
    let axleParent: Group = lower;
    const half = nPer === 1 ? tw / 2 : tw + 0.06;
    if (nAxles > 1) {
      bogie = new Group(); bogie.name = 'bogie'; bogie.position.set(0, -axleDist, 0);
      lower.add(bogie);
      axleParent = bogie;
      const beam: BufferGeometry[] = [];
      beam.push(cylBetween(new Vector3(0, 0, -spacing - 0.1), new Vector3(0, 0, spacing + 0.1), rb * 0.9, rb * 0.9, 12));
      beam.push(cylBetween(new Vector3(0, 0.08, 0), new Vector3(0, -0.0, 0), rb * 1.2, rb * 1.1, 12));
      const bm = new Mesh(mergeG(beam.map(std)), m.dark); bm.castShadow = true;
      bogie.add(bm);
    } else {
      // axle + fork arms
      dark.push(cylBetween(new Vector3(-half - 0.02, -axleDist, 0), new Vector3(half + 0.02, -axleDist, 0), 0.055, 0.055, 10));
      if (isNose) {
        dark.push(cylBetween(new Vector3(-half - 0.01, -axleDist, 0), new Vector3(-rp * 1.05, -axleDist * 0.55, 0), 0.04, 0.05, 8));
        dark.push(cylBetween(new Vector3(half + 0.01, -axleDist, 0), new Vector3(rp * 1.05, -axleDist * 0.55, 0), 0.04, 0.05, 8));
      } else {
        dark.push(cylBetween(new Vector3(0, -axleDist, 0), new Vector3(0, -axleDist * 0.78, 0), 0.085, 0.07, 10));
      }
      // brake / taxi-light bracket
      dark.push(boxG(0.06, 0.1, 0.1, rp * 1.4, -axleDist * 0.5, 0));
    }
    const { tyre, hub } = axleWheels(wr, tw, nPer);
    for (let a = 0; a < nAxles; a++) {
      const z = nAxles === 1 ? 0 : (a - 1) * spacing;
      const yy = nAxles === 1 ? -axleDist : 0;
      const sp = new Group(); sp.position.set(0, yy, z); sp.name = `wheel-spin-${a}`;
      const tm = new Mesh(tyre, m.rubber); tm.castShadow = true; tm.receiveShadow = true; tm.name = 'tyre';
      const hm = new Mesh(hub, m.hub); hm.castShadow = false; hm.name = 'hub';
      sp.add(tm, hm);
      axleParent.add(sp);
      wheelSpin.push(sp);
      if (nAxles > 1) {
        dark.length = 0;
      }
    }
    if (dark.length) { const dm = new Mesh(mergeG(dark.map(std)), m.dark); dm.castShadow = true; lower.add(dm); }
    // torque links (scissor) - updated per frame
    const linkLen = Math.max(0.2, axleDist * 0.32);
    const mkLink = () => { const g = std(cylBetween(new Vector3(0, -0.5, 0), new Vector3(0, 0.5, 0), 0.03, 0.03, 8)); const mm = new Mesh(g, m.dark); mm.castShadow = true; return mm; };
    const lu = mkLink(), ll = mkLink();
    root.add(lu, ll);
    // retraction actuator / drag stay (fixed to the leg root group, visible in the bay)
    const stay = cylBetween(new Vector3(0, -axleDist * 0.30, rb * 1.1), new Vector3(0, 0.2, rb * 1.1 + 0.5 * (isNose ? -1 : 1) * 0), 0.025, 0.025, 8);
    const sm = new Mesh(std(stay), m.dark); root.add(sm);
    // drag brace: two-bar linkage from the strut to a fixed anchor on the airframe (folds as the leg retracts)
    const unitCyl = () => { const g = std(cylBetween(new Vector3(0, -0.5, 0), new Vector3(0, 0.5, 0), 1, 1, 8)); const mm = new Mesh(g, m.dark); mm.castShadow = true; mm.name = 'brace'; group.add(mm); return mm; };
    const sideSign = Math.sign(gi.attach.x) || 0;
    const local = new Vector3(0, -axleDist * 0.36, 0);
    const anchor = isNose ? new Vector3(gi.attach.x, gi.attach.y + 0.22, gi.attach.z - 0.95) : new Vector3(gi.attach.x, gi.attach.y + 0.3, gi.attach.z + 0.95);
    const bend = isNose ? new Vector3(0.7, 0.7, 0) : new Vector3(sideSign * 0.4, 0.9, 0);
    const aExt = new Vector3(gi.attach.x, gi.attach.y, gi.attach.z).add(local);
    const brace = { m1: unitCyl(), m2: unitCyl(), anchor, bend: bend.normalize(), local, l: anchor.distanceTo(aExt) * 0.5 * 1.03, r: rb * 0.34 };
    legs.push({
      index: idx, id: gi.id, info: gi, root, steer, lower, bogie, wheelSpin, wheelR: wr, axleDist, stroke, doors: [],
      links: { up: lu, lo: ll, yBarrel: barrelBottom - 0.02, yPiston: -axleDist * 0.78, zOff: rb * 1.7, len: linkLen },
      brace, retract: { angle: rt.angle, axis: ax, shortenTo: rt.shortenTo }, oleo: { x: 0, v: 0 }, tilt: 0, steerAngle: 0, spinAngle: 0,
    });
  });

  // ---- bays: liners + doors ------------------------------------------------------------------------------------------
  const podGeos: BufferGeometry[] = [];
  const mkSurface = (b: Bay): { pt: (a: number, s: number) => Vector3; nrm: (a: number, s: number) => Vector3; aMax: number; aHingeSign: number } => {
    if (b.host === 'hull') {
      const half = hullCutHalfDeg(spec, b) * D2R;
      return {
        aMax: half,
        pt: (a, s) => hull.v3(s, Math.PI - a),
        nrm: (a, s) => hull.normal(s, Math.PI - a),
        aHingeSign: 1,
      };
    }
    if (b.host === 'fairing') {
      const fa = fairing!;
      return {
        aMax: b.hw,
        pt: (a, s) => { const w = Math.max(0.05, fa.width(s)); const x = b.cx + a; const p = fa.point(s, clamp(x / w, -1, 1)); return new Vector3(p[0], p[1], p[2]); },
        nrm: () => new Vector3(0, -1, 0),
        aHingeSign: 1,
      };
    }
    // pod
    return { aMax: 45 * D2R, pt: () => new Vector3(), nrm: () => new Vector3(0, -1, 0), aHingeSign: 1 };
  };

  // T70 pods: revolve bodies hosting the mains
  const podMeshes: BufferGeometry[] = [];
  const podInfo = new Map<number, { cx: number; cy: number; r: (z: number) => number; z0: number; z1: number }>();
  bays.filter((b) => b.host === 'pod').forEach((b) => {
    const gi = spec.info.gear[b.leg];
    const cz0 = b.s0 - spec.cg, cz1 = b.s1 - spec.cg;
    const zA = cz0 - 1.4, zB = cz1 + 1.3;
    const cy = gi.attach.y - 0.05;
    const R0 = 0.66;
    const r = (z: number) => { const t = clamp((z - zA) / (zB - zA), 0, 1); return R0 * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.72)), 0.55) + 0.002; };
    const zs: number[] = [];
    for (let i = 0; i <= 28; i++) zs.push(zA + ((zB - zA) * i) / 28);
    zs.push(cz0, cz1);
    const zArr = uniqueSorted(zs, 1e-3);
    const prof: [number, number][] = zArr.map((z) => [z, r(z)]);
    const g = revolveZ(prof, 48, {
      cx: b.cx, cy, ys: 1.0, xs: 1.0,
      skip: (i, j) => {
        const zm = (zArr[j] + zArr[j + 1]) / 2, am = ((i + 0.5) / 48) * 360;
        return zm > cz0 && zm < cz1 && am > 135 && am < 225;
      },
    });
    paint(g, KIND.NEUTRAL);
    podMeshes.push(g);
    podInfo.set(b.leg, { cx: b.cx, cy, r, z0: cz0, z1: cz1 });
  });
  let pods: Mesh | null = null;
  if (podMeshes.length) {
    pods = new Mesh(mergeG(podMeshes), m.paint); pods.name = 'gear-pods'; pods.castShadow = true; pods.receiveShadow = true;
    group.add(pods);
  }
  void podGeos;

  const DOOR_OFF = 0.014;
  bays.forEach((b) => {
    const leg = legs[b.leg];
    const gi = spec.info.gear[b.leg];
    const z0 = b.s0 - spec.cg, z1 = b.s1 - spec.cg, zc = (z0 + z1) / 2;
    const surf = mkSurface(b);
    // door builder: patch over [a0, a1] (hull: angle rad; fairing: x offset) x [s0, s1]
    const pt = (a: number, s: number, off: number): Vector3 => {
      if (b.host === 'pod') {
        const pi = podInfo.get(b.leg)!;
        const z = s - spec.cg;
        const ang = Math.PI - a;
        const rr = pi.r(z) + off;
        return new Vector3(pi.cx + Math.sin(ang) * rr, pi.cy + Math.cos(ang) * rr, z);
      }
      const p = surf.pt(a, s);
      return p.addScaledVector(surf.nrm(a, s), off);
    };
    const patch = (a0: number, a1: number, hingeA: number, mode: 'outer' | 'inner', side: number) => {
      const sMid = (b.s0 + b.s1) / 2;
      const hp = pt(hingeA, sMid, DOOR_OFF);
      const nU = 5, nV = 8;
      const g = grid(nU, nV, (i, j) => {
        const a = lerp(a0, a1, i / nU), s = lerp(b.s0 - 0.04, b.s1 + 0.04, j / nV);
        const p = pt(a, s, DOOR_OFF);
        return [p.x - hp.x, p.y - hp.y, p.z - hp.z] as V3;
      });
      // face outward (away from the aircraft)
      g.computeVertexNormals();
      const n0 = new Vector3(g.getAttribute('normal').getX(0), g.getAttribute('normal').getY(0), g.getAttribute('normal').getZ(0));
      const out = surf.nrm((a0 + a1) / 2, sMid);
      if (n0.dot(out) < 0) { const ix = g.index!; for (let k = 0; k < ix.count; k += 3) { const t = ix.getX(k + 1); ix.setX(k + 1, ix.getX(k + 2)); ix.setX(k + 2, t); } g.computeVertexNormals(); }
      paint(g, KIND.DOOR, hp);
      const mesh = new Mesh(g, m.paintDouble); mesh.castShadow = true; mesh.name = `door-${b.id}`;
      const pivot = new Group(); pivot.position.copy(hp); pivot.add(mesh); group.add(pivot);
      leg.doors.push({ pivot, side, mode, maxDeg: 105 });
    };
    if (b.host === 'hull') {
      const half = surf.aMax + 0.0;
      // two half doors hinged at the outer edges; a > 0 is the right side
      patch(0, half + 0.02, half + 0.02, 'outer', 1);
      patch(-half - 0.02, 0, -half - 0.02, 'outer', -1);
    } else if (b.host === 'fairing') {
      const inboard = b.side > 0 ? -b.hw : b.hw;
      const a0 = b.side > 0 ? -b.hw - 0.04 : -b.hw - 0.04, a1 = b.hw + 0.04;
      patch(a0, a1, inboard + (b.side > 0 ? -0.04 : 0.04), 'inner', b.side);
    } else {
      // pod: single door hinged at the inboard edge; a>0 = right side of the pod
      const a0 = -50 * D2R, a1 = 50 * D2R;
      const hingeA = b.side > 0 ? -50 * D2R : 50 * D2R;
      patch(a0, a1, hingeA, 'inner', b.side);
    }

    // ---- liner (dark closed box above the opening; faces point inward)
    const sMid = (b.s0 + b.s1) / 2;
    if (b.host === 'hull') {
      const half = hullCutHalfDeg(spec, b) * D2R;
      const pe = hull.v3(sMid, Math.PI - half);
      const pc = hull.v3(sMid, Math.PI);
      const yb = (pe.y + pc.y) / 2 + 0.03;
      const w = Math.abs(pe.x) * 2 + 0.06, len = b.s1 - b.s0 + 0.06, d = b.depth;
      linerParts.push(boxG(w, d, len, 0, yb + d / 2, zc));
    } else if (b.host === 'fairing') {
      const fa = fairing!;
      const p = fa.point(sMid, clamp(b.cx / Math.max(0.1, fa.width(sMid)), -1, 1));
      const w = b.hw * 2 + 0.06, len = b.s1 - b.s0 + 0.06, d = b.depth;
      linerParts.push(boxG(w, d, len, b.cx, p[1] + d / 2 + 0.02, zc));
    } else {
      const pi = podInfo.get(b.leg)!;
      linerParts.push(boxG(1.0, 0.9, z1 - z0 + 0.06, pi.cx, pi.cy + 0.05, zc));
    }
    void gi;
  });
  let wells: Mesh | null = null;
  if (linerParts.length) {
    const g = mergeG(linerParts.map(std));
    wells = new Mesh(g, m.liner); wells.name = 'gear-wells'; group.add(wells);
  }

  // ---- animation ---------------------------------------------------------------------------------------------------
  const q = new Quaternion(), q2 = new Quaternion();
  const up = new Vector3(0, 1, 0);
  let wheelAngle = 0;
  let spinSpeed = 0;
  let wasOnGround = true;
  let lastVy = 0;
  const gaxisX = new Vector3(1, 0, 0);

  const setLink = (leg: LegRig, comp: number, steerQ: Quaternion | null) => {
    const L = leg.links;
    // attach points in the leg root frame (barrel at the top, piston at the bottom moving up with compression)
    const yb = L.yBarrel, yp = L.yPiston + comp;
    const a = new Vector3(0, yb, L.zOff), b = new Vector3(0, yp, L.zOff);
    const mid = a.clone().add(b).multiplyScalar(0.5);
    const dy = a.y - b.y;
    const knee = Math.sqrt(Math.max(0.0001, L.len * L.len - (dy * 0.5) ** 2));
    const k = new Vector3(0, mid.y, L.zOff + knee);
    if (steerQ) { b.applyQuaternion(steerQ); k.applyQuaternion(steerQ); }
    const place = (mesh: Mesh, p0: Vector3, p1: Vector3) => {
      const d = p1.clone().sub(p0);
      const len = Math.max(1e-4, d.length());
      mesh.position.copy(p0).addScaledVector(d, 0.5);
      mesh.quaternion.copy(q.setFromUnitVectors(up, d.clone().normalize()));
      mesh.scale.set(1, len, 1);
    };
    place(L.up, a, k); place(L.lo, k, b);
  };

  const update = (c: ControlInputs, s: AircraftState, gPos: number, groundSpeed: number, dt: number) => {
    const seq = gearSequence(gPos);
    // touchdown kick
    let kick = 0;
    if (s.onGround && !wasOnGround) kick = Math.min(1.5, Math.max(0, -lastVy) * 0.25);
    wasOnGround = s.onGround;
    lastVy = s.velocity.y;
    // wheels spin with the ground speed; in the air they spin down slowly
    if (s.onGround) spinSpeed = groundSpeed; else spinSpeed *= Math.exp(-dt * 0.35);
    const steerCmd = c.nwSteer ?? c.rudder * 0.9;
    for (const leg of legs) {
      // retraction pose
      const ang = leg.retract.angle * (1 - seq.leg);
      leg.root.quaternion.copy(q2.setFromAxisAngle(leg.retract.axis, ang));
      // compression: transient only (static contact sits exactly on gear.contact)
      leg.oleo = stepOleo(leg.oleo, 0, leg.stroke * 0.5, Math.max(1e-4, dt), kick * (leg.index === 0 ? 0.6 : 1));
      const shorten = (leg.axleDist - leg.retract.shortenTo) * (1 - seq.leg);
      leg.lower.position.y = leg.oleo.x + shorten;
      leg.lower.visible = true;
      // steering
      if (leg.steer) {
        const target = s.onGround ? clamp(steerCmd, -1, 1) * 0.6 : 0;
        leg.steerAngle += (target - leg.steerAngle) * Math.min(1, dt * 8);
        leg.steer.quaternion.setFromAxisAngle(up, -leg.steerAngle);
      }
      // bogie tilt: toes up in flight, level on the ground
      if (leg.bogie) {
        const target = s.onGround ? 0 : 0.2 * seq.leg - 0.15 * (1 - seq.leg);
        leg.tilt += (target - leg.tilt) * Math.min(1, dt * 3);
        leg.bogie.rotation.x = leg.tilt;
      }
      // wheels
      leg.spinAngle -= (spinSpeed / Math.max(0.1, leg.wheelR)) * dt;
      for (const w of leg.wheelSpin) w.rotation.x = leg.spinAngle;
      // links
      setLink(leg, leg.oleo.x + shorten, leg.steer ? leg.steer.quaternion : null);
      // drag brace linkage
      {
        const B = leg.brace;
        const A = new Vector3(leg.info.attach.x, leg.info.attach.y, leg.info.attach.z).add(B.local.clone().applyQuaternion(leg.root.quaternion));
        const ab = B.anchor.clone().sub(A);
        const d = Math.max(1e-3, ab.length());
        const dir = ab.clone().divideScalar(d);
        const mid = A.clone().add(B.anchor).multiplyScalar(0.5);
        const nrm = B.bend.clone().addScaledVector(dir, -B.bend.dot(dir)).normalize();
        const h = Math.sqrt(Math.max(0, B.l * B.l - (d / 2) * (d / 2)));
        const K = mid.clone().addScaledVector(nrm, h);
        const put = (mesh: Mesh, p0: Vector3, p1: Vector3) => {
          const v = p1.clone().sub(p0); const len = Math.max(1e-4, v.length());
          mesh.position.copy(p0).addScaledVector(v, 0.5);
          mesh.quaternion.copy(q.setFromUnitVectors(up, v.clone().divideScalar(len)));
          mesh.scale.set(B.r, len, B.r);
        };
        put(B.m1, A, K); put(B.m2, K, B.anchor);
      }
      // doors
      for (const d of leg.doors) {
        const open = seq.doors * d.maxDeg * D2R;
        const sgn = d.mode === 'outer' ? d.side : -d.side;
        d.pivot.quaternion.setFromAxisAngle(new Vector3(0, 0, 1), sgn * open * (d.mode === 'outer' ? 1 : 1));
      }
      leg.root.visible = gPos > 0.002 || true;
    }
    wheelAngle = spinSpeed;
    void gaxisX;
  };

  return { group, legs, wells, pods, wheelAngle, update, contactY: (i: number) => spec.info.gear[i].contact.y };
}

export type { Object3D };
void MeshStandardMaterial; void BackSide;
