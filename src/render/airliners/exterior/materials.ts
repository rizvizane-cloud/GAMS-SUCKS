/**
 * Materials for the airliner exteriors. The "Open Skies Air" livery, panel lines, rivets, door outlines, grime and engine soot are
 * evaluated in a shader (MeshPhysicalMaterial + onBeforeCompile) from each vertex's REST-pose body position (attribute `rest`)
 * and livery region (`kind`), so hinged parts (flaps, rudder, doors...) always line up with the fixed airframe. No image files.
 * Standard projection / chunks only => compatible with fog, scene.environment, reversed-Z and logarithmic depth.
 */
import {
  AdditiveBlending, CanvasTexture, Color, DataTexture, DoubleSide, FrontSide, LinearFilter, MeshPhysicalMaterial, MeshStandardMaterial,
  RGBAFormat, ShaderMaterial, SRGBColorSpace, Texture, Vector4, type WebGLProgramParametersWithUniforms,
} from 'three';
import type { Spec } from './spec';
import { stationZ } from './spec';

export const GLASS_ORDER = 20;

const HAS_DOM = typeof document !== 'undefined' && typeof document.createElement === 'function';

// ---------------------------------------------------------------------------------------------------------------------
// livery text (canvas drawn, system font; no font files)
// ---------------------------------------------------------------------------------------------------------------------
export function createLiveryText(): Texture | null {
  if (!HAS_DOM) return null;
  try {
    const c = document.createElement('canvas'); c.width = 1024; c.height = 64;
    const g = c.getContext('2d');
    if (!g) return null;
    g.clearRect(0, 0, 1024, 64);
    g.fillStyle = '#0d2a4d';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = '700 50px "Helvetica Neue", Helvetica, Arial, sans-serif';
    // manual tracking
    const text = 'OPEN SKIES AIR';
    const track = 7;
    let w = 0; for (const ch of text) w += g.measureText(ch).width + track;
    let x = 512 - w / 2 + track / 2;
    g.textAlign = 'left';
    for (const ch of text) { g.fillText(ch, x, 34); x += g.measureText(ch).width + track; }
    const t = new CanvasTexture(c);
    t.colorSpace = SRGBColorSpace; t.minFilter = LinearFilter; t.generateMipmaps = false; t.anisotropy = 4;
    return t;
  } catch { return null; }
}

function blankTexture(): Texture {
  const t = new DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, RGBAFormat);
  t.needsUpdate = true;
  return t;
}

// ---------------------------------------------------------------------------------------------------------------------
// paint
// ---------------------------------------------------------------------------------------------------------------------
export interface PaintUniforms {
  uGeo: { value: Vector4 };       // L, cg, R, yc
  uLiv: { value: Vector4 };       // tailStart, wingSweepTan, textCentreS, textHeight
  uEmb: { value: Vector4 };       // emblem centre station, centre y, radius, finMidChord
  uSeam: { value: Vector4 };      // radome seam s, pressure bulkhead s, apu door s, unused
  uDoor: { value: Vector4[] };
  uDoorSide: { value: number[] };
  uText: { value: Texture };
  uHasText: { value: number };
  uNight: { value: number };
  uEngX: { value: Vector4 };      // engine x positions (|x| of engine 0, wing z of engine exhaust, ...)
}

