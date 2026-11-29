/**
 * Airfield layouts shared by the CPU (surfaceAt, vegetation/building exclusion, heightfield plateaus) and the terrain
 * fragment shader (procedural pavement + markings, generated from the same tables).
 *
 * World frame: +X east, +Z south (north = -Z). Each airport has a LOCAL frame whose +Z axis points "south" along its runway
 * when heading = 0; for a heading h (clockwise from north) local -> world is a rotation of -h about +Y.
 * Local u = lx (across the runway, +x = right of the pilot heading "north"), v = lz (along, +z = behind the pilot).
 * Everything here is fictional.
 */

export interface AirportInfo {
  id: string;
  name: string;
  x: number;
  z: number;
  headingRad: number;
  lengthM: number;
  widthM: number;
  elevationM: number;
}

/** Pavement box in LOCAL airport coordinates. ang rotates the box (its long axis is local +z at ang = 0). */
export interface PavBox {
  cx: number;
  cz: number;
  hx: number; // half width (across)
  hz: number; // half length (along)
  ang: number;
  /** 0 runway / taxiway (marked asphalt), 1 apron (concrete), 2 service road / car park */
  cls: 0 | 1 | 2;
  /** centreline for taxiway boxes (true) */
  taxi?: boolean;
}

export interface AirportSpec extends AirportInfo {
  /** radius of the perfectly flat plateau and width of the blend ring */
  plateauR: number;
  blendW: number;
  boxes: PavBox[];
  /** bounding box of all pavement in local coords [minx, maxx, minz, maxz] */
  bbox: [number, number, number, number];
  /** designators: [end at local +z (south-ish), end at local -z] */
  desig: [string, string];
  /** stand lines (local): x0,z0,x1,z1 painted yellow lead-in lines on aprons */
  standLines: [number, number, number, number][];
  /** 0 = airliner hub, 1 = regional */
  tier: 0 | 1;
}

const D = Math.PI / 180;
const box = (cx: number, cz: number, hx: number, hz: number, cls: 0 | 1 | 2, ang = 0, taxi = false): PavBox => ({ cx, cz, hx, hz, ang, cls, taxi });

/** Angled high speed exit from the runway edge (u=14) towards the parallel taxiway; dir = -1 leans north (-z), +1 south. */
function hse(z0: number, dir: -1 | 1, taxiX: number): PavBox {
  const dx = taxiX - 14 - 8;
  const dz = dx / Math.tan(30 * D);
  const len = Math.hypot(dx, dz);
  return box(14 + dx / 2, z0 + (dir * dz) / 2, 11.5, len / 2, 0, dir === -1 ? -30 * D : 30 * D, true);
}

function homeBoxes(): PavBox[] {
  const L = 1800; // half runway length
  const b: PavBox[] = [];
  b.push(box(0, 0, 22.5, L, 0));
  // parallel taxiway "A"
  b.push(box(190, 0, 11.5, L + 30, 0, 0, true));
  // end connectors + perpendicular exits
  for (const s of [-1, 1]) {
    b.push(box(106, s * (L + 12), 84, 11.5, 0, 0, true));
    b.push(box(106, s * 1000, 84, 11.5, 0, 0, true));
  }
  // high speed exits (north bound landings and south bound landings)
  b.push(hse(100, -1, 190), hse(-300, -1, 190), hse(-100, 1, 190), hse(300, 1, 190));
  // apron + links
  b.push(box(610, 70, 100, 410, 1));
  b.push(box(570, 660, 90, 180, 1));
  b.push(box(570, -415, 90, 85, 1));
  for (const z of [-400, 0, 350, 700]) b.push(box(346, z, 170, 11.5, 0, 0, true));
  b.push(box(520, -40, 11.5, 60, 0, 0, true));
  // landside: car parks + roads
  b.push(box(815, 20, 60, 320, 2));
  b.push(box(1100, 20, 200, 8, 2));
  b.push(box(1320, -140, 8, 170, 2));
  b.push(box(780, -420, 14, 120, 2));
  // airside service roads (behind stands / to the fuel farm and cargo)
  b.push(box(335, 760, 6, 330, 2));
  b.push(box(700, 800, 360, 6, 2));
  b.push(box(1030, 780, 60, 60, 2)); // fuel farm pad
  return b;
}

