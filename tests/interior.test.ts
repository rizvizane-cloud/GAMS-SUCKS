import { describe, it, expect } from 'vitest';
import { Group, Mesh, Object3D, Quaternion, Vector3 } from 'three';
import { AIRCRAFT_CATALOG, SCREEN_ASPECT, type AircraftId } from '../src/aircraft/catalog';
import { DEFAULT_CONTROLS, type AircraftState, type ControlInputs } from '../src/contract';
import {
  AIRLINER_IDS, THROTTLE_FWD, THROTTLE_REV, cabinLayout, flapDetentIndex, flapLeverAngle, flapLeverTravel, gearAnnunciators, interiorSpec,
  pedalOffsets, rowSeatXs, screenSlots, sidestickAngles, speedbrakeAngle, speedbrakeTravel, throttleAngle, tillerValue, viewPositions, yokeMotion,
} from '../src/render/airliners/interior/layout';
import { chamferBoxGeometry, Batch } from '../src/render/airliners/interior/batch';
import { buildAirlinerInterior } from '../src/render/airliners/interior';
import { buildAircraft } from '../src/render/aircraft'; // the Sparrow itself needs a DOM (canvas textures) and is covered by the browser harness
import { createCameraRig, viewCycleOrder, viewLookLimits } from '../src/render/camera';
import type { ViewAnchor } from '../src/render/airliners/types';

const D2R = Math.PI / 180;

function state(over: Partial<AircraftState> = {}): AircraftState {
  return {
    position: { x: 0, y: 500, z: 0 }, velocity: { x: 0, y: 0, z: -80 }, quaternion: { x: 0, y: 0, z: 0, w: 1 },
    angularVelocity: { x: 0, y: 0, z: 0 }, engineRPM: 0, fuelKg: 8000, flapsActual: 0, onGround: false,
    stalled: false, crashed: false, engineRunning: true, time: 0, ...over,
  };
}

describe('cabin layout', () => {
  it.each(AIRLINER_IDS)('%s: seat count matches the catalog within 5%%', (id) => {
    const lay = cabinLayout(id);
    const want = AIRCRAFT_CATALOG[id].seats;
    expect(Math.abs(lay.seats.length - want) / want).toBeLessThanOrEqual(0.05);
  });

  it.each(AIRLINER_IDS)('%s: seats, rows, windows and zones sit inside the cabin z-range and the shell', (id) => {
    const lay = cabinLayout(id);
    const spec = interiorSpec(id);
    const { cabinStartZ: z0, cabinEndZ: z1 } = AIRCRAFT_CATALOG[id];
    for (const s of lay.seats) {
      expect(s.z).toBeGreaterThan(z0!); expect(s.z).toBeLessThan(z1!);
      expect(Math.abs(s.x) + s.width / 2).toBeLessThanOrEqual(lay.halfWidth);
    }
    for (const w of lay.windows) { expect(w.z).toBeGreaterThan(z0!); expect(w.z).toBeLessThan(z1!); }
    expect(lay.windows.length).toBeGreaterThan(lay.rows.length);
    // zones tile the cabin without gaps or overlaps
    let z = z0!;
    for (const zn of lay.zones) { expect(zn.z0).toBeCloseTo(z, 6); expect(zn.z1).toBeGreaterThan(zn.z0); z = zn.z1; }
    expect(z).toBeCloseTo(z1!, 6);
    // shell must be inside the fuselage
    expect(spec.innerR).toBeLessThan(AIRCRAFT_CATALOG[id].fuselageDiameterM / 2);
  });

  it('abreast arrangement follows the type: N200 3-3, W300 3-3-3 economy + 2-4-2 premium, T70 2-2', () => {
    expect(cabinLayout('corvid-n200').rows[0].groups).toEqual([3, 3]);
    expect(cabinLayout('kestrel-t70').rows[0].groups).toEqual([2, 2]);
    const w = cabinLayout('albatross-w300');
    expect(w.rows.some((r) => r.cls === 'prem' && r.groups.join('-') === '2-4-2')).toBe(true);
    expect(w.rows.some((r) => r.cls === 'eco' && r.groups.join('-') === '3-3-3')).toBe(true);
    expect(new Set(w.seats.filter((x) => x.cls === 'eco').map((x) => x.group)).size).toBe(3);
    expect(new Set(w.seats.filter((x) => x.cls === 'prem').map((x) => x.group)).size).toBe(3);
    expect(cabinLayout('corvid-n200').aisleXs).toHaveLength(1);
    expect(cabinLayout('kestrel-t70').aisleXs).toHaveLength(1);
  });

  it('seats in a row never overlap and aisles stay clear', () => {
    for (const id of AIRLINER_IDS) {
      const lay = cabinLayout(id);
      const aisleW = interiorSpec(id).cabin.aisleW;
      const rowsBy = new Map<number, typeof lay.seats>();
      for (const s of lay.seats) rowsBy.set(s.row, [...(rowsBy.get(s.row) ?? []), s]);
      for (const seats of rowsBy.values()) {
        const sorted = [...seats].sort((a, b) => a.x - b.x);
        for (let i = 1; i < sorted.length; i++) {
          const gap = sorted[i].x - sorted[i - 1].x;
          expect(gap).toBeGreaterThan(0.4);
          // between seat groups there is an aisle: centre distance >= seat pitch + aisle width
          if (sorted[i].group !== sorted[i - 1].group) expect(gap).toBeGreaterThanOrEqual(sorted[i].width + aisleW - 1e-9);
        }
      }
    }
  });

  it('rowSeatXs is symmetric about the centreline', () => {
    const r = rowSeatXs([3, 3, 3], 0.5, 2.7);
    const sum = r.xs.reduce((a, b) => a + b, 0);
    expect(Math.abs(sum)).toBeLessThan(1e-9);
    expect(r.aisles).toHaveLength(2);
  });
});

