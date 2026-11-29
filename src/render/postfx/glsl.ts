/**
 * GLSL for the post stack (all original). Passes: AO (half-res HBAO-style horizon search) + bilateral blur, TAA resolve,
 * dual-filter bloom, sun-visibility probe, screen-space god rays, depth of field, exposure metering, composite
 * (AO apply, bloom, rays, flare, windscreen droplets, chromatic aberration, vignette, filmic tone map, grade, grain).
 */

export const FS_VERT = /* glsl */ `
varying vec2 vUv;
void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

/** Depth decoding shared by every pass that reads the scene depth texture (reversed-Z, standard or logarithmic). */
export const DEPTH_GLSL = /* glsl */ `
uniform vec4 uDepthInfo;   // x: A (proj[2][2]), y: B (proj[3][2]), z: mode 0 standard / 1 reversed / 2 log, w: log2(far + 1)
uniform vec2 uTan;         // 1/proj[0][0], 1/proj[1][1]
float linearDepth(float d){
  if (uDepthInfo.z > 1.5) return exp2(d * uDepthInfo.w) - 1.0;
  float nz = uDepthInfo.z > 0.5 ? d : d * 2.0 - 1.0;
  return uDepthInfo.y / (nz + uDepthInfo.x);
}
vec3 viewPos(vec2 uv, float ld){ return vec3((uv * 2.0 - 1.0) * uTan * ld, -ld); }
float packDepth(float ld){ return log2(1.0 + ld) * 0.05; }      // stored in alpha channels (half-float safe)
float unpackDepth(float p){ return exp2(p * 20.0) - 1.0; }
float ign(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
`;

// ---------------------------------------------------------------------------------------------------------------------
// Ambient occlusion
// ---------------------------------------------------------------------------------------------------------------------
export const AO_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tDepth;
uniform vec2 uFullSize;
uniform float uRadius;     // world-space radius (m)
uniform float uIntensity;
uniform float uFrame;
uniform float uFadeStart;
uniform float uFadeEnd;
uniform int uDirs;
uniform int uSteps;
${DEPTH_GLSL}
const float PI = 3.14159265;
float ldAt(vec2 uv){ return linearDepth(texture2D(tDepth, uv).r); }
void main(){
  float ld = ldAt(vUv);
  if (ld > uFadeEnd) { gl_FragColor = vec4(1.0, packDepth(min(ld, 1e5)), 0.0, 1.0); return; }
  vec3 P = viewPos(vUv, ld);
  vec2 px = 1.0 / uFullSize;
  // normal from the smaller of the forward / backward depth differences
  float lr = ldAt(vUv + vec2(px.x, 0.0)), ll = ldAt(vUv - vec2(px.x, 0.0)), lu = ldAt(vUv + vec2(0.0, px.y)), lb = ldAt(vUv - vec2(0.0, px.y));
  vec3 dpx = abs(lr - ld) < abs(ld - ll) ? viewPos(vUv + vec2(px.x, 0.0), lr) - P : P - viewPos(vUv - vec2(px.x, 0.0), ll);
  vec3 dpy = abs(lu - ld) < abs(ld - lb) ? viewPos(vUv + vec2(0.0, px.y), lu) - P : P - viewPos(vUv - vec2(0.0, px.y), lb);
  vec3 N = normalize(cross(dpx, dpy));
  if (dot(N, P) > 0.0) N = -N;
  float focalPx = 0.5 * uFullSize.y / uTan.y;
  float radiusPx = clamp(uRadius * focalPx / ld, 2.0, 96.0);
  float n0 = ign(gl_FragCoord.xy + vec2(uFrame * 5.588, uFrame * 3.16));
  float n1 = ign(gl_FragCoord.yx * 1.3 + vec2(uFrame * 2.1, uFrame * 7.7));
  float occ = 0.0;
  float R2 = uRadius * uRadius;
  for (int d = 0; d < 12; d++) {
    if (d >= uDirs) break;
    float a = (float(d) + n0) * (PI / float(uDirs));
    vec2 dir = vec2(cos(a), sin(a));
    for (int sgn = 0; sgn < 2; sgn++) {
      float s = sgn == 0 ? 1.0 : -1.0;
      float h = 0.0;
      for (int i = 0; i < 8; i++) {
        if (i >= uSteps) break;
        float t = (float(i) + n1) / float(uSteps);
        t *= t;
        vec2 uvs = vUv + s * dir * (t * radiusPx + 1.5) * px;
        if (uvs.x < 0.0 || uvs.y < 0.0 || uvs.x > 1.0 || uvs.y > 1.0) break;
        float lds = ldAt(uvs);
        vec3 v = viewPos(uvs, lds) - P;
        float len2 = dot(v, v);
        float sinE = dot(N, v) * inversesqrt(max(len2, 1e-8));
        float w = clamp(1.0 - len2 / R2, 0.0, 1.0);
        h = max(h, (sinE - 0.12) * w);
      }
      occ += h;
    }
  }
  float ao = 1.0 - clamp(occ / float(2 * uDirs) * uIntensity * 1.6, 0.0, 1.0);
  ao = mix(ao, 1.0, smoothstep(uFadeStart, uFadeEnd, ld));
  gl_FragColor = vec4(ao, packDepth(ld), 0.0, 1.0);
}
`;

export const AO_BLUR_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tAO;
uniform vec2 uDir;   // texel step along the blur axis
void main(){
  vec2 c = texture2D(tAO, vUv).rg;
  float sum = c.r * 0.2, wsum = 0.2;
  for (int i = -3; i <= 3; i++) {
    if (i == 0) continue;
    vec2 s = texture2D(tAO, vUv + uDir * float(i)).rg;
    float w = exp(-abs(float(i)) * 0.45) * exp(-abs(s.g - c.g) * 260.0);
    sum += s.r * w; wsum += w;
  }
  gl_FragColor = vec4(sum / wsum, c.g, 0.0, 1.0);
}
`;

// ---------------------------------------------------------------------------------------------------------------------
// Temporal resolve (TAA): camera-motion reprojection from depth, variance clipping, depth-based disocclusion rejection.
// Output alpha = packed linear depth (also used by AO upsample / DOF / rays in later passes).
// ---------------------------------------------------------------------------------------------------------------------
export const RESOLVE_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tScene;
uniform sampler2D tDepth;
uniform sampler2D tHist;
uniform vec2 uSize;
uniform mat4 uReproj;      // previous clip = uReproj * current view-space position (computed in double precision on the CPU)
uniform float uTaa;        // 0 off, 1 on
uniform float uHistValid;
uniform float uBlend;      // base weight of the current frame
${DEPTH_GLSL}
vec3 tmap(vec3 c){ return c / (1.0 + max(c.r, max(c.g, c.b))); }
vec3 tunmap(vec3 c){ return c / max(1.0 - max(c.r, max(c.g, c.b)), 1e-3); }
vec4 catmull(sampler2D tex, vec2 uv, vec2 size){
  vec2 pos = uv * size;
  vec2 c = floor(pos - 0.5) + 0.5;
  vec2 f = pos - c;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2;
  vec2 t12 = (c + w2 / w12) / size, t0 = (c - 1.0) / size, t3 = (c + 2.0) / size;
  vec4 r = texture2D(tex, vec2(t12.x, t0.y)) * (w12.x * w0.y) + texture2D(tex, vec2(t0.x, t12.y)) * (w0.x * w12.y)
         + texture2D(tex, t12) * (w12.x * w12.y) + texture2D(tex, vec2(t3.x, t12.y)) * (w3.x * w12.y) + texture2D(tex, vec2(t12.x, t3.y)) * (w12.x * w3.y);
  float ws = (w12.x * w0.y) + (w0.x * w12.y) + (w12.x * w12.y) + (w3.x * w12.y) + (w12.x * w3.y);
  return r / ws;
}
void main(){
  vec4 cs = texture2D(tScene, vUv);
  vec3 cur = cs.rgb;
  float ld = linearDepth(texture2D(tDepth, vUv).r);
  float pd = packDepth(min(ld, 1e6));
  if (uTaa < 0.5 || uHistValid < 0.5) { gl_FragColor = vec4(cur, pd); return; }
  vec2 t = 1.0 / uSize;
  vec3 c0 = tmap(cur);
  vec3 m1 = c0, m2 = c0 * c0, cmin = c0, cmax = c0;
  for (int i = 0; i < 8; i++) {
    vec2 o = i == 0 ? vec2(-1.0, -1.0) : i == 1 ? vec2(0.0, -1.0) : i == 2 ? vec2(1.0, -1.0) : i == 3 ? vec2(-1.0, 0.0)
           : i == 4 ? vec2(1.0, 0.0) : i == 5 ? vec2(-1.0, 1.0) : i == 6 ? vec2(0.0, 1.0) : vec2(1.0, 1.0);
    vec3 s = tmap(texture2D(tScene, vUv + o * t).rgb);
    m1 += s; m2 += s * s; cmin = min(cmin, s); cmax = max(cmax, s);
  }
  vec3 mu = m1 / 9.0;
  vec3 sigma = sqrt(max(m2 / 9.0 - mu * mu, 0.0));
  vec3 bmin = max(mu - 1.4 * sigma, cmin), bmax = min(mu + 1.4 * sigma, cmax);
  // reprojection of this pixel into the previous frame
  vec4 pp = uReproj * vec4(viewPos(vUv, ld), 1.0);
  vec2 puv = pp.xy / pp.w * 0.5 + 0.5;
  float valid = step(0.0, puv.x) * step(puv.x, 1.0) * step(0.0, puv.y) * step(puv.y, 1.0) * step(0.0, pp.w);
  vec4 h = catmull(tHist, clamp(puv, vec2(0.5) * t, 1.0 - vec2(0.5) * t), uSize);
  h.rgb = max(h.rgb, 0.0);
  vec3 hc = tmap(h.rgb);
  // clip the history towards the neighbourhood mean (AABB clip)
  vec3 dir = hc - mu;
  vec3 ext = max(0.5 * (bmax - bmin), 1e-4);
  vec3 q = abs(dir / ext);
  float mq = max(q.x, max(q.y, q.z));
  if (mq > 1.0) hc = mu + dir / mq;
  // disocclusion: compare the stored depth with the depth we expect at the reprojected position
  float expLog = packDepth(min(max(pp.w, 0.0), 1e6));
  float dd = abs(h.a - expLog) * 20.0;               // log2 ratio of depths
  float reject = smoothstep(0.10, 0.28, dd);
  float speed = length((puv - vUv) * uSize);
  float a = clamp(uBlend + speed * 0.012, uBlend, 0.45);
  a = mix(a, 1.0, max(reject, 1.0 - valid));
  vec3 res = tunmap(mix(hc, c0, a));
  gl_FragColor = vec4(res, pd);
}
`;

// ---------------------------------------------------------------------------------------------------------------------
// Bloom (13-tap dual filter, Karis-weighted first level; 9-tap tent upsample)
// ---------------------------------------------------------------------------------------------------------------------
export const DOWN_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tSrc;
uniform vec2 uTexel;
uniform float uFirst;
uniform float uThreshold;
uniform float uExposure;
vec3 pre(vec3 c){
  vec3 x = c * uExposure;
  float l = max(max(x.r, x.g), x.b);
  float soft = clamp(l - uThreshold + 0.5, 0.0, 1.0); soft = soft * soft * 0.5;
  float w = max(soft, l - uThreshold) / max(l, 1e-4);
  return min(x * w, vec3(12.0));
}
vec3 fetch(vec2 uv){ vec3 c = texture2D(tSrc, uv).rgb; return uFirst > 0.5 ? pre(c) : c; }
void main(){
  vec2 t = uTexel;
  vec3 a = fetch(vUv + t * vec2(-2.0, -2.0)), b = fetch(vUv + t * vec2(0.0, -2.0)), c = fetch(vUv + t * vec2(2.0, -2.0));
  vec3 d = fetch(vUv + t * vec2(-2.0, 0.0)),  e = fetch(vUv),                         f = fetch(vUv + t * vec2(2.0, 0.0));
  vec3 g = fetch(vUv + t * vec2(-2.0, 2.0)),  h = fetch(vUv + t * vec2(0.0, 2.0)),   i = fetch(vUv + t * vec2(2.0, 2.0));
  vec3 j = fetch(vUv + t * vec2(-1.0, -1.0)), k = fetch(vUv + t * vec2(1.0, -1.0));
  vec3 l = fetch(vUv + t * vec2(-1.0, 1.0)),  m = fetch(vUv + t * vec2(1.0, 1.0));
  vec3 col = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  gl_FragColor = vec4(col, 1.0);
}
`;
export const UP_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tSrc;
uniform vec2 uTexel;
uniform float uWeight;
void main(){
  vec2 t = uTexel;
  vec3 col = texture2D(tSrc, vUv).rgb * 4.0;
  col += texture2D(tSrc, vUv + vec2(-t.x, 0.0)).rgb * 2.0 + texture2D(tSrc, vUv + vec2(t.x, 0.0)).rgb * 2.0;
  col += texture2D(tSrc, vUv + vec2(0.0, -t.y)).rgb * 2.0 + texture2D(tSrc, vUv + vec2(0.0, t.y)).rgb * 2.0;
  col += texture2D(tSrc, vUv + vec2(-t.x, -t.y)).rgb + texture2D(tSrc, vUv + vec2(t.x, -t.y)).rgb;
  col += texture2D(tSrc, vUv + vec2(-t.x, t.y)).rgb + texture2D(tSrc, vUv + vec2(t.x, t.y)).rgb;
  gl_FragColor = vec4(col * (1.0 / 16.0) * uWeight, 1.0);
}
`;

// ---------------------------------------------------------------------------------------------------------------------
// Sun visibility probe: 1x1 target, GPU-only (no read-back). Measures how much of the sun DISC is unobstructed (clouds, terrain,
// aircraft all lower the luminance at the disc), temporally smoothed.
// ---------------------------------------------------------------------------------------------------------------------
export const SUNVIS_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tScene;
uniform sampler2D tPrev;
uniform vec2 uSunUV;
uniform vec2 uSunRadius;   // disc radius in uv units (x, y)
uniform float uSunLum;     // expected luminance of the unobstructed disc (HDR, pre-exposure)
uniform float uBlend;
void main(){
  float prev = texture2D(tPrev, vec2(0.5)).r;
  if (uSunUV.x < 0.0 || uSunUV.y < 0.0 || uSunUV.x > 1.0 || uSunUV.y > 1.0 || uSunLum <= 0.0) { gl_FragColor = vec4(mix(prev, 0.0, uBlend * 0.5), 0.0, 0.0, 1.0); return; }
  float acc = 0.0;
  for (int i = 0; i < 20; i++) {
    float fi = float(i) + 0.5;
    float r = sqrt(fi / 20.0) * 0.85;
    float a = fi * 2.39996323;
    vec2 uv = uSunUV + vec2(cos(a), sin(a)) * r * uSunRadius;
    vec3 s = texture2D(tScene, uv).rgb;
    float lum = dot(s, vec3(0.2126, 0.7152, 0.0722));
    acc += smoothstep(0.05 * uSunLum, 0.45 * uSunLum, lum);
  }
  float vis = acc / 20.0;
  gl_FragColor = vec4(mix(prev, vis, uBlend), 0.0, 0.0, 1.0);
}
`;

// ---------------------------------------------------------------------------------------------------------------------
// Screen-space god rays (half-res): radial march towards the sun accumulating BRIGHT SKY; terrain/aircraft/dark cloud block.
// ---------------------------------------------------------------------------------------------------------------------
export const GODRAYS_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tScene;     // resolved colour, alpha = packed depth
uniform vec2 uSunUV;
uniform float uAspect;
uniform float uExposure;
uniform float uThreshold;     // exposed luminance where sky starts to count
uniform float uDecay;
uniform float uDensity;
uniform float uFrame;
uniform int uSamples;
${DEPTH_GLSL}
void main(){
  vec2 toSun = uSunUV - vUv;
  float distSun = length(toSun * vec2(uAspect, 1.0));
  vec2 stepv = toSun * (uDensity / float(uSamples));
  float jit = ign(gl_FragCoord.xy + vec2(uFrame * 3.7, uFrame * 1.3));
  vec2 p = vUv + stepv * jit;
  float illum = 1.0;
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 64; i++) {
    if (i >= uSamples) break;
    p += stepv;
    if (p.x < 0.0 || p.y < 0.0 || p.x > 1.0 || p.y > 1.0) { illum *= uDecay; continue; }
    vec4 s = texture2D(tScene, p);
    float sky = step(17.6, s.a * 20.0);                       // log2(1+depth) > 17.6  <=>  depth > ~200 km
    float lum = dot(s.rgb, vec3(0.2126, 0.7152, 0.0722)) * uExposure;
    float m = sky * smoothstep(uThreshold, uThreshold * 5.0, lum);
    acc += vec3(m) * min(lum, 8.0) * illum;
    illum *= uDecay;
  }
  acc /= float(uSamples);
  // fade the shafts out far from the sun
  float fall = 1.0 / (1.0 + distSun * distSun * 6.0);
  gl_FragColor = vec4(acc * fall, 1.0);
}
`;

// ---------------------------------------------------------------------------------------------------------------------
// Depth of field (half-res gather) for interior views. rgb = blurred colour, a = circle of confusion 0..1
// ---------------------------------------------------------------------------------------------------------------------
export const DOF_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tScene;   // alpha = packed depth
uniform vec2 uTexel;        // 1 / full-res size
uniform float uFocus;       // metres
uniform float uRange;       // in-focus half range (m)
uniform float uStrength;    // max blur radius in full-res pixels
${DEPTH_GLSL}
float cocAt(float ld){
  float d = abs(ld - uFocus) - uRange;
  float far = max(d, 0.0) / max(ld, 0.05);                    // thin lens: grows with relative depth error
  float nearK = ld < uFocus ? 0.6 : 1.0;                      // gentler near blur (dashboard edges)
  return clamp(far * 1.6 * nearK, 0.0, 1.0);
}
void main(){
  vec4 c0 = texture2D(tScene, vUv);
  float ld0 = unpackDepth(c0.a);
  float coc0 = cocAt(ld0);
  vec3 acc = c0.rgb; float wsum = 1.0;
  float rad = uStrength;
  float jit = ign(gl_FragCoord.xy) * 6.2831853;
  for (int i = 0; i < 24; i++) {
    float fi = float(i) + 0.5;
    float r = sqrt(fi / 24.0);
    float a = fi * 2.39996323 + jit;
    vec2 o = vec2(cos(a), sin(a)) * r * rad;
    vec4 s = texture2D(tScene, vUv + o * uTexel);
    float cs = cocAt(unpackDepth(s.a));
    // a tap contributes if its own blur reaches this pixel (or this pixel is itself blurred)
    float w = smoothstep(r * 0.6 - 0.05, r * 0.6 + 0.15, max(cs, coc0 * 0.6)) ;
    // do not let sharp foreground bleed into a blurred background
    w *= (unpackDepth(s.a) < ld0 * 0.7 && cs < 0.2) ? 0.0 : 1.0;
    acc += s.rgb * w; wsum += w;
  }
  gl_FragColor = vec4(acc / wsum, max(coc0, 0.0));
}
`;

// ---------------------------------------------------------------------------------------------------------------------
// Exposure metering: log-average of a centre-weighted grid of the resolved colour (reads a low mip level), 1x1 target.
// ---------------------------------------------------------------------------------------------------------------------
export const METER_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tScene;
uniform sampler2D tPrev;
uniform float uExposure;
uniform float uAdapt;      // 0..1 blend towards the new measurement this frame
uniform float uKey;        // target mid-grey
uniform vec2 uLimits;      // min / max multiplier
uniform float uStrength;
uniform vec2 uCenterBias;  // extra weight of the screen centre (cockpit: look-out region)
void main(){
  float sum = 0.0, wsum = 0.0;
  for (int j = 0; j < 12; j++) for (int i = 0; i < 20; i++) {
    vec2 uv = (vec2(float(i), float(j)) + 0.5) / vec2(20.0, 12.0);
    vec2 q = uv - 0.5;
    float w = exp(-dot(q, q) * uCenterBias.x) + uCenterBias.y;
    vec3 c = texture2D(tScene, uv).rgb * uExposure;
    float l = min(dot(c, vec3(0.2126, 0.7152, 0.0722)), 12.0);
    sum += log2(l + 0.002) * w; wsum += w;
  }
  float avg = exp2(sum / wsum);
  float tgt = clamp(pow(uKey / max(avg, 1e-4), uStrength), uLimits.x, uLimits.y);
  float prev = texture2D(tPrev, vec2(0.5)).r;
  gl_FragColor = vec4(mix(prev, tgt, uAdapt), 0.0, 0.0, 1.0);
}
`;

// ---------------------------------------------------------------------------------------------------------------------
// Composite
// ---------------------------------------------------------------------------------------------------------------------
export const COMPOSITE_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tScene;     // resolved colour, a = packed depth
uniform sampler2D tBloom;
uniform sampler2D tRays;
uniform sampler2D tDof;
uniform sampler2D tAO;
uniform sampler2D tSunVis;
uniform sampler2D tExp;
uniform float uHasBloom, uHasRays, uHasDof, uHasAO, uHasExp;
uniform float uBloom, uVignette, uGrain, uChroma, uSharpen, uGradeAmt, uAOAmt;
uniform float uRays;
uniform float uFlare;
uniform float uTime, uAspect, uExposure;
uniform vec2 uSize;
uniform vec2 uSunUV;
uniform vec3 uSunTint;
uniform vec3 uRaysTint;
uniform float uFlash;          // lightning flash (additive sky-white veil)
uniform float uToneMode;       // 0 filmic, 1 renderer tone mapping (ACES / AgX)
uniform vec3 uGGain, uGLift;
uniform vec3 uGParams;         // gamma, saturation, contrast
uniform float uRain;           // windscreen droplet amount 0..1 (0 = off)
uniform float uDropPhase;
uniform float uFilmGrainLum;
uniform float uMoBlurDummy;
uniform vec4 uDepthInfo;
uniform vec2 uTan;
float hash12(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
vec2 hash22(vec2 p){ vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); q += dot(q, q.yzx + 33.33); return fract((q.xx + q.yz) * q.zy); }
float unpackDepth(float p){ return exp2(p * 20.0) - 1.0; }
float packDepth(float ld){ return log2(1.0 + ld) * 0.05; }
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

// ---- filmic tone curve (ACES RRT+ODT fit + highlight desaturation); mirrors postfx/grade.ts ----
vec3 rrtOdt(vec3 v){ vec3 a = v * (v + 0.0245786) - 0.000090537; vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081; return a / b; }
vec3 filmic(vec3 c){
  const mat3 IN = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
  const mat3 OUT = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
  vec3 y = clamp(OUT * rrtOdt(IN * (c / 0.6)), 0.0, 1.0);
  float peak = max(c.r, max(c.g, c.b));
  float w = smoothstep(2.5, 14.0, peak) * 0.35;
  float l = dot(y, LUMA);
  return mix(y, vec3(l + (1.0 - l) * 0.9), w);
}
// ---- procedural grade; mirrors postfx/grade.ts applyGrade ----
vec3 applyGrade(vec3 c){
  vec3 v = c * uGGain + uGLift * (1.0 - c);
  v = pow(max(v, vec3(0.0)), vec3(1.0 / uGParams.x));
  float l = dot(v, LUMA);
  v = vec3(l) + (v - vec3(l)) * uGParams.y;
  v = clamp(0.18 * pow(max(v, vec3(0.0)) / 0.18, vec3(uGParams.z)), 0.0, 1.0);
  return mix(c, v, uGradeAmt);
}

// ---- windscreen droplets (original): static beads + running drops with trails. Returns refraction offset (xy) and mask (z) ----
vec3 dropsLayer(vec2 uv, float t, float rain, float scale){
  vec2 g = uv * vec2(15.0, 8.5) * scale;
  vec2 id = floor(g), f = fract(g) - 0.5;
  vec2 h = hash22(id + scale * 7.0);
  float life = fract(t * (0.012 + 0.02 * h.x) + h.y * 13.0);
  float appear = smoothstep(0.0, 0.08, life) * (1.0 - smoothstep(0.8, 1.0, life));
  float present = step(h.x, min(1.0, rain * 1.15)) * appear;
  vec2 pos = (hash22(id * 1.7 + 3.1) - 0.5) * 0.4;
  float r = 0.14 + 0.2 * hash12(id + 5.0);
  vec2 d = (f - pos) / r;
  float dl = length(d);
  float m = smoothstep(1.0, 0.8, dl) * present;
  vec2 n = -d * (1.0 - dl * dl * 0.6) * m;     // lens: the image is inverted inside the drop
  return vec3(n * 0.9, m);
}
vec3 dropsRunning(vec2 uv, float t, float rain){
  float cols = 13.0;
  float cx = floor(uv.x * cols);
  float rnd = hash12(vec2(cx, 17.0));
  float rnd2 = hash12(vec2(cx, 91.0));
  float act = step(rnd2, min(1.0, rain * 1.0));
  float speed = 0.035 + 0.06 * rnd;
  float y = 1.0 - fract(t * speed + rnd * 9.0);                 // head position (moves down)
  float xc = (hash12(vec2(cx, 5.0)) - 0.5) * 0.45 + 0.025 * sin(uv.y * 30.0 + rnd * 20.0);
  float x = (fract(uv.x * cols) - 0.5) - xc;                     // -0.5 .. 0.5 across the column
  float ar = 1.0 / cols;
  float head = smoothstep(0.045, 0.01, length(vec2(x * ar * 1.0, (uv.y - y) * 0.55)) * 8.0);
  float below = uv.y - y;                                        // > 0: the trail is ABOVE the head (the drop slid down)
  float trailLen = 0.22 + 0.25 * rnd;
  float trail = smoothstep(trailLen, 0.0, below) * step(0.0, below) * smoothstep(0.10, 0.0, abs(x)) * 0.7;
  float m = max(head, trail) * act;
  return vec3(vec2(x, below > 0.0 ? 0.0 : -0.4 * (1.0 - head)) * m * 0.5, m);
}

// ---- lens flare (procedural ghosts, halo, anamorphic streak) ----
float hexDist(vec2 p){ p = abs(p); return max(dot(p, vec2(0.866025, 0.5)), p.y); }
vec3 lensFlare(vec2 uv){
  vec2 p = (uv - 0.5) * vec2(uAspect, 1.0);
  vec2 s = (uSunUV - 0.5) * vec2(uAspect, 1.0);
  vec2 d = p - s;
  float dist = length(d);
  vec3 col = vec3(0.0);
  // veiling glare + soft core
  col += uSunTint * (0.16 / (1.0 + dist * dist * 160.0) + 0.09 / (1.0 + dist * dist * 14.0) + 0.55 * exp(-dist * 7.0) * 0.12);
  // 8-point starburst from the aperture blades
  float ang = atan(d.y, d.x);
  float spikes = pow(abs(cos(ang * 4.0 + 0.4)), 24.0) + 0.6 * pow(abs(cos(ang * 4.0 + 1.18)), 40.0);
  col += uSunTint * spikes * 0.060 / (1.0 + dist * 24.0) * exp(-dist * 2.2);
  // anamorphic streak
  col += vec3(0.45, 0.62, 1.0) * exp(-abs(d.y) * 70.0) * exp(-abs(d.x) * 2.2) * 0.075;
  // sun-centred halo ring
  float ringR = 0.30;
  col += vec3(1.0, 0.85, 0.65) * exp(-pow((dist - ringR) / 0.020, 2.0)) * 0.020;
  col += vec3(0.35, 0.55, 1.0) * exp(-pow((dist - ringR * 1.07) / 0.014, 2.0)) * 0.010;
  // ghosts along the sun -> centre -> opposite axis
  for (int i = 0; i < 6; i++) {
    float fi = float(i);
    float k = i == 0 ? -0.35 : i == 1 ? 0.55 : i == 2 ? -1.15 : i == 3 ? 1.35 : i == 4 ? -0.7 : 2.1;
    float sz = i == 0 ? 0.075 : i == 1 ? 0.045 : i == 2 ? 0.12 : i == 3 ? 0.06 : i == 4 ? 0.04 : 0.15;
    vec2 gp = s * k;
    vec2 q = p - gp;
    float hx = mix(length(q / sz), hexDist(q / sz) * 1.05, 0.45);
    float disc = smoothstep(1.0, 0.7, hx);
    float rim = smoothstep(0.45, 0.92, hx) * disc;
    vec3 tint = i == 0 ? vec3(0.55, 0.8, 1.0) : i == 1 ? vec3(1.0, 0.75, 0.45) : i == 2 ? vec3(0.6, 1.0, 0.7) : i == 3 ? vec3(1.0, 0.55, 0.4) : i == 4 ? vec3(0.7, 0.6, 1.0) : vec3(1.0, 0.9, 0.6);
    float edge = 1.0 - smoothstep(0.35, 0.75, length(gp) / (0.5 * length(vec2(uAspect, 1.0))) );
    col += tint * (0.008 * disc + 0.030 * rim) * (0.4 + 0.6 * edge) * (0.55 + 0.1 * fi);
  }
  return col;
}

void main(){
  vec2 uv = vUv;
  float autoExp = uHasExp > 0.5 ? texture2D(tExp, vec2(0.5)).r : 1.0;
  float exposure = uExposure * autoExp;
  // ---- windscreen droplets: refract the view and blur beaded areas ----
  float wet = 0.0; vec2 refr = vec2(0.0);
  if (uRain > 0.001) {
    vec2 wuv = vec2(uv.x * uAspect, uv.y);
    vec3 d1 = dropsLayer(wuv * 0.8, uDropPhase, uRain, 1.0);
    vec3 d2 = dropsLayer(wuv * 1.3 + 7.3, uDropPhase * 1.2, uRain, 2.3);
    vec3 dr = dropsRunning(vec2(uv.x * uAspect * 0.9, uv.y), uDropPhase, uRain);
    refr = (d1.xy + d2.xy * 0.5 + dr.xy) * 0.022;
    wet = clamp(d1.z + d2.z * 0.5 + dr.z, 0.0, 1.0);
    // film of fine mist on the glass
    wet = max(wet, uRain * 0.16);
  }
  vec2 suv = uv + refr;
  // ---- sample the scene (with chromatic aberration) ----
  vec2 c = suv - 0.5;
  vec3 col;
  if (uChroma > 0.0005) {
    vec2 o = c * uChroma;
    col = vec3(texture2D(tScene, suv + o).r, texture2D(tScene, suv).g, texture2D(tScene, suv - o).b);
  } else {
    col = texture2D(tScene, suv).rgb;
  }
  float pd = texture2D(tScene, suv).a;
  if (uSharpen > 0.001) {
    vec2 t = 1.0 / uSize;
    vec3 n = texture2D(tScene, suv + vec2(t.x, 0.0)).rgb + texture2D(tScene, suv - vec2(t.x, 0.0)).rgb + texture2D(tScene, suv + vec2(0.0, t.y)).rgb + texture2D(tScene, suv - vec2(0.0, t.y)).rgb;
    vec3 sharp = col + (col - n * 0.25) * uSharpen;
    col = max(mix(col, sharp, 1.0), vec3(0.0));
  }
  col *= exposure;
  // ---- depth of field (interior) ----
  if (uHasDof > 0.5) {
    vec4 dof = texture2D(tDof, suv);
    float f = smoothstep(0.04, 0.55, dof.a);
    col = mix(col, dof.rgb * exposure, f);
  }
  // ---- ambient occlusion: bilateral upsample, strongest where the pixel is not directly sunlit ----
  if (uHasAO > 0.5) {
    vec2 aosz = vec2(textureSize(tAO, 0));
    vec2 hp = suv * aosz - 0.5;
    vec2 fr = fract(hp);
    ivec2 b = ivec2(floor(hp));
    float sum = 0.0, wsum = 0.0;
    for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
      ivec2 q = clamp(b + ivec2(i, j), ivec2(0), ivec2(aosz) - 1);
      vec2 s = texelFetch(tAO, q, 0).rg;
      float wb = (i == 0 ? 1.0 - fr.x : fr.x) * (j == 0 ? 1.0 - fr.y : fr.y);
      float wd = exp(-abs(s.g - pd) * 220.0);
      float w = wb * wd + 1e-4;
      sum += s.r * w; wsum += w;
    }
    float ao = sum / wsum;
    float lum = dot(col, LUMA);
    float direct = smoothstep(0.45, 2.2, lum);
    col *= mix(1.0, ao, uAOAmt * (1.0 - 0.55 * direct));
  }
  // ---- bloom ----
  if (uHasBloom > 0.5) col += texture2D(tBloom, suv).rgb * uBloom;
  if (wet > 0.01 && uHasBloom > 0.5) {
    // out-of-focus film of water on the glass: blend the blurred bloom-mip-sized neighbourhood in
    vec3 blur = vec3(0.0);
    for (int i = 0; i < 8; i++) { float a = float(i) * 0.785398; blur += texture2D(tScene, suv + vec2(cos(a), sin(a)) * 0.006 * (1.0 + float(i / 4))).rgb; }
    col = mix(col, blur * (exposure / 8.0), wet * 0.7);
  }
  // ---- god rays + lens flare ----
  if (uHasRays > 0.5) col += texture2D(tRays, uv).rgb * uRaysTint * uRays;
  float flareAmt = uFlare * texture2D(tSunVis, vec2(0.5)).r;
  if (flareAmt > 0.0005) col += lensFlare(uv) * flareAmt;
  col += vec3(0.85, 0.9, 1.0) * uFlash;
  // ---- optics: vignette (cos^4-like) ----
  vec2 q = (uv - 0.5) * vec2(uAspect, 1.0);
  float vr = length(q) * 1.25;
  col *= 1.0 - uVignette * smoothstep(0.35, 1.05, vr);
  // ---- tone map ----
  vec3 ldr;
  if (uToneMode < 0.5) ldr = filmic(col);
  else ldr = toneMapping(col / max(toneMappingExposure, 1e-4));
  ldr = applyGrade(ldr);
  gl_FragColor = vec4(ldr, 1.0);
  #include <colorspace_fragment>
  // ---- film grain (luminance-adaptive) + dither ----
  float g = hash12(gl_FragCoord.xy + fract(uTime) * 311.7) - 0.5;
  float gl = dot(gl_FragColor.rgb, vec3(0.333));
  gl_FragColor.rgb += g * uGrain * (1.0 - 0.7 * gl) + (hash12(gl_FragCoord.yx * 1.7 + fract(uTime * 0.7) * 97.0) - 0.5) / 255.0;
}
`;
