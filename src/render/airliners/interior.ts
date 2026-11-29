/**
 * AIRLINER INTERIORS (flight deck + passenger cabin) for the Corvid N200, Albatross W300 and Kestrel T70.
 *
 *   buildAirlinerInterior(id) -> InteriorModel (see ./types.ts)
 *
 * Body frame: origin at the CG, nose -Z, right +X, up +Y. The model is an opaque shell with window / windscreen OPENINGS, so with the
 * exterior hull hidden (ExteriorModel.setInteriorView(true)) the world shows through them. 100% procedural (no asset files).
 * Pure layout / control-mapping logic lives in ./interior/layout.ts (unit-tested without a GPU).
 */
import { Group, Mesh, Object3D, type Texture } from 'three';
import type { AircraftState, ControlInputs } from '../../contract';
import { AIRCRAFT_CATALOG, type AircraftId, type ScreenName } from '../../aircraft/catalog';
import type { InteriorModel, ViewAnchor } from './types';
import { InteriorLighting } from './interior/materials';
import { buildFlightDeck } from './interior/flightdeck';
import { buildCabin } from './interior/cabin';
import { cabinLayout, interiorSpec, isAirlinerId, viewPositions, type CabinLayout, type InteriorSpec } from './interior/layout';
import { renderState } from '../state';

export * from './interior/layout';

export interface AirlinerInterior extends InteriorModel {
  readonly spec: InteriorSpec | null;
  readonly layout: CabinLayout | null;
  /** Draw calls (meshes) and triangle count of the whole interior (instances counted). */
  stats(): { meshes: number; triangles: number };
  /** Cabin-light level in effect (0..1). */
  readonly cabinLightLevel: number;
  /** Tuning handles for the interior lighting model (direct sun/moon scale, indirect sky scale). */
  readonly lighting: { direct: { value: number }; indirect: { value: number } };
}

const D2R = Math.PI / 180;

export function buildAirlinerInterior(id: AircraftId): AirlinerInterior {
  if (!isAirlinerId(id)) {
    // the Sparrow keeps its legacy cockpit (src/render/cockpit.ts)
    const g = new Group(); g.name = 'interior-none';
    return {
      group: g, screens: {}, setScreenTexture() {}, update() {}, views: [], setCabinLights() {}, dispose() {}, spec: null, layout: null,
      stats: () => ({ meshes: 0, triangles: 0 }), cabinLightLevel: 0, lighting: { direct: { value: 1 }, indirect: { value: 1 } },
    };
  }
  const spec = interiorSpec(id);
  const info = AIRCRAFT_CATALOG[id];
  const L = new InteriorLighting(spec.floorY, spec.ceilY);
  L.level = 0.85;

  const mats = {
    matte: L.standard({ roughness: 0.92, vertexColors: true }),
    semi: L.standard({ roughness: 0.55, vertexColors: true, envMapIntensity: 0.8 }),
    gloss: L.standard({ roughness: 0.3, vertexColors: true, envMapIntensity: 1.0 }),
    metal: L.standard({ roughness: 0.34, metalness: 0.9, vertexColors: true, envMapIntensity: 1.0 }),
    fabric: L.standard({ roughness: 1.0, vertexColors: true, envMapIntensity: 0.3 }),
  };

  const group = new Group();
  group.name = `interior-${id}`;
  const deck = buildFlightDeck(id, L, mats);
  const cabin = buildCabin(id, L, mats);
  group.add(deck.group, cabin.group);

  // ---- view anchors ------------------------------------------------------------------------------------------------------------------
  const layout = cabin.layout;
  const vp = viewPositions(spec, layout);
  const mkAnchor = (name: string, p: { x: number; y: number; z: number }, yaw = 0, pitch = 0): Object3D => {
    const o = new Object3D(); o.name = `anchor-${name}`;
    o.position.set(p.x, p.y, p.z);
    o.rotation.set(pitch * D2R, yaw * D2R, 0, 'YXZ');
    group.add(o);
    return o;
  };
  const eyeC = info.eyePoint, eyeF = info.firstOfficerEye ?? { x: -eyeC.x, y: eyeC.y, z: eyeC.z };
  const views: ViewAnchor[] = [
    { id: 'captain', label: 'Captain', kind: 'interior', object: mkAnchor('captain', eyeC), fov: 70, allowLook: true, lookLimitDeg: { yaw: 120, pitch: 50 } },
    { id: 'first-officer', label: 'First Officer', kind: 'interior', object: mkAnchor('first-officer', eyeF), fov: 70, allowLook: true, lookLimitDeg: { yaw: 120, pitch: 50 } },
    { id: 'jumpseat', label: 'Jumpseat', kind: 'interior', object: mkAnchor('jumpseat', vp.jumpseat), fov: 68, allowLook: true, lookLimitDeg: { yaw: 120, pitch: 50 } },
    { id: 'cabin-aisle', label: 'Cabin - aisle', kind: 'interior', object: mkAnchor('cabin-aisle', vp.aisle, 180, -2), fov: 68, allowLook: true, lookLimitDeg: { yaw: 150, pitch: 45 } },
    { id: 'cabin-left-window', label: 'Cabin - left window', kind: 'interior', object: mkAnchor('cabin-left-window', vp.leftWindow, 90 - vp.windowYawDeg, vp.windowPitchDeg), fov: 78, allowLook: true, lookLimitDeg: { yaw: 70, pitch: 40 } },
    { id: 'cabin-right-window', label: 'Cabin - right window', kind: 'interior', object: mkAnchor('cabin-right-window', vp.rightWindow, -(90 - vp.windowYawDeg), vp.windowPitchDeg), fov: 78, allowLook: true, lookLimitDeg: { yaw: 70, pitch: 40 } },
  ];
  // keep the window the passenger looks through open
  for (const [side, z] of [[-1, vp.leftWindow.z], [1, vp.rightWindow.z]] as const) {
    const i = cabin.windowIndexNearest(side, z);
    if (i >= 0) cabin.setShadeClosure(i, 0);
  }

  const screens: Partial<Record<ScreenName, Mesh>> = { ...deck.screens };
  group.updateMatrixWorld(true);

  const model: AirlinerInterior = {
    group, screens, views, spec, layout,
    get cabinLightLevel() { return L.level; },
    lighting: L,
    setScreenTexture(name: ScreenName, tex: Texture) { deck.setScreenTexture(name, tex); },
    update(c: ControlInputs, s: AircraftState, dt: number) {
      L.apply(renderState.exposure, renderState.night);
      deck.update(c, s, dt);
    },
    setCabinLights(level: number) { L.setLevel(level); },
    stats() {
      let meshes = 0, triangles = 0;
      group.traverse((o) => {
        const m = o as Mesh; if (!m.isMesh || !m.geometry) return; meshes++;
        const g = m.geometry; const n = g.index ? g.index.count / 3 : g.getAttribute('position').count / 3;
        const inst = (m as unknown as { isInstancedMesh?: boolean; count: number });
        triangles += n * (inst.isInstancedMesh ? inst.count : 1);
      });
      return { meshes, triangles };
    },
    dispose() {
      group.traverse((o) => { const m = o as Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
      L.dispose();
    },
  };
  void cabinLayout;
  return model;
}
