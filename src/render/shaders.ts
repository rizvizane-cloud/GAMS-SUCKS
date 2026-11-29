/**
 * Hand-written GLSL (all original) for the sky dome. Shared noise helpers live in NOISE_GLSL.
 * Atmosphere constants are injected from atmosphere.ts so the CPU and GPU models can never drift apart.
 */
import { ATMO } from './atmosphere';

const f = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : v.toExponential(6).replace(/e\+?/, 'e'));
const v3 = (a: number[]) => `vec3(${a.map(f).join(', ')})`;

export const ATMO_CONSTS_GLSL = /* glsl */ `
const float RE = ${f(ATMO.RE)};
const float RTOP = ${f(ATMO.RE + ATMO.TOP)};
const vec3 BETA_R = ${v3(ATMO.betaR)};
const float H_R = ${f(ATMO.HR)};
const float BETA_M = ${f(ATMO.betaM)};
const float BETA_M_EXT = ${f(ATMO.betaMext)};
const float H_M = ${f(ATMO.HM)};
const float MIE_G = ${f(ATMO.g)};
const vec3 BETA_O = ${v3(ATMO.betaO)};
const float OZONE_C = ${f(ATMO.ozoneCenter)};
const float OZONE_W = ${f(ATMO.ozoneHalfWidth)};
const float SUN_E = ${f(ATMO.sunE)};
const vec3 GROUND_ALBEDO = ${v3(ATMO.groundAlbedo)};
const float PI = 3.14159265359;
`;

/** Value-noise / fbm / hashing toolkit, original implementations. */
export const NOISE_GLSL = /* glsl */ `
float h11(float p){ p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
float h21(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float h31(vec3 p){ p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
vec3 h33(vec3 p){ p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }
float vnoise2(vec2 p){
  vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1,0)), u.x), mix(h21(i + vec2(0,1)), h21(i + vec2(1,1)), u.x), u.y);
}
float vnoise3(vec3 p){
  vec3 i = floor(p), f = fract(p); vec3 u = f * f * (3.0 - 2.0 * f);
  float a = mix(mix(h31(i), h31(i + vec3(1,0,0)), u.x), mix(h31(i + vec3(0,1,0)), h31(i + vec3(1,1,0)), u.x), u.y);
  float b = mix(mix(h31(i + vec3(0,0,1)), h31(i + vec3(1,0,1)), u.x), mix(h31(i + vec3(0,1,1)), h31(i + vec3(1,1,1)), u.x), u.y);
  return mix(a, b, u.z);
}
float fbm2(vec2 p, int oct){
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 6; i++){ if (i >= oct) break; s += a * vnoise2(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p; a *= 0.5; }
  return s;
}
float fbm3(vec3 p, int oct){
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 6; i++){ if (i >= oct) break; s += a * vnoise3(p); p = p * 2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; }
  return s;
}
`;

export const SKY_VERT = /* glsl */ `
varying vec3 vDir;
uniform float uReversed;
void main(){
  vDir = position;
  gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
  // Put the dome exactly on the far plane: depth 0 with reversed-Z, depth 1 otherwise. With depthFunc LessEqual (mapped to
  // GreaterEqual by three in reversed mode) it passes only where nothing nearer was drawn.
  gl_Position.z = mix(gl_Position.w, 0.0, uReversed);
}
`;

