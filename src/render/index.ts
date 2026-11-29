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
 *
 * GRAPHICS UPGRADE (fx) - everything below is additive, the calls above are unchanged:
 *   renderer:  setPostEffects({ ao, aa:'taa'|'none', godRays, lensFlare, chromatic, dof, grade, sharpen, autoExposure, exposureBias, bloom, vignette,
 *              grain, toneMapping:'filmic'|'aces'|'agx', aoRadius, reset }), getPostEffects(), setInteriorFocus({distance, range, strength}|null),
 *              setInsideAircraft(bool) (windscreen rain droplets + interior exposure), setDynamicResolution({targetMs, min, max, enabled}),
 *              snapAdaptation(), setTimeStep(dt|null), postStats(); quality presets now also set cascades / shadow taps / AO / rays / particles.
 *   shadows:   `sky.sunLight` carries 4 concentric cascades (radius * 4^k around `sky.shadowFocus`, texel-snapped, soft PCF, receiver-plane bias).
 *              Custom ShaderMaterials: `scene.userData.registerShadowReceiver(material)`; contract + GLSL snippets in shaderPatch.ts.
 *   weather:   `sky.setWeather({ preset?: 'clear'|'scattered'|'overcast'|'rain'|'storm'|'fog', rain?, fog?, cover?, wind?: {x, z}, snow? })`,
 *              `sky.getWeather()`, `sky.weather.snap()/flash()`; `scene.userData.wetness` = shared `{ value }` uniform (0..1) for wet-surface looks;
 *              `scene.userData.registerWetSurface(material)`; `sky.groundElevation` (ground-fog base, default 120 m).
 *   fog:       the scene's FogExp2 is now integrated over an exponential height profile (+ ground-fog bank + sun-side glow) by the standard fog chunks.
 *   materials: addDetailNormal, createClearcoatPaint, addSpecularOcclusion, makeWettable, createEmissiveLight, updateNightGlow (materials.ts).
 */
/**
 * Render module public API (see docs/ARCHITECTURE.md). Everything is procedural: no image/model/font assets.
 */
export { createRenderer, QUALITY_PRESETS } from './renderer';
export type { RendererHandle, QualityLevel, PostEffectOptions, InteriorFocus, DynamicResolutionOptions, RendererOptions } from './renderer';
export type { PostSettings } from './postfx/pipeline';
export { createSky, snapToTexel } from './sky';
export type { Sky } from './sky';
export { WEATHER_PRESETS } from './weather';
export type { WeatherParams, WeatherPreset, WeatherState } from './weather';
export { registerShadowReceiver, registerWetSurface, SHADOW_RECEIVER_FRAG, SHADOW_RECEIVER_VERT, SHADOW_RECEIVER_VERT_PARS } from './shaderPatch';
export {
  addDetailNormal, createClearcoatPaint, addSpecularOcclusion, makeWettable, createEmissiveLight, updateNightGlow,
} from './materials';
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
