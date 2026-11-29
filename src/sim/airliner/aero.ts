/**
 * Whole-aircraft aerodynamic coefficients for transport aircraft (stability/body axes).
 *
 *  CL: DATCOM/Helmbold lift slope with Prandtl-Glauert-type compressibility, flap/slat increments
 *      to CL0 and CLmax, smooth lift-curve rounding to CLmax, post-stall drop towards flat-plate
 *      values, shock-induced CLmax loss at high Mach, ground-effect lift gain, spoiler lift dump.
 *  CD: parasite + config increments + induced (Oswald, McCormick ground effect) + Korn/Lock
 *      wave drag (cubic rise from Mcrit, dCD/dM = 0.1 at MDD = Mcrit + 0.06) + post-stall + sideslip.
 *  Cm: static stability, stabiliser, elevator, flap/gear/spoiler increments, stall nose-drop,
 *      mild Mach tuck beyond Mcrit, pitch damping.
 *  Lateral: sideslip (weathercock, dihedral incl. sweep-CL effect), roll/yaw damping, adverse yaw
 *      from roll rate and ailerons, rudder, roll spoilers.
 */
import type { AeroData } from '../aircraft/types';

export interface AeroConfig {
  fL: number;      // flap lift schedule 0..1
  fD: number;      // flap drag schedule 0..1
  slat: number;    // 0..1
  gear: number;    // 0..1
  spoiler: number; // symmetric 0..1
  rollSp: number;  // roll-spoiler -1..1 (+ = right wing spoilers up -> roll right)
  de: number; ih: number; da: number; dr: number; // rad, + = nose-up / roll right / yaw right
  geLift: number;  // ground-effect lift factor (>= 1)
  geInd: number;   // ground-effect induced-drag factor (<= 1)
}

export interface AeroOut {
  CL: number; CLwing: number; CD: number; CY: number; Cl: number; Cm: number; Cn: number;
  sep: number;        // 0..1 separation (stall) indicator
  alphaStall: number; // rad, alpha of CLmax at this config & Mach
  CLmax: number;
  mcrit: number;
  buffet: number;     // 0..1 intensity
}

export function makeAeroOut(): AeroOut {
  return { CL: 0, CLwing: 0, CD: 0, CY: 0, Cl: 0, Cm: 0, Cn: 0, sep: 0, alphaStall: 0.27, CLmax: 1.5, mcrit: 0.75, buffet: 0 };
}

const DEG = Math.PI / 180;

/** DATCOM lift-curve slope (per rad) of the wing-body at Mach M. */
export function liftSlope(a: AeroData, M: number): number {
  const Mm = Math.min(M, 0.92);
  const b2 = 1 - Mm * Mm;
  const t = Math.tan(a.sweepHalfChordDeg * DEG);
  const eta = 0.95;
  const A = a.AR;
  return (a.fuselageLiftFactor * 2 * Math.PI * A) / (2 + Math.sqrt(4 + ((A * A) / (eta * eta)) * (b2 + t * t)));
}

/** Korn-equation critical Mach number for a lift coefficient. */
export function criticalMach(a: AeroData, CL: number): number {
  const c = Math.cos(a.sweepQuarterDeg * DEG);
  const mdd = a.korn / c - a.tc / (c * c) - Math.max(0, CL) / (10 * c * c * c);
  return mdd - 0.06;
}

/** Clean/config CL0 and CLmax at Mach M. */
export function clConfig(a: AeroData, cfg: AeroConfig, M: number): { CL0: number; CLmax: number } {
  const CL0 = a.CL0 + a.dCL0Flap * cfg.fL + a.dCL0Slat * cfg.slat;
  let CLmax = a.CLmax + a.dCLmaxFlap * cfg.fL + a.dCLmaxSlat * cfg.slat;
  if (M > a.hsM0) CLmax -= a.hsB * (M - a.hsM0);
  return { CL0, CLmax: Math.max(0.5, CLmax) };
}

/** Shape of the rounded lift curve: identity up to r, parabolic blend to a peak of 1 at x = 2 - r. */
function sat(x: number, r: number): number {
  if (x <= r) return x;
  const pk = 2 - r;
  if (x >= pk) return 1;
  const d = x - r;
  return x - (d * d) / (4 * (1 - r));
}

/**
 * Evaluate coefficients. alpha/beta in rad, M Mach, pHat/qHat/rHat non-dimensional rates
 * (p b/2V, q c/2V, r b/2V), in aero axes (p + right wing down, q + nose up, r + nose right).
 */
