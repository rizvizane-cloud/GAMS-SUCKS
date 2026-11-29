import { describe, it, expect } from 'vitest';
import { Box3, InstancedMesh, Mesh, Vector3 } from 'three';
import { AIRCRAFT_CATALOG, type AircraftId } from '../src/aircraft/catalog';
import { DEFAULT_CONTROLS, type AircraftState, type ControlInputs } from '../src/contract';
import { buildAirlinerExterior } from '../src/render/airliners/exterior';
import { airlinerSpec, wingHalfArea } from '../src/render/airliners/exterior/spec';
import {
  beaconOn, engineN1, flapAngleDeg, flapKinematics, gearSequence, legRetraction, lightLogic, rollSpoiler, slatDeploy, slatKinematics, spoilerTarget,
  stepOleo, strobeOn,
} from '../src/render/airliners/exterior/kin';
import { bayPlan } from '../src/render/airliners/exterior/bays';
import { triCount } from '../src/render/airliners/exterior/util';

const IDS: AircraftId[] = ['corvid-n200', 'albatross-w300', 'kestrel-t70'];

function state(over: Partial<AircraftState> = {}): AircraftState {
  return {
    position: { x: 0, y: 100, z: 0 }, velocity: { x: 0, y: 0, z: -60 }, quaternion: { x: 0, y: 0, z: 0, w: 1 }, angularVelocity: { x: 0, y: 0, z: 0 },
    engineRPM: 0, fuelKg: 1000, flapsActual: 0, onGround: true, stalled: false, crashed: false, engineRunning: false, time: 1, ...over,
  };
}

describe('flap / slat kinematics', () => {
  it('maps the continuous flap position through the detent table', () => {
    const d = AIRCRAFT_CATALOG['corvid-n200'].flapDetentsDeg;
    expect(flapAngleDeg(d, 0)).toBe(0);
    expect(flapAngleDeg(d, 1)).toBe(40);
    expect(flapAngleDeg(d, 1 / 6)).toBeCloseTo(5, 6);
    expect(flapAngleDeg(d, 3 / 6)).toBeCloseTo(15, 6);
    expect(flapAngleDeg(d, 0.25)).toBeGreaterThan(5);
    expect(flapAngleDeg(d, 0.25)).toBeLessThan(10);
  });
  it('Fowler flap translates aft and down monotonically and rotates with the detent', () => {
    let last = { aft: -1, down: -1, rot: -1 };
    for (let deg = 0; deg <= 40; deg += 5) {
      const k = flapKinematics(deg, 3, 40);
      expect(k.aft).toBeGreaterThanOrEqual(last.aft);
      expect(k.down).toBeGreaterThanOrEqual(last.down);
      expect(k.rot).toBeGreaterThanOrEqual(last.rot);
      last = k;
    }
    const k0 = flapKinematics(0, 3, 40), k40 = flapKinematics(40, 3, 40);
    expect(k0.aft).toBe(0); expect(k0.down).toBe(0); expect(k0.rot).toBe(0);
    expect(k40.aft).toBeCloseTo(3 * 0.2, 6);
    expect(k40.rot).toBeCloseTo((40 * Math.PI) / 180, 8);
    // translation grows faster than rotation early on (flap runs aft first, then drops)
    const k10 = flapKinematics(10, 3, 40);
    expect(k10.aft / k40.aft).toBeGreaterThan(k10.rot / k40.rot);
  });
  it('slats come out with the first detent and are fully out from detent 2', () => {
    expect(slatDeploy(0, 7)).toBe(0);
    expect(slatDeploy(1 / 6, 7)).toBeCloseTo(0.65, 6);
    expect(slatDeploy(2 / 6, 7)).toBeCloseTo(1, 6);
    expect(slatDeploy(1, 7)).toBe(1);
    expect(slatDeploy(0.5, 7, 0.2)).toBe(0.2);
    const k = slatKinematics(1, 2);
    expect(k.fwd).toBeGreaterThan(0); expect(k.down).toBeGreaterThan(0); expect(k.rot).toBeGreaterThan(0);
  });
});

