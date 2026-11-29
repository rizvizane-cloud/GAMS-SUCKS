/**
 * Pure (Three.js-free) interior layout + control-mapping logic for the airliner interiors. Unit-tested in tests/interior.test.ts.
 * Body frame: origin at the CG, nose -Z, right +X, up +Y (see src/aircraft/catalog.ts).
 */
import { AIRCRAFT_CATALOG, type AircraftId, type AircraftInfo, type ScreenName, type V3 } from '../../../aircraft/catalog';

export type AirlinerId = Exclude<AircraftId, 'sparrow-gs1'>;
export const AIRLINER_IDS: AirlinerId[] = ['corvid-n200', 'albatross-w300', 'kestrel-t70'];
export const isAirlinerId = (id: AircraftId): id is AirlinerId => id !== 'sparrow-gs1';

export interface InteriorSpec {
  id: AirlinerId;
  info: AircraftInfo;
  /** Cabin / flight-deck floor height (body frame y). */
  floorY: number;
  /** Headliner height. */
  ceilY: number;
  /** Inner radius of the pressure shell (m) - the fuselage section the cabin lives in. */
  innerR: number;
  deck: {
    halfW: number;        // flight-deck half-width at eye height
    screenS: number;      // height of a (square) display
    sidestick: boolean;   // true: sidesticks, false: yokes
    zRear: number;        // door bulkhead
  };
  cabin: {
    groups: number[];     // seats abreast per group (economy)
    aisleW: number;
    window: { w: number; h: number; sill: number };  // sill = height of the window bottom above the floor
    binBottom: number;    // height of the overhead bin underside above the floor
    binDepth: number;
  };
  hasEcam: boolean;
}

const SPEC_DATA: Record<AirlinerId, Omit<InteriorSpec, 'id' | 'info'>> = {
  'corvid-n200': {
    floorY: -0.45, ceilY: 1.65, innerR: 1.9,
    deck: { halfW: 1.2, screenS: 0.215, sidestick: true, zRear: 0 },
    cabin: { groups: [3, 3], aisleW: 0.52, window: { w: 0.27, h: 0.38, sill: 0.76 }, binBottom: 1.68, binDepth: 0.5 },
    hasEcam: true,
  },
  'albatross-w300': {
    floorY: -0.25, ceilY: 2.05, innerR: 2.88,
    deck: { halfW: 1.48, screenS: 0.24, sidestick: true, zRear: 0 },
    cabin: { groups: [3, 3, 3], aisleW: 0.52, window: { w: 0.30, h: 0.44, sill: 0.80 }, binBottom: 1.78, binDepth: 0.55 },
    hasEcam: true,
  },
  'kestrel-t70': {
    floorY: -0.62, ceilY: 1.28, innerR: 1.33,
    deck: { halfW: 0.98, screenS: 0.18, sidestick: false, zRear: 0 },
    cabin: { groups: [2, 2], aisleW: 0.40, window: { w: 0.26, h: 0.36, sill: 0.68 }, binBottom: 1.50, binDepth: 0.36 },
    hasEcam: false,
  },
};

export function interiorSpec(id: AirlinerId): InteriorSpec {
  const info = AIRCRAFT_CATALOG[id];
  const d = SPEC_DATA[id];
  return { id, info, ...d, deck: { ...d.deck, zRear: info.cabinStartZ ?? (info.eyePoint.z + 2.4) } };
}

// ---------------------------------------------------------------------------------------------------------------------
// Cabin layout
// ---------------------------------------------------------------------------------------------------------------------

export type SeatClass = 'eco' | 'prem';
export interface SeatPos { x: number; z: number; row: number; col: number; cls: SeatClass; group: number; width: number; window: -1 | 0 | 1 }
export interface RowInfo { z: number; cls: SeatClass; seats: number; pitch: number; seatXs: number[]; groups: number[] }
export type ZoneKind = 'front' | 'mid' | 'aft' | 'seats';
export interface Zone { kind: ZoneKind; z0: number; z1: number; index: number; cls?: SeatClass }
export interface WindowPos { z: number; side: -1 | 1 }
export interface CabinLayout {
  seats: SeatPos[];
  rows: RowInfo[];
  zones: Zone[];
  windows: WindowPos[];
  aisleXs: number[];
  /** Interior half-width (m) at seat-cushion height. */
  halfWidth: number;
  z0: number; z1: number;
}

