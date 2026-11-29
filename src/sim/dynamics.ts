/**
 * 6-DOF rigid-body equations of motion of the Sparrow GS-1: forces and moments from
 * aerodynamics (strip-wise wing + whole-aircraft fuselage/tail coefficients), propeller and
 * piston engine, landing gear and gravity, and the state derivative used by the RK4 integrator.
 *
 * State vector y (Float64Array, 14):
 *   0..2  position, world (m)         3..5  velocity, world (m/s)
 *   6..9  quaternion body->world (x, y, z, w; contract/Three.js body frame)
 *   10..12 angular velocity, contract body frame (rad/s)
 *   13    propeller shaft speed (rad/s)
 *
 * Internally forces/moments are computed in conventional AERO body axes (x fwd, y right, z down):
 *   aero x = -bodyZ, aero y = bodyX, aero z = -bodyY   (a proper rotation)
 *   p (roll, + right wing down) = -wz,  q (pitch, + nose up) = wx,  r (yaw, + nose right) = -wy.
 */
import type { SurfaceType, TerrainProvider } from '../contract';
import { AIRCRAFT, type GearLeg } from './aircraft';
import { panelCoefficients, type PanelCoef } from './aero';
import { G0 } from './atmosphere';
import {
  PROP_DISK_AREA, equivalenceRatio, frictionTorque, fuelFlow, indicatedTorque,
  manifoldPressure, propeller, type PropResult,
} from './engine';

export const NSTATE = 14;

const GEO = AIRCRAFT.geometry;
const WING = AIRCRAFT.wing;
const AE = AIRCRAFT.aero;
const PROP = AIRCRAFT.propeller;
const GEAR = AIRCRAFT.gear;
const IN = AIRCRAFT.inertia;

const S = GEO.S, B = GEO.b, C = GEO.c;
const AR = (B * B) / S;
/** Induced-drag factor k = 1/(pi AR e). */
export const K_INDUCED = 1 / (Math.PI * AR * WING.oswald);
/** Panel zero-AoA lift chosen so that the whole wing (with washout) has CL0. */
const CL0_PANEL = WING.CL0 - WING.CLa * WING.panels.reduce((s, p) => s + p.areaFrac * p.twist, 0);
const SIN_G = Math.sin(WING.dihedralEff), COS_G = Math.cos(WING.dihedralEff);
const DET_XZ = IN.Ixx * IN.Izz - IN.Ixz * IN.Ixz;

/** Per-step environment (atmosphere, wind, terrain cache, mass). */
export interface Env {
  rho: number; p: number; T: number; a: number; sigma: number;
  windX: number; windY: number; windZ: number;
  terrain: TerrainProvider | null;
  /** terrain height under the CG at the start of the step (m) */
  groundH: number;
  /** whether ground contact needs evaluating this step */
  nearGround: boolean;
  mass: number;
}

/** Per-step control surface / engine settings (already in physical units). */
export interface Ctl {
  de: number;        // elevator, rad, + nose-up (trailing edge up), incl. trim
  da: number;        // aileron, rad, + roll right
  dr: number;        // rudder, rad, + nose right
  steer: number;     // nose-wheel steering, rad, + right
  throttle: number;  // 0..1
  mixture: number;   // 0..1
  flap: number;      // 0..1 actual flap position
  brake: number;     // 0..1
  running: boolean;
}

/** Diagnostics written by derivatives() (values at the evaluated state). */
export interface Diag {
  thrust: number;      // N
  qBrake: number;      // Nm engine output torque
  qProp: number;       // Nm aerodynamic prop torque
  map: number;         // Pa manifold pressure
  fuelFlow: number;    // kg/s
  phi: number;         // equivalence ratio
  sepAvg: number;      // area-weighted wing separation 0..1
  sfX: number; sfY: number; sfZ: number; // specific force, aero axes, m/s^2
  alpha: number; beta: number; vAir: number; // rad, rad, m/s
  wow: number;         // number of gear legs in contact
  gearLoad: number;    // N total normal gear load
}

