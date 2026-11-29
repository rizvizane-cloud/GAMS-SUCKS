/**
 * Open Skies RENDER module - public API (all content is procedural: no image/model/font assets, all GLSL hand-written).
 *
 *   createRenderer(canvas) -> { renderer, scene, resize(), render(camera), setQuality(), setRenderScale(), setPostEffects(), stats() }
 *   createSky(scene)       -> Sky { update(hours, camera, dt), sunDirection, moonDirection, clouds, sunLight, fog, shadowFocus, ... }
 *   buildAircraft()        -> AircraftModel { group, cockpitAnchor, setControls(c, s), panelMount, setPanelTexture(tex), lights, ... }
 *   createCameraRig()      -> CameraRig { camera, update(aircraftObject3D, state, dt), setMode(m), mode, look(dx, dy), zoom(d), ... }
 *   FloatingOrigin         -> optional render-origin helper (see origin.ts)
 *
 * WIRING (main.ts), per frame:
 *   const r = createRenderer(canvas);            // creates the Scene too (r.scene)
 *   const sky = createSky(r.scene);              // lights, fog, sky dome, clouds, shadows, IBL. Call BEFORE adding other lit objects.
 *   const plane = buildAircraft(); r.scene.add(plane.group);
 *   const rig = createCameraRig();
 *   frame(dt):
 *     plane.group.position.set(s.position.x, s.position.y, s.position.z);           // body frame: nose -Z, right +X, up +Y
 *     plane.group.quaternion.set(s.quaternion.x, s.quaternion.y, s.quaternion.z, s.quaternion.w);
 *     plane.setControls(controls, s);                                               // animates surfaces, prop, gear, lights, cockpit
 *     rig.update(plane.group, s, dt);                                               // reads the group's matrixWorld (floating-origin safe)
 *     sky.shadowFocus = rig.focus; sky.shadowRadius = rig.shadowRadius;             // keep the shadow map around the aircraft
 *     sky.update(hoursOfDay, rig.camera, dt);                                       // sun, fog, lights, clouds, exposure
 *     world.update(rig.camera, dt, sky.sunDirection);
 *     r.render(rig.camera);                                                         // HDR MSAA -> bloom -> tone map -> canvas
 *   window 'resize' -> r.resize().   Keys: rig.cycle() (camera), rig.look(dx, dy) / rig.setLookInput(x, y), rig.zoom(wheel).
 *
 * UNITS / FRAMES: SI units; world +X east, +Y up, +Z south; aircraft nose -Z. `sky.sunDirection` points TOWARDS the sun.
 *
 * Lighting contract for other modules: `scene.fog` is an exponential-squared FogExp2 whose colour tracks the sky at the
 * horizon in the camera heading (aerial perspective), the key light is `sky.sunLight` (sun by day, moon at night; its colour is
 * an irradiance in physical-ish units, white sunlit surface ~ colour/pi), ambient comes from `scene.environment` (a PMREM of
 * the live sky, standard materials pick it up automatically) with `sky.hemiLight` as fallback. Custom ShaderMaterials should read
 * `fog`, `sky.sunDirection`, `sky.sunLight.color` and may sample `sky.clouds.shadowMap` / call `sky.clouds.shadowAt(x, z)`.
 * Depth: reversed-Z + float depth (or logarithmic fallback): custom shaders must use the standard `projectionMatrix`.
 */
/**
 * Render module public API (see docs/ARCHITECTURE.md). Everything is procedural: no image/model/font assets.
 */
export { createRenderer, QUALITY_PRESETS } from './renderer';
export type { RendererHandle, QualityLevel } from './renderer';
export { createSky, snapToTexel } from './sky';
export type { Sky } from './sky';
export { buildAircraft, PANEL_ASPECT } from './aircraft';
export type { AircraftModel } from './aircraft';
export { PANEL_WIDTH_M, PANEL_HEIGHT_M, EYE_POINT } from './cockpit';
export { GEAR_BOTTOM_Y } from './gear';
export { createCameraRig, CAMERA_MODES } from './camera';
export type { CameraRig, CameraMode } from './camera';
export { FloatingOrigin } from './origin';
export { sunDirection, moonDirection, sunElevation, DEFAULT_LOCATION } from './solar';
export type { Location } from './solar';
export type { CloudQuality } from './clouds';