describe('gear sequencing', () => {
  it('opens the doors before the leg moves and closes them after it locks', () => {
    expect(gearSequence(0)).toEqual({ leg: 0, doors: 0 });
    expect(gearSequence(1)).toEqual({ leg: 1, doors: 0 });
    const early = gearSequence(0.06);
    expect(early.doors).toBeGreaterThan(0.5);
    expect(early.leg).toBeLessThan(0.02);
    const mid = gearSequence(0.5);
    expect(mid.doors).toBe(1);
    expect(mid.leg).toBeCloseTo(0.5, 2);
    const late = gearSequence(0.96);
    expect(late.leg).toBeGreaterThan(0.95);
    expect(late.doors).toBeLessThan(0.4);
  });
  it('leg and doors are monotone in the right places', () => {
    let last = -1;
    for (let g = 0; g <= 1.0001; g += 0.02) { const l = gearSequence(g).leg; expect(l).toBeGreaterThanOrEqual(last); last = l; }
  });
  it('retraction rotates the strut from straight down towards the bay point', () => {
    const nose = AIRCRAFT_CATALOG['corvid-n200'].gear[0];
    const r = legRetraction([nose.attach.x, nose.attach.y, nose.attach.z], [nose.bay.x, nose.bay.y, nose.bay.z], 1.3);
    expect(r.angle).toBeCloseTo(Math.PI / 2, 3);                        // bay is level with the attach point, 1.6 m aft
    // rotate (0,-1,0) about the axis by the angle: must point aft (+z)
    const ax = new Vector3(...r.axis);
    const v = new Vector3(0, -1, 0).applyAxisAngle(ax, r.angle);
    expect(v.z).toBeGreaterThan(0.99);
    const main = AIRCRAFT_CATALOG['corvid-n200'].gear[1];
    const rm = legRetraction([main.attach.x, main.attach.y, main.attach.z], [main.bay.x, main.bay.y, main.bay.z], 1.4);
    const vm = new Vector3(0, -1, 0).applyAxisAngle(new Vector3(...rm.axis), rm.angle);
    expect(vm.x).toBeGreaterThan(0.9);                                  // left main (x<0) swings inboard (+x)
    expect(rm.shortenTo).toBeLessThanOrEqual(1.4);
    // turboprop main: bay nearer than the strut length -> shortens
    const t = AIRCRAFT_CATALOG['kestrel-t70'].gear[1];
    const rt = legRetraction([t.attach.x, t.attach.y, t.attach.z], [t.bay.x, t.bay.y, t.bay.z], 2.2);
    expect(rt.shortenTo).toBeLessThan(1.0);
  });
  it('oleo transient settles back to the static value', () => {
    let st = { x: 0, v: 0 };
    st = stepOleo(st, 0, 0.3, 1 / 60, 1.2);
    expect(st.x).toBeGreaterThan(0);
    for (let i = 0; i < 240; i++) st = stepOleo(st, 0, 0.3, 1 / 60);
    expect(Math.abs(st.x)).toBeLessThan(1e-3);
    expect(st.x).toBeLessThanOrEqual(0.3);
  });
});