export function makeDiag(): Diag {
  return { thrust: 0, qBrake: 0, qProp: 0, map: 0, fuelFlow: 0, phi: 0, sepAvg: 0, sfX: 0, sfY: 0, sfZ: 0, alpha: 0, beta: 0, vAir: 0, wow: 0, gearLoad: 0 };
}

const prop: PropResult = { thrust: 0, torque: 0, J: 0 };
const coef: PanelCoef = { CL: 0, CD: 0, sep: 0 };

/** Surface friction lookup. */
export function surfaceFriction(s: SurfaceType): { mu: number; roll: number } {
  return AIRCRAFT.surfaces[s] ?? AIRCRAFT.surfaces.grass;
}

/** Ground-effect factors at wing height h (m) above ground: induced-drag factor phi and lift gain. */
export function groundEffect(h: number): { phi: number; lift: number } {
  if (h >= B * 1.5 || !(h > 0)) return { phi: 1, lift: 1 };
  const x = (16 * Math.max(h, 0.1)) / B;
  const phi = (x * x) / (1 + x * x);
  return { phi, lift: 1 + WING.groundEffectLift * (1 - phi) };
}

// Scratch for rotation matrix columns (world vectors of the aero axes)
interface Basis { exX: number; exY: number; exZ: number; eyX: number; eyY: number; eyZ: number; ezX: number; ezY: number; ezZ: number }
const basis: Basis = { exX: 0, exY: 0, exZ: 0, eyX: 0, eyY: 0, eyZ: 0, ezX: 0, ezY: 0, ezZ: 0 };

/** Fill `bs` with the world-frame unit vectors of the aero axes for quaternion (x, y, z, w). */
export function aeroBasis(qx: number, qy: number, qz: number, qw: number, bs: Basis = basis): Basis {
  // Rotation matrix columns: col0 = body X, col1 = body Y, col2 = body Z (in world)
  const xx = qx * qx, yy = qy * qy, zz = qz * qz;
  const xy = qx * qy, xz = qx * qz, yz = qy * qz, wx = qw * qx, wy = qw * qy, wz = qw * qz;
  // aero x = -body Z
  bs.exX = -(2 * (xz + wy)); bs.exY = -(2 * (yz - wx)); bs.exZ = -(1 - 2 * (xx + yy));
  // aero y = body X
  bs.eyX = 1 - 2 * (yy + zz); bs.eyY = 2 * (xy + wz); bs.eyZ = 2 * (xz - wy);
  // aero z = -body Y
  bs.ezX = -(2 * (xy - wz)); bs.ezY = -(1 - 2 * (xx + zz)); bs.ezZ = -(2 * (yz + wx));
  return bs;
}

/**
 * Evaluate the state derivative dy/dt into `out` and diagnostics into `diag`.
 * Pure function of (y, ctl, env) apart from terrain queries.
 */
