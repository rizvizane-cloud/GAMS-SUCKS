/**
 * Speed-schedule estimates from the aero model (for tests, UI speed bugs and the integrator):
 * 1-g stall speeds per configuration and the derived V1/VR/V2/VREF, all KCAS at low Mach.
 */
import type { AircraftId } from '../../aircraft/catalog';
import { G0, ISA_RHO0 } from '../atmosphere';
import { airlinerData } from '../aircraft/index';
import { clConfig, flapSchedules, type AeroConfig } from './aero';

const KT = 0.514444;

export interface PerformanceNumbers {
  massKg: number;
  takeoffDetent: number; landingDetent: number;
  vs1gClean: number; vs1gTakeoff: number; vs1gLanding: number;
  v1: number; vr: number; v2: number; vref: number; vapp: number;
  /** CLmax used for each */
  clmaxClean: number; clmaxTakeoff: number; clmaxLanding: number;
}

export function stallSpeedKt(id: AircraftId, massKg: number, detent: number): { vs: number; clmax: number } {
  const D = airlinerData(id);
  const det = D.info.flapDetentsDeg;
  const i = Math.max(0, Math.min(det.length - 1, Math.round(detent)));
  const fs = flapSchedules(det[i] / det[det.length - 1]);
  const cfg: AeroConfig = { fL: fs.fL, fD: fs.fD, slat: i > 0 && D.info.slats ? 1 : 0, gear: 0, spoiler: 0, rollSp: 0, de: 0, ih: 0, da: 0, dr: 0, geLift: 1, geInd: 1 };
  const { CLmax } = clConfig(D.aero, cfg, 0.2);
  // the tail download needed to trim reduces the usable CLmax slightly
  const clmax = CLmax - 0.04;
  return { vs: Math.sqrt((2 * massKg * G0) / (ISA_RHO0 * D.aero.S * clmax)) / KT, clmax };
}

export function takeoffDetent(id: AircraftId): number {
  const det = airlinerData(id).info.flapDetentsDeg;
  const i = det.findIndex((d) => d >= 5);
  return i < 0 ? 1 : i;
}

export function performanceNumbers(id: AircraftId, massKg: number): PerformanceNumbers {
  const D = airlinerData(id);
  const n = D.info.flapDetentsDeg.length;
  const to = takeoffDetent(id), ld = n - 1;
  const c = stallSpeedKt(id, massKg, 0), t = stallSpeedKt(id, massKg, to), l = stallSpeedKt(id, massKg, ld);
  const v2 = 1.13 * t.vs + 4;
  const vr = Math.max(v2 - 5, 1.05 * t.vs);
  const v1 = vr - 3;
  const vref = 1.23 * l.vs;
  return {
    massKg, takeoffDetent: to, landingDetent: ld,
    vs1gClean: c.vs, vs1gTakeoff: t.vs, vs1gLanding: l.vs,
    v1, vr, v2, vref, vapp: vref + 5,
    clmaxClean: c.clmax, clmaxTakeoff: t.clmax, clmaxLanding: l.clmax,
  };
}
