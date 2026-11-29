/**
 * Terrain material. Everything is procedural (no textures):
 *  - slope / altitude / moisture / aspect driven biomes (grass, dry grass, heath, dirt, sand, rock with strata, snow)
 *  - stochastic (hash tile-breaking) detail + multi-octave analytic micro normals at close range
 *  - lattice-aligned farmland with crop rows, forest floor / canopy tint, rural road lattice, urban street grids with
 *    lamps, cars and traffic lights at night, river water
 *  - airfield pavement + markings drawn analytically from the shared airport tables (flush, never z-fights)
 *  - horizon-table terrain self-shadowing, baked ambient occlusion, key-light shadow map + cloud shadow reception, rain wetness
 */
import * as THREE from 'three';
import { GLSL_LIGHT_UNIFORMS, GLSL_NOISE, GLSL_LIGHTING, GLSL_SHADOW_FRAG, GLSL_SHADOW_VERT, GLSL_SHADOW_VERT_PARS } from './glslCommon';
import { airportSdfGlsl, AIRPORT_SPECS } from './airportLayout';
import { roadsGlsl, ROAD_PX, ROAD_PZ, BLOCK_X, BLOCK_Z, STREET_HALF, ARTERIAL_HALF, ARTERIAL_EVERY } from './roads';
import { sharedUniforms, type WorldUniforms } from './uniforms';

export const SPLIT_K = 2.0;
const F = (n: number) => (Number.isInteger(n) ? n.toFixed(1) : String(n));

const vert = /* glsl */ `
attribute vec4 aMat;
attribute vec4 aEnv;   // morph dy, lod size, forest, farm
attribute vec2 aMisc;  // skirt drop, occlusion
attribute vec4 aExt;   // urban, river channel, moisture, urban core
attribute vec4 aHor;   // horizon tangents (sqrt coded) dirs 0..3
attribute vec4 aHor2;  // dirs 4..7
attribute vec4 aFlow;  // river flow xz
uniform float uSplitK;
uniform vec3 uOffset;
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying vec4 vMat;
varying vec4 vEnv;
varying vec4 vExt;
varying vec4 vHorA;
varying vec4 vHorB;
varying vec2 vFlow;
varying float vOcc;
#include <fog_pars_vertex>
#include <logdepthbuf_pars_vertex>
${GLSL_SHADOW_VERT_PARS}
void main(){
  vec3 pos = position;
  vec4 w0 = modelMatrix * vec4(pos, 1.0);
  float d = distance(w0.xyz, cameraPosition);
  float E = 2.0 * uSplitK * aEnv.y;
  float f = smoothstep(0.65 * E, E, d);
  pos.y += aEnv.x * f;
  vec4 wp = modelMatrix * vec4(pos, 1.0);
  vWorldPos = wp.xyz - uOffset;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  vMat = aMat;
  vEnv = aEnv;
  vExt = aExt;
  vHorA = aHor * aHor * 1.5;
  vHorB = aHor2 * aHor2 * 1.5;
  vFlow = aFlow.xy;
  vOcc = aMisc.y;
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
  #include <logdepthbuf_vertex>
  ${GLSL_SHADOW_VERT}
}
`;

// ---------------------------------------------------------------------------------------------------------------
// airfield GLSL (generated per airport from the shared tables)
function airfieldGlsl(): string {
  let s = '';
  AIRPORT_SPECS.forEach((sp, k) => {
    const th = -sp.headingRad;
    const c = Math.cos(th), sn = Math.sin(th);
    const bb = sp.bbox;
    const dig = (str: string, i: number) => str.charCodeAt(i) - 48;
    s += `
void airfield${k}_(vec2 pw2, float pw, inout Surf s, inout float pave, inout float shoulder){
  vec2 d = pw2 - vec2(${F(sp.x)}, ${F(sp.z)});
  vec2 lp = vec2(d.x * ${c.toFixed(8)} - d.y * ${sn.toFixed(8)}, d.x * ${sn.toFixed(8)} + d.y * ${c.toFixed(8)});
  if (lp.x < ${F(bb[0])} || lp.x > ${F(bb[1])} || lp.y < ${F(bb[2])} || lp.y > ${F(bb[3])}) return;
  vec3 sd; apSdf${k}_(lp, sd);
  airfieldCommon_(lp, sd, ${F(sp.lengthM / 2)}, ${F(sp.widthM / 2)}, ${dig(sp.desig[0], 0)}, ${dig(sp.desig[0], 1)}, ${dig(sp.desig[1], 0)}, ${dig(sp.desig[1], 1)}, pw,
    apTaxiLine${k}_(lp, pw), apStand${k}_(lp, pw), ${k}.0, s, pave, shoulder);
}`;
  });
  s += '\nvoid airfields_(vec2 p, float pw, inout Surf s, out float pave, out float shoulder){\n  pave = 0.0; shoulder = 0.0;\n';
  AIRPORT_SPECS.forEach((sp, k) => {
    s += `  if (distance(p, vec2(${F(sp.x)}, ${F(sp.z)})) < 3400.0) airfield${k}_(p, pw, s, pave, shoulder);\n`;
  });
  s += '}\n';
  return s;
}

/** GLSL: airportDist_(p) distance to nearest airport centre (for masking rural roads) */
function airportMaskGlsl(): string {
  let s = 'float airportRoadMask_(vec2 p){\n  float m = 1.0;\n';
  for (const sp of AIRPORT_SPECS) {
    const r0 = sp.plateauR * 0.6;
    s += `  m = min(m, smoothstep(${F(r0)}, ${F(r0 + 900)}, distance(p, vec2(${F(sp.x)}, ${F(sp.z)}))));\n`;
  }
  return s + '  return m;\n}\n';
}

