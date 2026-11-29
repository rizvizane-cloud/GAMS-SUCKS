/**
 * SHARED CONTRACT between the physics, world, render and UI modules.
 * Do not change without updating docs/ARCHITECTURE.md and telling the integrator.
 *
 * Units: SI (metres, kilograms, seconds, radians, Pascals, Kelvin) unless a field says otherwise.
 *
 * WORLD frame  = Three.js frame, right-handed: +X East, +Y Up, +Z South (so North is -Z).
 *   position.y is altitude above mean sea level (MSL) in metres.
 *   The world origin sits on the runway threshold; terrain is a procedural heightfield y = heightAt(x, z).
 * BODY frame   = Three.js object frame: nose points -Z, right wing +X, up +Y.
 *   `quaternion` rotates body-frame vectors into the world frame (same as THREE.Object3D.quaternion).
 *   `angularVelocity` is expressed in the BODY frame: x = pitch rate (+ nose up), y = yaw rate (+ nose LEFT, right-hand rule about +Y),
 *   z = roll rate (+ is counter-clockwise seen from behind => left wing down; i.e. NEGATIVE z = roll right).
 */

export interface Vec3 { x: number; y: number; z: number }
export interface Quat { x: number; y: number; z: number; w: number }

/** Pilot inputs, already normalised and smoothed by the input layer. */
export interface ControlInputs {
  elevator: number;   // -1..1, +1 = stick BACK = nose up
  aileron: number;    // -1..1, +1 = roll right
  rudder: number;     // -1..1, +1 = yaw right
  throttle: number;   // 0..1
  mixture: number;    // 0..1 (1 = full rich)
  flaps: number;      // 0..1 commanded flap lever position (0 = up, 1 = full)
  brakes: number;     // 0..1 wheel brakes
  elevatorTrim: number; // -1..1, +1 = nose-up trim
}

export interface AircraftState {
  position: Vec3;        // world, metres. y = MSL altitude of the CG
  velocity: Vec3;        // world frame, m/s (inertial, includes wind effect only via airspeed calc)
  quaternion: Quat;      // body -> world
  angularVelocity: Vec3; // body frame, rad/s
  engineRPM: number;     // propeller RPM
  fuelKg: number;
  flapsActual: number;   // 0..1 actual surface position (flaps move slowly)
  onGround: boolean;     // any wheel in contact
  stalled: boolean;
  crashed: boolean;
  engineRunning: boolean;
  time: number;          // simulated seconds since start
}

/** Everything instruments/HUD/audio need, derived from AircraftState + atmosphere. */
export interface FlightData {
  ias: number;  // indicated airspeed m/s
  tas: number;  // true airspeed m/s
  groundSpeed: number;
  mach: number;
  aoa: number;      // rad
  sideslip: number; // rad
  verticalSpeed: number; // m/s, +up
  heading: number;  // rad, 0..2pi, 0 = North, clockwise
  pitch: number;    // rad, +nose up
  roll: number;     // rad, +right wing down
  altitudeMSL: number;
  altitudeAGL: number;
  nz: number;       // load factor along body +Y in g
  airDensity: number;
  pressure: number;
  temperature: number;
  rpm: number;
  manifoldPressure: number; // Pa
  fuelFlowKgPerHour: number;
  fuelKg: number;
  flaps: number;
  turnRate: number; // rad/s about world up, +right turn
  slipBall: number; // -1..1
}

/** Deterministic terrain, implemented by src/world and consumed by physics + render. */
export interface TerrainProvider {
  /** Ground height MSL in metres at world (x, z). Must be pure and deterministic. */
  heightAt(x: number, z: number): number;
  /** Unit surface normal in world frame. */
  normalAt(x: number, z: number): Vec3;
  /** Surface type for friction: 'runway' | 'grass' | 'dirt' | 'rock' | 'snow' | 'water'. */
  surfaceAt(x: number, z: number): SurfaceType;
}
export type SurfaceType = 'runway' | 'grass' | 'dirt' | 'rock' | 'snow' | 'water';

export interface Wind { x: number; y: number; z: number } // world frame m/s, direction the air moves TOWARDS

/** Implemented by src/sim. One instance per aircraft. */
export interface FlightModel {
  readonly state: AircraftState;
  /** Advance by dt seconds (caller uses a fixed step, e.g. 1/120 s). Must be deterministic. */
  step(dt: number, controls: ControlInputs, terrain: TerrainProvider, wind: Wind): void;
  /** Derive instrument values from the current state. */
  flightData(terrain: TerrainProvider): FlightData;
  /** Re-place the aircraft, e.g. on the runway at rest or airborne at a given speed. */
  reset(init: SpawnConfig, terrain: TerrainProvider): void;
}

export interface SpawnConfig {
  x: number; z: number;
  headingRad: number;       // 0 = North, clockwise
  altitudeAGL: number;      // 0 = on the ground
  airspeed: number;         // m/s along heading (0 on ground)
  engineRunning: boolean;
}

export const DEFAULT_CONTROLS: ControlInputs = {
  elevator: 0, aileron: 0, rudder: 0, throttle: 0, mixture: 1, flaps: 0, brakes: 0, elevatorTrim: 0,
};