/** Terminal stand centre-lines (home airport): aircraft park nose-in towards +x at x = HOME_STAND_X */
export const HOME_STAND_X = 690;
export const HOME_STAND_Z: number[] = Array.from({ length: 11 }, (_, i) => -250 + i * 62);
export const SECOND_STAND_X = 372;
export const SECOND_STAND_Z: number[] = Array.from({ length: 5 }, (_, i) => -100 + i * 58);

function homeStandLines(): [number, number, number, number][] {
  const a: [number, number, number, number][] = [];
  for (const z of HOME_STAND_Z) a.push([530, z, HOME_STAND_X - 6, z]);
  for (let i = 0; i < 5; i++) a.push([500, 530 + i * 60, 600, 530 + i * 60]);
  return a;
}

function secondBoxes(): PavBox[] {
  const L = 1400;
  const b: PavBox[] = [];
  b.push(box(0, 0, 22.5, L, 0));
  b.push(box(150, 0, 9, L + 20, 0, 0, true));
  for (const s of [-1, 1]) {
    b.push(box(84, s * (L + 10), 66, 9, 0, 0, true));
    b.push(box(84, s * 700, 66, 9, 0, 0, true));
  }
  const h = (z0: number, dir: -1 | 1) => {
    const dx = 150 - 14 - 8, dz = dx / Math.tan(30 * D), len = Math.hypot(dx, dz);
    return box(14 + dx / 2, z0 + (dir * dz) / 2, 9, len / 2, 0, dir === -1 ? -30 * D : 30 * D, true);
  };
  b.push(h(120, -1), h(-120, 1));
  b.push(box(300, 40, 110, 190, 1));
  b.push(box(210, 40, 50, 9, 0, 0, true));
  b.push(box(300, -250, 90, 60, 1));
  b.push(box(485, 20, 40, 150, 2));
  b.push(box(640, 20, 115, 6, 2));
  return b;
}

function secondStandLines(): [number, number, number, number][] {
  const a: [number, number, number, number][] = [];
  for (const z of SECOND_STAND_Z) a.push([240, z, SECOND_STAND_X - 6, z]);
  return a;
}

function bboxOf(boxes: PavBox[]): [number, number, number, number] {
  let a = 1e9, b = -1e9, c = 1e9, d = -1e9;
  for (const p of boxes) {
    const ex = Math.abs(Math.sin(p.ang)) * p.hz + Math.abs(Math.cos(p.ang)) * p.hx;
    const ez = Math.abs(Math.cos(p.ang)) * p.hz + Math.abs(Math.sin(p.ang)) * p.hx;
    a = Math.min(a, p.cx - ex); b = Math.max(b, p.cx + ex);
    c = Math.min(c, p.cz - ez); d = Math.max(d, p.cz + ez);
  }
  return [a - 40, b + 40, c - 40, d + 40];
}

function desigFor(h: number): [string, string] {
  let n = Math.round((((h / D) % 360) + 360) % 360 / 10);
  if (n === 0) n = 36;
  let m = n + 18;
  if (m > 36) m -= 36;
  const f = (k: number) => (k < 10 ? '0' + k : '' + k);
  return [f(n), f(m)];
}

// ---------------------------------------------------------------------------------------------------------------
export const RUNWAY = {
  heading: 0 as const,
  lengthM: 3600 as const,
  widthM: 45 as const,
  centerX: 0 as const,
  centerZ: 0 as const,
  /** Elevation MSL of the (perfectly flat) airfield plateau. */
  elevationM: 120,
};

export const PLATEAU_ELEVATION = 120;
export const RUNWAY_HALF_LEN = RUNWAY.lengthM / 2;
export const RUNWAY_HALF_W = RUNWAY.widthM / 2;
/** Smooth-union radius (metres) that produces fillets where pavements meet. */
export const PAVEMENT_BLEND = 12;

const homeB = homeBoxes();
const secB = secondBoxes();

