/**
 * Fixed tricycle landing gear: spring-steel main legs with wheel spats, oleo nose strut with steerable fork.
 * Animated pieces: wheel spin, strut compression, nose-wheel steering.
 */
import { Group, Material, Mesh, Vector3, Quaternion } from 'three';
import { P3, ellipsoidGeometry, gridGeometry, tubeGeometry } from './geom';

export const MAIN_GEAR = { x: 1.05, y: -1.18, z: 0.05, wheelR: 0.30, wheelW: 0.15 };
export const NOSE_GEAR = { top: new Vector3(0, -0.58, -1.72), axle: new Vector3(0, -1.22, -1.98), wheelR: 0.26, wheelW: 0.12 };
/** Height of the lowest wheel point below the CG when uncompressed (metres) - integrators may use it to align with physics. */
export const GEAR_BOTTOM_Y = Math.min(MAIN_GEAR.y - MAIN_GEAR.wheelR, NOSE_GEAR.axle.y - NOSE_GEAR.wheelR);

function wheelMesh(R: number, W: number, tyre: Material, rim: Material): Group {
  const g = new Group();
  const rTube = W / 2, rMajor = R - rTube;
  // tyre: torus with slightly squared sidewalls
  const tyreGeo = gridGeometry(40, 14, (u, v) => {
    const a = u * Math.PI * 2, b = v * Math.PI * 2;
    const cb = Math.cos(b), sb = Math.sin(b);
    const sq = 1.0;
    const rad = rMajor + rTube * Math.sign(cb) * Math.pow(Math.abs(cb), 0.8) * sq;
    const ax = rTube * 1.0 * Math.sign(sb) * Math.pow(Math.abs(sb), 0.75);
    return [ax, Math.cos(a) * rad, Math.sin(a) * rad];
  }, { wrapU: true });
  const tyreM = new Mesh(tyreGeo, tyre); tyreM.castShadow = true; tyreM.receiveShadow = true;
  g.add(tyreM);
  // rim discs on both sides with a hub cap
  for (const sx of [-1, 1]) {
    const disc = new Mesh(gridGeometry(32, 3, (u, v) => {
      const a = u * Math.PI * 2, r = rMajor * (0.95 - 0.0) * (1 - v * 0.9);
      return [sx * (rTube * 0.55 + 0.012 * (1 - v)), Math.cos(a) * r, Math.sin(a) * r];
    }, { wrapU: true, flip: sx < 0 }), rim);
    disc.castShadow = true;
    g.add(disc);
  }
  return g;
}

export interface GearRig {
  group: Group;
  nose: { steer: Group; lower: Group; wheel: Group; axis: Vector3 };
  mains: { assembly: Group; wheel: Group }[];
}

export function buildGear(m: { paint: Material; tyre: Material; rim: Material; steel: Material; chrome: Material; dark: Material }): GearRig {
  const group = new Group();
  group.name = 'gear';

  // ------------------------------------------------------------------------------------------------ main gear
  const mains: GearRig['mains'] = [];
  for (const side of [-1, 1]) {
    const root = new Group();
    root.name = side < 0 ? 'main-L' : 'main-R';
    group.add(root);
    // fixed leg from the fuselage belly to the spat (does not compress; the wheel assembly slides)
    const leg: P3[] = [[side * 0.36, -0.66, 0.02], [side * 0.62, -0.78, 0.04], [side * 0.92, -0.94, 0.05], [side * MAIN_GEAR.x, -1.02, MAIN_GEAR.z]];
    const legMesh = new Mesh(tubeGeometry(leg, [[0.05, 0.03], [0.04, 0.026], [0.032, 0.024], [0.03, 0.03]], 10, [0, 0, 1]), m.steel);
    legMesh.castShadow = true;
    root.add(legMesh);
    // wheel assembly (spat + wheel) translates up with compression
    const assembly = new Group();
    assembly.position.set(side * MAIN_GEAR.x, MAIN_GEAR.y, MAIN_GEAR.z);
    root.add(assembly);
    const spat = new Mesh(ellipsoidGeometry(0.115, 0.46, 0.46, 28, 14, 0.46), m.paint);
    spat.position.set(side * 0.045, 0.13, 0.0);
    spat.scale.set(1, 1, 1);
    spat.castShadow = true; spat.receiveShadow = true;
    assembly.add(spat);
    const wheel = wheelMesh(MAIN_GEAR.wheelR, MAIN_GEAR.wheelW, m.tyre, m.rim);
    assembly.add(wheel);
    // axle stub + brake disc
    const stub = new Mesh(tubeGeometry([[0, 0, 0], [side * 0.09, 0, 0]] as P3[], [0.03, 0.03], 10, [0, 1, 0]), m.dark);
    assembly.add(stub);
    mains.push({ assembly, wheel });
  }

  // ------------------------------------------------------------------------------------------------ nose gear
  const T = NOSE_GEAR.top, A = NOSE_GEAR.axle;
  const dir = A.clone().sub(T).normalize();
  const steer = new Group();
  steer.position.copy(T);
  group.add(steer);
  // upper tube (fixed to steering collar)
  const len = A.distanceTo(T);
  const upperEnd = dir.clone().multiplyScalar(len * 0.52);
  const upper = new Mesh(tubeGeometry([[0, 0, 0], [upperEnd.x, upperEnd.y, upperEnd.z]], [0.04, 0.04], 12, [1, 0, 0]), m.dark);
  upper.castShadow = true;
  steer.add(upper);
  // lower tube + fork + wheel slide along the strut axis
  const lower = new Group();
  steer.add(lower);
  const lowerStart = upperEnd.clone().multiplyScalar(0.85);
  const lowerEnd = dir.clone().multiplyScalar(len - 0.06);
  const lowerTube = new Mesh(tubeGeometry([[lowerStart.x, lowerStart.y, lowerStart.z], [lowerEnd.x, lowerEnd.y, lowerEnd.z]], [0.026, 0.026], 12, [1, 0, 0]), m.chrome);
  lowerTube.castShadow = true;
  lower.add(lowerTube);
  const axleLocal = A.clone().sub(T);
  for (const sx of [-1, 1]) {
    const fork = new Mesh(tubeGeometry([[0, lowerEnd.y, lowerEnd.z], [sx * 0.085, axleLocal.y, axleLocal.z]] as P3[], [0.02, 0.02], 8, [1, 0, 0]), m.dark);
    fork.castShadow = true;
    lower.add(fork);
  }
  const noseWheel = wheelMesh(NOSE_GEAR.wheelR, NOSE_GEAR.wheelW, m.tyre, m.rim);
  noseWheel.position.copy(axleLocal);
  lower.add(noseWheel);
  // torque links / boot
  const boot = new Mesh(tubeGeometry([[0, upperEnd.y * 0.98, upperEnd.z * 0.98], [lowerStart.x, lowerStart.y * 1.15, lowerStart.z * 1.15]] as P3[], [0.045, 0.045], 10, [1, 0, 0]), m.dark);
  steer.add(boot);

  return { group, nose: { steer, lower, wheel: noseWheel, axis: dir }, mains };
}

export const _q = new Quaternion();
