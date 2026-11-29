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
uniform float uOvercast;      // 0..1 overcast deck: greys and dims the sky, hides the sun
uniform float uFlash;         // lightning illumination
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

// Fraction of the sun's disc visible from a point at radius rp whose sun cosine is muL: soft planet-shadow edge (penumbra grows with
// the distance to the terminator), which is what produces the Earth-shadow arch and the belt of Venus at twilight.
float sunVisibility(float rp, float muL){
  if (muL >= 0.0) return 1.0;
  float tca = -rp * muL;
  float dmin = rp * sqrt(max(1.0 - muL * muL, 0.0));
  float w = 0.0046 * tca + 40.0;
  return smoothstep(RE - w, RE + w, dmin);
}

// Single scattering + a cheap multiple-scattering term along the view ray. Returns in-scattered radiance; T = view transmittance.
// The multiple-scattering term re-integrates the single-scatter source with an isotropic phase and a LESS attenuated light path
// (light that was scattered once more on its way in), which lifts the shadow side of the sky and makes twilight bluer and deeper.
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
  vec3 sR = vec3(0.0), sM = vec3(0.0), mR = vec3(0.0), mM = vec3(0.0);
  const int NV = 20;
  float jit = 0.5; // deterministic; stable sky
  for (int i = 0; i < NV; i++){
    float s = (float(i) + jit) / float(NV);
    float t = tmax * s * s; float dt = tmax * 2.0 * s / float(NV);
    float rp = sqrt(r0 * r0 + t * t + 2.0 * r0 * t * mu); float hp = rp - RE;
    float dR = exp(-hp / H_R) * dt, dM = exp(-hp / H_M) * dt, dO = ozoneD(hp) * dt;
    odR += dR; odM += dM; odO += dO;
    float muL = (r0 * sun.y + t * muS) / rp;
    float vis = sunVisibility(rp, muL);
    if (vis <= 0.0) continue;                       // sample is inside the planet's shadow
    vec2 la = raySphere(rp, muL, RTOP);
    vec3 lod = opticalDepth(rp, muL, max(la.y, 0.0), 6);
    vec3 tauV = BETA_R * odR + BETA_M_EXT * odM + BETA_O * odO;
    sR += dR * vis * exp(-(tauV + lod)); sM += dM * vis * exp(-(tauV + lod));
    vec3 aMS = exp(-(tauV + lod * 0.30));
    mR += dR * vis * aMS; mM += dM * vis * aMS;
  }
  T = exp(-(BETA_R * odR + BETA_M_EXT * odM + BETA_O * odO));
  vec3 L = SUN_E * (sR * BETA_R * pR + sM * BETA_M * pM);
  L += SUN_E * 0.26 * (mR * BETA_R + mM * BETA_M * 0.5) * (1.0 / (4.0 * PI));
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