interface BlockDef { cls: SeatClass; rows: number; pitch: number; groups: number[]; partial?: number }
interface PlanDef { items: ({ zone: ZoneKind; weight: number } | { block: BlockDef })[] }

function planFor(id: AirlinerId, spec: InteriorSpec): PlanDef {
  const eco = spec.cabin.groups;
  if (id === 'corvid-n200') return { items: [{ zone: 'front', weight: 2.3 }, { block: { cls: 'eco', rows: 25, pitch: 0.80, groups: eco } }, { zone: 'aft', weight: 3.2 }] };
  if (id === 'albatross-w300') {
    return {
      items: [
        { zone: 'front', weight: 5.0 }, { block: { cls: 'prem', rows: 6, pitch: 1.40, groups: [2, 4, 2] } },
        { zone: 'mid', weight: 5.5 }, { block: { cls: 'eco', rows: 14, pitch: 0.86, groups: eco } },
        { zone: 'mid', weight: 4.0 }, { block: { cls: 'eco', rows: 14, pitch: 0.86, groups: eco } }, { zone: 'aft', weight: 5.0 },
      ],
    };
  }
  return { items: [{ zone: 'front', weight: 2.0 }, { block: { cls: 'eco', rows: 18, pitch: 0.76, groups: eco, partial: 2 } }, { zone: 'aft', weight: 3.2 }] };
}

/** Seat x-positions (centres) for one row given the groups; aisles sit between groups. Returns [xs, per-seat group index, per-seat window flag]. */
export function rowSeatXs(groups: number[], aisleW: number, halfAvail: number, maxPitch = 0.52): { xs: number[]; groupOf: number[]; pitch: number; aisles: number[] } {
  const n = groups.reduce((a, b) => a + b, 0);
  const aisles = groups.length - 1;
  const pitch = Math.min(maxPitch, (2 * halfAvail - aisles * aisleW) / n);
  const total = n * pitch + aisles * aisleW;
  let x = -total / 2;
  const xs: number[] = [], groupOf: number[] = [], aisleXs: number[] = [];
  groups.forEach((g, gi) => {
    for (let k = 0; k < g; k++) { xs.push(x + pitch * (k + 0.5)); groupOf.push(gi); }
    x += g * pitch;
    if (gi < groups.length - 1) { aisleXs.push(x + aisleW / 2); x += aisleW; }
  });
  return { xs, groupOf, pitch, aisles: aisleXs };
}

export function cabinLayout(id: AirlinerId): CabinLayout {
  const spec = interiorSpec(id);
  const info = spec.info;
  const z0 = info.cabinStartZ ?? 0, z1 = info.cabinEndZ ?? 0;
  const plan = planFor(id, spec);
  const length = z1 - z0;
  // fixed seat length
  let seatLen = 0, zoneWeight = 0;
  for (const it of plan.items) { if ('block' in it) seatLen += it.block.rows * it.block.pitch; else zoneWeight += it.weight; }
  const zoneScale = Math.max(0, (length - seatLen) / zoneWeight);
  const yHalf = spec.floorY + 0.5;
  const halfAvail = Math.sqrt(Math.max(0.1, spec.innerR * spec.innerR - yHalf * yHalf)) - 0.14;

  const seats: SeatPos[] = [], rows: RowInfo[] = [], zones: Zone[] = [], windows: WindowPos[] = [];
  const aisleXsAll = new Set<number>();
  let z = z0, rowNo = 0, zoneNo = 0;
  for (const it of plan.items) {
    if ('zone' in it) {
      const len = it.weight * zoneScale;
      zones.push({ kind: it.zone, z0: z, z1: z + len, index: zoneNo++ });
      z += len;
    } else {
      const b = it.block;
      const lay = rowSeatXs(b.groups, spec.cabin.aisleW + (b.cls === 'prem' ? 0.03 : 0), halfAvail);
      lay.aisles.forEach((a) => aisleXsAll.add(+a.toFixed(3)));
      const zb0 = z;
      for (let r = 0; r < b.rows; r++) {
        const zc = z + b.pitch * (r + 0.5);
        const last = b.partial !== undefined && r === b.rows - 1;
        const nSeats = last ? b.partial! : lay.xs.length;
        const xs = lay.xs.slice(0, nSeats);
        const rowSeats = xs.map((x, k) => ({ x, z: zc, row: rowNo, col: k, cls: b.cls, group: lay.groupOf[k], width: lay.pitch, window: (k === 0 ? -1 : k === lay.xs.length - 1 ? 1 : 0) as -1 | 0 | 1 }));
        seats.push(...rowSeats);
        rows.push({ z: zc, cls: b.cls, seats: nSeats, pitch: b.pitch, seatXs: xs, groups: b.groups });
        // windows: one per row (two on very long premium pitches); only where a seat sits against the wall
        const hasL = xs.length > 0, hasR = nSeats === lay.xs.length;
        const nWin = b.pitch >= 1.2 ? 2 : 1;
        for (let w = 0; w < nWin; w++) {
          const wz = zc + (nWin === 2 ? (w === 0 ? -0.33 : 0.33) : 0);
          if (hasL) windows.push({ z: wz, side: -1 });
          if (hasR) windows.push({ z: wz, side: 1 });
        }
        rowNo++;
      }
      zones.push({ kind: 'seats', z0: zb0, z1: zb0 + b.rows * b.pitch, index: zoneNo++, cls: b.cls });
      z += b.rows * b.pitch;
    }
  }
  return { seats, rows, zones, windows, aisleXs: [...aisleXsAll].sort((a, b) => a - b), halfWidth: halfAvail + 0.14, z0, z1 };
}

