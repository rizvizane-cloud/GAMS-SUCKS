/**
 * Data model for the transport-category aircraft (Corvid N200, Albatross W300, Kestrel T70).
 *
 * Geometry, mass, speeds and gear layout come from the shared catalog (src/aircraft/catalog.ts);
 * the per-aircraft files in this directory add the aerodynamic, propulsion and control-law numbers.
 * All values are ORIGINAL, class-typical estimates from public textbook relations (DATCOM-style lift
 * slope, Korn wave-drag, Roskam radii of gyration, momentum theory) — no manufacturer data.
 *
 * Axes: everything in this file is in conventional AERO body axes (x forward, y right, z down),
 * origin at the CG, converted once from the catalog's body frame (x right, y up, -z nose).
 */
import type { AircraftId, AircraftInfo } from '../../aircraft/catalog';

export type V3a = [number, number, number];

export interface AeroData {
  /** reference geometry */
  S: number; b: number; c: number; AR: number;
  sweepHalfChordDeg: number; tc: number; korn: number; fuselageLiftFactor: number;
  /** lift */
  CL0: number; CLmax: number; CLmin: number;
  dCL0Flap: number; dCLmaxFlap: number; dCL0Slat: number; dCLmaxSlat: number;
  /** lift-curve rounding: CL is linear up to this fraction of CLmax */
  roundStart: number;
  /** high-speed (shock) CLmax reduction: dCLmax = -hsB * (M - hsM0) for M > hsM0 */
  hsM0: number; hsB: number;
  /** quarter-chord sweep used for the Korn drag-divergence estimate */
  sweepQuarterDeg: number;
  /** drag */
  CD0: number; oswald: number; oswaldFlapLoss: number;
  dCD0Flap: number; dCD0Slat: number; dCDGear: number; dCDSpoiler: number; CDbeta: number;
  /** spoiler lift loss (clean / with full flap) */
  dCLSpoiler: number; dCLSpoilerFlap: number;
  /** ground effect lift gain at the surface */
  groundEffectLift: number; wingHeight: number;
  /** pitch */
  Cm0: number; Cma: number; Cmq: number; Cmde: number; Cmih: number; dCmFlap: number; dCmGear: number; dCmSpoiler: number;
  CmStall: number; CmTuck: number; CLde: number; CLih: number;
  /** lateral-directional (per rad, rates non-dimensionalised with b/2V) */
  CYb: number; CYdr: number;
  Clb: number; ClbCL: number; Clp: number; Clr0: number; Clda: number; Cldr: number; ClSpoiler: number;
  Cnb: number; Cnr: number; CnpCL: number; Cnda: number; Cndr: number; CnSpoiler: number;
  /** buffet */
  buffetGain: number;
}

export interface ControlLimits {
  elevUp: number; elevDown: number;      // rad
  aileron: number; rudder: number;        // rad
  rudderHighSpeed: number;                // rad, rudder travel limit at high speed
  stabMin: number; stabMax: number;       // rad (+ nose-up)
  stabRate: number;                       // rad/s
  stabTakeoff: number;                    // rad, default take-off trim
  flapRateDegS: number; slatRate: number; gearTransitS: number;
  spoilerRate: number;
  /** direct-law sensitivity: authority is scaled by min(1, qRef/qbar)^0.5 */
  qRef: number;
  tillerMaxRad: number; pedalSteerRad: number;
}

export interface TurbofanData {
  kind: 'turbofan';
  staticThrustN: number; fanDiameter: number;
  thrustMachA: number; thrustMachB: number; densityExp: number;
  idleThrustFrac: number;
  tsfc0: number; tsfcMach: number;   // lb/lbf/h at SL static, Mach slope
  idleFuelKgH: number;
  n2Idle: number; n2Max: number;    // %
  n1Idle: number; n1Max: number;
  accelLow: number; accelHigh: number; decel: number; // %N2 per s
  reverseFrac: number; reverseLevel: number;
  reverserDeployS: number; reverserStowS: number; autoStowKt: number;
  windmillCd: number;
  egtIdle: number; egtMax: number;   // degC above ambient at idle / TOGA
}

export interface TurbopropData {
  kind: 'turboprop';
  ratedPowerW: number;      // catalog shaft power (reserve / uptrim rating)
  takeoffPowerFrac: number; // normal take-off power as a fraction of rated
  flatRateK: number;        // lapse model: P_avail = min(1, flatRateK * sigma^0.75 * (1 + 0.2 M^2))
  propDiameter: number; propRpm: number;
  etaMax: number; etaLowJ: number; etaJScale: number;
  bsfc: number;             // kg/kWh at take-off power, SL
  idlePowerFrac: number; groundIdlePowerFrac: number;
  spoolRate: number;        // power-level fraction per s
  reverseFrac: number;      // net reverse thrust as a fraction of static thrust at the same power
  windmillCd: number; featherCd: number; autoFeatherS: number;
  propwashGain: number;     // wing-lift increase per unit of slipstream dynamic-pressure ratio, per side
  torqueRoll: number;       // fraction of shaft torque reacted as rolling moment
  pFactor: number;
  ittIdle: number; ittMax: number;
}

export interface GearLegData {
  id: string;
  /** contact point, aero axes, gear extended & uncompressed */
  r: V3a;
  wheels: number; steer: boolean; braked: boolean;
  k: number; cComp: number; cExt: number; stroke: number; maxLoad: number;
  staticLoadMtow: number;
  bogie: boolean; bogieLength: number;
}

export interface StructPoint { name: string; r: V3a; kind: 'belly' | 'tail' | 'crash' }

export interface FbwData {
  nzMaxClean: number; nzMinClean: number; nzMaxFlap: number; nzMinFlap: number;
  rollRateMax: number; bankHold: number; bankMax: number; bankMaxProt: number;
  alphaProtMargin: number; alphaMaxMargin: number; alphaFloorMargin: number;
  kpN: number; kiN: number; kq: number; trimGain: number;
  kPhi: number; kP: number; kBeta: number; kR: number; betaMax: number;
}

export interface AirlinerData {
  id: AircraftId;
  info: AircraftInfo;
  flightLaw: 'normal' | 'direct';
  mass: { oew: number; mtow: number; maxFuel: number; maxLanding: number; defaultFuel: number; defaultPayload: number; maxPayload: number };
  /** Roskam non-dimensional radii of gyration */
  radii: { Rx: number; Ry: number; Rz: number; IxzFrac: number };
  aero: AeroData;
  ctl: ControlLimits;
  engine: TurbofanData | TurbopropData;
  /** engine (thrust) positions, aero axes */
  enginePos: V3a[];
  gear: GearLegData[];
  structure: StructPoint[];
  fbw: FbwData;
  /** brakes / tyres */
  brakeMu: number; rollMu: number;
  autobrakeDecel: [number, number, number, number];
  /** limits for diagnostics/crash classification */
  tailStrikeDeg: number; hardLandingFpm: number; crashFpm: number; maxG: number; minG: number;
  /** per-detent VFE (kt), index = detent */
  vfe: number[];
}