describe('control -> animation mappings', () => {
  it('thrust levers: monotone with throttle, idle upright, reverse pulls aft past idle', () => {
    expect(throttleAngle(0)).toBe(0);
    expect(throttleAngle(1)).toBeCloseTo(THROTTLE_FWD, 9);
    expect(throttleAngle(0.5)).toBeGreaterThan(throttleAngle(1));
    expect(throttleAngle(0.5)).toBeLessThan(throttleAngle(0));
    expect(throttleAngle(0, 1)).toBeCloseTo(THROTTLE_REV, 9);
    expect(throttleAngle(0, 1)).toBeGreaterThan(0);
    expect(throttleAngle(5)).toBe(throttleAngle(1)); // clamped
    expect(throttleAngle(NaN as unknown as number)).toBeDefined();
  });

  it('flap lever snaps to the nearest detent and rests there', () => {
    expect(flapDetentIndex(0, 7)).toBe(0); expect(flapDetentIndex(1, 7)).toBe(6); expect(flapDetentIndex(0.5, 7)).toBe(3);
    expect(flapDetentIndex(0.52, 7)).toBe(3);
    // exactly on a detent the travel is exact; between detents it moves less than the command (it "sticks" in notches)
    expect(flapLeverTravel(0.5, 7)).toBeCloseTo(0.5, 9);
    expect(Math.abs(flapLeverTravel(0.55, 7) - 0.5)).toBeLessThan(0.05);
    let prev = -1;
    for (let f = 0; f <= 1.0001; f += 0.02) { const t = flapLeverTravel(f, 7); expect(t).toBeGreaterThanOrEqual(prev - 1e-9); prev = t; }
    expect(flapLeverAngle(1, 7)).toBeGreaterThan(flapLeverAngle(0, 7));
    expect(flapDetentIndex(1, 3)).toBe(2); // T70 has 3 detents
  });

  it('speedbrake: armed detent sits between stowed and the deployment range', () => {
    expect(speedbrakeTravel(0, false)).toBe(0);
    expect(speedbrakeTravel(0, true)).toBeGreaterThan(0);
    expect(speedbrakeTravel(0.01, true)).toBeLessThan(speedbrakeTravel(0.5, false));
    expect(speedbrakeTravel(1, false)).toBeCloseTo(1, 9);
    expect(speedbrakeAngle(1)).toBeGreaterThan(speedbrakeAngle(0));
  });

  it('sidestick / yoke deflect with the stick sense (pull = grip aft, roll right = tip right)', () => {
    const pull = sidestickAngles(1, 0); expect(pull.pitch).toBeGreaterThan(0); expect(pull.roll).toBeCloseTo(0, 12);
    const right = sidestickAngles(0, 1); expect(right.roll).toBeLessThan(0); // -Z rotation tips the grip to +X
    const y = yokeMotion(1, 1); expect(y.slide).toBeGreaterThan(0); expect(y.wheel).toBeLessThan(0);
    expect(sidestickAngles(3, -3).pitch).toBeCloseTo(sidestickAngles(1, 0).pitch, 12);
  });

  it('rudder pedals move in opposition, symmetric', () => {
    const p = pedalOffsets(0.6);
    expect(p.left).toBeCloseTo(-p.right, 12);
    expect(p.left).toBeGreaterThan(0); expect(p.right).toBeLessThan(0);
    expect(pedalOffsets(0).left).toBe(0);
  });

  it('gear annunciators: green when down, red in transit, dark when up, UNLK on lever/gear disagreement', () => {
    expect(gearAnnunciators(1, 1).nose).toEqual({ green: true, red: false });
    expect(gearAnnunciators(0, 0).left).toEqual({ green: false, red: false });
    expect(gearAnnunciators(0, 0.5).right).toEqual({ green: false, red: true });
    expect(gearAnnunciators(1, 0.5).unlk).toBe(true);
    expect(gearAnnunciators(1, 1).unlk).toBe(false);
    expect(gearAnnunciators(undefined, undefined).nose.green).toBe(true); // defaults: gear down
  });

  it('tiller prefers explicit nose-wheel steering, falls back to rudder', () => {
    expect(tillerValue(0.5, -1)).toBe(0.5); expect(tillerValue(undefined, -0.7)).toBe(-0.7); expect(tillerValue(2, 0)).toBe(1);
  });
});