/** Second airport placement (found by tools/world scan; flattest inland spot ~28 km east of the home airport). */
export const SECOND_AIRPORT_POS = { x: 28000, z: 0, elevationM: 148, headingRad: 0.6109 };

export const AIRPORT_SPECS: AirportSpec[] = [
  {
    id: 'OSKH', name: 'Hollin Meridian International', x: 0, z: 0, headingRad: 0, lengthM: 3600, widthM: 45, elevationM: PLATEAU_ELEVATION,
    plateauR: 4500, blendW: 5500, boxes: homeB, bbox: bboxOf(homeB), desig: desigFor(0), standLines: homeStandLines(), tier: 0,
  },
  {
    id: 'OSKB', name: 'Brannock Bay Regional', x: SECOND_AIRPORT_POS.x, z: SECOND_AIRPORT_POS.z, headingRad: SECOND_AIRPORT_POS.headingRad,
    lengthM: 2800, widthM: 45, elevationM: SECOND_AIRPORT_POS.elevationM,
    plateauR: 2700, blendW: 2800, boxes: secB, bbox: bboxOf(secB), desig: desigFor(SECOND_AIRPORT_POS.headingRad), standLines: secondStandLines(), tier: 1,
  },
];

export const AIRPORTS: AirportInfo[] = AIRPORT_SPECS.map((s) => ({
  id: s.id, name: s.name, x: s.x, z: s.z, headingRad: s.headingRad, lengthM: s.lengthM, widthM: s.widthM, elevationM: s.elevationM,
}));

