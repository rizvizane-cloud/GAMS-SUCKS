/**
 * Terrain material: slope/altitude based blending of procedural grass / dirt / rock / snow with
 * 3D (triplanar-free) detail noise, analytic bump normals, procedural farmland, forest canopy tint,
 * airfield pavement + markings drawn analytically (so the runway is perfectly flush and never z-fights),
 * hemisphere + sun PBR-ish lighting and THREE fog.
 */
import * as THREE from 'three';
import { GLSL_LIGHT_UNIFORMS, GLSL_NOISE, GLSL_LIGHTING, GLSL_SHADOW_FRAG, GLSL_SHADOW_VERT, GLSL_SHADOW_VERT_PARS } from './glslCommon';
import { airportSdfGlsl, RUNWAY_HALF_LEN, RUNWAY_HALF_W } from './airportLayout';
import { sharedUniforms, type WorldUniforms } from './uniforms';

export const SPLIT_K = 2.0;
const F = (n: number) => (Number.isInteger(n) ? n.toFixed(1) : String(n));

const vert = /* glsl */ `
attribute vec4 aMat;
attribute vec4 aEnv;   // morph dy, lod size, forest, farm
attribute vec2 aMisc;  // skirt drop, occlusion
uniform float uSplitK;
uniform vec3 uOffset;
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying vec4 vMat;
varying vec4 vEnv;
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
  vOcc = aMisc.y;
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
  #include <logdepthbuf_vertex>
  ${GLSL_SHADOW_VERT}
}
`;

