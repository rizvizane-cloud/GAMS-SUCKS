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
