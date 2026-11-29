/**
 * src/sim — flight dynamics of the Sparrow GS-1 (original generic high-wing trainer).
 * Public entry points per docs/ARCHITECTURE.md plus a few helpers (trim, wind, airspeed).
 */
export { AIRCRAFT } from './aircraft';
export type { AircraftParams } from './aircraft';
export {
  isaAtmosphere, densityAltitude, pressureAltitude, casFromTas, tasFromCas, easFromTas,
  ISA_P0, ISA_RHO0, ISA_T0, G0,
} from './atmosphere';
export type { Atmosphere } from './atmosphere';
export { createFlightModel, SparrowFlightModel, quatFromEuler, MAX_SUBSTEP } from './flightModel';
export { trimFlight } from './trim';
export type { TrimOptions, TrimResult } from './trim';
export { createWindModel, windFromReport, mulberry32 } from './wind';
export type { WindModel } from './wind';
