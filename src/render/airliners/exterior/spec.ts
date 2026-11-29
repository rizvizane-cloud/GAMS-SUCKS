/**
 * Design data for the three ORIGINAL ("Open Skies Aerospace") airliner exteriors. Catalog numbers (span, length, diameter,
 * height, engine + gear positions) come from src/aircraft/catalog.ts; everything else here is our own design choice.
 *
 * Conventions: `s` = station measured from the nose tip (m, aft positive); body z = s - cgFromNoseM. `x` = distance from the
 * centreline (the wing is built for the right side and mirrored). y values are body-frame metres (origin at the CG).
 */
import { AIRCRAFT_CATALOG, type AircraftId, type AircraftInfo } from '../../../aircraft/catalog';

export type AirlinerId = Exclude<AircraftId, 'sparrow-gs1'>;

export interface WingStation { x: number; sLE: number; chord: number; tc: number; twist: number }
export interface Winglet { height: number; bendRadius: number; sweepDeg: number; tipChord: number; tc: number; maxBendDeg: number }
export interface Span2 { 0: number; 1: number }

export interface WingSpec {
  stations: WingStation[];
  yRoot: number;            // body y of the root chord line
  dihedralDeg: number;
  camber: number; camberPos: number;
  slats: [number, number][];       // x ranges
  flaps: [number, number][];
  ailerons: [number, number][];
  spoilers: [number, number][];
  slatC: number;                   // chord fraction of the slat piece
  flapC: number;                   // flap hinge chord fraction (flap = flapC..1)
  aileronC: number;
  spoilerC0: number; spoilerC1: number;
  flapMaxDeg: number;
  tipRound: number;                // metres over which the tip is rounded
  winglet?: Winglet;
  highWing: boolean;
  fenceX: number[];                // wing fences (x positions)
  trackX: number[];                // flap track fairing stations
}

export interface TailSpec {
  stab: { stations: WingStation[]; y: number; dihedralDeg: number; elevC: number; pivotC: number; tee: boolean };
  fin: { y0: number; y1: number; sLE0: number; sLE1: number; c0: number; c1: number; tc0: number; tc1: number; rudderC: number; dorsal: number };
}

export interface FuselageSpec {
  noseLen: number; tailStart: number; fEnd: number; up: number; droop: number; yc: number; superN: number;
  pitch: number; winH: number; winW: number; winY: number;           // window pitch/size, centre height above axis
  doors: { s0: number; s1: number; y0: number; y1: number; side: number }[];
  overwing: number[];                                                  // s of over-wing exit windows (extra frames)
  cockpit: { front: [number, number, number, number]; side: [number, number, number, number]; aft: [number, number, number, number] };  // [ps0, ps1, th0, th1] (nose-normalised s, deg)
  fairing: { s0: number; s1: number; sMid0: number; sMid1: number; w: number; h: number; top: number; top2?: number } | null;
}

export interface NacelleSpec {
  kind: 'turbofan' | 'turboprop';
  // turbofan: lip at zLip (relative to engine centre z), length etc.
  lipZ: number; length: number; rMax: number; rInlet: number; coreLen: number; coreR: number;
  pylon: boolean;
  blades: number;
  reverserTravel: number;
  fanRpmMax: number;                // rad/s at 100% N1 (visual)
}

export interface Spec {
  id: AirlinerId;
  info: AircraftInfo;
  cg: number;
  fus: FuselageSpec;
  wing: WingSpec;
  tail: TailSpec;
  nac: NacelleSpec;
  fin: { sweepSignature?: number };
  windowRows?: number;
}

const MIRROR = 1;
void MIRROR;