export const SKY_FRAG = /* glsl */ `
precision highp float;
varying vec3 vDir;
uniform vec3 uSunDir;
uniform vec3 uMoonDir;
uniform float uCamH;          // camera altitude MSL (m), >= 1
uniform vec3 uSkyIrr;         // sky irradiance at the ground, for the ground-bounce term
uniform vec3 uCirrusSun;      // sun colour at cirrus altitude
uniform float uCirrusCover;   // 0..1
uniform vec2 uCamXZ;
uniform vec2 uWind;           // cirrus drift (units of noise space per second * time already folded in)
uniform float uNight;         // 0..1
uniform float uSunDisc;       // 1 normally, 0 when rendering the environment map
uniform mat3 uStarRot;
uniform float uTime;
uniform float uMoonE;
${ATMO_CONSTS_GLSL}
${NOISE_GLSL}

vec2 raySphere(float r, float mu, float R){
  float b = r * mu; float c = (r - R) * (r + R); float d = b * b - c;
  if (d < 0.0) return vec2(1e20, -1e20);
  float s = sqrt(d); return vec2(-b - s, -b + s);
}
float ozoneD(float h){ return max(0.0, 1.0 - abs(h - OZONE_C) / OZONE_W); }
float phaseR(float mu){ return (3.0 / (16.0 * PI)) * (1.0 + mu * mu) * 0.65 + 0.35 / (4.0 * PI); }
float phaseM(float mu){ float g2 = MIE_G * MIE_G; return (1.0 / (4.0 * PI)) * (1.0 - g2) / pow(1.0 + g2 - 2.0 * MIE_G * mu, 1.5); }

// Optical depth (extinction) from radius r along cos-zenith mu for 'len' metres.
vec3 opticalDepth(float r, float mu, float len, const int n){
  float odR = 0.0, odM = 0.0, odO = 0.0; float dt = len / float(n);
  for (int i = 0; i < 8; i++){
    if (i >= n) break;
    float t = (float(i) + 0.5) * dt;
    float rp = sqrt(r * r + t * t + 2.0 * r * t * mu); float h = rp - RE;
    odR += exp(-h / H_R) * dt; odM += exp(-h / H_M) * dt; odO += ozoneD(h) * dt;
  }
  return BETA_R * odR + BETA_M_EXT * odM + BETA_O * odO;
}

// Single-scattering integral along the view ray. Returns in-scattered radiance; T = view transmittance.
vec3 atmosphere(vec3 rd, vec3 sun, out vec3 T, out bool hitGround){
  float r0 = RE + uCamH;
  float mu = rd.y;
  vec2 ta = raySphere(r0, mu, RTOP);
  float tmax = max(ta.y, 0.0);
  vec2 tg = raySphere(r0, mu, RE);
  hitGround = tg.x > 0.0 && tg.x < 1e19;
  if (hitGround) tmax = tg.x;
  float muS = dot(rd, sun);
  float pR = phaseR(muS), pM = phaseM(muS);
  float odR = 0.0, odM = 0.0, odO = 0.0;
  vec3 sR = vec3(0.0), sM = vec3(0.0);
  const int NV = 16;
  float jit = 0.5; // deterministic; stable sky
  for (int i = 0; i < NV; i++){
    float s = (float(i) + jit) / float(NV);
    float t = tmax * s * s; float dt = tmax * 2.0 * s / float(NV);
    float rp = sqrt(r0 * r0 + t * t + 2.0 * r0 * t * mu); float hp = rp - RE;
    float dR = exp(-hp / H_R) * dt, dM = exp(-hp / H_M) * dt, dO = ozoneD(hp) * dt;
    odR += dR; odM += dM; odO += dO;
    float muL = (r0 * sun.y + t * muS) / rp;
    vec2 lg = raySphere(rp, muL, RE);
    if (lg.x > 0.0 && lg.x < 1e19) continue;       // sample is inside the planet's shadow
    vec2 la = raySphere(rp, muL, RTOP);
    vec3 lod = opticalDepth(rp, muL, max(la.y, 0.0), 6);
    vec3 tau = BETA_R * odR + BETA_M_EXT * odM + BETA_O * odO + lod;
    vec3 a = exp(-tau);
    sR += dR * a; sM += dM * a;
  }
  T = exp(-(BETA_R * odR + BETA_M_EXT * odM + BETA_O * odO));
  vec3 L = SUN_E * (sR * BETA_R * pR + sM * BETA_M * pM);
  if (hitGround){
    float rg = RE + 0.0; float tgp = tg.x;
    float rpg = sqrt(r0 * r0 + tgp * tgp + 2.0 * r0 * tgp * mu);
    float muN = (r0 * sun.y + tgp * muS) / rpg;           // sun cosine at the ground point
    vec2 lg2 = raySphere(rpg, muN, RTOP);
    vec3 Tl = exp(-opticalDepth(rpg, muN, max(lg2.y, 0.0), 8));
    float sunVis = smoothstep(-0.02, 0.02, muN);
    vec3 E = SUN_E * Tl * max(muN, 0.0) * sunVis + uSkyIrr;
    L += T * GROUND_ALBEDO * E / PI;
  }
  return L;
}

vec3 stars(vec3 d, float pix){
  vec3 sd = uStarRot * d;
  vec3 col = vec3(0.0);
  // two star layers; sparse bright + dense faint
  for (int layer = 0; layer < 2; layer++){
    float sc = layer == 0 ? 42.0 : 115.0;
    vec3 p = sd * sc; vec3 cell = floor(p); vec3 fp = fract(p);
    vec3 r = h33(cell + float(layer) * 17.0);
    float present = step(layer == 0 ? 0.90 : 0.95, r.x);
    vec3 pos = 0.3 + 0.4 * h33(cell + 91.7);
    float dist = length(fp - pos);
    float rad = max(pix * sc * 0.8, 0.02);
    float mag = pow(h31(cell + 5.0), layer == 0 ? 3.0 : 6.0);
    float tw = 0.75 + 0.25 * sin(uTime * (2.0 + 6.0 * r.y) + r.z * 40.0);
    float s = present * smoothstep(rad, 0.0, dist) * (0.15 + mag) * tw;
    vec3 tint = mix(vec3(1.0, 0.82, 0.65), vec3(0.7, 0.8, 1.0), r.z);
    col += s * tint * (layer == 0 ? 0.06 : 0.03);
  }
  // Milky way band: great circle with its own orientation in star space
  vec3 gn = normalize(vec3(0.35, 0.82, -0.45));
  float gl = dot(sd, gn);
  float band = exp(-gl * gl / 0.018);
  float clump = fbm3(sd * 6.0, 4);
  float dust = smoothstep(0.35, 0.7, fbm3(sd * 11.0 + 7.0, 4));
  col += vec3(0.8, 0.85, 1.0) * band * (0.0035 + 0.009 * clump) * (1.0 - 0.7 * dust);
  return col;
}

vec3 moon(vec3 d, vec3 sun, vec3 T, out float cover){
  const float RM = 0.0105;
  float cm = dot(d, uMoonDir);
  cover = 0.0;
  if (cm < cos(RM * 1.6)) return vec3(0.0);
  vec3 b1 = normalize(cross(uMoonDir, vec3(0.0, 1.0, 0.0)));
  vec3 b2 = cross(b1, uMoonDir);
  vec3 q = d - uMoonDir * cm;
  vec2 xy = vec2(dot(q, b1), dot(q, b2)) / (RM * cm);
  float rr = length(xy);
  // soft halo
  float ang = acos(clamp(cm, -1.0, 1.0));
  vec3 halo = vec3(0.8, 0.88, 1.0) * uMoonE * 0.012 / (1.0 + pow(ang / 0.035, 2.0)) * (1.0 - smoothstep(0.0, 0.25, ang));
  if (rr > 1.0) { cover = 0.0; return halo * T; }
  float z = sqrt(max(0.0, 1.0 - rr * rr));
  vec3 n = xy.x * b1 + xy.y * b2 - z * uMoonDir;   // faces the viewer
  float lam = max(dot(n, sun), 0.0);
  // maria + crater-ish albedo variation from 3D noise on the sphere
  float m = fbm3(n * 2.4 + 3.0, 5);
  float maria = smoothstep(0.46, 0.58, m);
  float fine = fbm3(n * 14.0, 3);
  float alb = mix(0.22, 0.52, 1.0 - maria) * (0.85 + 0.3 * fine);
  float edge = smoothstep(1.0, 0.97, rr);
  cover = edge;
  vec3 rad = vec3(1.0, 0.97, 0.92) * alb * (SUN_E * 0.40) / PI * lam * mix(0.8, 0.05, uNight);
  return (rad * edge + halo) * T;
}

vec3 cirrus(vec3 rd, vec3 sky, vec3 T){
  const float HC = 8500.0;
  if (rd.y < 0.012 || uCamH > HC - 200.0 || uCirrusCover < 0.01) return sky;
  float t = (HC - uCamH) / rd.y;
  vec2 p = (uCamXZ + rd.xz * t) / 9000.0 + uWind;
  // stretched, wind-aligned streaks
  vec2 q = vec2(p.x * 0.45, p.y * 1.6);
  float warp = fbm2(p * 0.8 + 3.0, 3);
  q += warp * vec2(1.4, 0.4);
  float n = fbm2(q * 1.3, 5);
  float fine = fbm2(vec2(q.x * 3.0, q.y * 9.0), 3);
  float cov = mix(0.62, 0.38, uCirrusCover);
  float d = smoothstep(cov, cov + 0.28, n * 0.8 + fine * 0.25);
  float fade = smoothstep(0.06, 0.36, rd.y);
  float a = d * fade * 0.62;
  float mu = dot(rd, uSunDir);
  float phase = 0.25 + 1.8 * pow(max(mu, 0.0), 9.0) + 0.5 * exp(-4.0 * (1.0 - mu));
  vec3 lit = uCirrusSun * (0.07 * phase) * mix(1.0, 0.5, d * 0.6) + uSkyIrr * 0.03;
  lit *= mix(vec3(1.0), T, 0.0);
  return mix(sky, lit * 1.0 + sky * 0.35, a);
}

void main(){
  vec3 rd = normalize(vDir);
  vec3 T; bool hitG;
  vec3 sun = normalize(uSunDir);
  vec3 col = atmosphere(rd, sun, T, hitG);

  if (!hitG){
    float pix = fwidth(rd.x) + fwidth(rd.y) + fwidth(rd.z) + 1e-5;
    // night sky floor (airglow) and stars, faded by daylight and by atmospheric transmittance
    float nightVis = uNight;
    col += vec3(0.00060, 0.00095, 0.00200) * nightVis * (0.6 + 0.4 * (1.0 - abs(rd.y)));
    col += stars(rd, pix) * nightVis * T * smoothstep(-0.02, 0.12, rd.y) * 1.4;
    float cover; vec3 mn = moon(rd, sun, T, cover);
    col = col * (1.0 - cover * 0.98) + mn;
    col = cirrus(rd, col, T);
    // sun disc with limb darkening, attenuated by transmittance
    float cs = dot(rd, sun);
    float rs = ${f(ATMO.sunAngularRadius)};
    float disc = smoothstep(cos(rs * 1.04), cos(rs * 0.96), cs);
    float lim = sqrt(max(0.0, 1.0 - pow(acos(clamp(cs, -1.0, 1.0)) / rs, 2.0)));
    vec3 sunRad = vec3(1.0, 0.98, 0.95) * 900.0 * (0.55 + 0.45 * lim);
    col += uSunDisc * disc * sunRad * T;
  } else {
    // below the horizon (flat-earth ground is drawn by the world module; this is only the far haze)
  }
  gl_FragColor = vec4(col, 1.0);
}
`;
