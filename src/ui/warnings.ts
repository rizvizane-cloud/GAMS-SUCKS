import type { AircraftState, FlightData } from '../contract';

export const MS_TO_KT = 1.9438445;
export const M_TO_FT = 3.280839895;
export const MS_TO_FPM = 196.850394;
export const PA_TO_INHG = 1 / 3386.389;
export const KG_PER_US_GAL_AVGAS = 2.72;

/** Airspeed limitations of the Sparrow GS-1 (knots, indicated). */
export const VSPEEDS_KT = { vs0: 40, vs: 48, vfe: 85, vno: 129, vne: 163 } as const;

/** Angle of attack (rad) at which the stall horn sounds (~14 deg; the wing stalls near 16 deg). */
export const STALL_WARN_AOA = 0.245;

export function stallWarning(d: FlightData, s: AircraftState): boolean {
  if (s.crashed) return false;
  if (s.onGround) return false;
  const kt = d.ias * MS_TO_KT;
  return s.stalled || d.aoa > STALL_WARN_AOA || (kt < 44 && d.altitudeAGL > 3);
}

export function overspeedWarning(d: FlightData): boolean {
  return d.ias * MS_TO_KT > VSPEEDS_KT.vne;
}