describe('flight deck layout + view anchors', () => {
  it.each(AIRLINER_IDS)('%s: display slots only for catalog screens, with catalog aspect, inside the panel', (id) => {
    const spec = interiorSpec(id);
    const slots = screenSlots(spec, SCREEN_ASPECT);
    const names = slots.map((s) => s.name).sort();
    expect(names).toEqual(spec.info.screens.filter((n) => n !== 'fcu').sort());
    for (const s of slots) {
      expect(s.w / s.h).toBeCloseTo(SCREEN_ASPECT[s.name], 9);
      expect(Math.abs(s.x) + s.w / 2).toBeLessThan(spec.deck.halfW);
    }
    // no two displays overlap
    for (let i = 0; i < slots.length; i++) for (let j = i + 1; j < slots.length; j++) {
      const a = slots[i], b = slots[j];
      const ox = Math.abs(a.x - b.x) < (a.w + b.w) / 2, oy = Math.abs(a.v - b.v) < (a.h + b.h) / 2;
      expect(ox && oy, `${a.name} overlaps ${b.name}`).toBe(false);
    }
  });

  it.each(AIRLINER_IDS)('%s: view positions are inside the fuselage, cabin views inside the cabin range', (id) => {
    const spec = interiorSpec(id), lay = cabinLayout(id);
    const vp = viewPositions(spec, lay);
    const R = spec.info.fuselageDiameterM / 2;
    for (const p of [vp.aisle, vp.leftWindow, vp.rightWindow, vp.jumpseat]) expect(Math.hypot(p.x, p.y)).toBeLessThan(R);
    expect(vp.leftWindow.x).toBeLessThan(0); expect(vp.rightWindow.x).toBeGreaterThan(0);
    expect(vp.leftWindow.z).toBeGreaterThan(spec.info.cabinStartZ!); expect(vp.leftWindow.z).toBeLessThan(spec.info.cabinEndZ!);
    expect(vp.jumpseat.z).toBeGreaterThan(spec.info.eyePoint.z);   // behind the pilots
    expect(vp.jumpseat.z).toBeLessThan(spec.deck.zRear);           // in front of the door
  });
});

