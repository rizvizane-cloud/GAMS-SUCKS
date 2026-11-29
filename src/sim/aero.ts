/**
 * Wing-section aerodynamics with a smooth, physically motivated post-stall model.
 *
 * Attached + trailing-edge separation follows Kirchhoff/Helmholtz flow theory as used in the
 * Beddoes–Leishman model: with the separation point f (1 = fully attached, 0 = fully separated)
 *   CL = CLa * sin(alpha - alpha0) * ((1 + sqrt f) / 2)^2
 * where f(alpha) decays exponentially past the break angle. At very large |alpha| (and in reverse
 * flow) the result blends into flat-plate normal-force behaviour CN = CN_fp sin(alpha).
 * Drag = induced (k CL^2, reduced in ground effect) + separation pressure drag + flat-plate drag.
 * Everything is a pure function of alpha (rad); no state, no scripting.
 */
import { AIRCRAFT } from './aircraft';

const W = AIRCRAFT.wing;
const DEG = Math.PI / 180;
const FP_CENTER = 38 * DEG; // flat-plate blend centre
const FP_WIDTH = 5 * DEG;

/** Separation point f(alpha) for positive and negative break angles. */
export function separationPoint(alpha: number, breakPos: number, breakNeg: number): number {
  const L = W.sepPreLoss, s1 = W.sepWidthPre, s2 = W.sepWidthPost;
  const fBreak = 1 - L;
  let fp: number, fn: number;
  if (alpha < breakPos) fp = 1 - L * Math.exp((alpha - breakPos) / s1);
  else fp = 0.04 + (fBreak - 0.04) * Math.exp((breakPos - alpha) / s2);
  if (alpha > breakNeg) fn = 1 - L * Math.exp((breakNeg - alpha) / s1);
  else fn = 0.04 + (fBreak - 0.04) * Math.exp((alpha - breakNeg) / s2);
  return fp < fn ? fp : fn;
}

/** Output of panelCoefficients (reused object to avoid allocation in the inner loop). */
export interface PanelCoef { CL: number; CD: number; sep: number }

/**
 * Lift/drag coefficients of a wing panel at local angle of attack `alpha` (rad, any value in
 * [-pi, pi]). `cl0` is the zero-AoA lift (incl. flap increment), `breakPos/Neg` the stall break
 * angles, `kInd` the induced-drag factor (already multiplied by the ground-effect factor) and
 * `liftGain` the ground-effect lift multiplier.
 */
export function panelCoefficients(
  alpha: number, cl0: number, breakPos: number, breakNeg: number, kInd: number, liftGain: number,
  out: PanelCoef,
): PanelCoef {
  const CLa = W.CLa;
  const alpha0 = -cl0 / CLa;
  const f = separationPoint(alpha, breakPos, breakNeg);
  const sf = Math.sqrt(f);
  const kf = 0.25 * (1 + sf) * (1 + sf);
  const s = Math.sin(alpha - alpha0);
  const clK = CLa * s * kf * liftGain;
  const sa = Math.sin(alpha), ca = Math.cos(alpha);
  const cn = W.flatPlateCN;
  const clFp = cn * sa * ca;
  const cdFp = cn * sa * sa;
  const a = Math.abs(alpha);
  const w = 1 / (1 + Math.exp(-(a - FP_CENTER) / FP_WIDTH));
  const cdSep = cn * sa * sa * (1 - sf);
  out.CL = (1 - w) * clK + w * clFp;
  out.CD = (1 - w) * (kInd * clK * clK + cdSep) + w * cdFp;
  out.sep = 1 - f;
  return out;
}
