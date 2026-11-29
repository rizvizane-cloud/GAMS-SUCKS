/** Shared helpers for the flight-dynamics tests: flat terrain stub and simple pilot loops. */
import type { ControlInputs, SurfaceType, TerrainProvider, Wind } from '../src/contract';
import { DEFAULT_CONTROLS } from '../src/contract';
import { createFlightModel, type SparrowFlightModel } from '../src/sim';

export const KT = 0.514444; // m/s per knot
export const FPM = 0.00508; // m/s per ft/min
export const DT = 1 / 120;
export const CALM: Wind = { x: 0, y: 0, z: 0 };

/** Flat terrain at a fixed elevation with a single surface type. */
export function flatTerrain(elev = 0, surface: SurfaceType = 'runway'): TerrainProvider {
  return {
    heightAt: () => elev,
    normalAt: () => ({ x: 0, y: 1, z: 0 }),
    surfaceAt: () => surface,
  };
}

export function controls(over: Partial<ControlInputs> = {}): ControlInputs {
  return { ...DEFAULT_CONTROLS, ...over };
}

export function airborne(ktas: number, agl = 1500, engineRunning = true, terrain = flatTerrain()): SparrowFlightModel {
  const fm = createFlightModel();
  fm.reset({ x: 0, z: 0, headingRad: 0, altitudeAGL: agl, airspeed: ktas * KT, engineRunning }, terrain);
  return fm;
}

/** Run `seconds` of simulation calling `pilot` before each step to adjust the controls. */
export function fly(
  fm: SparrowFlightModel, terrain: TerrainProvider, c: ControlInputs, seconds: number,
  pilot?: (t: number) => boolean | void, wind: Wind = CALM,
): void {
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) {
    if (pilot && pilot(i * DT) === true) return;
    fm.step(DT, c, terrain, wind);
  }
}

/** Simple PI wing leveller using ailerons (keeps bank ~0) — lateral only. */
export function wingLeveller(fm: SparrowFlightModel, terrain: TerrainProvider, c: ControlInputs): () => void {
  return () => {
    const d = fm.flightData(terrain);
    const p = -fm.state.angularVelocity.z;
    c.aileron = Math.max(-1, Math.min(1, -2.0 * d.roll - 0.6 * p));
  };
}
