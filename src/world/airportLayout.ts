/**
 * Airfield layout shared by the CPU (surfaceAt, vegetation exclusion, building placement)
 * and the terrain fragment shader (procedural pavement + markings).
 * World frame: +X east, +Z south (north = -Z). Runway centred on the origin, heading north.
 */

export const RUNWAY = {
  heading: 0 as const,
  lengthM: 1500 as const,
  widthM: 30 as const,
  centerX: 0 as const,
  centerZ: 0 as const,
  /** Elevation MSL of the (perfectly flat) airfield plateau. */
  elevationM: 120,
};

export const PLATEAU_ELEVATION = 120;
export const RUNWAY_HALF_LEN = RUNWAY.lengthM / 2;
export const RUNWAY_HALF_W = RUNWAY.widthM / 2;

/** Axis aligned pavement boxes: [centerX, centerZ, halfX, halfZ]. */
export const PAVEMENT_BOXES: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 0, RUNWAY_HALF_W, RUNWAY_HALF_LEN], // runway
  [60, 0, 9, 705], // parallel taxiway
  [33.5, -690, 22, 9], // connectors
  [33.5, -250, 22, 9],
  [33.5, 250, 22, 9],
  [33.5, 690, 22, 9],
  [135, 320, 70, 110], // apron
];
/** Smooth-union radius (metres) that produces fillets where pavements meet. */
export const PAVEMENT_BLEND = 12;

function sdBox(px: number, pz: number, cx: number, cz: number, hx: number, hz: number): number {
  const dx = Math.abs(px - cx) - hx;
  const dz = Math.abs(pz - cz) - hz;
  const ox = Math.max(dx, 0);
  const oz = Math.max(dz, 0);
  return Math.sqrt(ox * ox + oz * oz) + Math.min(Math.max(dx, dz), 0);
}
function smin(a: number, b: number, k: number): number {
  const h = Math.min(Math.max(0.5 + (0.5 * (b - a)) / k, 0), 1);
  return b + (a - b) * h - k * h * (1 - h);
}

/** Signed distance (m) to the paved area (negative inside). Cheap early-out far away. */
export function pavementSDF(x: number, z: number): number {
  if (x < -60 || x > 260 || z < -800 || z > 800) {
    // outside the bounding box of the airfield: distance to the box is a valid lower bound
    const dx = Math.max(-60 - x, 0, x - 260);
    const dz = Math.max(-800 - z, 0, z - 800);
    return Math.sqrt(dx * dx + dz * dz) + 45;
  }
  let d = 1e9;
  for (let i = 0; i < PAVEMENT_BOXES.length; i++) {
    const b = PAVEMENT_BOXES[i];
    const s = sdBox(x, z, b[0], b[1], b[2], b[3]);
    d = i === 0 ? s : smin(d, s, PAVEMENT_BLEND);
  }
  return d;
}

export function onPavement(x: number, z: number): boolean {
  return pavementSDF(x, z) < 0;
}

/** Runway strip proper (used for the strict surfaceAt contract). */
export function onRunwayStrip(x: number, z: number): boolean {
  return Math.abs(x - RUNWAY.centerX) <= RUNWAY_HALF_W && Math.abs(z - RUNWAY.centerZ) <= RUNWAY_HALF_LEN;
}

/** GLSL source defining `float airportSDF(vec2 p)` identical to pavementSDF. */
export function airportSdfGlsl(): string {
  const f = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(v));
  let s = `float sdBoxA(vec2 p, vec2 c, vec2 h){ vec2 d = abs(p-c)-h; return length(max(d,0.0)) + min(max(d.x,d.y),0.0); }
float sminA(float a, float b, float k){ float h = clamp(0.5+0.5*(b-a)/k,0.0,1.0); return mix(b,a,h) - k*h*(1.0-h); }
float airportSDF(vec2 p){
  vec2 q = max(vec2(-60.0 - p.x, p.x - 260.0), 0.0);
  if (q.x > 0.0 || q.y > 0.0 || abs(p.y) > 800.0) { return length(vec2(max(q.x,q.y), max(abs(p.y)-800.0,0.0))) + 45.0; }
  float d = 1e9;
`;
  PAVEMENT_BOXES.forEach((b, i) => {
    const e = `sdBoxA(p, vec2(${f(b[0])},${f(b[1])}), vec2(${f(b[2])},${f(b[3])}))`;
    s += i === 0 ? `  d = ${e};\n` : `  d = sminA(d, ${e}, ${f(PAVEMENT_BLEND)});\n`;
  });
  s += '  return d;\n}\n';
  return s;
}