// ---------------------------------------------------------------------------------------------------------------
// Local <-> world
export function toLocal(ap: AirportInfo, x: number, z: number, out: { x: number; z: number }) {
  const th = -ap.headingRad, c = Math.cos(th), s = Math.sin(th);
  const dx = x - ap.x, dz = z - ap.z;
  out.x = dx * c - dz * s;
  out.z = dx * s + dz * c;
  return out;
}
export function toWorld(ap: AirportInfo, lx: number, lz: number, out: { x: number; z: number }) {
  const th = -ap.headingRad, c = Math.cos(th), s = Math.sin(th);
  out.x = ap.x + lx * c + lz * s;
  out.z = ap.z - lx * s + lz * c;
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// SDF
function sdBoxRot(px: number, pz: number, b: PavBox): number {
  const rx = px - b.cx, rz = pz - b.cz;
  const c = Math.cos(b.ang), s = Math.sin(b.ang);
  // along = long axis direction (sin a, cos a); across = (cos a, -sin a)
  const across = rx * c - rz * s;
  const along = rx * s + rz * c;
  const dx = Math.abs(across) - b.hx;
  const dz = Math.abs(along) - b.hz;
  const ox = Math.max(dx, 0), oz = Math.max(dz, 0);
  return Math.sqrt(ox * ox + oz * oz) + Math.min(Math.max(dx, dz), 0);
}
function smin(a: number, b: number, k: number): number {
  const h = Math.min(Math.max(0.5 + (0.5 * (b - a)) / k, 0), 1);
  return b + (a - b) * h - k * h * (1 - h);
}

const _l = { x: 0, z: 0 };

/** Signed distance (m) to the paved area of ONE airport (local coords), negative inside. */
export function localPavementSDF(spec: AirportSpec, lx: number, lz: number): number {
  const bb = spec.bbox;
  if (lx < bb[0] || lx > bb[1] || lz < bb[2] || lz > bb[3]) {
    const dx = Math.max(bb[0] - lx, 0, lx - bb[1]);
    const dz = Math.max(bb[2] - lz, 0, lz - bb[3]);
    return Math.sqrt(dx * dx + dz * dz) + 40;
  }
  let d = 1e9;
  let first = true;
  for (const b of spec.boxes) {
    const s = sdBoxRot(lx, lz, b);
    d = first ? s : smin(d, s, PAVEMENT_BLEND);
    first = false;
  }
  return d;
}

/** Signed distance (m) to the paved area of any airport (negative inside). Cheap early-out far away. */
export function pavementSDF(x: number, z: number): number {
  let best = 1e9;
  for (const sp of AIRPORT_SPECS) {
    const dx = x - sp.x, dz = z - sp.z;
    if (dx * dx + dz * dz > 3200 * 3200) continue;
    toLocal(sp, x, z, _l);
    const d = localPavementSDF(sp, _l.x, _l.z);
    if (d < best) best = d;
  }
  return best === 1e9 ? 1e5 : best;
}

export function onPavement(x: number, z: number): boolean {
  return pavementSDF(x, z) < 0;
}

/** Runway strip proper (used for the strict surfaceAt contract). */
export function onRunwayStrip(x: number, z: number): boolean {
  for (const sp of AIRPORT_SPECS) {
    const dx = x - sp.x, dz = z - sp.z;
    if (dx * dx + dz * dz > 2000 * 2000) continue;
    toLocal(sp, x, z, _l);
    if (Math.abs(_l.x) <= sp.widthM / 2 && Math.abs(_l.z) <= sp.lengthM / 2) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------------------------
// GLSL generation
const F = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : v.toPrecision(7).replace(/0+$/, '').replace(/\.$/, '.0'));

/** Declares sdBoxA etc. plus, for every airport k, `void apSdf_k(vec2 lp, out vec3 sd)` (x taxi/runway, y apron, z roads). */
export function airportSdfGlsl(): string {
  let s = `
float sdBoxR_(vec2 p, vec2 c, vec2 h, float a){
  vec2 r = p - c; float ca = cos(a), sa = sin(a);
  vec2 q = vec2(r.x * ca - r.y * sa, r.x * sa + r.y * ca);
  vec2 d = abs(q) - h; return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
}
vec2 boxAxes_(vec2 p, vec2 c, float a){ vec2 r = p - c; float ca = cos(a), sa = sin(a); return vec2(r.x * ca - r.y * sa, r.x * sa + r.y * ca); }
float sminA(float a, float b, float k){ float h = clamp(0.5+0.5*(b-a)/k,0.0,1.0); return mix(b,a,h) - k*h*(1.0-h); }
`;
  AIRPORT_SPECS.forEach((sp, k) => {
    s += `void apSdf${k}_(vec2 p, out vec3 sd){\n  sd = vec3(1e5);\n`;
    const seen = [false, false, false];
    for (const b of sp.boxes) {
      const e = `sdBoxR_(p, vec2(${F(b.cx)},${F(b.cz)}), vec2(${F(b.hx)},${F(b.hz)}), ${F(b.ang)})`;
      const comp = ['x', 'y', 'z'][b.cls];
      if (!seen[b.cls]) { s += `  sd.${comp} = ${e};\n`; seen[b.cls] = true; }
      else s += `  sd.${comp} = sminA(sd.${comp}, ${e}, ${F(PAVEMENT_BLEND)});\n`;
    }
    s += '}\n';
    // taxiway centrelines
    s += `float apTaxiLine${k}_(vec2 p, float pw){\n  float c = 0.0;\n`;
    for (const b of sp.boxes) {
      if (!b.taxi) continue;
      s += `  { vec2 q = boxAxes_(p, vec2(${F(b.cx)},${F(b.cz)}), ${F(b.ang)}); c = max(c, stripe_(q.x, -0.15, 0.15, pw) * step(abs(q.y), ${F(b.hz - 3)})); }\n`;
    }
    s += '  return c;\n}\n';
    // stand lines
    s += `float apStand${k}_(vec2 p, float pw){\n  float c = 0.0;\n`;
    for (const l of sp.standLines) {
      const cx = (l[0] + l[2]) / 2, cz = (l[1] + l[3]) / 2, hx = Math.abs(l[2] - l[0]) / 2, hz = Math.abs(l[3] - l[1]) / 2 + 0.001;
      s += `  { vec2 q = abs(p - vec2(${F(cx)},${F(cz)})) - vec2(${F(hx)},${F(Math.max(hz, 0.15))}); c = max(c, clamp(0.5 - max(q.x, q.y) / pw, 0.0, 1.0)); }\n`;
    }
    s += '  return c;\n}\n';
  });
  return s;
}