export function aeroCoefficients(a: AeroData, alpha: number, beta: number, M: number,
  pHat: number, qHat: number, rHat: number, cfg: AeroConfig, out: AeroOut): AeroOut {
  const CLa = liftSlope(a, M);
  const { CL0, CLmax } = clConfig(a, cfg, M);
  const r = a.roundStart;
  const CLlin = CL0 + CLa * alpha;
  const alphaPk = ((2 - r) * CLmax - CL0) / CLa;
  const alphaNeg = ((2 - r) * a.CLmin - CL0) / CLa; // negative stall
  let CLatt: number;
  if (CLlin >= 0) CLatt = CLmax * sat(CLlin / CLmax, r);
  else CLatt = -(-a.CLmin) * sat(CLlin / a.CLmin, r);
  // separation: grows over ~7 deg beyond the peak
  let sep = 0;
  if (alpha > alphaPk) sep = Math.min(1, (alpha - alphaPk) / (7 * DEG));
  else if (alpha < alphaNeg) sep = Math.min(1, (alphaNeg - alpha) / (7 * DEG));
  sep = sep * sep * (3 - 2 * sep);
  const s2 = Math.sin(2 * alpha);
  const ca = Math.cos(alpha);
  const CLpost = Math.sign(alpha) * Math.max(Math.abs(1.05 * s2), 0.6 * (alpha > 0 ? CLmax : -a.CLmin) * ca * ca);
  let CLw = (1 - sep) * CLatt + sep * CLpost;
  CLw *= cfg.geLift;
  // spoilers dump lift (more effective with flaps out)
  const spTot = cfg.spoiler + 0.35 * Math.abs(cfg.rollSp);
  const dump = spTot * (a.dCLSpoiler + (a.dCLSpoilerFlap - a.dCLSpoiler) * cfg.fL);
  CLw -= Math.min(dump, Math.max(0, CLw) * 0.85 + 0.05 * spTot);
  const CL = CLw + a.CLde * cfg.de + a.CLih * cfg.ih;

  // drag
  const mcrit = criticalMach(a, CLw);
  const dM = M - mcrit;
  // wave drag: cubic rise from Mcrit reaching dCD/dM = 0.1 (CDw = 0.002) at the Korn MDD = Mcrit + 0.06
  const CDw = dM > 0 ? 9.26 * dM * dM * dM : 0;
  const e = a.oswald - a.oswaldFlapLoss * cfg.fL;
  const k = (1 / (Math.PI * a.AR * e)) * cfg.geInd;
  const CLind = CLw - 0.1 * cfg.fL; // flapped wings have a shifted drag polar minimum
  const CD = a.CD0 + a.dCD0Flap * cfg.fD + a.dCD0Slat * cfg.slat + a.dCDGear * cfg.gear
    + a.dCDSpoiler * spTot + k * CLind * CLind * (1 - sep) + CDw
    + sep * 1.1 * Math.sin(alpha) * Math.sin(alpha) + a.CDbeta * beta * beta + 0.02 * Math.abs(cfg.de) + 0.01 * Math.abs(cfg.dr);

  // pitch
  const tuck = dM > 0 ? -a.CmTuck * dM * dM : 0;
  const Cm = a.Cm0 + a.Cma * alpha + a.Cmih * cfg.ih + a.Cmde * cfg.de * (1 - 0.5 * sep) + a.dCmFlap * cfg.fL
    + a.dCmGear * cfg.gear + a.dCmSpoiler * cfg.spoiler + a.CmStall * sep + tuck + a.Cmq * qHat;

  // lateral-directional
  const CY = a.CYb * beta + a.CYdr * cfg.dr;
  const Clb = (a.Clb + a.ClbCL * Math.max(0, CLw)) * (1 - 0.5 * sep);
  const Cl = Clb * beta + a.Clp * pHat * (1 - 0.6 * sep) + (a.Clr0 + 0.25 * CLw) * rHat
    + a.Clda * cfg.da * (1 - 0.6 * sep) + a.Cldr * cfg.dr + a.ClSpoiler * cfg.rollSp;
  const Cn = a.Cnb * beta + a.Cnr * rHat + a.CnpCL * CLw * pHat + a.Cnda * cfg.da + a.Cndr * cfg.dr
    + a.CnSpoiler * cfg.rollSp;

  // buffet: approaching stall, or shock buffet beyond the buffet-onset boundary / Mmo
  const lowBuf = Math.max(0, Math.min(1, (CLw / (CLmax * cfg.geLift) - 0.9) / 0.1)) + sep;
  const hiBuf = Math.max(0, (dM - 0.045) / 0.04);
  out.buffet = Math.min(1, Math.max(lowBuf, hiBuf));
  out.CL = CL; out.CLwing = CLw; out.CD = CD; out.CY = CY; out.Cl = Cl; out.Cm = Cm; out.Cn = Cn;
  out.sep = sep; out.alphaStall = alphaPk; out.CLmax = CLmax; out.mcrit = mcrit;
  return out;
}

/** Flap lift / drag schedules from the surface angle fraction (0..1 of the last detent). */
export function flapSchedules(frac: number): { fL: number; fD: number } {
  const f = Math.max(0, Math.min(1, frac));
  return { fL: 1 - Math.pow(1 - f, 1.6), fD: Math.pow(f, 1.5) };
}