// ---------------------------------------------------------------------------------------------------------------------
// Control -> animation mappings (pure)
// ---------------------------------------------------------------------------------------------------------------------
export const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const num = (x: number | undefined, d: number) => (typeof x === 'number' && Number.isFinite(x) ? x : d);

/** Thrust lever rotation about the pedestal pivot (rad). 0 = idle (upright); forward (toward the nose) is negative; reverse pulls aft. */
export const THROTTLE_FWD = -0.62;
export const THROTTLE_REV = 0.42;
export function throttleAngle(throttle: number, reverse = 0): number {
  const t = clamp(throttle, 0, 1), r = clamp(reverse, 0, 1);
  return t * THROTTLE_FWD + r * THROTTLE_REV;
}

/** Index of the flap detent nearest to the commanded lever position (0..n-1). */
export function flapDetentIndex(flaps: number, detents: number): number {
  const n = Math.max(2, detents);
  return clamp(Math.round(clamp(flaps, 0, 1) * (n - 1)), 0, n - 1);
}
/** Normalised lever travel 0..1: the lever rests in the notches (strong snap) but follows the command between them. */
export function flapLeverTravel(flaps: number, detents: number): number {
  const n = Math.max(2, detents);
  const f = clamp(flaps, 0, 1);
  const snapped = flapDetentIndex(f, n) / (n - 1);
  return snapped + (f - snapped) * 0.3;
}
export const FLAP_LEVER_RANGE: [number, number] = [-0.42, 0.42]; // rad, forward (up) .. aft (extended)
export function flapLeverAngle(flaps: number, detents: number): number { return lerp(FLAP_LEVER_RANGE[0], FLAP_LEVER_RANGE[1], flapLeverTravel(flaps, detents)); }

/** Speedbrake lever: forward = retracted, an ARM detent just aft of it, then progressive deployment. */
export const SPEEDBRAKE_RANGE: [number, number] = [-0.20, 0.55];
export function speedbrakeTravel(sb: number, armed = false): number {
  const v = clamp(sb, 0, 1);
  if (v > 0.02) return 0.2 + v * 0.8;
  return armed ? 0.12 : 0;
}
export function speedbrakeAngle(sb: number, armed = false): number { return lerp(SPEEDBRAKE_RANGE[0], SPEEDBRAKE_RANGE[1], speedbrakeTravel(sb, armed)); }

/** Sidestick / yoke deflection from the normalised controls (rad). Pull (elevator +1) tips the grip aft (+X rotation); roll right = -Z rotation. */
export const STICK_MAX = 0.32;
export function sidestickAngles(elevator: number, aileron: number): { pitch: number; roll: number } {
  return { pitch: clamp(elevator, -1, 1) * STICK_MAX, roll: -clamp(aileron, -1, 1) * STICK_MAX };
}
/** Yoke: column slides aft with elevator (m), wheel turns with aileron (rad, + = counter-clockwise from the pilot's seat). */
export const YOKE_TRAVEL = 0.085;
export function yokeMotion(elevator: number, aileron: number): { slide: number; wheel: number } {
  return { slide: clamp(elevator, -1, 1) * YOKE_TRAVEL, wheel: -clamp(aileron, -1, 1) * 1.0 };
}