export function createPaintUniforms(spec: Spec, text: Texture | null): PaintUniforms {
  const L = spec.info.lengthM, R = spec.info.fuselageDiameterM / 2;
  const doors: Vector4[] = [];
  const sides: number[] = [];
  for (let i = 0; i < 8; i++) {
    const d = spec.fus.doors[i];
    if (d) { doors.push(new Vector4(d.s0, d.s1, d.y0, d.y1)); sides.push(d.side); } else { doors.push(new Vector4(0, 0, 0, 0)); sides.push(2); }
  }
  const w0 = spec.wing.stations[0], w1 = spec.wing.stations[spec.wing.stations.length > 2 ? 1 : spec.wing.stations.length - 1];
  const sweep = (w1.sLE - w0.sLE) / Math.max(1e-3, w1.x - w0.x);
  const textH = 0.19 * R;
  const cabinMid = ((spec.info.cabinStartZ ?? -10) + (spec.info.cabinEndZ ?? 10)) / 2 + spec.cg;
  const fin = spec.tail.fin;
  const yMid = fin.y0 + (fin.y1 - fin.y0) * 0.55;
  const sMid = fin.sLE0 + (fin.sLE1 - fin.sLE0) * 0.55 + (fin.c0 + (fin.c1 - fin.c0) * 0.55) * 0.42;
  const emR = (fin.c0 + (fin.c1 - fin.c0) * 0.55) * 0.24;
  return {
    uGeo: { value: new Vector4(L, spec.cg, R, spec.fus.yc) },
    uLiv: { value: new Vector4(spec.fus.tailStart, sweep, cabinMid - 0.02 * L, textH) },
    uEmb: { value: new Vector4(sMid, yMid, emR, fin.c0) },
    uSeam: { value: new Vector4(spec.fus.noseLen * 0.14, spec.fus.tailStart, spec.fus.tailStart + (L - spec.fus.tailStart) * 0.55, 0) },
    uDoor: { value: doors }, uDoorSide: { value: sides },
    uText: { value: text ?? blankTexture() }, uHasText: { value: text ? 1 : 0 }, uNight: { value: 0 },
    uEngX: { value: new Vector4(Math.abs(spec.info.enginePos[0].x), stationZ(spec, 0) * 0 + spec.info.enginePos[0].z, 0, 0) },
  };
}

const NOISE = /* glsl */ `
float h11(float p){ p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
float h31(vec3 p){ p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float vn3(vec3 p){
  vec3 i = floor(p), f = fract(p); vec3 u = f * f * (3.0 - 2.0 * f);
  float a = mix(mix(h31(i), h31(i + vec3(1,0,0)), u.x), mix(h31(i + vec3(0,1,0)), h31(i + vec3(1,1,0)), u.x), u.y);
  float b = mix(mix(h31(i + vec3(0,0,1)), h31(i + vec3(1,0,1)), u.x), mix(h31(i + vec3(0,1,1)), h31(i + vec3(1,1,1)), u.x), u.y);
  return mix(a, b, u.z);
}
float fbm3(vec3 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++){ s += a * vn3(p); p = p * 2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; } return s; }
`;

