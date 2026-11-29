/**
 * Kestrel T70 — original high-wing twin-turboprop regional airliner. Geometry/mass/speeds from the
 * catalog; aero/engine numbers are class-typical estimates (straight AR ~12 wing, single-slotted
 * flaps, six-blade constant-speed props, conventional "direct" controls with elevator trim).
 *
 * CATALOG CORRECTION APPLIED: the catalog puts the main-gear contact points 1.8 m AHEAD of the CG
 * (z = -1.8), which would make the aircraft sit on its tail. The sim moves them to z = +1.0
 * (just aft of the CG, ~9% nose-wheel load) until the catalog is fixed (see mainGearMinZ).
 */
import { AIRCRAFT_CATALOG } from '../../aircraft/catalog';
import { buildAirliner, DEG } from './build';

const info = AIRCRAFT_CATALOG['kestrel-t70'];

export const KESTREL_T70 = buildAirliner(info, {
  flightLaw: 'direct',
  defaultFuelFrac: 0.5, defaultPayloadKg: 4000,
  radii: { Rx: 0.25, Ry: 0.36, Rz: 0.44, IxzFrac: 0.02 },
  aero: {
    macFactor: 1.05, sweepHalfChordDeg: 0, sweepQuarterDeg: 2, tc: 0.15, korn: 0.87, fuselageLiftFactor: 1.05,
    CL0: 0.55, CLmax: 1.92, CLmin: -1.0,
    dCL0Flap: 1.05, dCLmaxFlap: 0.95, dCL0Slat: 0, dCLmaxSlat: 0, roundStart: 0.92,
    hsM0: 0.35, hsB: 2.5,
    CD0: 0.027, oswald: 0.82, oswaldFlapLoss: 0.08,
    dCD0Flap: 0.06, dCD0Slat: 0, dCDGear: 0.02, dCDSpoiler: 0.03, CDbeta: 0.5,
    dCLSpoiler: 0.25, dCLSpoilerFlap: 0.6,
    groundEffectLift: 0.06, wingHeight: -1.25,
    Cm0: 0.03, Cma: -1.1, Cmq: -28, Cmde: 1.6, Cmih: 1.6, dCmFlap: -0.22, dCmGear: -0.01, dCmSpoiler: 0.02,
    CmStall: -0.25, CmTuck: 1.0, CLde: -0.40, CLih: -0.40,
    CYb: -0.9, CYdr: -0.22,
    Clb: -0.12, ClbCL: -0.03, Clp: -0.50, Clr0: 0.05, Clda: 0.13, Cldr: -0.02, ClSpoiler: 0.06,
    Cnb: 0.12, Cnr: -0.25, CnpCL: -0.125, Cnda: -0.015, Cndr: 0.11, CnSpoiler: 0.008,
    buffetGain: 0.6,
  },
  ctl: {
    elevUp: 25 * DEG, elevDown: 16 * DEG, aileron: 20 * DEG, rudder: 25 * DEG, rudderHighSpeed: 8 * DEG,
    stabMin: -8 * DEG, stabMax: 8 * DEG, stabRate: 0.8 * DEG, stabTakeoff: 1.0 * DEG,
    flapRateDegS: 2.5, slatRate: 1, gearTransitS: 9, spoilerRate: 1.5, qRef: 3000,
    tillerMaxRad: 60 * DEG, pedalSteerRad: 8 * DEG,
  },
  engine: {
    kind: 'turboprop', ratedPowerW: info.enginePowerW ?? 1_900_000, takeoffPowerFrac: 0.9, flatRateK: 1.25,
    propDiameter: info.propDiameterM ?? 3.9, propRpm: 1200,
    etaMax: 0.88, etaLowJ: 0.25, etaJScale: 0.35, bsfc: 0.285,
    idlePowerFrac: 0.06, groundIdlePowerFrac: 0.025, spoolRate: 0.35,
    reverseFrac: 0.45, windmillCd: 0.12, featherCd: 0.012, autoFeatherS: 2,
    propwashGain: 0.5, torqueRoll: 0.03, pFactor: 0.02, ittIdle: 420, ittMax: 780,
  },
  gear: { noseStroke: 0.30, mainStroke: 0.35, staticFrac: 0.55, zetaComp: 0.45, zetaExt: 1.1, maxLoadFactor: 3.3 },
  mainGearMinZ: 1.0,
  wingRootY: 1.25, dihedralDeg: 1.5, nacelleFactor: 0.5,
  tailStrikeDeg: 9.5, hardLandingFpm: 600, crashFpm: 1100, maxG: 2.5, minG: -1.0,
  fbw: {
    nzMaxClean: 2.5, nzMinClean: -1.0, nzMaxFlap: 2.0, nzMinFlap: 0,
    rollRateMax: 15 * DEG, bankHold: 33 * DEG, bankMax: 67 * DEG, bankMaxProt: 45 * DEG,
    alphaProtMargin: 4 * DEG, alphaMaxMargin: 1.5 * DEG, alphaFloorMargin: 2.5 * DEG,
    kpN: 0.06, kiN: 0.12, kq: 1.0, trimGain: 0.3,
    kPhi: 0.8, kP: 1.6, kBeta: 1.0, kR: 1.5, betaMax: 8 * DEG,
  },
  brakeMu: 0.55, rollMu: 0.018, autobrakeDecel: [0, 1.7, 3.0, 6.0],
  vfeStepKt: 15,
});