export function derivatives(y: Float64Array, ctl: Ctl, env: Env, out: Float64Array, diag: Diag): void {
  const bs = aeroBasis(y[6], y[7], y[8], y[9]);
  const { exX, exY, exZ, eyX, eyY, eyZ, ezX, ezY, ezZ } = bs;
  const rho = env.rho;
  const m = env.mass;

  // --- air-relative velocity in aero axes -------------------------------------------------
  const vax = y[3] - env.windX, vay = y[4] - env.windY, vaz = y[5] - env.windZ;
  const ua = vax * exX + vay * exY + vaz * exZ;
  const va = vax * eyX + vay * eyY + vaz * eyZ;
  const wa = vax * ezX + vay * ezY + vaz * ezZ;
  const V2 = ua * ua + va * va + wa * wa;
  const V = Math.sqrt(V2);
  const qbar = 0.5 * rho * V2;
  // body rates, aero axes
  const p = -y[12], q = y[10], r = -y[11];

  let Fx = 0, Fy = 0, Fz = 0; // aero-axes force, N
  let Lm = 0, Mm = 0, Nm = 0; // aero-axes moment, Nm

  // --- propeller & engine ------------------------------------------------------------------
  const omega = y[13];
  propeller(ua, omega, rho, prop);
  const thrust = prop.thrust;
  const map = manifoldPressure(ctl.throttle, env.p, omega);
  let qInd = 0, ff = 0, phi = 0;
  if (ctl.running) {
    phi = equivalenceRatio(ctl.mixture, env.sigma);
    qInd = indicatedTorque(map, env.T, phi);
    ff = fuelFlow(map, env.T, omega, phi);
  }
  const qBrake = qInd - frictionTorque(omega, ctl.running);
  out[13] = (qBrake - prop.torque) / PROP.inertia;
  if (omega <= 0 && out[13] < 0) out[13] = 0;

  // Momentum-theory slipstream: far-wake velocity increment and dynamic-pressure rise.
  const uPos = ua > 0 ? ua : 0;
  let vSlip = 0, qSlip = 0;
  if (thrust > 0) {
    vSlip = Math.sqrt(uPos * uPos + (2 * thrust) / (rho * PROP_DISK_AREA)) - uPos;
    qSlip = thrust / PROP_DISK_AREA;
  }
  Fx += thrust;

  // --- wing: four strips with local inflow (roll/yaw rate, sideslip via dihedral, slipstream)
  const fl = ctl.flap;
  const fL = 1 - (1 - fl) * (1 - fl); // flap lift schedule (early notches most effective)
  const fD = fl * Math.sqrt(fl);      // flap drag schedule (last notch mostly drag)
  // wing height above ground for ground effect
  let kInd = K_INDUCED, liftGain = 1;
  if (env.nearGround) {
    const hw = y[1] + GEO.wingZ * ezY - env.groundH;
    const ge = groundEffect(hw);
    kInd *= ge.phi; liftGain = ge.lift;
  }
  let sepAvg = 0;
  const vSlipWing = 0.75 * vSlip;
  const panels = WING.panels;
  for (let i = 0; i < panels.length; i++) {
    const pn = panels[i];
    const yP = pn.y;
    const vpx = ua - r * yP + pn.slipFrac * vSlipWing;
    const sg = pn.side * SIN_G;
    const vn = va * sg + (wa + p * yP) * COS_G;
    const Vi2 = vpx * vpx + vn * vn;
    if (Vi2 < 1e-6) continue;
    const Vi = Math.sqrt(Vi2);
    const alphaL = Math.atan2(vn, vpx) + pn.twist + pn.aileron * WING.aileronTau * ctl.da;
    let brk = WING.alphaStall + pn.stallOffset;
    let cl0 = CL0_PANEL;
    if (pn.flap) { brk += WING.flapStallShift * fL; cl0 += WING.flapDCL * fL; }
    panelCoefficients(alphaL, cl0, brk, WING.alphaStallNeg, kInd, liftGain, coef);
    let CD = coef.CD;
    if (pn.flap) CD += WING.flapCD * fD;
    const fac = (0.5 * rho * Vi2 * S * pn.areaFrac) / Vi;
    const fx = fac * (coef.CL * vn - CD * vpx);
    const fnrm = fac * (-coef.CL * vpx - CD * vn);
    const fz = fnrm * COS_G;
    Fx += fx; Fy += fnrm * sg; Fz += fz;
    Lm += yP * fz;
    Nm -= yP * fx;
    sepAvg += pn.areaFrac * coef.sep;
  }

  // --- fuselage, tail, controls (whole-aircraft coefficients) ------------------------------
  let sinA = 0, cosA = 1, sinB = 0;
  const Vxz = Math.sqrt(ua * ua + wa * wa);
  if (V > 0.05) {
    if (Vxz > 1e-6) { sinA = wa / Vxz; cosA = ua / Vxz; }
    sinB = va / V;
    const CD = AE.CD0 + AE.CDa2 * sinA * sinA + AE.CDb2 * sinB * sinB;
    const dk = (qbar * S * CD) / V;
    Fx -= dk * ua; Fy -= dk * va; Fz -= dk * wa;
    Fy += qbar * S * AE.CYb * sinB;
  }
  const qTail = qbar * AE.etaTail + AE.tailSlip * qSlip;
  Fy += qTail * S * AE.CYdr * ctl.dr;
  // elevator changes tail lift (lift direction in the x-z plane: (sin a, 0, -cos a))
  const dLt = -qTail * S * AE.CLde * ctl.de;
  Fx += dLt * sinA; Fz -= dLt * cosA;

  const damp = 0.25 * rho * V * S; // multiplies b^2 or c^2 * derivative * rate
  Lm += qbar * S * B * (AE.Cl0 + AE.Clb * sinB) + qTail * S * B * AE.Cldr * ctl.dr
    + damp * B * B * (AE.Clp * p + AE.Clr * r);
  // Static pitch stiffness: ~linear, with a local flattening between stall and ~40 deg where the
  // tail sits in the separated wing wake; at very high AoA the tail acts as a flat plate again.
  const aAbs = Math.abs(Math.atan2(sinA, cosA));
  const dip = (aAbs - AE.CmDipCenter) / AE.CmDipWidth;
  const cmStatic = AE.Cma * sinA + Math.sign(sinA) * AE.CmDip * Math.exp(-0.5 * dip * dip);
  // elevator loses authority once the tail itself is deeply stalled
  const elevEff = 1 / (1 + (aAbs / AE.elevStallAlpha) ** 4);
  Mm += qbar * S * C * (AE.Cm0 + cmStatic + AE.CmStall * sepAvg + WING.flapCm * fL)
    + qTail * S * C * AE.Cmde * elevEff * ctl.de + damp * C * C * AE.Cmq * q;
  Nm += qbar * S * B * (AE.Cn0 + AE.Cnb * sinB + AE.Cnda * ctl.da) + qTail * S * B * AE.Cndr * ctl.dr
    + damp * B * B * (AE.Cnr * r + AE.Cnp * p);

  // propeller side effects: P-factor (nose left at +AoA), slipstream swirl on fin, torque reaction
  Nm -= PROP.pFactor * thrust * (PROP.D / 2) * sinA + PROP.swirl * thrust;
  Lm -= qBrake;

  // --- convert aero force to world -------------------------------------------------------
  let FwX = Fx * exX + Fy * eyX + Fz * ezX;
  let FwY = Fx * exY + Fy * eyY + Fz * ezY;
  let FwZ = Fx * exZ + Fy * eyZ + Fz * ezZ;

  // --- landing gear & tail skid ------------------------------------------------------------
  let wow = 0, gearLoad = 0;
  if (env.nearGround && env.terrain) {
    // body angular velocity in world: w = R * wBody; with aero basis: w = p ex + q ey + r ez
    const owX = p * exX + q * eyX + r * ezX;
    const owY = p * exY + q * eyY + r * ezY;
    const owZ = p * exZ + q * eyZ + r * ezZ;
    let MwX = 0, MwY = 0, MwZ = 0;
    const legs = GEAR.legs;
    for (let i = 0; i <= legs.length; i++) {
      const isTail = i === legs.length;
      const rr = isTail ? GEAR.tail.r : legs[i].r;
      const rwX = rr[0] * exX + rr[1] * eyX + rr[2] * ezX;
      const rwY = rr[0] * exY + rr[1] * eyY + rr[2] * ezY;
      const rwZ = rr[0] * exZ + rr[1] * eyZ + rr[2] * ezZ;
      const px = y[0] + rwX, py = y[1] + rwY, pz = y[2] + rwZ;
      const h = env.terrain.heightAt(px, pz);
      const pen = h - py;
      if (pen <= 0) continue;
      const nrm = env.terrain.normalAt(px, pz);
      const nx = nrm.x, ny = nrm.y, nz = nrm.z;
      const delta = pen * ny;
      // contact point velocity
      const vpx = y[3] + (owY * rwZ - owZ * rwY);
      const vpy = y[4] + (owZ * rwX - owX * rwZ);
      const vpz = y[5] + (owX * rwY - owY * rwX);
      const vn = vpx * nx + vpy * ny + vpz * nz;
      const dDot = -vn;
      let fn: number, muS: number, muL: number, brakeMu = 0;
      const surf = surfaceFriction(env.terrain.surfaceAt(px, pz));
      if (isTail) {
        fn = GEAR.tail.k * delta + GEAR.tail.c * dDot;
        muS = GEAR.tail.mu; muL = GEAR.tail.mu;
      } else {
        const leg: GearLeg = legs[i];
        fn = leg.k * delta + (dDot > 0 ? leg.cComp : leg.cExt) * dDot;
        if (delta > leg.stroke) fn += 15 * leg.k * (delta - leg.stroke);
        muS = surf.mu; muL = surf.roll;
        if (leg.braked) brakeMu = Math.min(GEAR.brakeMu, surf.mu) * ctl.brake;
      }
      if (fn <= 0) continue;
      wow += isTail ? 0 : 1;
      gearLoad += fn;
      // wheel axes in the ground plane
      let fwX = exX - (exX * nx + exY * ny + exZ * nz) * nx;
      let fwY = exY - (exX * nx + exY * ny + exZ * nz) * ny;
      let fwZ = exZ - (exX * nx + exY * ny + exZ * nz) * nz;
      const fl2 = Math.sqrt(fwX * fwX + fwY * fwY + fwZ * fwZ) || 1;
      fwX /= fl2; fwY /= fl2; fwZ /= fl2;
      // right = fw x n
      let rtX = fwY * nz - fwZ * ny, rtY = fwZ * nx - fwX * nz, rtZ = fwX * ny - fwY * nx;
      if (!isTail && legs[i].steerable && ctl.steer !== 0) {
        const cs = Math.cos(ctl.steer), sn = Math.sin(ctl.steer);
        const ax = fwX * cs + rtX * sn, ay = fwY * cs + rtY * sn, az = fwZ * cs + rtZ * sn;
        rtX = rtX * cs - fwX * sn; rtY = rtY * cs - fwY * sn; rtZ = rtZ * cs - fwZ * sn;
        fwX = ax; fwY = ay; fwZ = az;
      }
      const vl = vpx * fwX + vpy * fwY + vpz * fwZ;
      const vlat = vpx * rtX + vpy * rtY + vpz * rtZ;
      let fLong: number, fLat: number;
      if (isTail) {
        const vt = Math.sqrt(vl * vl + vlat * vlat + 0.04);
        fLong = (-muS * fn * vl) / vt; fLat = (-muS * fn * vlat) / vt;
      } else {
        const epsL = 0.025, epsLat = 0.08 + 0.055 * Math.abs(vl);
        fLong = (-(muL + brakeMu) * fn * vl) / Math.sqrt(vl * vl + epsL * epsL);
        fLat = (-muS * fn * vlat) / Math.sqrt(vlat * vlat + epsLat * epsLat);
        const ft = Math.sqrt(fLong * fLong + fLat * fLat), lim = muS * fn;
        if (ft > lim) { const sc = lim / ft; fLong *= sc; fLat *= sc; }
      }
      const gx = nx * fn + fwX * fLong + rtX * fLat;
      const gy = ny * fn + fwY * fLong + rtY * fLat;
      const gz = nz * fn + fwZ * fLong + rtZ * fLat;
      FwX += gx; FwY += gy; FwZ += gz;
      MwX += rwY * gz - rwZ * gy; MwY += rwZ * gx - rwX * gz; MwZ += rwX * gy - rwY * gx;
      // contributes to specific force (aero axes)
      Fx += gx * exX + gy * exY + gz * exZ;
      Fy += gx * eyX + gy * eyY + gz * eyZ;
      Fz += gx * ezX + gy * ezY + gz * ezZ;
    }
    Lm += MwX * exX + MwY * exY + MwZ * exZ;
    Mm += MwX * eyX + MwY * eyY + MwZ * eyZ;
    Nm += MwX * ezX + MwY * ezY + MwZ * ezZ;
  }

  // --- translational dynamics --------------------------------------------------------------
  out[0] = y[3]; out[1] = y[4]; out[2] = y[5];
  out[3] = FwX / m;
  out[4] = FwY / m - G0;
  out[5] = FwZ / m;

  // --- rotational dynamics (aero axes, with propeller gyroscopic momentum along +x) --------
  const H = PROP.inertia * omega;
  const hx = IN.Ixx * p - IN.Ixz * r + H;
  const hy = IN.Iyy * q;
  const hz = IN.Izz * r - IN.Ixz * p;
  const Lr = Lm - (q * hz - r * hy);
  const Mr = Mm - (r * hx - p * hz);
  const Nr = Nm - (p * hy - q * hx);
  const pDot = (IN.Izz * Lr + IN.Ixz * Nr) / DET_XZ;
  const rDot = (IN.Ixz * Lr + IN.Ixx * Nr) / DET_XZ;
  const qDot = Mr / IN.Iyy;
  // back to contract body frame: wx = q, wy = -r, wz = -p
  out[10] = qDot; out[11] = -rDot; out[12] = -pDot;

  // quaternion kinematics, q_dot = 0.5 q (x) (w_body, 0)
  const qx = y[6], qy = y[7], qz = y[8], qw = y[9];
  const wbx = y[10], wby = y[11], wbz = y[12];
  out[6] = 0.5 * (qw * wbx + qy * wbz - qz * wby);
  out[7] = 0.5 * (qw * wby + qz * wbx - qx * wbz);
  out[8] = 0.5 * (qw * wbz + qx * wby - qy * wbx);
  out[9] = -0.5 * (qx * wbx + qy * wby + qz * wbz);

  // --- diagnostics ------------------------------------------------------------------------
  diag.thrust = thrust; diag.qBrake = qBrake; diag.qProp = prop.torque; diag.map = map;
  diag.fuelFlow = ff; diag.phi = phi; diag.sepAvg = sepAvg;
  diag.sfX = Fx / m; diag.sfY = Fy / m; diag.sfZ = Fz / m;
  diag.alpha = V > 0.05 && Vxz > 1e-6 ? Math.atan2(wa, ua) : 0;
  diag.beta = V > 0.05 ? Math.asin(Math.max(-1, Math.min(1, sinB))) : 0;
  diag.vAir = V;
  diag.wow = wow; diag.gearLoad = gearLoad;
}