const PAINT_FRAG = /* glsl */ `
uniform vec4 uGeo; uniform vec4 uLiv; uniform vec4 uEmb; uniform vec4 uSeam; uniform vec4 uDoor[8]; uniform float uDoorSide[8];
uniform sampler2D uText; uniform float uHasText; uniform vec4 uEngX;
varying vec3 vRest; varying float vKind; varying vec3 vRestN; varying vec2 vUvP;
${NOISE}
float gRough = 0.3; float gMetal = 0.0;
float aa(float edge, float x, float w){ return smoothstep(edge - w, edge + w, x); }
// line mask: d = signed distance (m) to the line, hw = half width (m), fwc = pixel footprint (m) of the coordinate
float lineM(float d, float hw, float fwc){
  float fade = 1.0 - smoothstep(0.015, 0.06, fwc);
  return (1.0 - smoothstep(hw, hw + fwc, abs(d))) * fade;
}
float dotsM(float t, float sp, float rad, float fwc){
  float fade = 1.0 - smoothstep(0.006, 0.02, fwc);
  float d = (fract(t / sp + 0.5) - 0.5) * sp;
  return (1.0 - smoothstep(rad, rad + fwc, abs(d))) * fade;
}
float sdRR(vec2 p, vec2 b, float r){ vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }

const vec3 WHITE = vec3(0.74, 0.76, 0.77);
const vec3 NAVY = vec3(0.0035, 0.0165, 0.056);
const vec3 SKY = vec3(0.012, 0.30, 0.62);
const vec3 GREY = vec3(0.30, 0.32, 0.34);

vec3 airlinerPaint(vec3 p, vec3 n, float kind, vec2 uv, float facing){
  float L = uGeo.x, cg = uGeo.y, R = uGeo.z, yc = uGeo.w;
  float st = p.z + cg;
  float yy = p.y - yc;
  float side = p.x < 0.0 ? -1.0 : 1.0;
  float ax = abs(p.x);
  float fwS = fwidth(st) + 1e-5;
  float w = max(fwidth(p.y) + fwidth(st) * 0.5, 0.002);
  vec3 col = WHITE;
  gRough = 0.30; gMetal = 0.0;
  float dirt = fbm3(p * vec3(0.9, 1.7, 0.9));
  float dirtF = fbm3(p * vec3(5.0, 5.0, 3.0));
  float seamDark = 0.0;
  float rivet = 0.0;

  bool isFuse = (kind < 0.5) || (kind > 8.5 && kind < 9.5);
  if (kind > 8.5 && kind < 9.5) isFuse = true;

  if (isFuse) {
    float tailT = smoothstep(0.60 * L, 0.985 * L, st);
    float noseRise = (1.0 - smoothstep(0.0, 0.085 * L, st)) * 0.55 * R;
    float edge = -0.30 * R + noseRise + 1.95 * R * pow(tailT, 1.7);
    float d = yy - edge;
    float edge2 = edge + 0.105 * R + 0.55 * R * tailT * tailT;
    float navyM = 1.0 - aa(0.0, d, w * 1.5);
    float skyM = aa(0.0, d, w * 1.5) * (1.0 - aa(0.0, yy - edge2, w * 1.5));
    col = mix(col, SKY, skyM);
    col = mix(col, NAVY, navyM);
    // thin accent pin-stripe above the sky band
    float pin = 1.0 - aa(0.0, abs(yy - (edge2 + 0.05 * R + 0.3 * R * tailT * tailT)) - 0.012 * R, w * 1.5);
    col = mix(col, NAVY, pin * 0.9 * (1.0 - navyM));
    // radome / nose cap slightly grey-blue
    float rad = 1.0 - smoothstep(0.0, 0.5, st - 0.02 * L);
    col = mix(col, vec3(0.20, 0.23, 0.27), (1.0 - aa(uSeam.x, st, w)) * 0.9 * step(kind, 0.5));
    // text
    if (uHasText > 0.5) {
      float len = uLiv.w * 16.0;
      float u0 = (st - (uLiv.z - len * 0.5)) / len;
      float u = side < 0.0 ? u0 : 1.0 - u0;
      float ty = yy - (0.34 * R + 0.0);
      float v = ty / uLiv.w + 0.5;
      if (u > 0.0 && u < 1.0 && v > 0.0 && v < 1.0 && abs(p.x) > 0.3 * R && yy > 0.1 * R) {
        vec4 tx = texture2D(uText, vec2(u, v));
        col = mix(col, tx.rgb * 1.0, tx.a);
      }
    }
    // registration-style small ident near the tail (two dashes only: abstract)
    // panel seams: rings every 2.4 m (staggered), longitudinal lap joints
    float ring = floor(st / 2.4);
    float dRing = (fract(st / 2.4 + 0.5) - 0.5) * 2.4;
    seamDark += lineM(dRing, 0.006, fwS) * 0.75;
    float ang = atan(p.x, yy);
    float nLong = 18.0;
    float fwA = fwidth(ang) * R + 1e-5;
    float stag = h11(ring) * 0.5;
    float dLong = (fract(ang / 6.2831853 * nLong + stag) - 0.5) * (6.2831853 * R / nLong);
    seamDark += lineM(dLong, 0.005, fwA) * 0.6;
    rivet += dotsM(st, 0.045, 0.0032, fwS) * lineM(dRing, 0.016, fwS);
    rivet += dotsM(ang * R, 0.045, 0.0032, fwA) * lineM(dLong, 0.016, fwA);
    // pressure bulkhead / apu door seams
    seamDark += lineM(st - uSeam.y, 0.007, fwS) * 0.9;
    seamDark += lineM(st - uSeam.z, 0.007, fwS) * 0.8;
    // doors
    for (int i = 0; i < 8; i++) {
      vec4 dr = uDoor[i];
      float sd = uDoorSide[i];
      if (sd > 1.5) continue;
      if (sd != 0.0 && sd != side) continue;
      vec2 c = vec2((dr.x + dr.y) * 0.5, (dr.z + dr.w) * 0.5);
      vec2 hb = vec2((dr.y - dr.x) * 0.5, (dr.w - dr.z) * 0.5);
      float sdist = sdRR(vec2(st, yy) - c, hb, min(0.16, min(hb.x, hb.y) * 0.5));
      float outl = 1.0 - smoothstep(0.004, 0.004 + w * 1.2, abs(sdist));
      outl *= step(0.25 * R, ax);
      seamDark += outl * 0.95;
      // handle recess
      float hs = sdRR(vec2(st, yy) - c - vec2(hb.x * 0.62, hb.y * 0.1), vec2(0.06, 0.035), 0.012);
      seamDark += (1.0 - smoothstep(0.0, w * 1.2, hs)) * step(0.25 * R, ax) * step(sdist, 0.0) * 0.6;
    }
    // weathering: belly + wing root grime, rain streaks, tail soot
    float belly = smoothstep(-0.15 * R, -0.85 * R, yy);
    col *= 1.0 - belly * (0.20 + 0.25 * dirtF);
    float streak = fbm3(vec3(p.x * 3.0, yy * 0.35, st * 6.0));
    col *= 1.0 - 0.07 * smoothstep(0.45, 0.8, streak) * (1.0 - navyM);
    float apu = smoothstep(0.94 * L, 1.0 * L, st);
    col *= 1.0 - 0.45 * apu * smoothstep(0.35, 0.8, dirtF);
    gRough = 0.26 + 0.18 * dirt + belly * 0.2;
  } else if (kind > 0.5 && kind < 1.5) {
    // WING: white upper, light grey painted underside; flap/aileron lines
    col = mix(WHITE * 0.96, vec3(0.58, 0.60, 0.62), step(n.y, -0.2));
    float ribD = (fract(ax / 0.95 + 0.5) - 0.5) * 0.95;
    float sweepc = st - uLiv.y * ax;
    float chD = (fract(sweepc / 1.15 + 0.5) - 0.5) * 1.15;
    float fwx = fwidth(ax) + 1e-5, fwc = fwidth(sweepc) + 1e-5;
    seamDark += lineM(ribD, 0.004, fwx) * 0.45 + lineM(chD, 0.004, fwc) * 0.35;
    rivet += dotsM(st, 0.05, 0.003, fwc) * lineM(ribD, 0.012, fwx) * 0.8;
    // leading edge navy band on the top surface front (very thin accent) - none; engine exhaust streak behind the engine
    float ex = exp(-pow((ax - uEngX.x) / 0.9, 2.0));
    float behind = smoothstep(-0.2, 1.0, st - (uLiv.y * ax + 11.0)) ;
    col *= 1.0 - 0.28 * ex * smoothstep(0.0, 0.6, dirtF) * step(0.0, ax - 1.0) * (0.5 + 0.5 * step(n.y, 0.0));
    col *= 1.0 - 0.10 * dirt;
    gRough = 0.32 + 0.2 * dirt;
  } else if (kind > 1.5 && kind < 2.5) {
    // NACELLE: white with navy lip ring, soot at the rear, streaks
    float lip = uv.y;
    col = WHITE;
    float ringN = 1.0 - aa(0.07, lip, 0.012);
    float ringS = aa(0.07, lip, 0.012) * (1.0 - aa(0.098, lip, 0.012));
    col = mix(col, NAVY, ringN);
    col = mix(col, SKY, ringS);
    float soot = smoothstep(0.62, 1.0, lip);
    col *= 1.0 - soot * (0.25 + 0.5 * dirtF);
    float seamC = (fract(lip * 7.0 + 0.5) - 0.5) / 7.0;
    seamDark += lineM(seamC * 4.2, 0.004, fwidth(lip) * 4.2 + 1e-5) * 0.7;
    gRough = 0.28 + 0.25 * soot;
  } else if (kind > 2.5 && kind < 3.5) {
    // FIN: navy with sweeping sky stripe and the emblem
    col = NAVY;
    float yRel = p.y;
    float diag = (st - uEmb.x) * 0.55 + (p.y - uEmb.y) * 0.85;
    // sweeping stripe low on the fin
    float stripe = (1.0 - aa(0.0, abs((st - uEmb.x) * 0.35 - (p.y - uEmb.y) * 0.94 + 2.6 * uEmb.z) - 0.35 * uEmb.z, w * 2.0));
    col = mix(col, SKY, stripe * step(p.y, uEmb.y - 0.3 * uEmb.z));
    // emblem
    vec2 e = vec2(st - uEmb.x, p.y - uEmb.y) / uEmb.z;
    float r = length(e);
    float ring = (1.0 - aa(1.0, r, w / uEmb.z * 2.0)) * aa(0.86, r, w / uEmb.z * 2.0);
    float disc = 1.0 - aa(0.84, r, w / uEmb.z * 2.0);
    vec3 sky = mix(vec3(0.02, 0.45, 0.80), vec3(0.15, 0.62, 0.9), clamp(e.y * 0.8 + 0.4, 0.0, 1.0));
    vec3 inner = mix(NAVY * 1.6, sky, aa(-0.12, e.y, w * 2.0 / uEmb.z));
    float sun = (1.0 - aa(0.34, length(e - vec2(0.0, -0.12)), w * 2.0 / uEmb.z)) * aa(-0.12, e.y, w * 2.0 / uEmb.z);
    float ang = atan(e.y + 0.12, e.x);
    float rays = step(abs(fract(ang / 0.3926991 + 0.5) - 0.5), 0.09) * aa(0.42, length(e - vec2(0.0, -0.12)), 0.01) * (1.0 - aa(0.70, length(e - vec2(0.0, -0.12)), 0.01)) * aa(-0.12, e.y, 0.01) * step(0.0, e.y + 0.12);
    inner = mix(inner, vec3(0.8, 0.82, 0.78), max(sun, rays));
    col = mix(col, inner, disc);
    col = mix(col, WHITE, ring);
    // fin leading-edge hairline + panel seams
    float finH = (fract((p.y) / 1.3 + 0.5) - 0.5) * 1.3;
    seamDark += lineM(finH, 0.004, fwidth(p.y) + 1e-5) * 0.5;
    col *= 1.0 - 0.1 * dirt;
    gRough = 0.3;
  } else if (kind > 3.5 && kind < 4.5) {
    // STAB: white, navy tip accent
    col = mix(WHITE * 0.96, vec3(0.6, 0.62, 0.64), step(n.y, -0.2));
    float tip = aa(uLiv.y * 0.0 + (uEmb.w * 0.0 + 1e3), ax, 1.0);
    float rib = (fract(ax / 0.8 + 0.5) - 0.5) * 0.8;
    seamDark += lineM(rib, 0.004, fwidth(ax) + 1e-5) * 0.4;
    col *= 1.0 - 0.08 * dirt;
    gRough = 0.32;
  } else if (kind > 4.5 && kind < 5.5) {
    // TIP / WINGLET: navy with sky accent line near the root
    col = NAVY;
    float acc = 1.0 - aa(0.0, abs(uv.y - 0.14) - 0.012, 0.006);
    col = mix(col, SKY, acc);
    gRough = 0.28;
  } else if (kind > 6.5 && kind < 7.5) {
    // SPINNER: white with a dark spiral band
    float sp = fract(uv.x * 1.0 + uv.y * 0.9);
    col = mix(WHITE, vec3(0.02, 0.02, 0.025), step(sp, 0.35) * step(0.02, uv.y));
    gRough = 0.3;
  } else if (kind > 7.5 && kind < 8.5) {
    // CAVITY faces (cut flap/slat faces): dark grey
    col = vec3(0.05, 0.055, 0.06); gRough = 0.6;
  } else if (kind > 9.5) {
    // RUDDER (same navy as the fin; hinge line)
    col = NAVY * 1.0;
    gRough = 0.3;
  } else {
    col = WHITE * 0.95;
  }
  // panel-line darkening + rivets
  col *= 1.0 - clamp(seamDark, 0.0, 1.0) * 0.55;
  col *= 1.0 - clamp(rivet, 0.0, 1.0) * 0.30;
  gRough = clamp(gRough + clamp(seamDark, 0.0, 1.0) * 0.25, 0.05, 1.0);
  if (kind > 8.5 && kind < 9.5 && facing < 0.0) { col = vec3(0.08, 0.085, 0.09); gRough = 0.55; }
  return col;
}
`;

