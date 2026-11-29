/**
 * Runway / localizer / glide-slope geometry for the autopilot (world frame: +X east, +Z south, north = -Z;
 * headings 0 = north, clockwise). A RunwayRef describes the runway CENTRE; both landing directions are derived.
 */
export interface RunwayRef { id: string; x: number; z: number; headingRad: number; lengthM: number; widthM: number; elevationM: number }

const TWO_PI = Math.PI * 2;
export const GS_ANGLE_RAD = (3.0 * Math.PI) / 180;
/** Glide-slope aim point distance beyond the threshold (m). */
export const AIM_POINT_M = 300;
/** One glide-slope dot (angular deviation). */
export const GS_DOT_RAD = (0.35 * Math.PI) / 180;
/** One localizer dot (angular deviation), full scale ~2.5 deg at 2 dots. */
export const LOC_DOT_RAD = (1.25 * Math.PI) / 180;

/** A landing direction of a runway: precomputed course frame. */
export interface Approach {
  id: string;
  course: number;           // landing direction (rad, 0 = N, cw)
  ux: number; uz: number;   // unit vector along the landing direction (world x/z)
  rx: number; rz: number;   // unit vector to the right of the course
  thrX: number; thrZ: number; // landing threshold
  lengthM: number; widthM: number; elevationM: number;
}

export const wrap2Pi = (a: number): number => { const r = a % TWO_PI; return r < 0 ? r + TWO_PI : r; };
export const wrapPi = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

export function makeApproach(r: RunwayRef, reverse: boolean): Approach {
  const course = wrap2Pi(r.headingRad + (reverse ? Math.PI : 0));
  const ux = Math.sin(course), uz = -Math.cos(course);
  const half = r.lengthM / 2;
  return {
    id: reverse ? `${r.id}/rev` : r.id, course, ux, uz, rx: Math.cos(course), rz: Math.sin(course),
    thrX: r.x - ux * half, thrZ: r.z - uz * half, lengthM: r.lengthM, widthM: r.widthM, elevationM: r.elevationM,
  };
}

/** Position of an aircraft relative to an approach (output object reused). */
export interface ApproachGeo {
  /** cross-track (m), + = right of the extended centreline */
  xtk: number;
  /** distance to the threshold along the course (m), + = before the threshold */
  toThr: number;
  /** distance along the course to the glide-slope aim point (m) */
  toAim: number;
  /** angular localizer deviation (rad), + = right of the course, seen from the antenna at the far end */
  locAngle: number;
}

export function approachGeo(a: Approach, x: number, z: number, out: ApproachGeo): ApproachGeo {
  const dx = x - a.thrX, dz = z - a.thrZ;
  out.xtk = dx * a.rx + dz * a.rz;
  out.toThr = -(dx * a.ux + dz * a.uz);
  out.toAim = out.toThr + AIM_POINT_M;
  const toAnt = out.toThr + a.lengthM + 300;
  out.locAngle = Math.atan2(out.xtk, Math.max(1, toAnt));
  return out;
}

/** Height (m) of the glide path above the runway elevation at a distance to the aim point. */
export const glidePathHeight = (toAim: number): number => Math.max(0, toAim) * Math.tan(GS_ANGLE_RAD);

/**
 * Pick the best landing direction for the aircraft: in front of the threshold, inside the localizer
 * coverage (+-35 deg, <= 20 nm), course within 90 deg of the aircraft track. Returns null when none qualifies.
 */
export function selectApproach(runways: readonly RunwayRef[], x: number, z: number, track: number, cache: Map<RunwayRef, [Approach, Approach]>,
  geo: ApproachGeo): Approach | null {
  let best: Approach | null = null, bestScore = Infinity;
  for (const r of runways) {
    let pair = cache.get(r);
    if (!pair) { pair = [makeApproach(r, false), makeApproach(r, true)]; cache.set(r, pair); }
    for (const a of pair) {
      approachGeo(a, x, z, geo);
      if (geo.toThr < -200 || geo.toThr > 37_000) continue;
      if (Math.abs(geo.locAngle) > (35 * Math.PI) / 180) continue;
      const dTrk = Math.abs(wrapPi(track - a.course));
      if (dTrk > Math.PI / 2) continue;
      const score = Math.abs(geo.locAngle) * 3 + dTrk + geo.toThr / 40_000;
      if (score < bestScore) { bestScore = score; best = a; }
    }
  }
  return best;
}

/** Runway the aircraft is standing on (aligned within 20 deg of the heading), for the take-off / rollout centreline. */
export function runwayUnder(runways: readonly RunwayRef[], x: number, z: number, heading: number, cache: Map<RunwayRef, [Approach, Approach]>,
  geo: ApproachGeo): Approach | null {
  for (const r of runways) {
    let pair = cache.get(r);
    if (!pair) { pair = [makeApproach(r, false), makeApproach(r, true)]; cache.set(r, pair); }
    for (const a of pair) {
      if (Math.abs(wrapPi(heading - a.course)) > (20 * Math.PI) / 180) continue;
      approachGeo(a, x, z, geo);
      if (Math.abs(geo.xtk) <= a.widthM && geo.toThr <= 200 && geo.toThr >= -a.lengthM - 200) return a;
    }
  }
  return null;
}