// ---- night sky ------------------------------------------------------------------------------------------------------------------
vec3 starTint(float r){
  // blackbody-ish: 0 = orange/red giants, 0.5 = white/yellow, 1 = blue-white
  return r < 0.3 ? mix(vec3(1.0, 0.62, 0.42), vec3(1.0, 0.92, 0.80), r / 0.3) : mix(vec3(1.0, 0.92, 0.80), vec3(0.72, 0.82, 1.0), (r - 0.3) / 0.7);
}
vec3 stars(vec3 d, float pix){
  vec3 sd = uStarRot * d;
  vec3 col = vec3(0.0);
  float horizonTw = 0.2 + 0.5 * (1.0 - clamp(d.y * 2.5, 0.0, 1.0));
  // three layers: a few bright stars, many medium ones, a dense faint carpet
  for (int layer = 0; layer < 3; layer++){
    float sc = layer == 0 ? 34.0 : layer == 1 ? 70.0 : 125.0;
    float density = layer == 0 ? 0.10 : layer == 1 ? 0.14 : 0.36;
    vec3 p = sd * sc; vec3 cell = floor(p); vec3 fp = fract(p);
    vec3 r = h33(cell + float(layer) * 17.0);
    float present = step(1.0 - density, r.x);
    vec3 pos = 0.25 + 0.5 * h33(cell + 91.7);
    float dist = length(fp - pos);
    float mag = pow(h31(cell + 5.0), layer == 0 ? 2.2 : layer == 1 ? 4.0 : 6.0);
    // Star discs stay small and the halo tail is short: with night auto-exposure + bloom a long tail reads as big blurry blobs.
    float rad = clamp(max(pix * sc * 0.6, 0.02) * (1.0 + 0.6 * mag * float(2 - layer)), 0.0, 0.06);
    float cut = 1.0 - smoothstep(0.10, 0.20, dist);                   // keep every star inside its own cell (no square sprites)
    float core = exp(-dist * dist / (rad * rad));
    float halo = (layer == 0 ? 0.02 : 0.006) * mag * rad / (dist + rad * 1.5) * cut;
    float tw = 1.0 - horizonTw * (0.5 + 0.5 * sin(uTime * (1.5 + 5.0 * r.y) + r.z * 40.0)) * (0.4 + 0.6 * h31(cell));
    float lum = (0.06 + 1.1 * mag) * (layer == 0 ? 0.10 : layer == 1 ? 0.055 : 0.032);
    col += present * (core + halo) * lum * tw * starTint(h31(cell + 33.0));
  }
  // Milky Way: bright band with a warm bulge, mottled by clumps and cut by dust lanes
  vec3 gn = normalize(vec3(0.35, 0.82, -0.45));
  vec3 gc = normalize(vec3(0.55, 0.05, 0.84));
  float gl = dot(sd, gn);
  float band = exp(-gl * gl / 0.010) + 0.35 * exp(-gl * gl / 0.065);
  float ang = acos(clamp(dot(sd, gc), -1.0, 1.0));
  float bulge = exp(-ang * ang / 0.32);
  float clump = fbm3(sd * 7.0, 4);
  float fine = fbm3(sd * 28.0, 3);
  float dust = smoothstep(0.38, 0.66, fbm3(sd * 13.0 + 7.0, 4));
  float mw = band * (0.45 + 0.9 * clump) * (1.0 - 0.8 * dust * exp(-gl * gl / 0.02)) * (0.8 + 0.4 * fine);
  vec3 mwCol = mix(vec3(0.62, 0.72, 1.0), vec3(1.0, 0.86, 0.66), clamp(bulge * 1.2, 0.0, 1.0));
  col += mwCol * mw * (0.011 + 0.016 * bulge);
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
  float crater = 1.0 - 0.35 * smoothstep(0.55, 0.8, fbm3(n * 30.0 + 2.0, 3)) * (1.0 - maria);
  float alb = mix(0.22, 0.52, 1.0 - maria) * (0.85 + 0.3 * fine) * crater;
  float edge = smoothstep(1.0, 0.97, rr);
  cover = edge;
  vec3 rad = vec3(1.0, 0.97, 0.92) * alb * (SUN_E * 0.40) / PI * lam * mix(0.8, 0.05, uNight);
  // earthshine on the night side
  rad += vec3(0.55, 0.68, 1.0) * alb * 0.0035 * (1.0 - lam) * uNight;
  return (rad * edge + halo) * T;
}

