/** Shared render-side interfaces for the airliner models. (Integrator-owned; do not change without telling the integrator.) */
import type * as THREE from 'three';
import type { AircraftState, ControlInputs } from '../../contract';
import type { ScreenName } from '../../aircraft/catalog';

export interface ViewAnchor {
  id: string;                 // e.g. 'captain', 'first-officer', 'jumpseat', 'cabin-left-window', 'cabin-aisle', 'wing-left', 'tail-fin', 'nose-gear'
  label: string;              // shown in the UI
  kind: 'interior' | 'exterior';
  object: THREE.Object3D;     // camera is placed at this object's world transform, looking along its -Z
  fov: number;                // vertical degrees
  allowLook: boolean;         // mouse/keys can rotate the view within limits
  lookLimitDeg?: { yaw: number; pitch: number };
}

export interface ExteriorModel {
  group: THREE.Group;         // origin = CG, body frame (nose -Z, right +X, up +Y); see src/aircraft/catalog.ts
  /** Animate control surfaces, slats/flaps, spoilers, gear + doors, reversers, fans/props, wheels, lights from the state. */
  update(c: ControlInputs, s: AircraftState, dt: number): void;
  /** Exterior camera anchors (tail fin, wing tip/wing root, nose gear, belly...). */
  views: ViewAnchor[];
  /** Toggle meshes that would block interior cameras or double-draw (e.g. hide the windscreen glass inside the cockpit). */
  setInteriorView(inside: boolean): void;
  lights: { nav: THREE.Light[]; strobe: THREE.Light[]; beacon: THREE.Light[]; landing: THREE.Light[] };
  dispose(): void;
}

export interface InteriorModel {
  group: THREE.Group;         // same frame as the exterior
  /** Meshes where glass-cockpit display textures are mapped. Present only for the screens this aircraft has. */
  screens: Partial<Record<ScreenName, THREE.Mesh>>;
  setScreenTexture(name: ScreenName, tex: THREE.Texture): void;
  /** Move yokes/sidesticks, throttle levers, flap/gear/speedbrake levers, rudder pedals, trim wheel from the controls/state. */
  update(c: ControlInputs, s: AircraftState, dt: number): void;
  views: ViewAnchor[];
  setCabinLights(level: number): void; // 0..1 (night = dim)
  dispose(): void;
}