/** Rudder pedal travel (m, +z = toward the pilot). Right pedal goes forward for right rudder. */
export const PEDAL_TRAVEL = 0.045;
export function pedalOffsets(rudder: number): { left: number; right: number } {
  const r = clamp(rudder, -1, 1);
  return { left: r * PEDAL_TRAVEL, right: -r * PEDAL_TRAVEL };
}

/** Gear lever height fraction (1 = DOWN, 0 = UP) and the three gear annunciators. */
export interface GearLights { green: boolean; red: boolean }
export function gearAnnunciators(cmd: number | undefined, actual: number | undefined): { nose: GearLights; left: GearLights; right: GearLights; unlk: boolean } {
  const c = num(cmd, 1), a = num(actual, c);
  const down = a >= 0.985, up = a <= 0.015;
  const transit = !down && !up;
  const disagree = (c > 0.5 && !down) || (c <= 0.5 && !up);
  const l: GearLights = { green: down, red: transit };
  return { nose: l, left: l, right: l, unlk: disagree };
}

/** Tiller deflection (-1..1): explicit nwSteer wins, otherwise derived from the rudder. */
export function tillerValue(nwSteer: number | undefined, rudder: number): number { return clamp(num(nwSteer, rudder), -1, 1); }

// ---------------------------------------------------------------------------------------------------------------------
// Screen placement (flight deck main panel, panel-local coordinates: x right, v up; origin at the panel centre)
// ---------------------------------------------------------------------------------------------------------------------
export interface ScreenSlot { name: ScreenName; x: number; v: number; h: number; w: number }
export function screenSlots(spec: InteriorSpec, aspect: Record<ScreenName, number>): ScreenSlot[] {
  const S = spec.deck.screenS;
  const have = new Set(spec.info.screens);
  const ex = Math.abs(spec.info.eyePoint.x);
  const gap = 0.018;
  const out: ScreenSlot[] = [];
  const add = (name: ScreenName, x: number, v: number, h = S) => { if (have.has(name)) out.push({ name, x, v, h, w: h * aspect[name] }); };
  const vTop = 0.17;
  add('pfd1', -ex, vTop); add('nd1', -ex + S + gap + 0.02, vTop);
  add('pfd2', ex, vTop); add('nd2', ex - S - gap - 0.02, vTop);
  add('eicas', 0, vTop);
  add('ecam', 0, vTop - S - 0.035);
  return out;
}

export function viewPositions(spec: InteriorSpec, layout: CabinLayout): { aisle: V3; leftWindow: V3; rightWindow: V3; jumpseat: V3; windowPitchDeg: number; windowYawDeg: number } {
  const info = spec.info;
  const f = spec.floorY;
  // window seat just aft of the engine plane, so the engine is ahead through the window and the wing sweeps below / behind
  const engZ = info.enginePos.length ? info.enginePos[0].z : -3;
  const wingZ = engZ + 1.4;
  let best = layout.rows[0];
  for (const r of layout.rows) if (Math.abs(r.z - wingZ) < Math.abs(best.z - wingZ)) best = r;
  // the camera sits just inside the glass at window-centre height, so the hole frames the view (a real passenger leans in the same way)
  const eyeH = f + spec.cabin.window.sill + spec.cabin.window.h / 2 + 0.05;
  const wallX = Math.sqrt(Math.max(0.1, spec.innerR ** 2 - eyeH ** 2));
  const lWin = -(wallX - 0.17), rWin = wallX - 0.17;
  const nearestWin = (side: -1 | 1) => {
    const ws = layout.windows.filter((w) => w.side === side);
    return ws.length ? ws.reduce((a, b) => (Math.abs(b.z - best.z) < Math.abs(a.z - best.z) ? b : a)).z : best.z;
  };
  const inset = 0;
  return {
    aisle: { x: 0, y: f + 1.62, z: layout.rows[0].z - 0.5 },
    leftWindow: { x: lWin + inset, y: eyeH, z: nearestWin(-1) },
    rightWindow: { x: rWin - inset, y: eyeH, z: nearestWin(1) },
    jumpseat: { x: 0, y: info.eyePoint.y - 0.12, z: info.eyePoint.z + 1.05 },
    // high-wing turboprop: the engine nacelle + wing are level with / above the passenger; jets look down onto the wing
    windowPitchDeg: info.category === 'regional-turboprop' ? 3 : -18,
    windowYawDeg: 24,
  };
}
