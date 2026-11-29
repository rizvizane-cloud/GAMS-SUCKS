import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { createCameraRig } from '../src/render/camera';
import type { AircraftState } from '../src/contract';

function state(over: Partial<AircraftState> = {}): AircraftState {
  return {
    position: { x: 0, y: 500, z: 0 }, velocity: { x: 0, y: 0, z: -40 }, quaternion: { x: 0, y: 0, z: 0, w: 1 },
    angularVelocity: { x: 0, y: 0, z: 0 }, engineRPM: 2300, fuelKg: 80, flapsActual: 0, onGround: false,
    stalled: false, crashed: false, engineRunning: true, time: 0, ...over,
  };
}

describe('camera rig numerical stability', () => {
  it.each([1 / 60, 1 / 10, 0.1, 0.5, 5])('cockpit camera stays finite and near the aircraft at dt=%f', (dt) => {
    const rig = createCameraRig();
    rig.setMode('cockpit');
    const plane = new THREE.Group();
    for (let i = 0; i < 400; i++) {
      // Aggressive manoeuvring: velocity changes every frame to excite the head-motion model.
      const v = { x: Math.sin(i) * 30, y: Math.cos(i * 1.3) * 20, z: -40 - Math.sin(i * 0.7) * 25 };
      const s = state({ velocity: v });
      plane.position.set(0, 500, 0);
      plane.updateMatrixWorld(true);
      rig.update(plane, s, dt);
    }
    const p = rig.camera.position;
    expect(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)).toBe(true);
    expect(p.distanceTo(plane.position)).toBeLessThan(3);
  });
});