const frag = /* glsl */ `
#include <common>
${GLSL_LIGHT_UNIFORMS}
${GLSL_NOISE}
${GLSL_LIGHTING}
${GLSL_SHADOW_FRAG}
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying vec4 vMat;
varying vec4 vEnv;
varying vec4 vExt;
varying vec4 vHorA;
varying vec4 vHorB;
varying vec2 vFlow;
varying float vOcc;
#include <fog_pars_fragment>
#include <logdepthbuf_pars_fragment>

struct Surf { vec3 albedo; float rough; float f0; vec3 emis; float wet; float bump; };

float stripe_(float v, float lo, float hi, float pw){ return clamp(min(v - lo, hi - v) / pw + 0.5, 0.0, 1.0); }
float boxCov_(vec2 g, vec2 lo, vec2 hi, float pw){
  vec2 c = clamp((min(g - lo, hi - g)) / pw + 0.5, 0.0, 1.0);
  return c.x * c.y;
}
${airportSdfGlsl()}
${roadsGlsl()}
${airportMaskGlsl()}

// ---- blocky runway numerals (own stroke font): 7 segment masks -------------------------------
const int SEG_MASK[10] = int[10](63, 6, 91, 79, 102, 109, 125, 7, 127, 111);
// glyph cell: x in [0,4], y in [0,10] units; stroke 1.3
float glyph_(vec2 g, int dgt, float pw){
  int m = SEG_MASK[dgt];
  float c = 0.0;
  float t = 1.3;
  if (dgt == 1) { return boxCov_(g, vec2(1.35, 0.0), vec2(2.65, 10.0), pw); }
  if (((m >> 0) & 1) == 1) c = max(c, boxCov_(g, vec2(0.0, 10.0 - t), vec2(4.0, 10.0), pw));
  if (((m >> 1) & 1) == 1) c = max(c, boxCov_(g, vec2(4.0 - t, 5.0 - 0.5 * t), vec2(4.0, 10.0), pw));
  if (((m >> 2) & 1) == 1) c = max(c, boxCov_(g, vec2(4.0 - t, 0.0), vec2(4.0, 5.0 + 0.5 * t), pw));
  if (((m >> 3) & 1) == 1) c = max(c, boxCov_(g, vec2(0.0, 0.0), vec2(4.0, t), pw));
  if (((m >> 4) & 1) == 1) c = max(c, boxCov_(g, vec2(0.0, 0.0), vec2(t, 5.0 + 0.5 * t), pw));
  if (((m >> 5) & 1) == 1) c = max(c, boxCov_(g, vec2(0.0, 5.0 - 0.5 * t), vec2(t, 10.0), pw));
  if (((m >> 6) & 1) == 1) c = max(c, boxCov_(g, vec2(0.0, 5.0 - 0.5 * t), vec2(4.0, 5.0 + 0.5 * t), pw));
  return c;
}
float number2_(vec2 g, int d0, int d1, float pw){
  float c = 0.0;
  c = max(c, glyph_(g - vec2(-5.1, 0.0), d0, pw));
  c = max(c, glyph_(g - vec2(1.1, 0.0), d1, pw));
  return c;
}

// ---- stochastic (hash tile-breaking) noise: every cell samples the noise with its own random rotation/offset ----
float stoch_(vec2 p, float scale){
  vec2 q = p * scale;
  vec2 i = floor(q);
  vec2 f = q - i;
  float acc = 0.0, ws = 0.0;
  for (int y = 0; y < 2; y++) for (int x = 0; x < 2; x++) {
    vec2 o = vec2(float(x), float(y));
    vec2 hh = hash22_(i + o + 91.0);
    float a = hh.x * 6.2831853;
    float ca = cos(a), sa = sin(a);
    vec2 r = f - o;
    vec2 uv = vec2(ca * r.x - sa * r.y, sa * r.x + ca * r.y) * 2.3 + hh * 41.0;
    vec2 wv = 1.0 - abs(r);
    float w = wv.x * wv.y; w = w * w * (3.0 - 2.0 * w);
    acc += w * noise2_(uv);
    ws += w;
  }
  return acc / max(ws, 1e-3);
}

vec3 lampColor_(float h){ return h < 0.55 ? vec3(1.0, 0.56, 0.2) : (h < 0.82 ? vec3(1.0, 0.78, 0.5) : vec3(0.72, 0.84, 1.0)); }

// ---- airfields ---------------------------------------------------------------------------------------------------
void airfieldCommon_(vec2 p, vec3 sd, float halfLen, float halfW, int dA0, int dA1, int dB0, int dB1, float pw,
                     float taxiLine, float standLine, float apIdx, inout Surf s, inout float pave, inout float shoulder){
  float pT = 1.0 - smoothstep(-pw, pw, sd.x);
  float pA = 1.0 - smoothstep(-pw, pw, sd.y);
  float pR = 1.0 - smoothstep(-pw, pw, sd.z);
  float pv = max(pT, max(pA, pR));
  float sdRwy = sdBoxR_(p, vec2(0.0), vec2(halfW, halfLen), 0.0);
  float shRwy = (1.0 - smoothstep(0.0, 9.0, sdRwy)) * (1.0 - pv);
  float shTx = (1.0 - smoothstep(0.0, 4.0, min(sd.x, min(sd.y, sd.z)))) * (1.0 - pv);
  float sh = max(shRwy * 0.8, shTx);
  pave = max(pave, pv);
  shoulder = max(shoulder, sh);
  if (pv <= 0.0 && sh <= 0.0) return;
  float g1 = noise2_(p * 1.7);
  float g2 = noise2_(p * 9.0);
  float g3 = fbm2_(p * 0.06, 3);
  vec3 asphalt = mix(vec3(0.034, 0.035, 0.038), vec3(0.07, 0.07, 0.073), g3 * 0.8 + 0.1);
  asphalt *= 0.82 + 0.3 * g1 + 0.2 * g2;
  vec3 concrete = mix(vec3(0.15, 0.15, 0.145), vec3(0.205, 0.2, 0.19), g3);
  // panel joints every 7.5 m
  vec2 pj = abs(fract(p / 7.5 + 0.5) - 0.5) * 7.5;
  float joint = 1.0 - smoothstep(0.02, 0.02 + pw, min(pj.x, pj.y));
  vec2 pcell = floor(p / 7.5);
  concrete *= (0.9 + 0.2 * hash21_(pcell)) * (1.0 - 0.45 * joint * (1.0 - smoothstep(30.0, 200.0, pw * 300.0)));
  // oil / rubber stains near stands
  concrete *= 1.0 - 0.18 * smoothstep(0.62, 0.9, noise2_(p * 0.35 + 3.0)) * (0.5 + 0.5 * g2);
  // patches (repairs)
  vec2 cell = floor(p / vec2(11.0, 37.0));
  float ph = hash21_(cell + apIdx);
  if (ph > 0.86) asphalt *= 0.78 + 0.5 * hash21_(cell + 3.0);
  float u = p.x, v = p.y;
  float au = abs(u);
  bool onRwy = au < halfW + 0.9 && abs(v) < halfLen + 3.0;
  float paint = 0.0;
  if (onRwy) {
    float d = halfLen - abs(v);
    float lw = max(pw, 0.001);
    float rub = smoothstep(40.0, 120.0, d) * (1.0 - smoothstep(420.0, 800.0, d));
    rub *= (1.0 - smoothstep(0.0, 5.5, au)) * (0.35 + 0.65 * noise2_(vec2(u * 0.8, v * 0.09)));
    asphalt *= 1.0 - 0.5 * rub;
    asphalt *= 1.0 - 0.14 * (1.0 - smoothstep(0.0, 0.9, abs(au - 2.5))) * smoothstep(20.0, 140.0, d);
    // edge lines
    float e = stripe_(au, halfW - 1.9, halfW - 1.0, pw);
    if (d > 0.0) paint = max(paint, e);
    // centre line dashes: 30 m dash / 20 m gap
    float dm = mod(d - 36.0, 50.0);
    float dash = stripe_(dm, 0.0, 30.0, pw) * stripe_(u, -0.45, 0.45, pw) * step(36.0, d);
    paint = max(paint, dash);
    // threshold stripes: 6 per side, 1.7 wide, pitch 3.4, from 1.5 m off the centre
    float tb = 0.0;
    float uu = au - 1.5;
    if (uu > 0.0) {
      float k = floor(uu / 3.4);
      float lu = uu - k * 3.4;
      if (k < 6.0) tb = stripe_(lu, 0.0, 1.7, pw) * stripe_(d, 6.0, 36.0, pw);
    }
    paint = max(paint, tb);
    // designators (1.2x scaled glyphs); the +z end reads dA, the -z end reads dB
    vec2 gl = (v > 0.0) ? vec2(u, d - 46.0) : vec2(-u, d - 46.0);
    gl /= 1.2;
    float num = (v > 0.0) ? number2_(gl, dA0, dA1, pw / 1.2) : number2_(gl, dB0, dB1, pw / 1.2);
    paint = max(paint, num);
    // aiming point (2 x 60 m) + touchdown zone bars
    float bars = 0.0;
    bars = max(bars, stripe_(au, 9.0, 18.0, pw) * stripe_(d, 400.0, 460.0, pw));
    bars = max(bars, stripe_(d, 150.0, 172.0, pw) * (stripe_(au, 5.0, 6.8, pw) + stripe_(au, 8.0, 9.8, pw) + stripe_(au, 11.0, 12.8, pw)));
    bars = max(bars, stripe_(d, 300.0, 322.0, pw) * (stripe_(au, 5.0, 6.8, pw) + stripe_(au, 8.0, 9.8, pw) + stripe_(au, 11.0, 12.8, pw)));
    bars = max(bars, stripe_(d, 550.0, 572.0, pw) * (stripe_(au, 5.0, 6.8, pw) + stripe_(au, 8.0, 9.8, pw)));
    bars = max(bars, stripe_(d, 700.0, 722.0, pw) * (stripe_(au, 5.0, 6.8, pw) + stripe_(au, 8.0, 9.8, pw)));
    bars = max(bars, stripe_(d, 850.0, 872.0, pw) * stripe_(au, 5.0, 6.8, pw));
    bars = max(bars, stripe_(d, 1000.0, 1022.0, pw) * stripe_(au, 5.0, 6.8, pw));
    paint = max(paint, min(bars, 1.0));
    paint *= 0.68 + 0.32 * noise2_(p * 2.3);
    paint *= 1.0 - 0.5 * rub;
  }
  // taxi / apron markings (yellow)
  vec3 yellow = vec3(0.5, 0.37, 0.03);
  float ypaint = 0.0;
  if (!onRwy || au > halfW + 0.9) {
    float el = stripe_(-sd.x, 0.6, 0.9, pw) * step(sd.x, 0.0);
    ypaint = max(ypaint, max(el * 0.9, taxiLine));
    ypaint = max(ypaint, standLine * pA);
    ypaint *= 0.7 + 0.3 * noise2_(p * 2.9);
  }
  // service-road dashes
  float roadPaint = 0.0;
  if (sd.z < -2.0 && pT <= 0.01 && pA <= 0.01) {
    float er = stripe_(-sd.z, 0.25, 0.45, pw);
    roadPaint = er * 0.7;
  }
  vec3 pc = asphalt;
  pc = mix(pc, concrete, pA * (1.0 - pT));
  pc = mix(pc, asphalt * 1.25, pR * (1.0 - max(pT, pA)) * 0.6);
  pc = mix(pc, vec3(0.62, 0.62, 0.6), paint);
  pc = mix(pc, yellow, ypaint);
  pc = mix(pc, vec3(0.55, 0.55, 0.52), roadPaint);
  vec3 gravel = mix(vec3(0.15, 0.13, 0.10), vec3(0.09, 0.10, 0.04), noise2_(p * 0.7));
  gravel = mix(gravel, vec3(0.1, 0.1, 0.1), 0.45 * (1.0 - smoothstep(0.0, 9.0, sdRwy)) );
  s.albedo = mix(s.albedo, gravel, sh * 0.8);
  s.albedo = mix(s.albedo, pc, pv);
  // night: floodlit apron, lit service roads, faint glow on taxiways
  float flood = pA * (1.0 - pT) * 0.5 * smoothstep(0.0, 18.0, -sd.y) + pR * (1.0 - max(pT, pA)) * 0.12 + pT * 0.018;
  s.emis += pc * vec3(1.0, 0.84, 0.58) * flood * uLights * 1.4;
  s.rough = mix(s.rough, mix(0.88, 0.55, paint), pv);
  s.f0 = mix(s.f0, 0.045, pv);
  s.wet = max(s.wet, pv);
}
${airfieldGlsl()}

// ---- rural roads + urban streets -------------------------------------------------------------------------------------
// returns road coverage; adds lamp / car emission. p world xz.
float roadsRural_(vec2 p, float pw, float dist, float allow, inout Surf s){
  vec4 rl = roadLattice_(p);
  float cov = (1.0 - smoothstep(rl.y - pw * 0.5, rl.y + pw * 0.5, rl.x)) * allow;
  float shl = (1.0 - smoothstep(rl.y + 0.5 - pw * 0.5, rl.y + 1.4 + pw * 0.5, rl.x)) * allow;
  float cls = rl.z;
  vec3 asphalt = mix(vec3(0.045, 0.046, 0.05), vec3(0.075, 0.075, 0.08), noise2_(p * 0.3));
  vec3 gravelR = mix(vec3(0.19, 0.16, 0.115), vec3(0.24, 0.205, 0.15), noise2_(p * 0.5));
  vec3 rc = cls < 0.5 ? gravelR : asphalt;
  // markings
  float along = (rl.w < 0.5) ? roadWarp_(p).y : roadWarp_(p).x;
  float nearM = 1.0 - smoothstep(25.0, 130.0, dist);
  if (cls > 0.5) {
    float cl = stripe_(rl.x, -0.1, 0.1, pw) * step(0.5, fract(along / 9.0 + 0.1));
    if (cls > 1.5) cl = stripe_(rl.x, 0.15, 0.4, pw) + stripe_(rl.x, -0.4, -0.15, pw);
    float edge = stripe_(rl.x, rl.y - 0.55, rl.y - 0.3, pw) * (cls > 1.5 ? 1.0 : 0.0);
    rc = mix(rc, (cls > 1.5 ? vec3(0.5, 0.38, 0.05) : vec3(0.5, 0.5, 0.48)), clamp(cl + edge, 0.0, 1.0) * nearM * 0.9);
  }
  s.albedo = mix(s.albedo, mix(s.albedo, vec3(0.1, 0.085, 0.06), 0.45), shl * (1.0 - cov) * 0.5);
  s.albedo = mix(s.albedo, rc, cov);
  s.rough = mix(s.rough, 0.9, cov);
  s.f0 = mix(s.f0, 0.045, cov);
  s.wet = max(s.wet, cov);
  // night: car light streams on main roads / highways
  if (cls > 0.5 && uLights > 0.01) {
    float lane = (rl.w < 0.5) ? 1.0 : 0.0;
    float q = (rl.w < 0.5) ? (roadWarp_(p).x - floor(roadWarp_(p).x / ${ROAD_PX.toFixed(1)} + 0.5) * ${ROAD_PX.toFixed(1)}) : (roadWarp_(p).y - floor(roadWarp_(p).y / ${ROAD_PZ.toFixed(1)} + 0.5) * ${ROAD_PZ.toFixed(1)});
    float dir = q > 0.0 ? 1.0 : -1.0;
    float spacing = cls > 1.5 ? 38.0 : 64.0;
    float sp = (cls > 1.5 ? 24.0 : 11.0) * dir;
    float cellA = (along - uTime * sp) / spacing;
    float cid = floor(cellA);
    float present = step(0.55, hash21_(vec2(cid, floor(along / 4000.0) + dir * 13.0 + cls * 7.0)));
    float lx = (fract(cellA) - 0.5) * spacing;
    float ly = abs(q) - (cls > 1.5 ? 4.2 : 2.0);
    float rad = 0.9 + dist * 0.0016;
    float glow = exp(-(lx * lx + ly * ly) / (rad * rad * 1.6)) * present * smoothstep(0.2, 0.9, cov);
    vec3 col = dir > 0.0 ? vec3(1.0, 0.92, 0.75) : vec3(1.0, 0.08, 0.04);
    float nearC = 1.0 - smoothstep(500.0, 1600.0, dist);
    float avg = (cls > 1.5 ? 0.07 : 0.035) * (1.0 - nearC) * (1.0 - smoothstep(10000.0, 30000.0, dist)) * (1.0 - smoothstep(rl.y * 3.0, rl.y * 3.0 + pw * 2.0, rl.x));
    s.emis += col * (glow * 6.0 * nearC + avg * (dir > 0.0 ? 1.0 : 0.5) * cov) * uLights;
  }
  return cov;
}

void urbanGround_(vec2 p, float urban, float core, float pw, float dist, inout Surf s, out float streetCov){
  streetCov = 0.0;
  vec2 bs = vec2(${BLOCK_X.toFixed(1)}, ${BLOCK_Z.toFixed(1)});
  vec2 cell = floor(p / bs + 0.5);
  vec2 dl = p - cell * bs;               // signed offset from the nearest street lines
  vec2 ad = abs(dl);
  bool artX = mod(cell.x, ${ARTERIAL_EVERY}.0) < 0.5;
  bool artZ = mod(cell.y, ${ARTERIAL_EVERY}.0) < 0.5;
  float hwX = artX ? ${ARTERIAL_HALF.toFixed(2)} : ${STREET_HALF.toFixed(2)};
  float hwZ = artZ ? ${ARTERIAL_HALF.toFixed(2)} : ${STREET_HALF.toFixed(2)};
  float rx = 1.0 - smoothstep(hwX - pw * 0.5, hwX + pw * 0.5, ad.x);
  float rz = 1.0 - smoothstep(hwZ - pw * 0.5, hwZ + pw * 0.5, ad.y);
  float road = max(rx, rz);
  float wx = 1.0 - smoothstep(hwX + 2.4 - pw * 0.5, hwX + 2.4 + pw * 0.5, ad.x);
  float wz = 1.0 - smoothstep(hwZ + 2.4 - pw * 0.5, hwZ + 2.4 + pw * 0.5, ad.y);
  float walk = max(wx, wz) * (1.0 - road);
  vec2 blk = floor(p / bs);
  float zr = hash21_(blk + 17.0);
  float zr2 = hash21_(blk + 71.0);
  bool park = zr < 0.06 && core < 0.7;
  bool indus = zr > 0.9 && core < 0.5 && core > 0.05;
  // lot ground
  vec3 lawn = mix(vec3(0.035, 0.07, 0.016), vec3(0.06, 0.10, 0.025), zr2) * (0.75 + 0.5 * noise2_(p * 0.15));
  lawn = mix(lawn, vec3(0.11, 0.095, 0.05), step(0.82, zr2) * 0.7);
  vec3 paving = mix(vec3(0.085, 0.085, 0.09), vec3(0.14, 0.14, 0.14), zr2) * (0.85 + 0.3 * noise2_(p * 0.4));
  vec3 yard = mix(vec3(0.12, 0.11, 0.095), vec3(0.2, 0.19, 0.17), zr2);
  float cm = smoothstep(0.55, 0.8, core);
  float subm = 1.0 - smoothstep(0.12, 0.4, core);
  vec3 lot = mix(mix(paving, lawn, subm), paving * 0.8, cm);
  if (park) lot = lawn * 1.15;
  if (indus) lot = yard;
  vec3 asphalt = mix(vec3(0.04, 0.041, 0.045), vec3(0.075, 0.075, 0.08), noise2_(p * 0.3));
  // arterial lane markings
  float nearM = 1.0 - smoothstep(30.0, 160.0, dist);
  float mk = 0.0;
  if (artX) mk = max(mk, stripe_(ad.x, 0.0, 0.2, pw) * step(0.5, fract(p.y / 10.0)) * step(ad.x, hwX));
  if (artZ) mk = max(mk, stripe_(ad.y, 0.0, 0.2, pw) * step(0.5, fract(p.x / 10.0)) * step(ad.y, hwZ));
  asphalt = mix(asphalt, vec3(0.55, 0.5, 0.35), mk * nearM * 0.9);
  vec3 ground = lot;
  ground = mix(ground, vec3(0.2, 0.2, 0.2), walk);
  ground = mix(ground, asphalt, road);
  float um = smoothstep(0.06, 0.35, urban);
  s.albedo = mix(s.albedo, ground, um);
  if (indus && uLights > 0.01) s.emis += lot * vec3(1.0, 0.8, 0.55) * 0.3 * uLights * um * (1.0 - road);
  s.rough = mix(s.rough, mix(0.9, 0.8, road), um);
  s.wet = max(s.wet, road * um);
  streetCov = road * um;
  // ---- night lighting ----
  if (uLights > 0.01) {
    float lampTint = hash21_(floor(p / 1500.0) + 5.0);
    vec3 lc = lampColor_(lampTint);
    float lampHash = 0.0;
    vec3 e = vec3(0.0);
    if (dist < 2500.0) {
      // lamp posts: along N-S streets (constant x) and E-W streets
      float qx = dl.x, ax = mod(p.y, 30.0) - 15.0;
      float dx2 = (abs(qx) - (hwX + 1.3)) * (abs(qx) - (hwX + 1.3)) + ax * ax;
      float qz = dl.y, az = mod(p.x, 30.0) - 15.0;
      float dz2 = (abs(qz) - (hwZ + 1.3)) * (abs(qz) - (hwZ + 1.3)) + az * az;
      float rad = 0.45 + dist * 0.0012;
      float g = exp(-min(dx2, dz2) / (rad * rad * 1.5));
      float pool = exp(-min(dx2, dz2) / 90.0) * (rx > 0.0 || rz > 0.0 || walk > 0.0 ? 1.0 : 0.35);
      e += lc * (g * 9.0 + pool * 0.10);
    }
    float fillAvg = (road * 0.09 + walk * 0.04);
    float farMix = smoothstep(500.0, 2600.0, dist);
    e = mix(e, lc * fillAvg * 1.4, farMix);
    // traffic lights at intersections
    if (dist < 900.0) {
      vec2 ip = cell * bs;
      vec2 rel = p - ip;
      vec2 sc = vec2(rel.x >= 0.0 ? 1.0 : -1.0, rel.y >= 0.0 ? 1.0 : -1.0);
      vec2 corner = sc * vec2(hwX + 1.9, hwZ + 1.9);
      vec2 dd = rel - corner;
      float ph = fract(uTime / 26.0 + hash21_(cell + 41.0));
      float nsG = ph < 0.42 ? 1.0 : 0.0;
      float nsA = (ph >= 0.42 && ph < 0.48) ? 1.0 : 0.0;
      float ewG = (ph >= 0.5 && ph < 0.92) ? 1.0 : 0.0;
      float ewA = (ph >= 0.92) ? 1.0 : 0.0;
      bool ns = sc.x * sc.y > 0.0;
      vec3 tl = ns ? (nsG > 0.5 ? vec3(0.1, 1.0, 0.25) : (nsA > 0.5 ? vec3(1.0, 0.7, 0.1) : vec3(1.0, 0.07, 0.04)))
                   : (ewG > 0.5 ? vec3(0.1, 1.0, 0.25) : (ewA > 0.5 ? vec3(1.0, 0.7, 0.1) : vec3(1.0, 0.07, 0.04)));
      float trad = 0.4 + dist * 0.0012;
      float on = (artX || artZ) ? 1.0 : 0.0;
      e += tl * exp(-dot(dd, dd) / (trad * trad * 1.2)) * 12.0 * on * (1.0 - smoothstep(500.0, 900.0, dist));
    }
    // cars on arterials
    if (artX || artZ) {
      float useX = (artX && (!artZ || ad.x < ad.y)) ? 1.0 : 0.0;
      float q = useX > 0.5 ? dl.x : dl.y;
      float al = useX > 0.5 ? p.y : p.x;
      float dir = q > 0.0 ? 1.0 : -1.0;
      float cellA = (al - uTime * 9.0 * dir) / 13.0;
      float present = step(0.45, hash21_(vec2(floor(cellA), floor(q / 3.0) + (useX > 0.5 ? cell.x : cell.y) * 3.1 + 9.0)));
      float lx = (fract(cellA) - 0.5) * 13.0;
      float ly = abs(q) - 3.2;
      float crad = 0.7 + dist * 0.0014;
      vec3 cc = dir > 0.0 ? vec3(1.0, 0.92, 0.78) : vec3(1.0, 0.08, 0.04);
      float inRoad = useX > 0.5 ? rx : rz;
      float cg = exp(-(lx * lx + ly * ly) / (crad * crad * 1.4)) * present * inRoad;
      e += cc * cg * 5.0 * (1.0 - smoothstep(700.0, 1400.0, dist)) * um;
      e += cc * (useX > 0.5 ? rx : rz) * 0.05 * smoothstep(500.0, 1500.0, dist) * (1.0 - smoothstep(15000.0, 35000.0, dist)) * um;
    }
    s.emis += e * um * uLights;
  }
}

// ---- horizon table self shadow ---------------------------------------------------------------------------------
float horizonShadow_(){
  vec2 sxz = uSunDir.xz;
  float sl = length(sxz);
  if (sl < 1e-4) return 1.0;
  float ang = atan(sxz.y, sxz.x);
  if (ang < 0.0) ang += 6.2831853;
  float f = ang / 0.78539816;
  int i0 = int(floor(f));
  float fr = f - floor(f);
  int i1 = (i0 + 1) & 7;
  i0 = i0 & 7;
  float H[8];
  H[0] = vHorA.x; H[1] = vHorA.y; H[2] = vHorA.z; H[3] = vHorA.w;
  H[4] = vHorB.x; H[5] = vHorB.y; H[6] = vHorB.z; H[7] = vHorB.w;
  float th = mix(H[i0], H[i1], fr);
  float ts = uSunDir.y / sl;
  float w = 0.02 + 0.14 * th;
  return smoothstep(th - w, th + w, ts);
}

vec3 skyHorizon_(){
  #ifdef USE_FOG
    return fogColor;
  #else
    return vec3(0.55, 0.68, 0.85);
  #endif
}

void main(){
  #include <logdepthbuf_fragment>
  vec3 P = vWorldPos;
  vec3 camW = cameraPosition - uOffset;
  vec3 toCam = camW - P;
  float dist = length(toCam);
  vec3 V = toCam / dist;
  vec3 Ng = normalize(vNormalW);
  float h = P.y;
  float pw = max(max(length(vec2(dFdx(P.x), dFdy(P.x))), length(vec2(dFdx(P.z), dFdy(P.z)))), 0.01);
  float urban = vExt.x, riverC = vExt.y, moist = vExt.z, core = vExt.w;
  float wetG = uWet;

  float fineW = 1.0 - smoothstep(40.0, 420.0, dist);
  float midW = 1.0 - smoothstep(350.0, 4500.0, dist);

  // --- noise layers (value noise with gradients, world-space 3D => no stretching on cliffs)
  int octS = dist < 120.0 ? 3 : (dist < 600.0 ? 2 : 1);
  vec4 nS = fbmd3(P * 0.85, octS);               // ~1 m
  vec4 nG = vec4(0.5, 0.0, 0.0, 0.0);
  if (fineW > 0.0) nG = fbmd3(P * 3.4, 2);       // ~0.3 m grain
  vec4 nM = fbmd3(P * 0.075, dist < 2500.0 ? 3 : 2); // ~13 m
  vec4 nL = fbmd3(P * 0.0055, 3);                // ~180 m
  vec4 nX = fbmd3(P * 0.0007 + vec3(40.0, 0.0, 11.0), 2); // km-scale
  float stA = 0.5, stB = 0.5;
  if (dist < 900.0) { stA = stoch_(P.xz, 0.21); stB = stoch_(P.xz + 17.0, 1.9); }

  // --- material weights from vertices, sharpened with noise (height blending)
  vec4 w = vMat;
  float wetBand = 1.0 - smoothstep(0.0, 1.2, h);
  float slopeDetail = 1.0 - smoothstep(0.55, 0.78, Ng.y + (nS.x - 0.5) * 0.2 * fineW);
  w.z = max(w.z, slopeDetail * (1.0 - w.w));
  vec4 hh = vec4(
    w.x + 0.55 * (nM.x - 0.5) + 0.35 * (stB - 0.5) * fineW,
    w.y + 0.60 * (nM.x - 0.5) + 0.45 * (stB - 0.5) * fineW + 0.1,
    w.z + 0.65 * (nS.x - 0.5) * fineW + 0.45 * (nM.x - 0.5),
    w.w + 0.35 * (nM.x - 0.5) + 0.15 * (nS.x - 0.5) * fineW);
  float mx = max(max(hh.x, hh.y), max(hh.z, hh.w));
  vec4 bw = max(hh - (mx - 0.22), 0.0);
  bw *= vec4(step(0.002, w.x), step(0.002, w.y), step(0.002, w.z), step(0.002, w.w));
  bw /= max(bw.x + bw.y + bw.z + bw.w, 1e-4);

  // --- grass: moisture / aspect / altitude biomes, wind shimmer
  float mo = clamp(moist + 0.28 * (nL.x - 0.5) + 0.16 * (nM.x - 0.5) + 0.06 * (stA - 0.5), 0.0, 1.0);
  vec3 gDry = vec3(0.168, 0.136, 0.056);
  vec3 gMid = vec3(0.066, 0.108, 0.024);
  vec3 gLush = vec3(0.028, 0.074, 0.012);
  vec3 gHeath = vec3(0.092, 0.066, 0.046);
  vec3 grass = mix(gDry, gMid, smoothstep(0.18, 0.5, mo));
  grass = mix(grass, gLush, smoothstep(0.5, 0.88, mo));
  float asp = Ng.z * (1.0 - Ng.y) * 5.0;
  grass = mix(grass, gDry * 0.85, clamp(asp, 0.0, 1.0) * 0.4);
  grass *= 0.74 + 0.55 * nX.x;
  grass *= 0.86 + 0.28 * nL.x;
  grass = mix(grass, gHeath, smoothstep(520.0, 1300.0, h) * 0.55 * (0.6 + 0.4 * nM.x));
  grass = mix(grass, vec3(0.1, 0.115, 0.06), smoothstep(1000.0, 1600.0, h) * 0.5);
  grass *= 0.66 + 0.7 * mix(nS.x, stB, 0.5);
  grass *= mix(1.0, 0.5 + 0.95 * nG.x, fineW);
  float blade = 1.0 - smoothstep(3.0, 70.0, dist);
  if (blade > 0.0) grass *= mix(1.0, 0.6 + 0.8 * noise3_(P * vec3(11.0, 5.0, 11.0)), blade * 0.8);
  // wind shimmer: travelling waves of lighter / darker blades
  float shim = sin(dot(P.xz, vec2(0.62, 0.36)) * 0.16 - uTime * 1.5 + nL.x * 7.0) * 0.5 + 0.5;
  shim *= 0.55 + 0.45 * sin(dot(P.xz, vec2(-0.3, 0.9)) * 0.43 - uTime * 2.3 + nM.x * 5.0);
  grass *= 1.0 + 0.16 * (shim - 0.4) * (1.0 - smoothstep(250.0, 3500.0, dist)) * bw.x;
  // forest / canopy tint
  float forest = vEnv.z;
  if (forest > 0.01) {
    float crown = noise2_(P.xz * 0.28) * 0.6 + noise2_(P.xz * 0.9) * 0.4;
    float crown2 = noise2_(P.xz * 0.05);
    vec3 can = mix(vec3(0.018, 0.040, 0.014), vec3(0.046, 0.080, 0.028), mix(crown, crown2, 0.4));
    can = mix(can, vec3(0.06, 0.07, 0.022), smoothstep(0.6, 0.9, nL.x) * 0.5);   // lighter deciduous patches
    can = mix(can, vec3(0.065, 0.045, 0.02), smoothstep(0.72, 0.95, nX.x) * 0.45); // autumn tint
    float conif = smoothstep(500.0, 1100.0, h);
    can = mix(can, vec3(0.014, 0.030, 0.018) * (0.7 + 0.6 * crown), conif);
    vec3 floorC = mix(vec3(0.026, 0.040, 0.013), vec3(0.060, 0.044, 0.024), nS.x);
    floorC = mix(floorC, vec3(0.03, 0.055, 0.016), smoothstep(0.55, 0.8, nM.x));
    floorC *= 0.6 + 0.8 * nG.x * fineW + 0.5 * (1.0 - fineW);
    vec3 forestCol = mix(can, floorC, 1.0 - smoothstep(350.0, 1200.0, dist));
    float cw = smoothstep(0.05, 0.6, forest) * mix(0.8, 0.95, midW);
    grass = mix(grass, forestCol, cw);
  }
  // farmland: rectangular fields aligned with the road lattice, crop rows, hedgerows
  float farm = vEnv.w;
  float fieldId = 0.0;
  // lowland pastures / meadows are divided into the same lattice-aligned field system (hedges, tracks, varied hues)
  float lowland = smoothstep(480.0, 260.0, h) * smoothstep(0.955, 0.985, Ng.y) * (1.0 - smoothstep(0.02, 0.2, urban)) * (1.0 - smoothstep(0.1, 0.5, forest))
                * bw.x * smoothstep(2600.0, 4200.0, length(P.xz)) * (1.0 - riverC);
  farm = max(farm, 0.85 * lowland);
  if (farm > 0.02) {
    vec2 wv = roadWarp_(P.xz);
    vec2 pitch = vec2(${ROAD_PX.toFixed(1)}, ${ROAD_PZ.toFixed(1)});
    vec2 bc = floor(wv / pitch);
    vec2 fl = fract(wv / pitch) * pitch;                  // metres inside the road block
    float hb = hash21_(bc + 3.0);
    float ori = hb > 0.5 ? 1.0 : 0.0;
    float sW = mix(150.0, 430.0, hash21_(bc + 9.0));
    float sOff = hash21_(bc + 19.0) * sW;
    float sCoord = ori > 0.5 ? fl.x : fl.y;
    float lCoord = ori > 0.5 ? fl.y : fl.x;
    float sIdx = floor((sCoord + sOff) / sW);
    float sFr = fract((sCoord + sOff) / sW);
    float pieces = 1.0 + floor(hash21_(vec2(sIdx, hb * 100.0) + bc) * 3.0);
    float lLen = ori > 0.5 ? pitch.y : pitch.x;
    float lIdx = floor(lCoord / lLen * pieces);
    float lFr = fract(lCoord / lLen * pieces);
    float bd = min(min(sFr, 1.0 - sFr) * sW, min(lFr, 1.0 - lFr) * lLen / pieces);
    float fh = hash21_(vec2(sIdx * 1.7, lIdx) + bc * 13.0);
    float fh2 = hash21_(vec2(sIdx * 3.1, lIdx * 1.3) + bc * 7.0 + 31.0);
    float fh3 = hash21_(vec2(sIdx, lIdx * 2.3) + bc * 5.0 + 77.0);
    fieldId = fh;
    vec3 crop;
    float isPlough = 0.0;
    if (fh < 0.11) crop = vec3(0.17, 0.132, 0.054);            // ripe grain
    else if (fh < 0.24) crop = vec3(0.050, 0.108, 0.024);      // young crop
    else if (fh < 0.33) { crop = vec3(0.095, 0.062, 0.038); isPlough = 1.0; }   // ploughed
    else if (fh < 0.52) crop = vec3(0.066, 0.104, 0.028);      // meadow
    else if (fh < 0.60) crop = vec3(0.135, 0.112, 0.056);      // stubble / hay
    else if (fh < 0.65) crop = vec3(0.30, 0.235, 0.025);       // rapeseed bloom
    else if (fh < 0.72) crop = vec3(0.04, 0.08, 0.04);         // dense dark crop
    else if (fh < 0.76) crop = vec3(0.09, 0.075, 0.095);       // fallow / lavender
    else if (fh < 0.88) crop = vec3(0.105, 0.108, 0.036);      // dry olive pasture
    else crop = vec3(0.036, 0.088, 0.016);                     // lush deep pasture
    crop *= vec3(1.0 + 0.16 * (fh2 - 0.5), 1.0, 1.0 - 0.2 * (fh3 - 0.5));
    crop *= 0.86 + 0.28 * fh3;
    float rowCoord = (sCoord + sOff) * (ori > 0.5 ? 1.0 : 1.0);
    float rows = sin((ori > 0.5 ? P.x : P.z) * 7.2 * (0.9 + 0.2 * fh2) + fh2 * 40.0);
    float rowPer = 0.87 / (0.9 + 0.2 * fh2);
    float rowAmp = (1.0 - smoothstep(40.0, 320.0, dist)) * mix(0.16, 0.5, isPlough) * (1.0 - smoothstep(0.12 * rowPer, 0.42 * rowPer, pw));
    crop *= 1.0 + rowAmp * rows;
    // tractor lines (tramlines)
    float tram = 1.0 - smoothstep(0.05, 0.05 + pw, abs(fract((ori > 0.5 ? P.x : P.z) / 24.0) - 0.5) * 24.0 - 11.8);
    crop *= 1.0 - 0.15 * tram * (1.0 - smoothstep(40.0, 400.0, dist)) * (1.0 - isPlough) * (1.0 - smoothstep(0.5, 2.0, pw));
    // machinery stripes (mowing / drilling / ploughing lines), visible out to a km or two
    {
      float wl = (ori > 0.5 ? 1.0 : 1.0) * mix(9.0, 26.0, fh2);
      float across = ori > 0.5 ? P.x : P.z;
      float st = sin(across * 6.2831853 / wl + fh3 * 30.0);
      float aaS = 1.0 - smoothstep(0.1 * wl, 0.45 * wl, pw);
      crop *= 1.0 + (0.07 + 0.07 * isPlough) * st * aaS;
    }
    crop *= 0.82 + 0.36 * mix(nM.x, stA, 0.5);
    crop *= mix(1.0, 0.65 + 0.7 * nG.x, fineW * 0.8);
    float hedge = 1.0 - smoothstep(1.2, 3.4 + 1.6 * nM.x, bd);
    float track = (1.0 - smoothstep(0.4, 1.4, abs(bd - 5.2))) * step(0.72, fh2);
    crop = mix(crop, vec3(0.2, 0.17, 0.12), track * 0.7 * (1.0 - hedge));
    crop = mix(crop, vec3(0.018, 0.040, 0.014) * (0.7 + 0.6 * nS.x), hedge * 0.92);
    grass = mix(grass, crop, smoothstep(0.1, 0.5, farm));
  }
  // airfield lawns: mown grass
  float af = 0.0;
  {
    float afH = 1.0 - smoothstep(180.0, 650.0, length(max(abs(P.xz - vec2(60.0, 0.0)) - vec2(300.0, 1850.0), 0.0)));
    af = afH;
    ${AIRPORT_SPECS.slice(1).map((sp) => `af = max(af, 1.0 - smoothstep(150.0, 500.0, length(max(abs(P.xz - vec2(${F(sp.x)}, ${F(sp.z)})) - vec2(900.0, 900.0), 0.0))));`).join('\n    ')}
  }
  if (af > 0.0) {
    float mowFade = 1.0 - smoothstep(120.0, 700.0, dist);
    float mow = 0.5 + 0.5 * sin(P.z * 0.52 + 2.0 * noise2_(P.xz * 0.01));
    vec3 lawn = mix(vec3(0.036, 0.062, 0.016), vec3(0.052, 0.082, 0.021), mix(0.5, mow, mowFade));
    lawn *= 0.8 + 0.4 * nS.x;
    lawn *= mix(1.0, 0.5 + 0.95 * nG.x, fineW);
    grass = mix(grass, lawn, af * 0.8);
  }

  // dirt / mud / sand
  vec3 dirt = mix(vec3(0.150, 0.100, 0.060), vec3(0.230, 0.165, 0.100), nM.x);
  dirt *= 0.7 + 0.6 * mix(nS.x, stB, 0.5);
  dirt = mix(dirt, vec3(0.19, 0.14, 0.08), smoothstep(0.55, 0.85, nL.x) * 0.5);
  vec3 sand = mix(vec3(0.34, 0.29, 0.20), vec3(0.46, 0.40, 0.29), nM.x);
  sand *= 0.85 + 0.3 * nG.x;
  float sandW = 1.0 - smoothstep(1.0, 6.0, h + 2.0 * nL.x);
  dirt = mix(dirt, sand, sandW);

  // rock with tilted strata, cracks, iron staining and lichen
  float strat = sin((P.y + 0.15 * P.x + 14.0 * nM.x + 40.0 * nL.x) * 0.55) * 0.5 + 0.5;
  strat = smoothstep(0.25, 0.75, strat);
  float strat2 = sin((P.y - 0.1 * P.z + 6.0 * nS.x) * 3.1) * 0.5 + 0.5;
  vec3 rockA = vec3(0.105, 0.095, 0.088);
  vec3 rockB = vec3(0.230, 0.198, 0.165);
  vec3 rock = mix(rockA, rockB, 0.25 * strat + 0.55 * nM.x * nM.x + 0.25 * nS.x);
  rock *= 0.65 + 0.7 * mix(nS.x, nG.x, 0.4 * fineW);
  rock *= 0.92 + 0.12 * strat2 * (1.0 - smoothstep(200.0, 1500.0, dist));
  rock = mix(rock, vec3(0.20, 0.17, 0.14), smoothstep(0.7, 0.9, nX.x) * 0.4);
  rock = mix(rock, vec3(0.10, 0.12, 0.05), smoothstep(0.6, 0.8, nM.x) * (1.0 - smoothstep(1200.0, 1700.0, h)) * 0.35);
  float crack = 1.0 - smoothstep(0.0, 0.05, abs(stB - 0.5));
  rock *= 1.0 - 0.35 * crack * fineW;

  // snow with sparkle
  vec3 snow = mix(vec3(0.46, 0.49, 0.55), vec3(0.62, 0.64, 0.68), nS.x);

  vec3 albedo = grass * bw.x + dirt * bw.y + rock * bw.z + snow * bw.w;
  float rough = 0.88 * bw.x + 0.93 * bw.y + 0.86 * bw.z + 0.55 * bw.w;
  float f0 = 0.035;
  rough = mix(rough, 0.35, sandW * bw.y * wetBand);
  rough += (nM.x - 0.5) * 0.12 + (nG.x - 0.5) * 0.1 * fineW; // roughness variation
  float sparkle = 0.0;
  if (bw.w > 0.05 && dist < 220.0) {
    vec3 cellp = floor(P * 55.0);
    float hs = hash31_(cellp);
    vec3 rn = normalize(vec3(hash31_(cellp + 1.0), hash31_(cellp + 2.0), hash31_(cellp + 3.0)) * 2.0 - 1.0 + vec3(0.0, 1.2, 0.0));
    float glint = pow(max(dot(reflect(-normalize(uSunDir), rn), V), 0.0), 220.0);
    sparkle = step(0.55, hs) * glint * bw.w * (1.0 - smoothstep(60.0, 220.0, dist));
  }

  // --- micro / macro normal detail
  vec3 grad = vec3(0.0);
  float kRock = 0.9 * bw.z + 0.35 * bw.y + 0.22 * bw.x + 0.07 * bw.w;
  grad += nM.yzw * 0.5;
  grad += nS.yzw * 0.18 * fineW;
  grad += nG.yzw * 0.05 * fineW;
  if (dist < 90.0) {
    vec4 nF = fbmd3(P * 11.0, 2);                   // pebble / blade scale micro normal
    grad += nF.yzw * 0.012 * (1.0 - smoothstep(20.0, 90.0, dist)) * (0.5 + bw.y + bw.z);
  }
  vec3 N = bumpNormal_(Ng, grad, 0.55 * kRock * (0.25 + 0.75 * midW) * (1.0 + 2.0 * bw.z * smoothstep(0.6, 1.0, 1.0 - Ng.y)));

  // underwater / shoreline
  if (h < 0.5) {
    float wet = 1.0 - smoothstep(-0.2, 0.5, h);
    albedo *= 1.0 - 0.45 * wet;
    rough = mix(rough, 0.3, wet);
    vec3 seabed = mix(vec3(0.30, 0.27, 0.20), vec3(0.08, 0.10, 0.10), smoothstep(0.0, 25.0, -h));
    albedo = mix(albedo, seabed * (0.7 + 0.6 * nM.x), (1.0 - smoothstep(-1.0, 0.0, h)));
    float uw = 1.0 - smoothstep(-0.6, 0.0, h);
    albedo *= mix(vec3(1.0), vec3(0.55, 0.85, 0.9) * exp(-max(-h, 0.0) * 0.06), uw);
    rough = mix(rough, 0.95, uw);
    f0 = mix(f0, 0.0, uw);
  }
  // wet shore band (swash zone) just above sea level
  albedo *= 1.0 - 0.3 * (1.0 - smoothstep(0.4, 2.2, h)) * smoothstep(-0.5, 0.5, h);

  Surf s;
  s.albedo = albedo; s.rough = rough; s.f0 = f0; s.emis = vec3(0.0); s.wet = 0.0; s.bump = 0.0;

  // --- rural road lattice + urban streets
  float roadMask = airportRoadMask_(P.xz) * (1.0 - smoothstep(0.55, 0.9, bw.z + bw.w)) * smoothstep(2.0, 6.0, h) * (1.0 - smoothstep(0.1, 0.45, urban)) * smoothstep(0.9, 0.975, Ng.y);
  float roadCov = 0.0;
  if (roadMask > 0.001 && dist < 60000.0) roadCov = roadsRural_(P.xz, pw, dist, roadMask, s);
  float streetCov = 0.0;
  if (urban > 0.02) urbanGround_(P.xz, urban, core, pw, dist, s, streetCov);

  // --- river water (open channel): glossy sky reflection + flowing ripples
  float riverW = 0.0;
  if (riverC > 0.12 && h > 0.6) {
    float edgeN = noise2_(P.xz * 0.35) * 0.06 + noise2_(P.xz * 1.3) * 0.03;
    riverW = smoothstep(0.40, 0.52, riverC + edgeN);
    float bankWet = smoothstep(0.12, 0.4, riverC) * (1.0 - riverW);
    s.albedo *= 1.0 - 0.45 * bankWet;
    s.rough = mix(s.rough, 0.45, bankWet);
    if (riverW > 0.001) {
      vec2 fl = vFlow.xy;
      float fl_l = length(fl);
      vec2 fdir = fl_l > 0.05 ? fl / fl_l : vec2(0.7, 0.2);
      vec2 flowOff = fdir * uTime * 1.2;
      vec4 r1 = noised3(vec3(P.xz * 0.45 - flowOff, uTime * 0.2));
      vec4 r2 = noised3(vec3(P.xz * 1.6 - flowOff * 1.6, uTime * 0.35 + 5.0));
      vec3 Nw = normalize(vec3(-(r1.y * 0.09 + r2.y * 0.04) * fineW, 1.0, -(r1.w * 0.09 + r2.w * 0.04) * fineW));
      N = normalize(mix(Nw, vec3(0.0, 1.0, 0.0), smoothstep(800.0, 6000.0, dist) * 0.8));
      vec3 body = mix(vec3(0.035, 0.09, 0.075), vec3(0.015, 0.045, 0.05), smoothstep(0.55, 1.0, riverC));
      body *= (skyAmbient_(vec3(0.0, 1.0, 0.0)) * 0.9 + uSunColor * 0.2 * max(uSunDir.y, 0.0)) * 1.0;
      float NVw = max(dot(N, V), 1e-3);
      float Fw = 0.02 + 0.98 * pow(1.0 - NVw, 5.0);
      vec3 R = reflect(-V, N); R.y = abs(R.y);
      vec3 refl = mix(skyHorizon_(), uSkyColor * 1.5, pow(clamp(R.y, 0.0, 1.0), 0.45));
      float sdv = max(dot(R, normalize(uSunDir)), 0.0);
      refl += uSunColor * (0.04 * pow(sdv, 8.0) + 0.6 * pow(sdv, 300.0));
      vec3 wcol = body * (1.0 - Fw) + refl * Fw;
      float foam = (1.0 - smoothstep(0.52, 0.62, riverC)) * smoothstep(0.55, 0.75, noise2_(P.xz * 1.8 - flowOff * 0.5)) * 0.6;
      wcol = mix(wcol, vec3(0.7, 0.72, 0.74) * (skyAmbient_(vec3(0.0, 1.0, 0.0)) * 0.7 + uSunColor * 0.2 * max(dot(N, uSunDir), 0.0)), foam);
      s.albedo = mix(s.albedo, vec3(0.0), riverW);
      s.emis = mix(s.emis, vec3(0.0), riverW) + wcol * riverW;
      s.rough = mix(s.rough, 0.05, riverW);
      s.f0 = mix(s.f0, 0.0, riverW);
    }
  }

  // --- airfields (pavement + markings flush with the ground; override everything below)
  float pave, shoulder;
  airfields_(P.xz, pw, s, pave, shoulder);
  albedo = s.albedo; rough = s.rough; f0 = s.f0;
  N = normalize(mix(N, vec3(0.0, 1.0, 0.0), max(pave, max(streetCov * 0.8, roadCov * 0.8))));

  // --- wetness (rain): darker, glossier, puddles on flat ground
  if (wetG > 0.001) {
    float wetK = wetG * (0.55 + 0.45 * (1.0 - bw.w));
    albedo *= mix(1.0, 0.58, wetK);
    rough = mix(rough, rough * 0.35 + 0.04, wetK * (0.5 + 0.5 * max(s.wet, 0.4)));
    float flatN = smoothstep(0.996, 0.9995, Ng.y);
    float pud = wetG * flatN * smoothstep(0.62, 0.78, nM.x * 0.7 + nS.x * 0.3) * (1.0 - smoothstep(300.0, 1500.0, dist)) * (0.35 + 0.65 * (1.0 - bw.x));
    pud = max(pud, wetG * max(pave, streetCov) * flatN * smoothstep(0.7, 0.95, noise2_(P.xz * 0.12)) * 0.8);
    albedo = mix(albedo, albedo * 0.5, pud);
    rough = mix(rough, 0.03, pud);
    f0 = mix(f0, 0.025, pud);
    vec4 rp = noised3(vec3(P.xz * 3.0, uTime * 2.0));
    N = normalize(mix(N, normalize(vec3(rp.y * 0.03, 1.0, rp.w * 0.03)), pud * (1.0 - smoothstep(40.0, 200.0, dist))));
  }

  // --- lighting
  float occ = vOcc * (0.82 + 0.35 * nM.x) * mix(1.0, 0.75 + 0.5 * nS.x, 0.5 * fineW);
  occ *= 1.0 - 0.35 * forest;
  float grassSheen = pow(1.0 - max(dot(N, V), 0.0), 3.0) * bw.x * (1.0 - pave) * 0.35;
  float selfSh = horizonShadow_();
  float shadow = min(min(sunShadow_(), cloudShadow_(P.xz)), selfSh);
  vec3 col = shadePBR_(albedo, N, V, rough, f0, occ, shadow, 0.0);
  col += uSunColor * albedo * grassSheen * max(dot(Ng, uSunDir) + 0.2, 0.0) * 0.5 * selfSh;
  col += uSunColor * sparkle * shadow * 2.0;
  col += s.emis;

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

export function createTerrainMaterial(u: WorldUniforms): THREE.ShaderMaterial {
  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, THREE.UniformsLib.lights]);
  Object.assign(uniforms, sharedUniforms(u), { uSplitK: { value: SPLIT_K } });
  return new THREE.ShaderMaterial({
    name: 'TerrainMaterial',
    vertexShader: vert,
    fragmentShader: frag,
    uniforms,
    fog: true,
    lights: true, // only to receive the key light's shadow map (aircraft shadow on the ground)
    side: THREE.DoubleSide,
  });
}
