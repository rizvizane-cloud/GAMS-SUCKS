/**
 * src/sim — flight dynamics.
 *  - 'sparrow-gs1' (default): the original light-trainer model (SparrowFlightModel), unchanged.
 *  - 'corvid-n200', 'albatross-w300', 'kestrel-t70': AirlinerFlightModel (src/sim/airliner/*) with
 *    per-aircraft data in src/sim/aircraft/<id>.ts built from the shared catalog.
 * Public entry points per docs/ARCHITECTURE.md plus helpers (trim, wind, airspeed, performance).
 */
import type { AircraftId } from '../aircraft/catalog';
import { AirlinerFlightModel, type AirlinerTrimOptions, type AirlinerTrimResult } from './airliner/model';
import { SparrowFlightModel } from './flightModel';
import { trimFlight as sparrowTrim, type TrimOptions, type TrimResult } from './trim';

export { AIRCRAFT } from './aircraft';
export type { AircraftParams } from './aircraft';
export {
  isaAtmosphere, densityAltitude, pressureAltitude, casFromTas, tasFromCas, easFromTas,
  ISA_P0, ISA_RHO0, ISA_T0, G0,
} from './atmosphere';
export type { Atmosphere } from './atmosphere';
export { SparrowFlightModel, quatFromEuler, MAX_SUBSTEP } from './flightModel';
export type { TrimOptions, TrimResult } from './trim';
export { createWindModel, windFromReport, mulberry32 } from './wind';
export type { WindModel } from './wind';
export { AirlinerFlightModel, AIRLINER_SUBSTEP } from './airliner/model';
export type {
  AirlinerDiag, AirlinerWarnings, AirlinerTrimOptions, AirlinerTrimResult, AirlinerResetOptions, LoadoutOptions,
} from './airliner/model';
export { performanceNumbers, stallSpeedKt, takeoffDetent } from './airliner/performance';
export type { PerformanceNumbers } from './airliner/performance';
export { AIRLINER_DATA, airlinerData } from './aircraft/index';
export type { AirlinerData, AirlinerId } from './aircraft/index';
export { levelFromLever } from './airliner/engines';

type AirlinerIdT = Exclude<AircraftId, 'sparrow-gs1'>;

/** Create a flight model for an aircraft (default: the Sparrow GS-1 trainer). Call reset() before stepping. */
export function createFlightModel(): SparrowFlightModel;
export function createFlightModel(id: 'sparrow-gs1'): SparrowFlightModel;
export function createFlightModel(id: AirlinerIdT): AirlinerFlightModel;
export function createFlightModel(id: AircraftId): SparrowFlightModel | AirlinerFlightModel;
export function createFlightModel(id: AircraftId = 'sparrow-gs1'): SparrowFlightModel | AirlinerFlightModel {
  return id === 'sparrow-gs1' ? new SparrowFlightModel() : new AirlinerFlightModel(id);
}

/**
 * Steady wings-level trim. Without `aircraft` (or with 'sparrow-gs1') this is the original trainer
 * solver; with an airliner id it solves alpha, stabiliser trim and throttle (or flight-path angle)
 * for the given flap detent / gear configuration.
 */
export function trimFlight(tas: number, altitudeM: number, opts?: TrimOptions): TrimResult;
export function trimFlight(tas: number, altitudeM: number, opts: AirlinerTrimOptions): AirlinerTrimResult;
export function trimFlight(tas: number, altitudeM: number, opts: TrimOptions | AirlinerTrimOptions = {}): TrimResult | AirlinerTrimResult {
  const id = (opts as AirlinerTrimOptions).aircraft;
  if (!id || id === 'sparrow-gs1') return sparrowTrim(tas, altitudeM, opts as TrimOptions);
  const fm = new AirlinerFlightModel(id);
  return fm.trim(tas, altitudeM, opts as AirlinerTrimOptions);
}
