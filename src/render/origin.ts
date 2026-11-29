/**
 * Floating-origin helper.
 *
 * WHY: world coordinates reach ~60 km. Three.js computes modelView matrices on the CPU in double precision, so objects whose
 * geometry is local to the object (aircraft, buildings, trees) render fine at any distance. What breaks first is geometry
 * with vertices stored in absolute world coordinates (terrain tiles) and anything computed in float32 in shaders from
 * world positions (4 mm resolution at 60 km is still fine; shadow-map texel snapping and cloud/cirrus noise are the
 * sensitive consumers, and they are handled by `Sky.originOffset`).
 *
 * HOW (main.ts):
 *   const worldRoot = new THREE.Group(); scene.add(worldRoot);          // terrain, runway, vegetation, aircraft group, ...
 *   const origin = new FloatingOrigin(worldRoot, 6000);                  // rebase when the camera is >6 km from the origin
 *   // each frame, AFTER the camera rig update (camera is a scene child, NOT under worldRoot, in render coordinates):
 *   //   aircraft.group.position.set(state.position...)  // world coords (it is under worldRoot, so it is shifted for free)
 *   //   if (origin.update(camera)) { sky.originOffset.set(origin.origin.x, origin.origin.z); rig.translate(origin.lastShift); }
 *   //   camera stays in render space: the rig reads `aircraft.matrixWorld`, which already includes worldRoot's offset.
 * Only X/Z are rebased: Y (altitude MSL) stays absolute because the sky and fog use it directly.
 * Everything that needs true world coordinates (physics, terrain queries, tower camera position) should use
 * `origin.toWorld()` / `origin.toRender()`.
 */
import { Object3D, Vector3 } from 'three';

export class FloatingOrigin {
  /** World position of the render origin (y is always 0). */
  readonly origin = new Vector3();
  /** The render-space shift applied by the last rebase (new render position = old + lastShift). Feed it to `rig.translate()`. */
  readonly lastShift = new Vector3();
  constructor(public root: Object3D, public threshold = 6000) {}

  /** Re-centre if `cameraRender` (a position in render space) strayed beyond the threshold. Returns true when the origin moved. */
  update(cameraRender: { position: Vector3 }): boolean {
    const p = cameraRender.position;
    if (Math.hypot(p.x, p.z) <= this.threshold) return false;
    // snap to a 1 km grid so repeated rebases produce identical float rounding
    const dx = Math.round(p.x / 1000) * 1000, dz = Math.round(p.z / 1000) * 1000;
    this.origin.x += dx; this.origin.z += dz;
    this.root.position.set(-this.origin.x, 0, -this.origin.z);
    this.root.updateMatrixWorld(true);
    // keep the camera where it is in the world: shift it opposite
    p.x -= dx; p.z -= dz;
    this.lastShift.set(-dx, 0, -dz);
    return true;
  }
  toRender(world: { x: number; y: number; z: number }, out = new Vector3()): Vector3 {
    return out.set(world.x - this.origin.x, world.y, world.z - this.origin.z);
  }
  toWorld(render: { x: number; y: number; z: number }, out = new Vector3()): Vector3 {
    return out.set(render.x + this.origin.x, render.y, render.z + this.origin.z);
  }
}