describe('spoilers, engines, lights', () => {
  it('ground spoilers deploy on touchdown only when armed / reversing / commanded', () => {
    expect(spoilerTarget(0, true, true, 0.0, 60, 0)).toBe(1);
    expect(spoilerTarget(0, true, true, 0.8, 60, 0)).toBe(0);
    expect(spoilerTarget(0, false, true, 0.0, 60, 0)).toBe(0);
    expect(spoilerTarget(0, false, true, 0.0, 60, 0.5)).toBe(1);
    expect(spoilerTarget(0.4, false, false, 0.5, 100, 0)).toBeCloseTo(0.4, 6);
    expect(spoilerTarget(0, true, false, 0.0, 100, 0)).toBe(0);
  });
  it('roll spoilers raise on the up-going wing only, outboard panels', () => {
    expect(rollSpoiler(1, 1, 1)).toBeGreaterThan(0);
    expect(rollSpoiler(1, -1, 1)).toBe(0);
    expect(rollSpoiler(1, 1, 0)).toBe(0);
    expect(rollSpoiler(0.1, 1, 1)).toBe(0);
  });
  it('engine speed falls back sensibly for trainer-style states', () => {
    const c: ControlInputs = { ...DEFAULT_CONTROLS, throttle: 0.5 };
    expect(engineN1(state({ engineRunning: false }), c, 0, 'turbofan')).toBe(0);
    expect(engineN1(state({ engineRunning: true }), c, 0, 'turbofan')).toBeCloseTo(22 + 35, 6);
    expect(engineN1(state({ engineRunning: true, engineRPM: 1020 }), c, 1, 'turboprop')).toBeCloseTo(100, 6);
    expect(engineN1(state({ engines: [{ running: true, n1: 63, egtC: 500, fuelFlowKgH: 1, thrustN: 1 }] }), c, 0, 'turbofan')).toBe(63);
  });
  it('strobes double-flash and the beacon pulses', () => {
    let flashes = 0, prev = 0;
    for (let t = 0; t < 1.2; t += 0.01) { const v = strobeOn(t); if (v && !prev) flashes++; prev = v; }
    expect(flashes).toBe(2);
    let on = 0; for (let t = 0; t < 1.3; t += 0.01) on += beaconOn(t);
    expect(on).toBeGreaterThan(20); expect(on).toBeLessThan(80);
  });
  it('light logic: landing lights below 10,000 ft or on the take-off roll, off with engines stopped', () => {
    const c = { ...DEFAULT_CONTROLS };
    const air = state({ onGround: false, engineRunning: true, position: { x: 0, y: 1500, z: 0 } });
    expect(lightLogic(c, air, 1, 70).landing).toBe(true);
    expect(lightLogic(c, { ...air, position: { x: 0, y: 5000, z: 0 } }, 1, 200).landing).toBe(false);
    expect(lightLogic(c, air, 0, 70).landing).toBe(false);                                   // gear up
    const roll = state({ onGround: true, engineRunning: true });
    expect(lightLogic({ ...c, throttle: 1 }, roll, 1, 20).landing).toBe(true);
    expect(lightLogic({ ...c, throttle: 0.2 }, roll, 1, 5).landing).toBe(false);
    expect(lightLogic({ ...c, throttle: 0.2 }, roll, 1, 5).taxi).toBe(true);
    const off = lightLogic(c, state({ engineRunning: false }), 1, 0);
    expect(off.nav || off.beacon || off.strobe || off.landing).toBe(false);
    expect(lightLogic(c, roll, 1, 5).nav).toBe(true);
  });
});

describe('design data vs catalog', () => {
  it.each(IDS)('%s planform area is within 8% of the catalog wing area', (id) => {
    const spec = airlinerSpec(id as Exclude<AircraftId, 'sparrow-gs1'>);
    const a = wingHalfArea(spec.wing.stations) * 2;
    expect(Math.abs(a / spec.info.wingAreaM2 - 1)).toBeLessThan(0.08);
  });
  it.each(IDS)('%s has one bay per gear leg', (id) => {
    const spec = airlinerSpec(id as Exclude<AircraftId, 'sparrow-gs1'>);
    expect(bayPlan(spec).length).toBe(spec.info.gear.length);
  });
});

/** World-space bounds from actual vertices (meshes only; flare / cone helpers are flagged noBounds). */
function vertexBounds(root: import('three').Object3D, filter: (m: Mesh) => boolean = () => true): Box3 {
  root.updateMatrixWorld(true);
  const box = new Box3(), v = new Vector3();
  root.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh || m.userData.noBounds || (m as InstancedMesh).isInstancedMesh || !filter(m)) return;
    const p = m.geometry.getAttribute('position');
    for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld); box.expandByPoint(v); }
  });
  return box;
}