export function createPaintMaterial(u: PaintUniforms, doubleSided = false): MeshPhysicalMaterial {
  const m = new MeshPhysicalMaterial({
    color: 0xffffff, roughness: 0.3, metalness: 0.0, clearcoat: 0.85, clearcoatRoughness: 0.07, envMapIntensity: 1.0, side: doubleSided ? DoubleSide : FrontSide,
  });
  m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 rest; attribute float kind;\nvarying vec3 vRest; varying float vKind; varying vec3 vRestN; varying vec2 vUvP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRest = rest; vKind = kind; vRestN = normal; vUvP = uv;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${PAINT_FRAG}`)
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb = airlinerPaint(vRest, normalize(vRestN), vKind, vUvP, gl_FrontFacing ? 1.0 : -1.0);')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = gRough;');
  };
  m.customProgramCacheKey = () => 'os-airliner-paint-v1' + (doubleSided ? 'd' : 's');
  return m;
}

// ---------------------------------------------------------------------------------------------------------------------
// plain materials
// ---------------------------------------------------------------------------------------------------------------------
/** Brushed / machined metal with anisotropic highlights. */
export function createBrushedMetal(color = 0xaeb2b8, roughness = 0.34, anisotropy = 0.55): MeshPhysicalMaterial {
  return new MeshPhysicalMaterial({ color, metalness: 1.0, roughness, anisotropy, anisotropyRotation: 0, envMapIntensity: 1.0 });
}
export function createDarkMetal(color = 0x25272b, roughness = 0.5): MeshStandardMaterial {
  return new MeshStandardMaterial({ color, metalness: 0.85, roughness, envMapIntensity: 0.9 });
}
export function createChrome(): MeshStandardMaterial {
  return new MeshStandardMaterial({ color: 0xe6e8ec, metalness: 1.0, roughness: 0.09, envMapIntensity: 1.2 });
}
export function createRubber(): MeshStandardMaterial {
  return new MeshStandardMaterial({ color: 0x151516, metalness: 0.0, roughness: 0.93, envMapIntensity: 0.4 });
}
export function createPlastic(color = 0x1b1c1f, roughness = 0.55): MeshStandardMaterial {
  return new MeshStandardMaterial({ color, metalness: 0.0, roughness, envMapIntensity: 0.4 });
}
/** Engine intake / well liner interior: dark with slight sheen; `side` configurable. */
export function createLiner(color = 0x1a1c1f, side: 0 | 1 | 2 = 0): MeshStandardMaterial {
  return new MeshStandardMaterial({ color, metalness: 0.6, roughness: 0.62, side: side === 2 ? DoubleSide : side === 1 ? 1 : FrontSide });
}
/** Engine soot-stained hot section (core cowl / nozzle). */
export function createHotMetal(): MeshStandardMaterial {
  return new MeshStandardMaterial({ color: 0x4d4944, metalness: 0.95, roughness: 0.45, envMapIntensity: 0.9 });
}

/** Dark cockpit glass: nearly opaque, mirror-like at grazing angles (Fresnel). */
export function createCockpitGlass(): MeshPhysicalMaterial {
  const m = new MeshPhysicalMaterial({
    color: 0x04080b, metalness: 0.0, roughness: 0.04, transparent: true, opacity: 0.92, depthWrite: true, envMapIntensity: 2.0,
    specularIntensity: 1.0, clearcoat: 1.0, clearcoatRoughness: 0.02, ior: 1.52,
  });
  m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `float gFr = pow(1.0 - abs(dot(normalize(vViewPosition), normal)), 2.5);
       diffuseColor.a = mix(0.90, 1.0, gFr);
       #include <opaque_fragment>`,
    );
  };
  m.customProgramCacheKey = () => 'os-cockpit-glass-v1';
  return m;
}