// Cirrus on a thin spherical shell. Noise octaves finer than a pixel fade out (no aliasing / radial fan streaks at the horizon),
// the layer thins towards the horizon, and the streaks follow a wind direction with a warped domain.
vec3 cirrus(vec3 rd, vec3 sky, vec3 T){
  const float HC = 8500.0;
  if (rd.y < 0.012 || uCamH > HC - 200.0 || uCirrusCover < 0.01) return sky;
  float r0 = RE + uCamH;
  vec2 th = raySphere(r0, rd.y, RE + HC);
  float t = th.y > 0.0 ? th.y : (HC - uCamH) / rd.y;
  vec2 hit = uCamXZ + rd.xz * t;
  vec2 p = hit / 9000.0 + uWind;
  vec2 dpx = fwidth(p);
  float pix = max(dpx.x, dpx.y) * 1.6;           // noise-domain size of a pixel
  const vec2 W = vec2(0.9397, 0.3420);
  vec2 q = vec2(dot(p, W) * 0.45, dot(p, vec2(-W.y, W.x)) * 1.6);
  float wa = 0.5 * (1.0 - smoothstep(0.4, 2.4, pix));
  float warp = fbm2(p * 0.55 + 3.0, 3) * wa;
  q += warp * vec2(1.5, 0.5);
  // fbm with explicit per-octave fading by pixel footprint
  float n = 0.0, nw = 0.0, a = 0.5, f = 1.3; vec2 qq = q;
  for (int i = 0; i < 5; i++){
    float fade = 1.0 - smoothstep(0.45, 1.5, pix * f);
    n += a * fade * vnoise2(qq * f); nw += a * fade; a *= 0.52; f *= 2.05;
  }
  n = nw > 0.0 ? n / nw : 0.5;
  float fine = 0.5;
  { float fade = 1.0 - smoothstep(0.5, 1.9, pix * 9.0); fine = mix(0.5, vnoise2(vec2(q.x * 3.0, q.y * 8.0)), fade); }
  float cov = mix(0.62, 0.38, uCirrusCover);
  float d = smoothstep(cov, cov + 0.28, n * 0.82 + fine * 0.22);
  float fade = smoothstep(0.03, 0.30, rd.y) * (1.0 - smoothstep(1.0, 3.0, pix));
  float aa = d * fade * 0.62 * (1.0 - 0.8 * uOvercast);
  float mu = dot(rd, uSunDir);
  float phase = 0.25 + 1.8 * pow(max(mu, 0.0), 9.0) + 0.5 * exp(-4.0 * (1.0 - mu));
  vec3 lit = uCirrusSun * (0.07 * phase) * mix(1.0, 0.5, d * 0.6) + uSkyIrr * 0.03;
  return mix(sky, lit + sky * 0.35, aa);
}

void main(){
  vec3 rd = normalize(vDir);
  vec3 T; bool hitG;
  vec3 sun = normalize(uSunDir);
  vec3 col = atmosphere(rd, sun, T, hitG);

  if (!hitG){
    float pix = fwidth(rd.x) + fwidth(rd.y) + fwidth(rd.z) + 1e-5;
    // night sky floor (airglow, with a faint green layer near the horizon) and stars, faded by daylight and by atmospheric transmittance
    float nightVis = uNight;
    col += vec3(0.00060, 0.00095, 0.00200) * nightVis * (0.6 + 0.4 * (1.0 - abs(rd.y)));
    col += vec3(0.0005, 0.0013, 0.0007) * nightVis * smoothstep(0.30, 0.0, rd.y) * smoothstep(-0.02, 0.03, rd.y);
    col += stars(rd, pix) * nightVis * T * smoothstep(-0.02, 0.12, rd.y) * 1.4 * (1.0 - uOvercast);
    float cover; vec3 mn = moon(rd, sun, T, cover);
    col = col * (1.0 - cover * 0.98) + mn * (1.0 - 0.85 * uOvercast);
    col = cirrus(rd, col, T);
    // sun disc with limb darkening, attenuated by transmittance
    float cs = dot(rd, sun);
    float rs = ${f(ATMO.sunAngularRadius)};
    float disc = smoothstep(cos(rs * 1.04), cos(rs * 0.96), cs);
    float lim = sqrt(max(0.0, 1.0 - pow(acos(clamp(cs, -1.0, 1.0)) / rs, 2.0)));
    vec3 sunRad = vec3(1.0, 0.98, 0.95) * 900.0 * (0.55 + 0.45 * lim);
    col += uSunDisc * disc * sunRad * T * (1.0 - uOvercast);
  } else {
    // below the horizon (flat-earth ground is drawn by the world module; this is only the far haze)
  }
  // overcast: the clear-sky colour under a deck is a dimmer, desaturated diffuse grey
  if (uOvercast > 0.0) {
    float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col = mix(col, vec3(l) * vec3(0.94, 0.98, 1.04), uOvercast * 0.75) * (1.0 - 0.35 * uOvercast);
  }
  col += vec3(0.50, 0.58, 1.0) * uFlash * 2.0;
  gl_FragColor = vec4(col, 1.0);
}
`;