const frag = /* glsl */ `
#include <common>
${GLSL_LIGHT_UNIFORMS}
${GLSL_NOISE}
${GLSL_LIGHTING}
${airportSdfGlsl()}
${GLSL_SHADOW_FRAG}
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying vec4 vMat;
varying vec4 vEnv;
varying float vOcc;
#include <fog_pars_fragment>
#include <logdepthbuf_pars_fragment>

// ---- blocky runway numerals (own stroke font): 7 segment masks -------------------------------
const int SEG_MASK[10] = int[10](63, 6, 91, 79, 102, 109, 125, 7, 127, 111);
float boxCov_(vec2 g, vec2 lo, vec2 hi, float pw){
  vec2 c = clamp((min(g - lo, hi - g)) / pw + 0.5, 0.0, 1.0);
  return c.x * c.y;
}
// glyph cell: x in [0,4], y in [0,10] metres; stroke 1.3 m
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
// two-digit number, origin at the centre of the baseline; g in metres (x right, y up)
float number2_(vec2 g, int d0, int d1, float pw){
  float c = 0.0;
  c = max(c, glyph_(g - vec2(-5.1, 0.0), d0, pw));
  c = max(c, glyph_(g - vec2(1.1, 0.0), d1, pw));
  return c;
}
float stripe_(float v, float lo, float hi, float pw){ return clamp(min(v - lo, hi - v) / pw + 0.5, 0.0, 1.0); }

struct Surf { vec3 albedo; float rough; float f0; float bump; };

// returns paint coverage and modifies surface. p: world xz
void airfield_(vec2 p, float pw, inout Surf s, out float pave, out float shoulder){
  pave = 0.0; shoulder = 0.0;
  if (p.x < -70.0 || p.x > 270.0 || abs(p.y) > 810.0) return;
  float sd = airportSDF(p);
  pave = 1.0 - smoothstep(-pw, pw, sd);
  shoulder = (1.0 - smoothstep(0.0, 5.0, sd)) * (1.0 - pave);
  if (pave <= 0.0 && shoulder <= 0.0) return;
  vec3 P3 = vec3(p.x, 0.0, p.y);
  // asphalt
  float g1 = noise2_(p * 1.7);
  float g2 = noise2_(p * 9.0);
  float g3 = fbm2_(p * 0.06, 3);
  vec3 asphalt = mix(vec3(0.036, 0.037, 0.040), vec3(0.075, 0.075, 0.078), g3 * 0.8 + 0.1);
  asphalt *= 0.82 + 0.3 * g1 + 0.2 * g2;
  float camD = length(p - (cameraPosition.xz - uOffset.xz));
  if (camD < 80.0) asphalt *= 1.0 + (1.0 - smoothstep(5.0, 80.0, camD)) * (0.5 * (noise2_(p * 47.0) - 0.5) + 0.35 * (noise2_(p * 131.0) - 0.5));
  // repair patches (rectangular, lighter/darker)
  vec2 cell = floor(p / vec2(11.0, 37.0));
  float ph = hash21_(cell);
  if (ph > 0.86) asphalt *= 0.78 + 0.5 * hash21_(cell + 3.0);
  // hairline cracks
  float cr = abs(noise2_(p * 1.9 + 4.0) - 0.5);
  asphalt *= 1.0 - 0.18 * (1.0 - smoothstep(0.0, 0.006, cr)) * (1.0 - smoothstep(10.0, 60.0, length(p - (cameraPosition.xz - uOffset.xz))));
  // runway-local coords
  float u = p.x;
  float v = p.y;
  bool onRwy = abs(u) < ${F(RUNWAY_HALF_W + 0.9)} && abs(v) < ${F(RUNWAY_HALF_LEN + 3)};
  float paint = 0.0;
  vec3 paintCol = vec3(0.62, 0.62, 0.60);
  if (onRwy) {
    float d = ${F(RUNWAY_HALF_LEN)} - abs(v);        // distance from the nearest threshold
    float au = abs(u);
    float lw = max(pw, 0.001);
    // rubber deposits in the touchdown zones + wheel tracks
    float rub = smoothstep(40.0, 90.0, d) * (1.0 - smoothstep(330.0, 520.0, d));
    rub *= (1.0 - smoothstep(0.0, 4.5, au)) * (0.35 + 0.65 * noise2_(vec2(u * 0.8, v * 0.09)));
    asphalt *= 1.0 - 0.45 * rub;
    asphalt *= 1.0 - 0.15 * (1.0 - smoothstep(0.0, 0.8, abs(au - 2.2))) * smoothstep(20.0, 120.0, d) ;
    // edge lines
    float e = stripe_(au, 14.1, 14.55, pw);
    if (d > 0.0) paint = max(paint, e * clamp(0.4 / lw, 0.0, 1.0));
    // centreline dashes
    float dm = mod(d - 36.0, 50.0);
    float dash = stripe_(dm, 0.0, 30.0, pw) * stripe_(u, -0.3, 0.3, pw) * step(36.0, d);
    paint = max(paint, dash * clamp(0.6 / lw, 0.0, 1.0));
    // threshold bars (8 stripes), pitch 3.1 m
    float tb = 0.0;
    float uu = abs(u) - 0.9;
    if (uu > 0.0) {
      float k = floor(uu / 3.1);
      float lu = uu - k * 3.1;
      if (k < 4.0) tb = stripe_(lu, 0.0, 1.7, pw) * stripe_(d, 5.0, 35.0, pw);
    }
    paint = max(paint, tb);
    // designators: south end faces north (reads "36"), north end reads "18"
    vec2 gl;
    if (v > 0.0) gl = vec2(u, d - 44.0);
    else gl = vec2(-u, d - 44.0);
    float num = (v > 0.0) ? number2_(gl, 3, 6, pw) : number2_(gl, 1, 8, pw);
    paint = max(paint, num);
    // aiming point + touchdown zone bars
    float bars = 0.0;
    bars = max(bars, stripe_(au, 5.2, 8.8, pw) * stripe_(d, 300.0, 345.0, pw));
    bars = max(bars, stripe_(d, 150.0, 172.0, pw) * (stripe_(au, 5.0, 6.8, pw) + stripe_(au, 8.0, 9.8, pw) + stripe_(au, 11.0, 12.8, pw)));
    bars = max(bars, stripe_(d, 450.0, 472.0, pw) * (stripe_(au, 5.0, 6.8, pw) + stripe_(au, 8.0, 9.8, pw)));
    bars = max(bars, stripe_(d, 600.0, 622.0, pw) * stripe_(au, 5.0, 6.8, pw));
    paint = max(paint, min(bars, 1.0));
    // worn paint
    float wear = 0.65 + 0.35 * noise2_(p * 2.3);
    paint *= wear;
  }
  // taxiway / apron markings (yellow) outside the runway proper
  vec3 yellow = vec3(0.52, 0.38, 0.03);
  float ypaint = 0.0;
  if (!onRwy || abs(u) > 15.4) {
    float lw = max(pw, 0.001);
    // pavement edge lines along the SDF
    float el = stripe_(-sd, 0.75, 1.0, pw);
    // taxiway centrelines
    float cl = stripe_(u, 59.88, 60.12, pw) * step(abs(v), 700.0);
    float cz = 0.0;
    float zc[4] = float[4](-690.0, -250.0, 250.0, 690.0);
    for (int i = 0; i < 4; i++) cz = max(cz, stripe_(v, zc[i] - 0.12, zc[i] + 0.12, pw) * step(16.0, u) * step(u, 60.0));
    // apron stand lines
    float st = 0.0;
    vec2 ap = p - vec2(135.0, 320.0);
    if (abs(ap.x) < 70.0 && abs(ap.y) < 110.0) {
      float pz = mod(ap.y + 110.0, 36.0);
      st = max(st, stripe_(pz, 0.0, 0.18, pw) * step(abs(ap.x + 15.0), 52.0));
      st = max(st, stripe_(ap.x, 25.0, 25.18, pw) * step(abs(ap.y), 100.0));
    }
    ypaint = max(max(el * 0.9, cl), max(cz, st));
    ypaint *= clamp(0.35 / lw, 0.0, 1.0) * (0.7 + 0.3 * noise2_(p * 2.9));
  }
  // composite
  vec3 pc = asphalt;
  pc = mix(pc, paintCol, paint);
  pc = mix(pc, yellow, ypaint);
  // gravel shoulder
  vec3 gravel = mix(vec3(0.15, 0.13, 0.10), vec3(0.09, 0.10, 0.04), noise2_(p * 0.7));
  s.albedo = mix(s.albedo, gravel, shoulder * 0.7);
  s.albedo = mix(s.albedo, pc, pave);
  s.rough = mix(s.rough, mix(0.88, 0.62, paint), pave);
  s.f0 = mix(s.f0, 0.045, pave);
  s.bump = mix(s.bump, 0.02, pave);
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

  // --- material weights from vertices, sharpened with noise (height blending)
  vec4 w = vMat;
  float wetBand = 1.0 - smoothstep(0.0, 1.2, h);
  float slopeDetail = 1.0 - smoothstep(0.55, 0.78, Ng.y + (nS.x - 0.5) * 0.2 * fineW);
  w.z = max(w.z, slopeDetail * (1.0 - w.w));
  vec4 hh = vec4(
    w.x + 0.55 * (nM.x - 0.5) + 0.35 * (nS.x - 0.5) * fineW,
    w.y + 0.60 * (nM.x - 0.5) + 0.45 * (nS.x - 0.5) * fineW + 0.1,
    w.z + 0.65 * (nS.x - 0.5) * fineW + 0.45 * (nM.x - 0.5),
    w.w + 0.35 * (nM.x - 0.5) + 0.15 * (nS.x - 0.5) * fineW);
  float mx = max(max(hh.x, hh.y), max(hh.z, hh.w));
  vec4 bw = max(hh - (mx - 0.22), 0.0);
  bw *= vec4(step(0.002, w.x), step(0.002, w.y), step(0.002, w.z), step(0.002, w.w));
  bw /= max(bw.x + bw.y + bw.z + bw.w, 1e-4);

  // --- per material albedo
  // grass
  vec3 gA = vec3(0.028, 0.058, 0.012);
  vec3 gB = vec3(0.082, 0.120, 0.026);
  vec3 gDry = vec3(0.170, 0.138, 0.054);
  vec3 grass = mix(gA, gB, smoothstep(0.25, 0.75, nM.x * 0.65 + nL.x * 0.5));
  grass = mix(grass, gDry, smoothstep(0.5, 0.85, nL.x * 0.6 + nX.x * 0.5) * 0.75);
  grass *= 0.8 + 0.4 * nX.x;
  grass = mix(grass, vec3(0.11, 0.115, 0.055), smoothstep(600.0, 1500.0, h) * 0.7);
  grass *= 0.66 + 0.7 * nS.x;
  grass *= mix(1.0, 0.5 + 0.95 * nG.x, fineW);
  float blade = 1.0 - smoothstep(3.0, 70.0, dist);
  if (blade > 0.0) grass *= mix(1.0, 0.6 + 0.8 * noise3_(P * vec3(11.0, 5.0, 11.0)), blade * 0.8);
  // forest / canopy tint (terrain under distant forest shows a dark mottled canopy)
  float forest = vEnv.z;
  if (forest > 0.01) {
    float crown = noise2_(P.xz * 0.28) * 0.6 + noise2_(P.xz * 0.9) * 0.4;
    float crown2 = noise2_(P.xz * 0.05);
    vec3 can = mix(vec3(0.018, 0.040, 0.014), vec3(0.046, 0.080, 0.028), mix(crown, crown2, 0.4));
    float conif = smoothstep(500.0, 1100.0, h);
    can = mix(can, vec3(0.014, 0.030, 0.018) * (0.7 + 0.6 * crown), conif);
    // near the ground the canopy is the instanced trees; the floor is dark leaf litter with grass patches
    vec3 floorC = mix(vec3(0.026, 0.040, 0.013), vec3(0.060, 0.044, 0.024), nS.x);
    floorC = mix(floorC, vec3(0.03, 0.055, 0.016), smoothstep(0.55, 0.8, nM.x));
    floorC *= 0.6 + 0.8 * nG.x * fineW + 0.5 * (1.0 - fineW);
    vec3 forestCol = mix(can, floorC, 1.0 - smoothstep(350.0, 1200.0, dist));
    float cw = smoothstep(0.05, 0.6, forest) * mix(0.8, 0.95, midW);
    grass = mix(grass, forestCol, cw);
  }
  // farmland patchwork: irregular Voronoi fields, subtle colours, hedgerows, crop rows
  float farm = vEnv.w;
  if (farm > 0.02) {
    vec2 q = P.xz + 140.0 * vec2(noise2_(P.xz * 0.0021), noise2_(P.xz * 0.0021 + 9.0)) + 35.0 * vec2(noise2_(P.xz * 0.011), noise2_(P.xz * 0.011 + 4.0));
    vec2 fq = q / 300.0;
    vec2 fip = floor(fq);
    vec2 ffp = fq - fip;
    float d1 = 9.0, d2 = 9.0;
    vec2 bestId = fip;
    for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 o = hash22_(fip + g);
      vec2 r = g + 0.1 + o * 0.8 - ffp;
      float dd = dot(r, r);
      if (dd < d1) { d2 = d1; d1 = dd; bestId = fip + g; } else if (dd < d2) { d2 = dd; }
    }
    float borderM = (sqrt(d2) - sqrt(d1)) * 0.5 * 300.0;
    float fh = hash21_(bestId);
    float fh2 = hash21_(bestId + 17.0);
    float fh3 = hash21_(bestId + 53.0);
    vec3 crop;
    if (fh < 0.18) crop = vec3(0.150, 0.118, 0.050);        // ripe grain
    else if (fh < 0.42) crop = vec3(0.050, 0.100, 0.024);   // young crop
    else if (fh < 0.55) crop = vec3(0.085, 0.058, 0.036);   // ploughed
    else if (fh < 0.82) crop = vec3(0.060, 0.098, 0.028);   // meadow
    else crop = vec3(0.125, 0.108, 0.054);                  // stubble
    crop *= 0.88 + 0.24 * fh3;
    float ang = fh2 * 3.14159;
    float rows = sin(dot(P.xz, vec2(cos(ang), sin(ang))) * 8.4);
    float isPlough = (fh > 0.42 && fh < 0.55) ? 1.0 : 0.0;
    float rowAmp = (1.0 - smoothstep(40.0, 260.0, dist)) * mix(0.16, 0.45, isPlough);
    crop *= 1.0 + rowAmp * rows;
    crop *= 0.8 + 0.4 * nM.x;
    crop *= mix(1.0, 0.65 + 0.7 * nG.x, fineW * 0.8);
    float hedge = 1.0 - smoothstep(0.6, 2.6, borderM);
    crop = mix(crop, vec3(0.020, 0.042, 0.015) * (0.7 + 0.6 * nS.x), hedge * 0.9);
    grass = mix(grass, crop, smoothstep(0.1, 0.5, farm));
  }
  // airfield: mown grass
  float af = 1.0 - smoothstep(220.0, 650.0, length(max(abs(P.xz - vec2(60.0, 0.0)) - vec2(60.0, 690.0), 0.0)));
  if (af > 0.0) {
    float mowFade = 1.0 - smoothstep(120.0, 700.0, dist);
    float mow = 0.5 + 0.5 * sin(P.z * 0.52 + 2.0 * noise2_(P.xz * 0.01));
    vec3 lawn = mix(vec3(0.036, 0.062, 0.016), vec3(0.052, 0.082, 0.021), mix(0.5, mow, mowFade));
    lawn *= 0.8 + 0.4 * nS.x;
    lawn *= mix(1.0, 0.5 + 0.95 * nG.x, fineW);
    grass = mix(grass, lawn, af * 0.8);
  }

  // dirt / sand
  vec3 dirt = mix(vec3(0.150, 0.100, 0.060), vec3(0.230, 0.165, 0.100), nM.x);
  dirt *= 0.7 + 0.6 * nS.x;
  vec3 sand = mix(vec3(0.34, 0.29, 0.20), vec3(0.46, 0.40, 0.29), nM.x);
  sand *= 0.85 + 0.3 * nG.x;
  float sandW = 1.0 - smoothstep(1.0, 6.0, h + 2.0 * nL.x);
  dirt = mix(dirt, sand, sandW);

  // rock with strata
  float strat = sin((P.y + 14.0 * nM.x + 40.0 * nL.x) * 0.55) * 0.5 + 0.5;
  strat = smoothstep(0.25, 0.75, strat);
  vec3 rockA = vec3(0.105, 0.095, 0.088);
  vec3 rockB = vec3(0.230, 0.198, 0.165);
  vec3 rock = mix(rockA, rockB, 0.25 * strat + 0.55 * nM.x * nM.x + 0.25 * nS.x);
  rock *= 0.65 + 0.7 * mix(nS.x, nG.x, 0.4 * fineW);
  rock = mix(rock, vec3(0.20, 0.17, 0.14), smoothstep(0.7, 0.9, nX.x) * 0.4); // iron-stained zones
  // lichen
  rock = mix(rock, vec3(0.10, 0.12, 0.05), smoothstep(0.6, 0.8, nM.x) * (1.0 - smoothstep(1200.0, 1700.0, h)) * 0.35);

  // snow
  vec3 snow = mix(vec3(0.46, 0.49, 0.55), vec3(0.62, 0.64, 0.68), nS.x);

  vec3 albedo = grass * bw.x + dirt * bw.y + rock * bw.z + snow * bw.w;
  float rough = 0.88 * bw.x + 0.93 * bw.y + 0.86 * bw.z + 0.55 * bw.w;
  float f0 = 0.035;
  rough = mix(rough, 0.35, sandW * bw.y * wetBand);

  // --- bump normal: stronger on rock, subtle on snow/grass; fades with distance
  vec3 grad = vec3(0.0);
  float bumpAmt = 0.0;
  float kRock = 0.9 * bw.z + 0.35 * bw.y + 0.22 * bw.x + 0.07 * bw.w;
  grad += nM.yzw * 0.5;
  grad += nS.yzw * 0.18 * fineW;
  grad += nG.yzw * 0.05 * fineW;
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

  Surf s;
  s.albedo = albedo; s.rough = rough; s.f0 = f0; s.bump = 0.0;
  float pave, shoulder;
  airfield_(P.xz, pw, s, pave, shoulder);
  albedo = s.albedo; rough = s.rough; f0 = s.f0;
  N = normalize(mix(N, vec3(0.0, 1.0, 0.0), pave));

  // snow sparkle / wetness tweak for lighting
  float occ = vOcc * (0.82 + 0.35 * nM.x) * mix(1.0, 0.75 + 0.5 * nS.x, 0.5 * fineW);
  occ *= 1.0 - 0.35 * forest;
  float grassSheen = pow(1.0 - max(dot(N, V), 0.0), 3.0) * bw.x * (1.0 - pave) * 0.35;
  float shadow = min(sunShadow_(), cloudShadow_(P.xz));
  vec3 col = shadePBR_(albedo, N, V, rough, f0, occ, shadow, 0.0);
  col += uSunColor * albedo * grassSheen * max(dot(Ng, uSunDir) + 0.2, 0.0) * 0.5;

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
