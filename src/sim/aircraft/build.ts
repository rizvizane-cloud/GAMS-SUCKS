/**
 * Turns catalog geometry + per-aircraft tuning into the AirlinerData used by the airliner model.
 * Gear spring/damper rates are sized from the static load each leg carries at MTOW (from the
 * catalog's gear positions), so every leg compresses ~55% of its stroke when parked at MTOW.
 */
import type { AircraftInfo, V3 } from '../../aircraft/catalog';
import { G0 } from '../atmosphere';
import type {
  AeroData, AirlinerData, ControlLimits, FbwData, GearLegData, StructPoint, TurbofanData, TurbopropData, V3a,
} from './types';

/** catalog body frame (x right, y up, -z nose) -> aero axes (x fwd, y right, z down) */
export const toAero = (v: V3): V3a => [-v.z, v.x, -v.y];

export interface AirlinerSpec {
  flightLaw: 'normal' | 'direct';
  defaultFuelFrac: number; defaultPayloadKg: number;
  radii: { Rx: number; Ry: number; Rz: number; IxzFrac: number };
  aero: Omit<AeroData, 'S' | 'b' | 'c' | 'AR'> & { macFactor: number };
  ctl: ControlLimits;
  engine: TurbofanData | TurbopropData;
  gear: { noseStroke: number; mainStroke: number; staticFrac: number; zetaComp: number; zetaExt: number; maxLoadFactor: number; bogieLength?: number };
  /** catalog corrections the sim must apply to stay physical (reported to the integrator) */
  mainGearMinZ?: number;
  wingRootY: number; dihedralDeg: number; nacelleFactor: number;
  tailStrikeDeg: number; hardLandingFpm: number; crashFpm: number; maxG: number; minG: number;
  fbw: FbwData;
  brakeMu: number; rollMu: number; autobrakeDecel: [number, number, number, number];
  vfeStepKt: number;
}

export function buildAirliner(info: AircraftInfo, sp: AirlinerSpec): AirlinerData {
  const S = info.wingAreaM2, b = info.wingspanM;
  const { macFactor, ...aeroRest } = sp.aero;
  const aero: AeroData = { ...aeroRest, S, b, c: macFactor * S / b, AR: (b * b) / S };

  // ---- gear: static load split from the catalog contact points (corrected if needed) -----
  const legsCat = info.gear.map((g) => {
    const c = { ...g.contact };
    if (g.id !== 'nose' && sp.mainGearMinZ !== undefined && c.z < sp.mainGearMinZ) c.z = sp.mainGearMinZ;
    return { g, r: toAero(c) };
  });
  const nose = legsCat[0];
  const mains = legsCat.slice(1);
  const xN = nose.r[0];
  const xM = mains.reduce((s, m) => s + m.r[0], 0) / mains.length; // aero x (negative = aft)
  const noseFrac = xM / (xM - xN);
  const W = info.mtowKg * G0;
  const gear: GearLegData[] = legsCat.map(({ g, r }, i) => {
    const isNose = i === 0;
    const Fs = isNose ? W * noseFrac : (W * (1 - noseFrac)) / mains.length;
    const stroke = isNose ? sp.gear.noseStroke : sp.gear.mainStroke;
    const ds = sp.gear.staticFrac * stroke;
    // progressive spring F = k d (1 + 2 (d/stroke)^3); size k so F(ds) = Fs
    const k = Fs / (ds * (1 + 2 * sp.gear.staticFrac ** 3));
    const mEff = Fs / G0;
    const ccrit = 2 * Math.sqrt(k * mEff);
    return {
      id: g.id, r, wheels: g.wheels, steer: !!g.steer, braked: !isNose,
      k, cComp: sp.gear.zetaComp * ccrit, cExt: sp.gear.zetaExt * ccrit, stroke,
      maxLoad: sp.gear.maxLoadFactor * Fs * (isNose ? 1.6 : 1), staticLoadMtow: Fs,
      bogie: g.wheels > 2, bogieLength: g.wheels > 2 ? (sp.gear.bogieLength ?? 2.4) : 0,
    };
  });

  // ---- structure points ---------------------------------------------------------------
  const fusR = info.fuselageDiameterM / 2;
  const noseX = info.cgFromNoseM;                 // aero x of the nose tip
  const tailX = -(info.lengthM - info.cgFromNoseM);
  const mainR = gear[1].r;
  const structure: StructPoint[] = [];
  // belly keel line (aero z positive = down)
  for (const f of [0.85, 0.55, 0.25, 0, -0.3]) {
    const x = f >= 0 ? f * noseX : -f * tailX;
    structure.push({ name: 'belly', r: [x, 0, fusR * (f > 0.8 ? 0.7 : 1)], kind: 'belly' });
  }
  // tail bumper placed so that it touches at the tail-strike pitch with the gear extended
  const xT = 0.8 * tailX;
  const zT = mainR[2] - Math.tan((sp.tailStrikeDeg * Math.PI) / 180) * (mainR[0] - xT);
  structure.push({ name: 'tail', r: [xT, 0, zT], kind: 'tail' });
  // wing tips
  const tipZ = -(sp.wingRootY + (b / 2) * Math.tan((sp.dihedralDeg * Math.PI) / 180));
  structure.push({ name: 'left wingtip', r: [-0.12 * info.lengthM, -b / 2, tipZ], kind: 'crash' });
  structure.push({ name: 'right wingtip', r: [-0.12 * info.lengthM, b / 2, tipZ], kind: 'crash' });
  // engine nacelles (turbofans: pod bottom; turboprops: handled as prop discs in the model)
  const enginePos = info.enginePos.map(toAero);
  if (info.engineKind === 'turbofan') {
    const fan = info.fanDiameterM ?? 2;
    enginePos.forEach((e, i) => structure.push({
      name: `engine ${i + 1} nacelle`, r: [e[0], e[1], e[2] + sp.nacelleFactor * fan], kind: 'crash',
    }));
  }
  structure.push({ name: 'nose', r: [noseX - 0.6, 0, fusR * 0.4], kind: 'crash' });

  // ---- speeds -----------------------------------------------------------------------------
  const n = info.flapDetentsDeg.length;
  const vfe = info.flapDetentsDeg.map((_, i) => (i === 0 ? info.vmo : info.vfe + (n - 1 - i) * sp.vfeStepKt));

  const maxPayload = Math.max(0, info.mtowKg - info.oewKg - 0.35 * info.maxFuelKg);
  return {
    id: info.id, info, flightLaw: sp.flightLaw,
    mass: {
      oew: info.oewKg, mtow: info.mtowKg, maxFuel: info.maxFuelKg, maxLanding: info.maxLandingKg,
      defaultFuel: sp.defaultFuelFrac * info.maxFuelKg, defaultPayload: sp.defaultPayloadKg, maxPayload,
    },
    radii: sp.radii, aero, ctl: sp.ctl, engine: sp.engine, enginePos, gear, structure, fbw: sp.fbw,
    brakeMu: sp.brakeMu, rollMu: sp.rollMu, autobrakeDecel: sp.autobrakeDecel,
    tailStrikeDeg: sp.tailStrikeDeg, hardLandingFpm: sp.hardLandingFpm, crashFpm: sp.crashFpm,
    maxG: sp.maxG, minG: sp.minG, vfe,
  };
}

export const DEG = Math.PI / 180;