describe('batched geometry', () => {
  it('chamfered box: 44 triangles, outward normals, exact extents', () => {
    const g = chamferBoxGeometry(0.4, 0.2, 0.6, 0.04);
    expect(g.index!.count / 3).toBe(44);
    const p = g.getAttribute('position'), ix = g.index!;
    for (let i = 0; i < ix.count; i += 3) {
      const a = new Vector3().fromBufferAttribute(p, ix.getX(i)), b = new Vector3().fromBufferAttribute(p, ix.getX(i + 1)), c = new Vector3().fromBufferAttribute(p, ix.getX(i + 2));
      const n = b.clone().sub(a).cross(c.clone().sub(a));
      expect(n.lengthSq()).toBeGreaterThan(1e-12);
      expect(n.dot(a.clone().add(b).add(c).divideScalar(3))).toBeGreaterThan(0); // faces away from the centre
    }
    g.computeBoundingBox();
    expect(g.boundingBox!.max.x).toBeCloseTo(0.2, 6); expect(g.boundingBox!.max.z).toBeCloseTo(0.3, 6);
  });
  it('Batch merges with vertex colours and orients polygons to the hint', () => {
    const b = new Batch().box(1, 1, 1, 0xff0000).quad([0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1], 0x00ff00, [0, 1, 0]);
    const g = b.toGeometry();
    expect(g.getAttribute('color').count).toBe(g.getAttribute('position').count);
    expect(b.triangles).toBe(14);
    const ix = g.index!, p = g.getAttribute('position');
    const last = ix.count - 3;
    const a = new Vector3().fromBufferAttribute(p, ix.getX(last)), bb = new Vector3().fromBufferAttribute(p, ix.getX(last + 1)), c = new Vector3().fromBufferAttribute(p, ix.getX(last + 2));
    expect(bb.sub(a).cross(c.sub(a)).y).toBeGreaterThan(0);
  });
});