function n200(): Spec {
  const info = AIRCRAFT_CATALOG['corvid-n200'];
  return {
    id: 'corvid-n200', info, cg: info.cgFromNoseM, fin: {},
    fus: {
      noseLen: 4.3, tailStart: 27.0, fEnd: 0.11, up: 0.62, droop: 0.2, yc: 0.4, superN: 2.0,
      pitch: 0.508, winH: 0.33, winW: 0.23, winY: 0.2,
      doors: [
        { s0: 4.9, s1: 5.8, y0: -1.05, y1: 1.45, side: -1 },    // L1 entry
        { s0: 4.9, s1: 5.8, y0: -1.05, y1: 1.45, side: 1 },     // R1 service
        { s0: 31.2, s1: 32.1, y0: -1.05, y1: 1.45, side: -1 },  // L2
        { s0: 31.2, s1: 32.1, y0: -1.05, y1: 1.45, side: 1 },   // R2
        { s0: 9.4, s1: 11.0, y0: -1.45, y1: -0.35, side: 1 },   // fwd cargo
        { s0: 25.4, s1: 26.9, y0: -1.2, y1: -0.3, side: 1 },    // aft cargo
        { s0: 27.2, s1: 28.5, y0: -0.9, y1: 0.0, side: 1 },     // bulk
      ],
      overwing: [15.2, 15.75],
      cockpit: { front: [0.30, 0.56, 5, 54], side: [0.60, 0.88, 58, 80], aft: [0.92, 1.08, 62, 78] },
      fairing: { s0: 12.0, s1: 24.5, sMid0: 15.5, sMid1: 21.0, w: 3.35, h: 0.62, top: -0.55 },
    },
    wing: {
      stations: [
        { x: 0, sLE: 11.6, chord: 6.9, tc: 0.15, twist: 2.2 },
        { x: 5.9, sLE: 15.0, chord: 4.1, tc: 0.125, twist: 0.6 },
        { x: 16.25, sLE: 20.0, chord: 1.28, tc: 0.10, twist: -2.2 },
      ],
      yRoot: -0.42, dihedralDeg: 5.2, camber: 0.018, camberPos: 0.45,
      slats: [[2.9, 5.4], [6.6, 9.4], [9.7, 12.6], [12.9, 15.8]],
      flaps: [[2.5, 5.7], [6.4, 11.9]],
      ailerons: [[12.4, 15.9]],
      spoilers: [[2.9, 4.6], [4.8, 6.9], [7.1, 9.0], [9.2, 11.1], [11.3, 12.9]],
      slatC: 0.15, flapC: 0.70, aileronC: 0.76, spoilerC0: 0.60, spoilerC1: 0.78, flapMaxDeg: 40, tipRound: 0.0,
      winglet: { height: 1.75, bendRadius: 0.8, sweepDeg: 44, tipChord: 0.55, tc: 0.09, maxBendDeg: 82 },
      highWing: false, fenceX: [], trackX: [4.2, 8.2, 12.2],
    },
    tail: {
      stab: {
        stations: [
          { x: 0, sLE: 32.1, chord: 3.7, tc: 0.10, twist: 0 },
          { x: 6.22, sLE: 36.0, chord: 1.30, tc: 0.08, twist: 0 },
        ], y: 0.95, dihedralDeg: 6, elevC: 0.70, pivotC: 0.40, tee: false,
      },
      fin: { y0: 1.5, y1: 8.4, sLE0: 29.0, sLE1: 34.0, c0: 7.3, c1: 2.5, tc0: 0.12, tc1: 0.09, rudderC: 0.68, dorsal: 2.2 },
    },
    nac: { kind: 'turbofan', lipZ: -2.1, length: 4.55, rMax: 1.17, rInlet: 0.99, coreLen: 0.55, coreR: 0.46, pylon: true, blades: 22, reverserTravel: 0.62, fanRpmMax: 330 },
  };
}