/** Result of a contact/crash check at a state. */
export interface ContactStatus { onGround: boolean; crashed: boolean; reason: string }

/**
 * Post-step contact check: gear overload / bottoming, water contact, tail driven in, and any
 * non-gear structure (cowling, belly, wingtips, stabiliser, propeller tips) touching terrain.
 */
export function checkContacts(y: Float64Array, env: Env, out: ContactStatus): ContactStatus {
  out.onGround = false; out.crashed = false; out.reason = '';
  const t = env.terrain;
  if (!env.nearGround || !t) return out;
  const bs = aeroBasis(y[6], y[7], y[8], y[9]);
  const p = -y[12], q = y[10], r = -y[11];
  const owX = p * bs.exX + q * bs.eyX + r * bs.ezX;
  const owY = p * bs.exY + q * bs.eyY + r * bs.ezY;
  const owZ = p * bs.exZ + q * bs.eyZ + r * bs.ezZ;
  const world = (rr: readonly number[]): [number, number, number] => [
    rr[0] * bs.exX + rr[1] * bs.eyX + rr[2] * bs.ezX,
    rr[0] * bs.exY + rr[1] * bs.eyY + rr[2] * bs.ezY,
    rr[0] * bs.exZ + rr[1] * bs.eyZ + rr[2] * bs.ezZ,
  ];
  for (const leg of GEAR.legs) {
    const [rx, ry, rz] = world(leg.r);
    const px = y[0] + rx, py = y[1] + ry, pz = y[2] + rz;
    const pen = t.heightAt(px, pz) - py;
    if (pen <= 0) continue;
    const n = t.normalAt(px, pz);
    const delta = pen * n.y;
    const vpx = y[3] + (owY * rz - owZ * ry);
    const vpy = y[4] + (owZ * rx - owX * rz);
    const vpz = y[5] + (owX * ry - owY * rx);
    const dDot = -(vpx * n.x + vpy * n.y + vpz * n.z);
    const fn = leg.k * delta + (dDot > 0 ? leg.cComp : leg.cExt) * dDot
      + (delta > leg.stroke ? 15 * leg.k * (delta - leg.stroke) : 0);
    out.onGround = true;
    if (t.surfaceAt(px, pz) === 'water') { out.crashed = true; out.reason = 'water'; return out; }
    if (fn > leg.maxLoad) { out.crashed = true; out.reason = `${leg.name} gear overload`; return out; }
    if (delta > leg.stroke + 0.08) { out.crashed = true; out.reason = `${leg.name} gear collapsed`; return out; }
  }
  {
    const [rx, ry, rz] = world(GEAR.tail.r);
    const pen = t.heightAt(y[0] + rx, y[2] + rz) - (y[1] + ry);
    if (pen > 0) out.onGround = true;
    if (pen > GEAR.tail.crashDepth) { out.crashed = true; out.reason = 'tail strike'; return out; }
  }
  for (const s of GEAR.structure) {
    const [rx, ry, rz] = world(s.r);
    if (t.heightAt(y[0] + rx, y[2] + rz) > y[1] + ry) { out.crashed = true; out.reason = `${s.name} hit terrain`; return out; }
  }
  // propeller: lowest point of the disk
  const [hx, hy, hz] = world(PROP.hub);
  // world down projected into the disk plane (normal = aero x)
  let dx = -(-1 * bs.exY) * bs.exX, dy = -1 - (-1 * bs.exY) * bs.exY, dz = -(-1 * bs.exY) * bs.exZ;
  const dl = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (dl > 1e-6) {
    const R = PROP.D / 2;
    dx = (dx / dl) * R; dy = (dy / dl) * R; dz = (dz / dl) * R;
    const tx = y[0] + hx + dx, ty = y[1] + hy + dy, tz = y[2] + hz + dz;
    if (t.heightAt(tx, tz) > ty) { out.crashed = true; out.reason = 'propeller strike'; return out; }
  }
  return out;
}

const CTL = AIRCRAFT.controls;

/**
 * Elevator deflection (rad, + nose-up) for a stick position (-1..1, + back) and trim (-1..1, + nose-up).
 * Trim moves the stick-free neutral; the stick always reaches the mechanical stops.
 */
export function elevatorDeflection(stick: number, trim: number): number {
  const s = Math.max(-1, Math.min(1, stick));
  const t = Math.max(-1, Math.min(1, trim));
  const neutral = t >= 0 ? t * CTL.trimUp : t * CTL.trimDown;
  return s >= 0 ? neutral + s * (CTL.elevUp - neutral) : neutral + s * (neutral + CTL.elevDown);
}