describe('airliner interior models (built headless)', () => {
  const controls = (over: Partial<ControlInputs> = {}): ControlInputs => ({ ...DEFAULT_CONTROLS, ...over });

  it.each(AIRLINER_IDS)('%s: screens = catalog screens, views present, budgets respected', (id) => {
    const m = buildAirlinerInterior(id);
    const info = AIRCRAFT_CATALOG[id];
    expect(Object.keys(m.screens).sort()).toEqual([...info.screens].sort());
    for (const k of Object.keys(m.screens)) expect((m.screens as Record<string, Mesh>)[k]).toBeInstanceOf(Mesh);
    const ids = m.views.map((v) => v.id);
    for (const want of ['captain', 'first-officer', 'jumpseat', 'cabin-left-window', 'cabin-right-window', 'cabin-aisle']) expect(ids).toContain(want);
    expect(m.views.every((v) => v.kind === 'interior')).toBe(true);
    const st = m.stats();
    expect(st.triangles).toBeLessThanOrEqual(120_000);
    expect(st.meshes).toBeLessThanOrEqual(80);
    expect(st.triangles).toBeGreaterThan(20_000);
    m.dispose();
  });

  it.each(AIRLINER_IDS)('%s: captain view = catalog eye point, FO mirrored, look limits +-120 deg / -35..+50', (id) => {
    const m = buildAirlinerInterior(id);
    const info = AIRCRAFT_CATALOG[id];
    m.group.updateMatrixWorld(true);
    const cap = m.views.find((v) => v.id === 'captain')!, fo = m.views.find((v) => v.id === 'first-officer')!;
    const wp = (o: Object3D) => new Vector3().setFromMatrixPosition(o.matrixWorld);
    expect(wp(cap.object).distanceTo(new Vector3(info.eyePoint.x, info.eyePoint.y, info.eyePoint.z))).toBeLessThan(1e-6);
    expect(wp(fo.object).distanceTo(new Vector3(info.firstOfficerEye!.x, info.firstOfficerEye!.y, info.firstOfficerEye!.z))).toBeLessThan(1e-6);
    expect(cap.fov).toBeGreaterThanOrEqual(65); expect(cap.fov).toBeLessThanOrEqual(75);
    expect(cap.allowLook).toBe(true);
    expect(cap.lookLimitDeg).toEqual({ yaw: 120, pitch: 50 });
    const lim = viewLookLimits(cap);
    expect(lim.pitchMin).toBeCloseTo(-35 * D2R, 9); expect(lim.pitchMax).toBeCloseTo(50 * D2R, 9); expect(lim.yaw).toBeCloseTo(120 * D2R, 9);
    // captain looks along -Z (forward); cabin-aisle looks aft (+Z); left window looks left (-X), right window right (+X)
    const dir = (v: ViewAnchor) => new Vector3(0, 0, -1).applyQuaternion(new Quaternion().setFromRotationMatrix(v.object.matrixWorld));
    expect(dir(cap).z).toBeLessThan(-0.99);
    expect(dir(m.views.find((v) => v.id === 'cabin-aisle')!).z).toBeGreaterThan(0.95);
    expect(dir(m.views.find((v) => v.id === 'cabin-left-window')!).x).toBeLessThan(-0.6);
    expect(dir(m.views.find((v) => v.id === 'cabin-right-window')!).x).toBeGreaterThan(0.6);
  });

  it('update() is robust to missing optional state / control fields and drives the levers', () => {
    const m = buildAirlinerInterior('corvid-n200');
    const find = (n: string) => { const out: Object3D[] = []; m.group.traverse((o) => { if (o.name === n) out.push(o); }); return out; };
    const minimal = { throttle: 0, elevator: 0, aileron: 0, rudder: 0, mixture: 1, flaps: 0, brakes: 0, elevatorTrim: 0 } as ControlInputs; // no gear/speedbrake/reverse...
    expect(() => m.update(minimal, state(), 0.016)).not.toThrow();
    const lv = find('thrust-lever');
    expect(lv).toHaveLength(2);
    m.update(controls({ throttle: 0 }), state(), 0.016);
    const idle = lv[0].rotation.x;
    m.update(controls({ throttle: 1 }), state(), 0.016);
    expect(lv[0].rotation.x).toBeLessThan(idle);                 // forward
    expect(lv[1].rotation.x).toBeCloseTo(lv[0].rotation.x, 9);
    m.update(controls({ throttle: 0, reverse: 1 }), state({ onGround: true }), 0.016);
    expect(lv[0].rotation.x).toBeGreaterThan(idle);              // reverse thrust levers come aft
    const flap = find('flap-lever')[0], sb = find('speedbrake-lever')[0];
    m.update(controls({ flaps: 0 }), state(), 0.016); const f0 = flap.rotation.x;
    m.update(controls({ flaps: 1 }), state(), 0.016); expect(flap.rotation.x).toBeGreaterThan(f0);
    m.update(controls({ speedbrake: 0 }), state(), 0.016); const s0 = sb.rotation.x;
    m.update(controls({ speedbrake: 1 }), state(), 0.016); expect(sb.rotation.x).toBeGreaterThan(s0);
    // sidesticks
    const sticks = [...find('sidestick-L'), ...find('sidestick-R')];
    expect(sticks).toHaveLength(2);
    m.update(controls({ elevator: 1, aileron: 1 }), state(), 0.016);
    expect(sticks[0].rotation.x).toBeGreaterThan(0.2); expect(sticks[0].rotation.z).toBeLessThan(-0.2);
    // gear lever moves with the command
    const g = find('gear-lever')[0];
    m.update(controls({ gear: 1 }), state({ gear: 1 }), 0.016); const gDown = g.position.y;
    m.update(controls({ gear: 0 }), state({ gear: 0 }), 0.016); expect(g.position.y).not.toBe(gDown);
    // pedals
    const pedals = find('pedal-cap-L').concat(find('pedal-cap-R'));
    m.update(controls({ rudder: 1 }), state(), 0.016);
    expect(pedals[0].position.z).toBeGreaterThan(pedals[1].position.z);
    m.dispose();
  });

  it('Kestrel T70 has yokes (column slides, wheel turns), the jets have sidesticks', () => {
    const t = buildAirlinerInterior('kestrel-t70');
    const names = (m: typeof t) => { const s = new Set<string>(); m.group.traverse((o) => s.add(o.name)); return s; };
    expect(names(t).has('yoke-L')).toBe(true); expect(names(t).has('sidestick-L')).toBe(false);
    const y = [] as Object3D[]; t.group.traverse((o) => { if (o.name === 'yoke-L') y.push(o); });
    const z0 = y[0].position.z;
    t.update(controls({ elevator: 1 }), state(), 0.016);
    expect(y[0].position.z).toBeGreaterThan(z0);
    const n = buildAirlinerInterior('corvid-n200');
    expect(names(n).has('sidestick-L')).toBe(true); expect(names(n).has('yoke-L')).toBe(false);
  });

  it('the Sparrow has no airliner interior (legacy cockpit stays in aircraft.ts)', () => {
    const m = buildAirlinerInterior('sparrow-gs1');
    expect(m.views).toEqual([]); expect(Object.keys(m.screens)).toHaveLength(0);
  });
});

