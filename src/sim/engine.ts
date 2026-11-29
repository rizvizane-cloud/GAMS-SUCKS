/**
 * Normally-aspirated carburetted piston engine + fixed-pitch propeller.
 *
 * Engine: indicated torque is proportional to the charge that the cylinders breathe, i.e. to the
 * manifold pressure (minus a pumping offset), corrected for intake temperature, times a mixture
 * factor; mechanical friction torque grows with RPM. Brake torque = indicated - friction.
 * Propeller: thrust/power coefficients as functions of advance ratio J = V/(nD)
 *   T = Ct rho n^2 D^4,   P = Cp rho n^3 D^5,   Q = P / (2 pi n).
 * Units: Pa, K, rad/s, Nm, N, kg/s.
 */
import { AIRCRAFT } from './aircraft';
import { ISA_T0, R_AIR } from './atmosphere';

const E = AIRCRAFT.engine;
const P = AIRCRAFT.propeller;
const TWO_PI = Math.PI * 2;
export const RPM_PER_RADS = 60 / TWO_PI;
export const PROP_DISK_AREA = Math.PI * (P.D / 2) ** 2; // m^2

/** Manifold absolute pressure (Pa) from throttle position and ambient pressure. */
export function manifoldPressure(throttle: number, pAmb: number, omega: number): number {
  const t = throttle < 0 ? 0 : throttle > 1 ? 1 : throttle;
  // A spinning engine pumps the manifold down behind a closed throttle; a stopped one doesn't.
  const pump = Math.min(1, Math.abs(omega) / 40);
  const frac = 1 - pump * (1 - (E.mapIdleFrac + (E.mapFullFrac - E.mapIdleFrac) * t));
  return pAmb * frac;
}

/**
 * Equivalence ratio (fuel/air relative to stoichiometric) delivered by the carburettor for a
 * mixture-lever setting. A float carb meters fuel ~ sqrt(rho), so the mixture richens as density
 * falls with altitude unless the pilot leans. sigma = rho / rho0.
 */
export function equivalenceRatio(mixture: number, sigma: number): number {
  const m = mixture < 0 ? 0 : mixture > 1 ? 1 : mixture;
  return (m * E.phiFullRich) / Math.sqrt(Math.max(sigma, 0.05));
}

/** Fraction of best power produced at an equivalence ratio (0 = will not fire). */
export function mixturePowerFactor(phi: number): number {
  if (phi <= E.phiLeanLimit || phi >= E.phiRichLimit) return 0;
  if (phi < E.phiBest) {
    const x = (E.phiBest - phi) / (E.phiBest - E.phiLeanLimit);
    return 1 - x * x;
  }
  const x = (phi - E.phiBest) / (E.phiRichLimit - E.phiBest);
  return 1 - 0.55 * x * x - 0.45 * x ** 6;
}

/** Indicated (gross) torque, Nm, when the engine is firing. */
export function indicatedTorque(map: number, tAmb: number, phi: number): number {
  const charge = Math.max(0, map - E.mapOffset) * Math.sqrt(ISA_T0 / tAmb);
  return E.torquePerPa * charge * mixturePowerFactor(phi);
}

/** Friction + (when not firing) compression torque opposing rotation, Nm (signed against omega). */
export function frictionTorque(omega: number, running: boolean): number {
  const rpm = Math.abs(omega) * RPM_PER_RADS;
  const mag = E.fricA + E.fricB * rpm + (running ? 0 : E.compression);
  // Smooth through zero to avoid chatter when the prop stops.
  return mag * (omega / Math.sqrt(omega * omega + 4));
}

/** Fuel mass flow (kg/s) when running: breathed air mass times fuel/air ratio. */
export function fuelFlow(map: number, tAmb: number, omega: number, phi: number): number {
  const rhoMan = map / (R_AIR * tAmb);
  const air = E.volEff * rhoMan * E.displacement * (Math.abs(omega) / TWO_PI) / 2; // 4-stroke
  return air * 0.0667 * phi;
}

/** Propeller thrust and absorbed-torque coefficients at advance ratio J. */
const quadRoot = (c: readonly number[]): number =>
  (-c[1] - Math.sqrt(c[1] * c[1] - 4 * c[2] * c[0])) / (2 * c[2]);
/** Advance ratio of zero thrust and of zero torque. */
export const J_ZERO_THRUST = quadRoot(P.ct);
export const J_ZERO_TORQUE = quadRoot(P.cp);
const CT_SLOPE_Z = P.ct[1] + 2 * P.ct[2] * J_ZERO_THRUST;
export function propCt(J: number): number {
  if (J > J_ZERO_THRUST) return CT_SLOPE_Z * (J - J_ZERO_THRUST);
  return P.ct[0] + P.ct[1] * J + P.ct[2] * J * J;
}
export function propCp(J: number): number {
  if (J > J_ZERO_TORQUE) return P.cpWindmillSlope * (J - J_ZERO_TORQUE);
  return P.cp[0] + P.cp[1] * J + P.cp[2] * J * J;
}

export interface PropResult { thrust: number; torque: number; J: number }

/**
 * Propeller thrust (N, + forward) and aerodynamic torque (Nm, + opposes engine rotation) for
 * axial inflow speed u (m/s), shaft speed omega (rad/s) and air density rho.
 * For very low shaft speed (stopped/windmilling prop) the advance ratio is clamped to Jmax and
 * the effective n is raised accordingly, so a stopped prop produces drag + a windmilling torque.
 */
export function propeller(u: number, omega: number, rho: number, out: PropResult): PropResult {
  const n = Math.max(omega, 0) / TWO_PI;
  const ua = Math.max(u, 0);
  let nEff = n;
  if (ua > P.Jmax * P.D * n) nEff = ua / (P.Jmax * P.D);
  if (nEff < 1e-6) { out.thrust = 0; out.torque = 0; out.J = 0; return out; }
  const J = ua / (nEff * P.D);
  const n2 = nEff * nEff;
  const D4 = P.D ** 4;
  out.thrust = propCt(J) * rho * n2 * D4;
  out.torque = (propCp(J) * rho * n2 * D4 * P.D) / TWO_PI;
  out.J = J;
  return out;
}
