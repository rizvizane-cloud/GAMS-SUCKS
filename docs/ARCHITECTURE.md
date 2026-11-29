# Open Skies — Architecture

A browser flight simulator: WebGL2 via Three.js (MIT) with hand-written GLSL shaders, a
physics-based 6-DOF flight model, and **100% procedural content** (no downloaded art, models,
textures, fonts or audio samples). See `ASSETS.md` for provenance rules.

## Stack
TypeScript, Vite, Three.js r187 (rendering API only), Vitest. Nothing else at runtime.

## Frames & units
Defined in `src/contract.ts` (authoritative). SI units. World = Three.js frame (+X east, +Y up, +Z south;
north = -Z). Body: nose -Z, right wing +X, up +Y.

## Module ownership (disjoint — do not edit another module's files)
| Dir | Owns | Public entry points |
|---|---|---|
| `src/sim/` | Flight dynamics, atmosphere, engine/prop, gear/ground, wind/turbulence | `createFlightModel(): FlightModel`, `isaAtmosphere(altM)`, `AIRCRAFT` params |
| `src/world/` | Terrain heightfield, terrain mesh + shaders, airport/runway, vegetation, water | `createTerrainProvider(seed?): TerrainProvider`, `createWorld(scene, terrain): World` |
| `src/render/` | Renderer, sky/atmosphere, sun, clouds, aircraft + cockpit models, cameras, post | `createRenderer(canvas)`, `createSky()`, `buildAircraft()`, `createCameraRig()` |
| `src/ui/`, `src/input/` | Instruments, HUD, menus, keyboard/gamepad, procedural audio | `createInstrumentPanel()`, `createHud()`, `createInput()`, `createEngineAudio()` |
| `src/main.ts`, `src/contract.ts`, `docs/` | Integrator only | — |

## Integration points (exact signatures)
```ts
// src/sim/index.ts
export function createFlightModel(): FlightModel;
export function isaAtmosphere(altitudeM: number): { T: number; p: number; rho: number; a: number };
// src/world/index.ts
export function createTerrainProvider(seed?: number): TerrainProvider;
export interface World { group: THREE.Group; update(camera: THREE.PerspectiveCamera, dt: number, sunDir: THREE.Vector3): void; dispose(): void }
export function createWorld(scene: THREE.Scene, terrain: TerrainProvider): World;
export const RUNWAY: { heading: 0; lengthM: 1500; widthM: 30; centerX: 0; centerZ: 0; elevationM: number };
// src/render/index.ts
export function createRenderer(canvas: HTMLCanvasElement): { renderer: THREE.WebGLRenderer; scene: THREE.Scene; resize(): void; render(camera: THREE.Camera): void };
export interface Sky { update(timeOfDayHours: number, camera: THREE.Camera, dt: number): void; sunDirection: THREE.Vector3; dispose(): void }
export function createSky(scene: THREE.Scene): Sky;
export interface AircraftModel { group: THREE.Group; cockpitAnchor: THREE.Object3D; setControls(c: ControlInputs, s: AircraftState): void }
export function buildAircraft(): AircraftModel;
export function createCameraRig(): { camera: THREE.PerspectiveCamera; update(aircraft: THREE.Object3D, s: AircraftState, dt: number): void; setMode(m: 'cockpit'|'chase'|'orbit'|'tower'): void; mode: string };
// src/ui + src/input
export function createInput(): { poll(dt: number): ControlInputs; onAction(cb: (a: 'pause'|'reset'|'camera'|'help') => void): void; dispose(): void };
export function createInstrumentPanel(parent: HTMLElement): { update(d: FlightData, s: AircraftState): void; setVisible(v: boolean): void };
export function createHud(parent: HTMLElement): { update(d: FlightData, s: AircraftState, fps: number): void; setVisible(v: boolean): void };
export function createEngineAudio(): { start(): void; update(s: AircraftState, d: FlightData): void; setMuted(m: boolean): void };
```
Runway: centred at the world origin, 1500 m x 30 m, heading 0 (north, -Z), terrain is flat (elevation `RUNWAY.elevationM`)
within ~2.5 km of the origin and blends into procedural hills/mountains/water beyond.
Spawn at (0, +700) heading 0 (south end of runway, facing north).

## Realism targets
- Fixed-step integration at 120 Hz (RK4 or semi-implicit with sub-stepping), deterministic.
- ISA atmosphere, density altitude, TAS/IAS/CAS, dynamic pressure.
- Aerodynamics from coefficients (CL/CD/Cm vs alpha incl. post-stall, control/damping derivatives, ground effect,
  flap effects, prop slipstream, P-factor, torque), NOT scripted behaviour.
- Fixed-pitch propeller + piston engine (power vs RPM/MP/altitude/mixture), fuel burn.
- Tricycle gear with spring/damper, tyre friction, brakes, nose-wheel steering; surface-dependent friction.
- Rendering: physically-based sky scattering (Rayleigh+Mie), aerial perspective fog, PBR materials, shadows,
  tone mapping, procedural terrain with triplanar/slope-based shading, instanced vegetation, volumetric-style clouds.