describe('buildAircraft composition', () => {
  it.each(AIRLINER_IDS)('%s: exterior + interior under one group; views = interior then exterior; setInteriorView toggles visibility', (id) => {
    const a = buildAircraft(id as AircraftId);
    expect(a.id).toBe(id);
    expect(a.interior).toBeDefined(); expect(a.exterior).toBeDefined();
    expect(a.group.children).toContain(a.interior!.group);
    expect(a.group.children).toContain(a.exterior!.group);
    expect(a.views.slice(0, a.interior!.views.length).every((v) => v.kind === 'interior')).toBe(true);
    expect(a.screens).toBe(a.interior!.screens);
    a.setInteriorView(false); expect(a.interior!.group.visible).toBe(false);
    a.setInteriorView(true); expect(a.interior!.group.visible).toBe(true);
    // cockpitAnchor = captain eye
    a.group.updateMatrixWorld(true);
    const info = AIRCRAFT_CATALOG[id];
    expect(a.cockpitAnchor.position.distanceTo(new Vector3(info.eyePoint.x, info.eyePoint.y, info.eyePoint.z))).toBeLessThan(1e-9);
    for (let i = 0; i < 5; i++) a.setControls({ ...DEFAULT_CONTROLS, throttle: i / 5 }, state({ time: i * 0.05 }));
    a.dispose();
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe('camera view system', () => {
  function anchors(): { group: Group; views: ViewAnchor[] } {
    const group = new Group();
    const mk = (id: string, kind: 'interior' | 'exterior', x: number, y: number, z: number, yawDeg = 0, allowLook = true, fov = 70): ViewAnchor => {
      const o = new Object3D(); o.position.set(x, y, z); o.rotation.set(0, yawDeg * D2R, 0, 'YXZ'); group.add(o);
      return { id, label: id, kind, object: o, fov, allowLook, lookLimitDeg: { yaw: 120, pitch: 50 } };
    };
    return {
      group, views: [
        mk('wing-left', 'exterior', -15, 2, 4, 90, false, 55),
        mk('cabin-aisle', 'interior', 0, 1.2, -10, 180),
        mk('first-officer', 'interior', 0.55, 0.75, -13.3),
        mk('captain', 'interior', -0.55, 0.75, -13.3),
        mk('tail-fin', 'exterior', 0, 6, 14, 0, false, 40),
      ],
    };
  }

  it('cycle order: interior (captain, first officer, ... aisle), exterior in given order, then chase / orbit / tower', () => {
    const { views } = anchors();
    expect(viewCycleOrder(views)).toEqual(['captain', 'first-officer', 'cabin-aisle', 'wing-left', 'tail-fin', 'chase', 'orbit', 'tower']);
    expect(viewCycleOrder([])).toEqual(['chase', 'orbit', 'tower']);
  });

  it('installing views starts in the captain view; insideAircraft follows the view kind', () => {
    const rig = createCameraRig();
    const { group, views } = anchors();
    group.add(); // anchors are children of the group
    rig.setAircraftViews(views);
    expect(rig.mode).toBe('view'); expect(rig.currentView?.id).toBe('captain'); expect(rig.insideAircraft).toBe(true);
    expect(rig.setView('wing-left')).toBe(true); expect(rig.insideAircraft).toBe(false); expect(rig.currentView?.kind).toBe('exterior');
    expect(rig.setView('chase')).toBe(true); expect(rig.mode).toBe('chase'); expect(rig.currentView).toBeNull(); expect(rig.insideAircraft).toBe(false);
    expect(rig.setView('nope')).toBe(false);
    rig.setMode('cockpit'); // legacy name maps to the first interior view on an airliner
    expect(rig.currentView?.id).toBe('captain'); expect(rig.insideAircraft).toBe(true);
  });

  it('cycleView walks every entry once and wraps; legacy cycle() still works for aircraft without anchors', () => {
    const rig = createCameraRig();
    const { views } = anchors();
    rig.setAircraftViews(views);
    const seen: string[] = [rig.currentId];
    for (let i = 0; i < 7; i++) seen.push(rig.cycleView());
    expect(seen).toEqual(['captain', 'first-officer', 'cabin-aisle', 'wing-left', 'tail-fin', 'chase', 'orbit', 'tower']);
    expect(rig.cycleView()).toBe('captain'); // wraps
    expect(rig.insideAircraft).toBe(true);

    const legacy = createCameraRig();
    expect(legacy.mode).toBe('cockpit'); expect(legacy.insideAircraft).toBe(true);
    expect(legacy.cycle()).toBe('chase'); expect(legacy.insideAircraft).toBe(false);
    expect(legacy.cycle()).toBe('orbit'); expect(legacy.cycle()).toBe('tower'); expect(legacy.cycle()).toBe('cockpit');
    expect(legacy.currentView).toBeNull();
  });

  it('camera rides a moving, banked aircraft: pose stays rigidly attached to the anchor (+ small head lag)', () => {
    const rig = createCameraRig();
    const { group, views } = anchors();
    rig.setAircraftViews(views);
    const q = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.4).premultiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 1.0));
    const capObj = views[3].object;
    let maxErr = 0;
    for (let i = 0; i < 240; i++) {
      group.position.set(1000 - i * 1.3, 800, 5000 + i * 1.1); group.quaternion.copy(q); group.updateMatrixWorld(true);
      rig.update(group, state({ time: i / 60, velocity: { x: 80, y: 0, z: 0 } }), 1 / 60);
      if (i > 80) { // after the initial settle
        capObj.updateWorldMatrix(true, false);
        const target = new Vector3().setFromMatrixPosition(capObj.matrixWorld);
        maxErr = Math.max(maxErr, rig.camera.position.distanceTo(target));
      }
    }
    expect(maxErr).toBeLessThan(0.12);
    // orientation = aircraft orientation (looking along the anchor's -Z)
    const camDir = new Vector3(0, 0, -1).applyQuaternion(rig.camera.quaternion);
    const acDir = new Vector3(0, 0, -1).applyQuaternion(q);
    expect(camDir.angleTo(acDir)).toBeLessThan(0.05);
  });

  it('blends between views over ~0.9 s without a jump, carrying the start pose with the aircraft', () => {
    const rig = createCameraRig();
    const { group, views } = anchors();
    rig.setAircraftViews(views);
    const step = (i: number) => { group.position.set(0, 900, -i * 1.5); group.updateMatrixWorld(true); rig.update(group, state({ time: i / 60 }), 1 / 60); };
    for (let i = 0; i < 90; i++) step(i);
    const from = rig.camera.position.clone().sub(group.position);   // aircraft-relative
    rig.setView('cabin-aisle');
    step(90);
    const first = rig.camera.position.clone().sub(group.position);
    expect(first.distanceTo(from)).toBeLessThan(0.2);                // no snap on the first frame (smoothstep ease-in)
    let travelled = 0, last = first.clone();
    for (let i = 91; i < 91 + 70; i++) { step(i); const p = rig.camera.position.clone().sub(group.position); travelled += p.distanceTo(last); last = p; }
    const target = new Vector3(); views[1].object.updateWorldMatrix(true, false); target.setFromMatrixPosition(views[1].object.matrixWorld).sub(group.position);
    expect(last.distanceTo(target)).toBeLessThan(0.1);               // arrived
    expect(travelled).toBeLessThan(from.distanceTo(target) * 1.5 + 0.3); // and took a direct route (no flying off with the aircraft)
    expect(rig.camera.fov).toBeCloseTo(views[1].fov, 0);
  });

  it('look-around is limited by lookLimitDeg and ignored for non-look anchors', () => {
    const rig = createCameraRig();
    const { group, views } = anchors();
    rig.setAircraftViews(views);
    group.updateMatrixWorld(true);
    const yawOf = () => { const d = new Vector3(0, 0, -1).applyQuaternion(rig.camera.quaternion); return Math.atan2(-d.x, -d.z) / D2R; };
    const pitchOf = () => { const d = new Vector3(0, 0, -1).applyQuaternion(rig.camera.quaternion); return Math.asin(d.y) / D2R; };
    for (let i = 0; i < 100; i++) rig.update(group, state({ time: i / 60 }), 1 / 60);
    rig.look(-1e6, 0);   // hard left
    for (let i = 0; i < 100; i++) rig.update(group, state({ time: 2 + i / 60 }), 1 / 60);
    expect(yawOf()).toBeGreaterThan(115); expect(yawOf()).toBeLessThanOrEqual(120.5);
    rig.look(2e6, 0);    // hard right
    for (let i = 0; i < 100; i++) rig.update(group, state({ time: 4 + i / 60 }), 1 / 60);
    expect(yawOf()).toBeLessThan(-115); expect(yawOf()).toBeGreaterThanOrEqual(-120.5);
    rig.recenter(); rig.look(0, 1e6); // look down
    for (let i = 0; i < 100; i++) rig.update(group, state({ time: 6 + i / 60 }), 1 / 60);
    expect(pitchOf()).toBeLessThan(-30); expect(pitchOf()).toBeGreaterThanOrEqual(-35.5);
    rig.recenter(); rig.look(0, -1e6); // look up
    for (let i = 0; i < 100; i++) rig.update(group, state({ time: 8 + i / 60 }), 1 / 60);
    expect(pitchOf()).toBeGreaterThan(45); expect(pitchOf()).toBeLessThanOrEqual(50.5);
    // exterior anchor without look: input ignored
    rig.setView('wing-left');
    for (let i = 0; i < 120; i++) rig.update(group, state({ time: 10 + i / 60 }), 1 / 60);
    const before = rig.camera.quaternion.clone();
    rig.look(500, 500); rig.update(group, state({ time: 13 }), 1 / 60);
    expect(rig.camera.quaternion.angleTo(before)).toBeLessThan(1e-3);
  });

  it.each([1 / 60, 0.1, 0.5, 5])('stays finite and attached to the anchor at dt=%f (stability fix preserved for view mode)', (dt) => {
    const rig = createCameraRig();
    const { group, views } = anchors();
    rig.setAircraftViews(views);
    for (let i = 0; i < 400; i++) {
      const v = { x: Math.sin(i) * 30, y: Math.cos(i * 1.3) * 20, z: -80 - Math.sin(i * 0.7) * 40 };
      group.position.set(0, 500, 0); group.updateMatrixWorld(true);
      rig.update(group, state({ velocity: v, engineRunning: true }), dt);
    }
    const p = rig.camera.position;
    expect(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)).toBe(true);
    const target = new Vector3().setFromMatrixPosition(views[3].object.matrixWorld);
    expect(p.distanceTo(target)).toBeLessThan(0.5);
  });
});
