/**
 * Albatross W300 — original twin-aisle long-range twin-jet (widebody class). Geometry/mass/speeds
 * from the catalog; aero/engine numbers are class-typical estimates (AR ~10, ~31 deg sweep,
 * very-high-bypass turbofans, six-wheel bogies, fly-by-wire "normal law").
 */
import { AIRCRAFT_CATALOG } from '../../aircraft/catalog';
import { buildAirliner, DEG } from './build';

const info = AIRCRAFT_CATALOG['albatross-w300'];

export const ALBATROSS_W300 = buildAirliner(info, {
  flightLaw: 'normal',
  defaultFuelFrac: 0.30, defaultPayloadKg: 14_500, // ~70% MTOW
  radii: { Rx: 0.27, Ry: 0.37, Rz: 0.46, IxzFrac: 0.02 },
  aero: {
    macFactor: 1.18, sweepHalfChordDeg: 28, sweepQuarterDeg: 31, tc: 0.10, korn: 0.97, fuselageLiftFactor: 1.15,
    CL0: 0.40, CLmax: 1.78, CLmin: -1.0,
    dCL0Flap: 0.80, dCLmaxFlap: 0.50, dCL0Slat: 0.05, dCLmaxSlat: 0.30, roundStart: 0.92,
    hsM0: 0.42, hsB: 1.75,
    CD0: 0.0185, oswald: 0.80, oswaldFlapLoss: 0.08,
    dCD0Flap: 0.065, dCD0Slat: 0.006, dCDGear: 0.016, dCDSpoiler: 0.04, CDbeta: 0.5,
    dCLSpoiler: 0.30, dCLSpoilerFlap: 0.75,
    groundEffectLift: 0.09, wingHeight: 1.8,
    Cm0: 0.02, Cma: -0.95, Cmq: -34, Cmde: 1.55, Cmih: 3.3, dCmFlap: -0.28, dCmGear: -0.01, dCmSpoiler: 0.02,
    CmStall: -0.25, CmTuck: 2.0, CLde: -0.38, CLih: -0.80,
    CYb: -0.95, CYdr: -0.20,
    Clb: -0.10, ClbCL: -0.10, Clp: -0.45, Clr0: 0.05, Clda: 0.09, Cldr: -0.014, ClSpoiler: 0.11,
    Cnb: 0.12, Cnr: -0.30, CnpCL: -0.125, Cnda: -0.010, Cndr: 0.095, CnSpoiler: 0.01,
    buffetGain: 0.7,
  },
  ctl: {
    elevUp: 30 * DEG, elevDown: 20 * DEG, aileron: 25 * DEG, rudder: 30 * DEG, rudderHighSpeed: 4 * DEG,
    stabMin: -3 * DEG, stabMax: 14 * DEG, stabRate: 0.4 * DEG, stabTakeoff: 3.0 * DEG,
    flapRateDegS: 1.6, slatRate: 1 / 14, gearTransitS: 11, spoilerRate: 1.1, qRef: 4500,
    tillerMaxRad: 70 * DEG, pedalSteerRad: 6 * DEG,
  },
  engine: {
    kind: 'turbofan', staticThrustN: info.engineThrustN ?? 300_000, fanDiameter: info.fanDiameterM ?? 3.1,
    thrustMachA: 1.4, thrustMachB: 1.05, densityExp: 0.70, idleThrustFrac: 0.05,
    tsfc0: 0.33, tsfcMach: 1.05, idleFuelKgH: 650,
    n2Idle: 60, n2Max: 98, n1Idle: 20, n1Max: 100,
    accelLow: 4.0, accelHigh: 8, decel: 12,
    reverseFrac: 0.62, reverseLevel: 0.85, reverserDeployS: 1.9, reverserStowS: 2.2, autoStowKt: 60,
    windmillCd: 0.15, egtIdle: 400, egtMax: 860,
  },
  gear: { noseStroke: 0.45, mainStroke: 0.55, staticFrac: 0.55, zetaComp: 0.45, zetaExt: 1.1, maxLoadFactor: 3.1, bogieLength: 2.9 },
  wingRootY: -1.8, dihedralDeg: 6, nacelleFactor: 0.52,
  tailStrikeDeg: 10.5, hardLandingFpm: 600, crashFpm: 9999, maxG: 2.5, minG: -1.0,
  fbw: {
    nzMaxClean: 2.5, nzMinClean: -1.0, nzMaxFlap: 2.0, nzMinFlap: 0,
    rollRateMax: 15 * DEG, bankHold: 33 * DEG, bankMax: 67 * DEG, bankMaxProt: 45 * DEG,
    alphaProtMargin: 4 * DEG, alphaMaxMargin: 1.5 * DEG, alphaFloorMargin: 2.5 * DEG,
    kpN: 0.06, kiN: 0.12, kq: 1.0, trimGain: 0.3,
    kPhi: 0.8, kP: 1.6, kBeta: 2.0, kR: 2.5, betaMax: 8 * DEG,
  },
  brakeMu: 0.55, rollMu: 0.015, autobrakeDecel: [0, 1.7, 3.0, 6.0],
  vfeStepKt: 12,
});