function w300(): Spec {
  const info = AIRCRAFT_CATALOG['albatross-w300'];
  return {
    id: 'albatross-w300', info, cg: info.cgFromNoseM, fin: {},
    fus: {
      noseLen: 7.6, tailStart: 46.5, fEnd: 0.1, up: 0.55, droop: 0.2, yc: 0.3, superN: 2.0,
      pitch: 0.508, winH: 0.35, winW: 0.24, winY: 0.3,
      doors: [
        { s0: 8.6, s1: 9.7, y0: -1.2, y1: 2.0, side: -1 },
        { s0: 8.6, s1: 9.7, y0: -1.2, y1: 2.0, side: 1 },
        { s0: 21.0, s1: 22.1, y0: -1.2, y1: 2.0, side: -1 },
        { s0: 21.0, s1: 22.1, y0: -1.2, y1: 2.0, side: 1 },
        { s0: 40.8, s1: 41.9, y0: -1.2, y1: 2.0, side: -1 },
        { s0: 40.8, s1: 41.9, y0: -1.2, y1: 2.0, side: 1 },
        { s0: 43.3, s1: 44.4, y0: -1.2, y1: 2.0, side: -1 },
        { s0: 43.3, s1: 44.4, y0: -1.2, y1: 2.0, side: 1 },
      ],
      overwing: [],
      cockpit: { front: [0.30, 0.56, 5, 54], side: [0.60, 0.88, 58, 80], aft: [0.92, 1.06, 62, 78] },
      fairing: { s0: 20.0, s1: 40.5, sMid0: 25.0, sMid1: 35.0, w: 4.6, h: 0.78, top: -0.9 },
    },
    wing: {
      stations: [
        { x: 0, sLE: 21.0, chord: 11.8, tc: 0.15, twist: 2.4 },
        { x: 9.8, sLE: 28.1, chord: 7.4, tc: 0.125, twist: 0.8 },
        { x: 26.2, sLE: 38.7, chord: 2.7, tc: 0.10, twist: -2.0 },
        { x: 29.9, sLE: 42.5, chord: 0.95, tc: 0.09, twist: -2.6 },
      ],
      yRoot: -0.95, dihedralDeg: 6.0, camber: 0.018, camberPos: 0.45,
      slats: [[3.6, 8.7], [11.2, 16.0], [16.3, 21.0], [21.3, 25.6], [25.9, 29.2]],
      flaps: [[3.4, 9.6], [11.4, 16.2], [16.6, 22.2]],
      ailerons: [[22.8, 28.0]],
      spoilers: [[4.0, 8.4], [10.6, 13.6], [13.8, 16.6], [16.8, 19.6], [19.8, 22.4], [22.6, 25.0], [25.2, 27.2]],
      slatC: 0.14, flapC: 0.72, aileronC: 0.78, spoilerC0: 0.62, spoilerC1: 0.80, flapMaxDeg: 30, tipRound: 0.18,
      highWing: false, fenceX: [], trackX: [6.6, 13.4, 19.4],
    },
    tail: {
      stab: {
        stations: [
          { x: 0, sLE: 52.2, chord: 7.2, tc: 0.10, twist: 0 },
          { x: 10.7, sLE: 60.0, chord: 2.4, tc: 0.08, twist: 0 },
        ], y: 1.25, dihedralDeg: 7, elevC: 0.70, pivotC: 0.40, tee: false,
      },
      fin: { y0: 3.4, y1: 13.7, sLE0: 47.4, sLE1: 56.5, c0: 12.0, c1: 3.7, tc0: 0.12, tc1: 0.09, rudderC: 0.68, dorsal: 3.2 },
    },
    nac: { kind: 'turbofan', lipZ: -3.3, length: 7.6, rMax: 1.74, rInlet: 1.58, coreLen: 0.9, coreR: 0.8, pylon: true, blades: 22, reverserTravel: 1.0, fanRpmMax: 200 },
  };
}