## Verification
Unit tests (Vitest) for sim; headless Chromium (Playwright, SwiftShader) screenshots for rendering.

---
# Phase 2 — airliners, multiple POVs, graphics upgrade

**Shared, integrator-owned files (agents READ, never edit):** `src/contract.ts`, `src/aircraft/catalog.ts`, `src/render/airliners/types.ts`, `src/main.ts`, `docs/`.
If you believe a catalog number is wrong or the contract needs a field, say so in your final report; do not edit those files.

## New aircraft (all ORIGINAL + FICTIONAL, made by "Open Skies Aerospace"; no real manufacturer/type/airline names, logos or liveries)
`sparrow-gs1` (existing trainer), `corvid-n200` (narrowbody twin-jet), `albatross-w300` (widebody twin-jet), `kestrel-t70` (regional turboprop).
Geometry, mass, speeds, gear layout, eye points and screen lists live in `src/aircraft/catalog.ts`. Body-frame origin = CG. Sim and render both use `gear[*].contact`.

## Module ownership (disjoint)
| Owner | Files |
|---|---|
| sim | `src/sim/**`, `tests/sim*.test.ts` — `createFlightModel(id?: AircraftId)`, per-aircraft data in `src/sim/aircraft/<id>.ts` |
| exterior | `src/render/airliners/exterior.ts`, `src/render/airliners/exterior/**`, `tests/exterior*.test.ts`, `tools/exterior-*` — `buildAirlinerExterior(id): ExteriorModel` |
| interior | `src/render/airliners/interior.ts`, `src/render/airliners/interior/**`, `src/render/aircraft.ts` (`buildAircraft(id?)` composition), `src/render/camera.ts`, `tests/interior*.test.ts`, `tools/interior-*` — `buildAirlinerInterior(id): InteriorModel`, camera views |
| fx | existing top-level `src/render/*` EXCEPT `aircraft.ts`, `camera.ts`, `airliners/**` (renderer, sky, atmosphere, clouds, materials, shaders, new post-processing/shadows/weather), `tests/fx*.test.ts`, `tools/fx-*` |
| world | `src/world/**`, `tests/world*.test.ts`, `tools/world-*` |
| ui | `src/ui/**`, `src/input/**`, `tests/ui*.test.ts`, `tests/input*.test.ts`, `tools/ui-*` |
Never edit a file you don't own; copy a helper into your own directory instead. No git commands. Don't run `npm install` (ask for a dependency in your report). Use your own Vite port when you start one (exterior 5301, interior 5302, ui 5303, fx 5304, world 5305) and kill it afterwards; pass `--strictPort`. `npx tsc --noEmit` may show errors in files other agents are editing right now; fix only your own.

## Interior/exterior contract (see `src/render/airliners/types.ts`)
Exterior `setInteriorView(true)` hides the fuselage hull + windscreen glass (keeps wings, tail, engines, gear, lights) so interior cameras see out through window openings cut in the interior's own opaque cabin/cockpit shell. `rig.insideAircraft` tells main which to call.

## Runway & airports (world)
`RUNWAY` becomes 3600 m x 45 m, heading 0, centred at the origin, elevation 120 m; flat plateau radius >= 4.5 km blending out by ~10 km. Spawn at the south end (z ~ +1700). `AIRPORTS: { id, name, x, z, headingRad, lengthM, widthM, elevationM }[]` lists the home airport plus a second one ~25-35 km away (fictional names).

## Glass displays (ui -> render)
`createGlassDisplays(id, opts?)` returns canvases keyed by `ScreenName`, sized per `SCREEN_PIXELS`; render maps them to `InteriorModel.screens[name]` meshes.

## Shadows (fx <-> world)
fx publishes `scene.userData.registerShadowReceiver(material)` if it adds cascaded shadows; world calls it (when present) for its custom materials.

## Autopilot
Phase 3 (integrator): `src/autopilot/` implements `AutopilotState` from the contract; ui only DISPLAYS it and emits actions.

## Sim API as built (phase 2)
`createFlightModel(id: AircraftId = 'sparrow-gs1')` dispatches to the trainer model or the airliner model (`src/sim/airliner/`, per-aircraft data in `src/sim/aircraft/<id>.ts`, built from the catalog).
Airliner extras: `reset(spawn, terrain, { flapsDetent?, gearDown?, throttle? })`, `setLoadout({ fuelKg, payloadKg })`, `failEngine(i)`, `startEngine(i?)`, `stopEngine(i?)`, `trim()`, `flightLaw` ('normal' fly-by-wire | 'direct'), `diagnostics`, `crashReason`.
Exports: `trimFlight(tas, alt, { aircraft, massKg, flapsDetent, gearDown, ... })`, `performanceNumbers(id, massKg)` (Vs1g, V1/VR/V2, VREF/VAPP), `isaAtmosphere`, `AIRCRAFT`.
Catalog numbers were corrected after physics verification (Kestrel mains aft of the CG, Corvid mains at z=+1.8, Albatross engine height, stall speeds).
