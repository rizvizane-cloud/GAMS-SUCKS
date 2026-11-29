/**
 * Gear-bay plan (pure data): where each leg's bay opening is cut into its host surface. Shared by the fuselage (cuts) and the
 * gear module (liners, doors).
 */
import type { Spec } from './spec';
import { stationZ } from './spec';

export type BayHost = 'hull' | 'fairing' | 'pod';
export interface Bay {
  leg: number;               // index into catalog gear[]
  id: string;
  host: BayHost;
  side: number;              // -1 left, +1 right, 0 centre
  cx: number;                // centre x (body)
  s0: number; s1: number;    // station range (from nose)
  hw: number;                // half width (m) about cx
  depth: number;             // liner depth above the opening (m)
}

export function bayPlan(spec: Spec): Bay[] {
  const bays: Bay[] = [];
  const gear = spec.info.gear;
  gear.forEach((g, i) => {
    const sA = g.attach.z + spec.cg, sB = g.bay.z + spec.cg;
    const wr = g.wheelDiameterM / 2;
    const tw = Math.max(0.2, g.wheelDiameterM * 0.34);                   // tyre width estimate
    if (i === 0) {
      const lo = Math.min(sA, sB) - wr * 0.7, hi = Math.max(sA, sB) + wr * 0.9;
      bays.push({ leg: i, id: g.id, host: 'hull', side: 0, cx: 0, s0: lo, s1: hi, hw: Math.max(0.3, tw + 0.08), depth: 1.0 });
    } else {
      const side = Math.sign(g.contact.x) || 1;
      const rows = g.wheels >= 6 ? 3 : 1;
      const len = g.wheels >= 6 ? 3.4 : g.wheelDiameterM * 1.05;
      const sC = sA;
      const cx = side * Math.abs(g.bay.x);
      const host: BayHost = spec.id === 'kestrel-t70' ? 'pod' : 'fairing';
      void rows;
      bays.push({ leg: i, id: g.id, host, side, cx: host === 'pod' ? side * Math.abs(g.attach.x) : cx, s0: sC - len / 2 - 0.1, s1: sC + len / 2 + 0.1, hw: g.wheels >= 6 ? 0.95 : host === 'pod' ? 0.55 : 0.62, depth: 1.3 });
    }
  });
  return bays;
}

/** Half-angle (deg, multiple of 5) of the hull cut-out for a hull-hosted bay. */
export function hullCutHalfDeg(spec: Spec, bay: Bay): number {
  const R = spec.info.fuselageDiameterM / 2;
  const half = (Math.asin(Math.min(1, Math.max(0, bay.hw / (R * 0.97)))) * 180) / Math.PI;
  return Math.max(10, Math.ceil(half / 5) * 5);
}
export { stationZ };