/** Passenger window glass: dark pane with a warm emissive glow driven by `emissiveIntensity` (night). */
export function createWindowMaterial(): MeshStandardMaterial {
  const m = new MeshStandardMaterial({
    color: 0x0b0f14, metalness: 0.2, roughness: 0.08, emissive: new Color(1.0, 0.72, 0.42), emissiveIntensity: 0, envMapIntensity: 1.8,
  });
  m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
       #ifdef USE_COLOR
         totalEmissiveRadiance *= vColor.rgb;
       #endif`,
    );
  };
  m.customProgramCacheKey = () => 'os-window-v1';
  return m;
}
export function createWindowSurround(): MeshStandardMaterial {
  return new MeshStandardMaterial({ color: 0x15171a, metalness: 0.3, roughness: 0.55 });
}

export function createLensMaterial(color: number): MeshStandardMaterial {
  return new MeshStandardMaterial({ color: new Color(color).multiplyScalar(0.3), emissive: new Color(color), emissiveIntensity: 0, roughness: 0.2, metalness: 0 });
}

// ---------------------------------------------------------------------------------------------------------------------
// shader materials (fan blur disc, light glows, light cones). Standard projection + log-depth chunks.
// ---------------------------------------------------------------------------------------------------------------------
export function createDiscMaterial(kind: 'fan' | 'prop'): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true, depthWrite: false, side: DoubleSide, fog: false,
    uniforms: { uAlpha: { value: 0 }, uPhase: { value: 0 }, uLight: { value: 1 }, uInner: { value: kind === 'fan' ? 0.16 : 0.12 }, uProp: { value: kind === 'prop' ? 1 : 0 } },
    vertexShader: /* glsl */ `
      varying vec2 vP;
      #include <common>
      #include <logdepthbuf_pars_vertex>
      void main(){ vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      #include <logdepthbuf_vertex>
      }`,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec2 vP;
      uniform float uAlpha; uniform float uPhase; uniform float uLight; uniform float uInner; uniform float uProp;
      #include <common>
      #include <logdepthbuf_pars_fragment>
      float hh(float x){ return fract(sin(x * 127.1) * 43758.5453); }
      void main(){
        #include <logdepthbuf_fragment>
        float r = length(vP);
        float a = atan(vP.y, vP.x);
        float rr = r;
        float sector = a * 9.0 + uPhase;
        float streak = mix(0.55, 1.0, hh(floor(sector)));
        float soft = 0.7 + 0.3 * sin(a * 3.0 + uPhase * 0.5);
        float body = smoothstep(uInner, uInner + 0.05, rr) * (1.0 - smoothstep(0.96, 1.0, rr));
        float tipArc = uProp * smoothstep(0.86, 0.88, rr) * (1.0 - smoothstep(0.97, 1.0, rr));
        vec3 base = mix(vec3(0.07, 0.075, 0.08), vec3(0.04, 0.04, 0.045), uProp) * uLight;
        vec3 tip = vec3(0.55, 0.40, 0.05) * uLight;
        vec3 col = mix(base, tip, tipArc);
        float al = uAlpha * body * streak * soft * mix(0.75, 1.0, tipArc);
        gl_FragColor = vec4(col, al);
      }`,
  });
}

/** Instanced billboard glow (all light flares in one draw call). Attributes: aPos, aColor, aSize, aI. */
export function createGlowMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true, depthWrite: false, blending: AdditiveBlending, fog: false, toneMapped: false,
    vertexShader: /* glsl */ `
      attribute vec3 aPos; attribute vec3 aColor; attribute float aSize; attribute float aI;
      varying vec2 vUv; varying vec3 vCol; varying float vI;
      #include <common>
      #include <logdepthbuf_pars_vertex>
      void main(){
        vUv = position.xy * 2.0; vCol = aColor; vI = aI;
        vec4 mv = modelViewMatrix * vec4(aPos, 1.0);
        float dist = length(mv.xyz);
        float s = aSize * (1.0 + dist * 0.012);
        mv.xy += position.xy * s;
        gl_Position = projectionMatrix * mv;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec2 vUv; varying vec3 vCol; varying float vI;
      #include <common>
      #include <logdepthbuf_pars_fragment>
      void main(){
        #include <logdepthbuf_fragment>
        float r = length(vUv);
        float g = exp(-r * r * 5.0) * 0.9 + exp(-r * 2.2) * 0.25;
        g *= 1.0 - smoothstep(0.85, 1.0, r);
        gl_FragColor = vec4(vCol * g * vI, 1.0);
      }`,
  });
}

/** Additive light cone: fades along its length and towards the silhouette; per-vertex intensity attribute `aI`. */
export function createConeMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true, depthWrite: false, blending: AdditiveBlending, fog: false, toneMapped: false, side: DoubleSide,
    vertexShader: /* glsl */ `
      attribute float aI; attribute vec3 aCol; attribute float aAlong;
      varying float vI; varying float vAlong; varying vec3 vCol; varying vec3 vN; varying vec3 vV;
      #include <common>
      #include <logdepthbuf_pars_vertex>
      void main(){
        vI = aI; vAlong = aAlong; vCol = aCol;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying float vI; varying float vAlong; varying vec3 vCol; varying vec3 vN; varying vec3 vV;
      #include <common>
      #include <logdepthbuf_pars_fragment>
      void main(){
        #include <logdepthbuf_fragment>
        float f = abs(dot(normalize(vN), normalize(vV)));
        float fall = pow(1.0 - vAlong, 1.6) * smoothstep(0.0, 0.04, vAlong);
        float a = vI * fall * pow(f, 1.5) * 0.12;
        gl_FragColor = vec4(vCol * a, 1.0);
      }`,
  });
}