function t70(): Spec {
  const info = AIRCRAFT_CATALOG['kestrel-t70'];
  return {
    id: 'kestrel-t70', info, cg: info.cgFromNoseM, fin: {},
    fus: {
      noseLen: 3.2, tailStart: 19.0, fEnd: 0.10, up: 0.60, droop: 0.15, yc: 0.0, superN: 2.0,
      pitch: 0.48, winH: 0.30, winW: 0.21, winY: 0.16,
      doors: [
        { s0: 5.2, s1: 6.0, y0: -0.8, y1: 1.1, side: -1 },
        { s0: 5.2, s1: 6.0, y0: -0.8, y1: 1.1, side: 1 },
        { s0: 20.0, s1: 20.8, y0: -0.8, y1: 1.1, side: -1 },
        { s0: 17.2, s1: 18.7, y0: -0.9, y1: 0.1, side: 1 },
        { s0: 3.9, s1: 4.9, y0: -1.0, y1: -0.2, side: 1 },
      ],
      overwing: [],
      cockpit: { front: [0.26, 0.56, 5, 54], side: [0.60, 0.90, 58, 80], aft: [0.94, 1.14, 62, 78] },
      fairing: { s0: 9.4, s1: 15.8, sMid0: 10.8, sMid1: 14.4, w: 1.0, h: -0.16, top: 1.2 },
    },
    wing: {
      stations: [
        { x: 0, sLE: 11.1, chord: 2.95, tc: 0.17, twist: 1.5 },
        { x: 5.0, sLE: 11.25, chord: 2.62, tc: 0.15, twist: 0.8 },
        { x: 13.5, sLE: 11.65, chord: 1.32, tc: 0.12, twist: -1.5 },
      ],
      yRoot: 1.1, dihedralDeg: 1.4, camber: 0.022, camberPos: 0.42,
      slats: [],
      flaps: [[1.6, 4.4], [5.5, 9.2]],
      ailerons: [[9.9, 13.2]],
      spoilers: [[5.6, 7.4], [7.5, 9.3]],
      slatC: 0.12, flapC: 0.70, aileronC: 0.74, spoilerC0: 0.58, spoilerC1: 0.76, flapMaxDeg: 30, tipRound: 0.25,
      highWing: true, fenceX: [], trackX: [2.8, 7.0],
    },
    tail: {
      stab: {
        stations: [
          { x: 0, sLE: 24.2, chord: 2.2, tc: 0.10, twist: 0 },
          { x: 4.55, sLE: 25.0, chord: 1.15, tc: 0.08, twist: 0 },
        ], y: 5.0, dihedralDeg: 0, elevC: 0.68, pivotC: 0.40, tee: true,
      },
      fin: { y0: 1.0, y1: 5.2, sLE0: 20.6, sLE1: 24.0, c0: 5.0, c1: 2.2, tc0: 0.14, tc1: 0.10, rudderC: 0.66, dorsal: 1.8 },
    },
    nac: { kind: 'turboprop', lipZ: -1.55, length: 6.9, rMax: 0.62, rInlet: 0.38, coreLen: 0, coreR: 0, pylon: false, blades: 6, reverserTravel: 0, fanRpmMax: 107 },
  };
}

const CACHE: Partial<Record<AirlinerId, Spec>> = {};
export function airlinerSpec(id: AirlinerId): Spec {
  return (CACHE[id] ??= id === 'corvid-n200' ? n200() : id === 'albatross-w300' ? w300() : t70());
}
export const stationZ = (spec: Spec, s: number) => s - spec.cg;

// ---------------------------------------------------------------------------------------------------------------------
// Planform helpers (pure; used by tests as well)
// ---------------------------------------------------------------------------------------------------------------------
export function wingHalfArea(stations: WingStation[]): number {
  let a = 0;
  for (let i = 1; i < stations.length; i++) a += (stations[i].x - stations[i - 1].x) * (stations[i].chord + stations[i - 1].chord) * 0.5;
  return a;
}
export function wingMainHalfSpan(spec: Spec): number { return spec.wing.stations[spec.wing.stations.length - 1].x; }

export function interpStation(stations: WingStation[], x: number): WingStation {
  const xs = Math.max(stations[0].x, Math.min(stations[stations.length - 1].x, x));
  let i = 0;
  while (i < stations.length - 2 && xs > stations[i + 1].x) i++;
  const a = stations[i], b = stations[i + 1];
  const t = (xs - a.x) / (b.x - a.x);
  const l = (p: number, q: number) => p + (q - p) * t;
  return { x: xs, sLE: l(a.sLE, b.sLE), chord: l(a.chord, b.chord), tc: l(a.tc, b.tc), twist: l(a.twist, b.twist) };
}
