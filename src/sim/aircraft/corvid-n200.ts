/**
 * Corvid N200 — original single-aisle twin-jet (narrowbody class). Geometry/mass/speeds from the
 * catalog; aero/engine numbers are class-typical textbook estimates (swept supercritical wing,
 * AR ~9.5, high-bypass turbofans, slats + double-slotted flaps, fly-by-wire "normal law").
 */
import { AIRCRAFT_CATALOG } from '../../aircraft/catalog';
import { buildAirliner, DEG } from './build';

const info = AIRCRAFT_CATALOG['corvid-n200'];

export const CORVID_N200 = buildAirliner(info, {
  flightLaw: 'normal',
  defaultFuelFrac: 0.32, defaultPayloadKg: 4400, // ~70% MTOW
  radii: { Rx: 0.25, Ry: 0.38, Rz: 0.46, IxzFrac: 0.02 },
  aero: {
    macFactor: 1.15, sweepHalfChordDeg: 22, sweepQuarterDeg: 25, tc: 0.10, korn: 0.935, fuselageLiftFactor: 1.15,
    CL0: 0.45, CLmax: 1.84, CLmin: -1.0,
    dCL0Flap: 0.85, dCLmaxFlap: 0.55, dCL0Slat: 0.05, dCLmaxSlat: 0.42, roundStart: 0.92,
    hsM0: 0.40, hsB: 2.2,
    CD0: 0.0205, oswald: 0.80, oswaldFlapLoss: 0.08,
    dCD0Flap: 0.075, dCD0Slat: 0.006, dCDGear: 0.018, dCDSpoiler: 0.045, CDbeta: 0.5,
    dCLSpoiler: 0.30, dCLSpoilerFlap: 0.80,
    groundEffectLift: 0.10, wingHeight: 1.2,
    Cm0: 0.02, Cma: -0.95, Cmq: -32, Cmde: 1.55, Cmih: 3.4, dCmFlap: -0.30, dCmGear: -0.01, dCmSpoiler: 0.02,
    CmStall: -0.25, CmTuck: 2.0, CLde: -0.40, CLih: -0.85,
    CYb: -0.95, CYdr: -0.21,
    Clb: -0.10, ClbCL: -0.10, Clp: -0.45, Clr0: 0.05, Clda: 0.10, Cldr: -0.015, ClSpoiler: 0.12,
    Cnb: 0.13, Cnr: -0.30, CnpCL: -0.125, Cnda: -0.012, Cndr: 0.10, CnSpoiler: 0.01,
    buffetGain: 0.8,
  },
  ctl: {
    elevUp: 30 * DEG, elevDown: 17 * DEG, aileron: 25 * DEG, rudder: 30 * DEG, rudderHighSpeed: 4 * DEG,
    stabMin: -4 * DEG, stabMax: 13.5 * DEG, stabRate: 0.5 * DEG, stabTakeoff: 2.5 * DEG,
    flapRateDegS: 2.0, slatRate: 1 / 12, gearTransitS: 10, spoilerRate: 1.2, qRef: 4000,
    tillerMaxRad: 75 * DEG, pedalSteerRad: 6 * DEG,
  },
  engine: {
    kind: 'turbofan', staticThrustN: info.engineThrustN ?? 118_000, fanDiameter: info.fanDiameterM ?? 1.95,
    thrustMachA: 1.4, thrustMachB: 1.05, densityExp: 0.75, idleThrustFrac: 0.055,
    tsfc0: 0.36, tsfcMach: 1.06, idleFuelKgH: 330,
    n2Idle: 60, n2Max: 98, n1Idle: 21, n1Max: 100,
    accelLow: 4.5, accelHigh: 9, decel: 14,
    reverseFrac: 0.62, reverseLevel: 0.85, reverserDeployS: 1.7, reverserStowS: 2.0, autoStowKt: 60,
    windmillCd: 0.15, egtIdle: 390, egtMax: 820,
  },
  gear: { noseStroke: 0.40, mainStroke: 0.45, staticFrac: 0.55, zetaComp: 0.45, zetaExt: 1.1, maxLoadFactor: 3.2 },
  wingRootY: -1.2, dihedralDeg: 5, nacelleFactor: 0.6,
  tailStrikeDeg: 11.5, hardLandingFpm: 600, crashFpm: 9999, maxG: 2.5, minG: -1.0,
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