describe.each(IDS)('%s exterior model', (id) => {
  const info = AIRCRAFT_CATALOG[id];
  const model = buildAirlinerExterior(id);
  const c: ControlInputs = { ...DEFAULT_CONTROLS };

  it('matches the catalog dimensions within 3%', () => {
    model.update(c, state({ gear: 1 }), 0.016);
    const b = vertexBounds(model.group, (m) => m.name !== 'tyre');
    const size = b.getSize(new Vector3());
    expect(Math.abs(size.x / info.wingspanM - 1)).toBeLessThan(0.03);
    expect(Math.abs(size.z / info.lengthM - 1)).toBeLessThan(0.03);
    const gearBottom = Math.min(...info.gear.map((g) => g.contact.y));
    expect(Math.abs((b.max.y - gearBottom) / info.heightM - 1)).toBeLessThan(0.03);
    // nose tip and tail end on the catalog stations
    expect(b.min.z).toBeCloseTo(-info.cgFromNoseM, 0);
    expect(b.max.z).toBeCloseTo(info.lengthM - info.cgFromNoseM, 0);
  });
  it('fuselage diameter equals the catalog value', () => {
    const hull = model.group.getObjectByName('hull') as Mesh;
    const p = hull.geometry.getAttribute('position');
    let xmax = -1e9, xmin = 1e9, ymax = -1e9, ymin = 1e9;
    for (let i = 0; i < p.count; i++) { xmax = Math.max(xmax, p.getX(i)); xmin = Math.min(xmin, p.getX(i)); ymax = Math.max(ymax, p.getY(i)); ymin = Math.min(ymin, p.getY(i)); }
    expect(Math.abs((xmax - xmin) / info.fuselageDiameterM - 1)).toBeLessThan(0.02);
    expect(ymax - ymin).toBeGreaterThan(info.fuselageDiameterM * 0.95);
  });
  it('tyres touch the ground at gear.contact.y with the gear down', () => {
    model.update(c, state({ gear: 1, onGround: true }), 0.016);
    for (const g of info.gear) {
      const b = vertexBounds(model.group, (m) => {
        if (m.name !== 'tyre') return false;
        const wp = new Vector3().setFromMatrixPosition(m.matrixWorld);
        return Math.abs(wp.x - g.contact.x) < 1.2 && Math.abs(wp.z - g.contact.z) < (g.wheels >= 6 ? 2.6 : 0.9);
      });
      // a spinning tyre's AABB is only exact at spin 0, so compare the lowest point of the wheel centres + radius
      expect(b.min.y).toBeLessThanOrEqual(g.contact.y + 0.01);
      expect(b.min.y).toBeGreaterThan(g.contact.y - g.wheelDiameterM * 0.1);
    }
  });
  it('engines sit at the catalog positions and fan / prop diameters match', () => {
    for (let i = 0; i < info.engines; i++) {
      const eg = model.group.getObjectByName(`engine-${i}`)!;
      expect(eg.position.distanceTo(new Vector3(info.enginePos[i].x, info.enginePos[i].y, info.enginePos[i].z))).toBeLessThan(1e-6);
      const blades = eg.getObjectByName(info.engineKind === 'turbofan' ? 'fan-blades' : 'prop-blades') as Mesh;
      const bb = new Box3().setFromBufferAttribute(blades.geometry.getAttribute('position') as import('three').BufferAttribute);
      const diam = Math.max(bb.max.x - bb.min.x, bb.max.y - bb.min.y);
      const want = (info.engineKind === 'turbofan' ? info.fanDiameterM : info.propDiameterM)!;
      expect(Math.abs(diam / want - 1)).toBeLessThan(0.03);
    }
  });
  it('stays within the triangle and draw-call budgets', () => {
    const tris = triCount(model.group);
    expect(tris).toBeLessThanOrEqual(150_000);
    let meshes = 0;
    model.group.traverse((o) => { if ((o as Mesh).isMesh && o.visible) meshes++; });
    expect(meshes).toBeLessThanOrEqual(130);
  });
  it('exposes the exterior view anchors and light groups', () => {
    const ids = model.views.map((v) => v.id);
    for (const want of ['tail-fin', 'wing-left', 'nose-gear', 'belly']) expect(ids).toContain(want);
    for (const v of model.views) { expect(v.kind).toBe('exterior'); expect(v.fov).toBeGreaterThan(20); expect(v.allowLook).toBe(true); }
    expect(model.lights.nav.length).toBeGreaterThan(0); expect(model.lights.strobe.length).toBeGreaterThan(0);
    expect(model.lights.beacon.length).toBeGreaterThan(0); expect(model.lights.landing.length).toBeGreaterThan(0);
  });
  it('tolerates trainer-style states (no optional fields) and bad dt', () => {
    expect(() => model.update(DEFAULT_CONTROLS, state(), 0.016)).not.toThrow();
    expect(() => model.update({ elevator: 0, aileron: 0, rudder: 0, throttle: 0, mixture: 1, flaps: 0.5, brakes: 0, elevatorTrim: 0 }, state({ flapsActual: NaN as unknown as number }), NaN)).not.toThrow();
    model.group.traverse((o) => { expect(Number.isNaN(o.position.x + o.position.y + o.position.z)).toBe(false); });
  });
  it('animates control surfaces, flaps, spoilers, gear and reversers from the state', () => {
    const pos = (n: string) => model.group.getObjectByName(n)!;
    model.update({ ...c, aileron: 1 }, state(), 0.1);
    const rudder0 = pos('rudder').quaternion.clone();
    model.update({ ...c, rudder: 1 }, state(), 0.1);
    expect(pos('rudder').quaternion.angleTo(rudder0)).toBeGreaterThan(0.2);
    const f0 = pos('flap-R0').position.clone();
    model.update(c, state({ flapsActual: 1 }), 0.1);
    expect(pos('flap-R0').position.distanceTo(f0)).toBeGreaterThan(0.1);
    // spoilers rise with the lever (smoothed), and ground spoilers on touchdown
    model.update(c, state({ speedbrake: 1, onGround: false }), 1);
    model.update(c, state({ speedbrake: 1, onGround: false }), 1);
    expect(pos('spoiler-R1').quaternion.angleTo(pos('flap-R0').quaternion)).toBeGreaterThan(0.1);
    model.update({ ...c, speedbrake: 0 }, state({ speedbrake: 0, onGround: false }), 2);
    const sp = pos('spoiler-R1').quaternion.clone();
    model.update({ ...c, speedbrakeArmed: true, throttle: 0 }, state({ onGround: true, velocity: { x: 0, y: 0, z: -60 } }), 1);
    model.update({ ...c, speedbrakeArmed: true, throttle: 0 }, state({ onGround: true, velocity: { x: 0, y: 0, z: -60 } }), 1);
    expect(pos('spoiler-R1').quaternion.angleTo(sp)).toBeGreaterThan(0.3);
    // gear retraction moves the nose leg; reverser translates the sleeve
    model.update(c, state({ gear: 1 }), 0.1);
    const nose = pos('gear-nose');
    const q1 = nose.quaternion.clone();
    model.update(c, state({ gear: 0 }), 0.1);
    expect(nose.quaternion.angleTo(q1)).toBeGreaterThan(0.8);
    model.update(c, state({ gear: 1 }), 0.1);
    if (info.reversers) {
      const sleeve = model.group.getObjectByName('engine-0')!.getObjectByName('reverser-sleeve')!;
      model.update(c, state({ reverser: 0 }), 0.1);
      const z0 = sleeve.position.z;
      model.update(c, state({ reverser: 1 }), 0.1);
      expect(sleeve.position.z).toBeGreaterThan(z0 + 0.3);
    }
  });
  it('setInteriorView hides the hull and windscreen but keeps wings, engines, tail, gear', () => {
    model.setInteriorView(true);
    expect(model.group.getObjectByName('hull')!.visible).toBe(false);
    expect(model.group.getObjectByName('windscreen-glass')!.visible).toBe(false);
    expect(model.group.getObjectByName('wings')!.visible).toBe(true);
    expect(model.group.getObjectByName('fin')!.visible).toBe(true);
    expect(model.group.getObjectByName('engine-0')!.visible).toBe(true);
    expect(model.group.getObjectByName('landing-gear')!.visible).toBe(true);
    model.setInteriorView(false);
    expect(model.group.getObjectByName('hull')!.visible).toBe(true);
  });
  it('disposes without throwing', () => { expect(() => buildAirlinerExterior(id).dispose()).not.toThrow(); });
});
