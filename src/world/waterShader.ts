/**
 * Water: drawn on the SAME vertex grids as the terrain chunks that contain water. The vertex shader
 * lifts every vertex to the water plane (+ Gerstner heave) and derives the water depth from the terrain
 * height (so depth, colour and the shoreline are exact and need no depth texture). The fragment shader sums
 * Gerstner waves for the normal, does Fresnel sky reflection, sun glitter, depth-based colour,
 * shoreline foam / whitecaps, and fades into THREE fog.
 */
import * as THREE from 'three';
import { GLSL_LIGHT_UNIFORMS, GLSL_NOISE, GLSL_LIGHTING } from './glslCommon';
import { sharedUniforms, type WorldUniforms } from './uniforms';
import { SPLIT_K } from './terrainShader';

const WAVES = /* glsl */ `
// dir.xy, wavelength, amplitude
const int NW = 8;
const vec4 WV[8] = vec4[8](
  vec4( 0.80,  0.60, 420.0, 1.40),
  vec4( 0.92,  0.38, 240.0, 1.05),
  vec4( 0.85,  0.52, 140.0, 0.75),
  vec4( 0.55,  0.83,  85.0, 0.42),
  vec4(-0.30,  0.95,  52.0, 0.24),
  vec4( 0.95, -0.30,  30.0, 0.13),
  vec4( 0.20,  0.98,  17.0, 0.065),
  vec4(-0.70,  0.71,   9.0, 0.032)
);
float waveOmega_(float k){ return sqrt(9.81 * k); }
`;

const vert = /* glsl */ `
attribute vec4 aEnv;
attribute vec2 aMisc;
uniform float uSplitK;
uniform float uWaterLevel;
uniform float uTime;
uniform vec3 uOffset;
varying vec3 vWorldPos;
varying float vDepth;
varying float vHeave;
${WAVES}
#include <fog_pars_vertex>
#include <logdepthbuf_pars_vertex>
void main(){
  vec3 pos = position;
  vec4 w0 = modelMatrix * vec4(pos, 1.0);
  float d = distance(w0.xyz, cameraPosition);
  float E = 2.0 * uSplitK * aEnv.y;
  float f = smoothstep(0.65 * E, E, d);
  float terrH = pos.y + aMisc.x + aEnv.x * f;     // terrain surface height at this vertex
  float depth = uWaterLevel - terrH;
  float spacing = aEnv.y / 32.0;
  float deep = smoothstep(0.0, 25.0, depth);
  float far = 1.0 - smoothstep(9000.0, 26000.0, d);
  float heave = 0.0;
  for (int i = 0; i < 5; i++){
    vec4 wv = WV[i];
    float k = 6.28318 / wv.z;
    float fade = 1.0 - smoothstep(wv.z * 0.10, wv.z * 0.30, spacing);
    float ph = k * dot(wv.xy, w0.xz - uOffset.xz) - waveOmega_(k) * uTime + float(i) * 1.7;
    heave += wv.w * sin(ph) * fade;
  }
  heave *= deep * far;
  vHeave = heave;
  vec3 wp = w0.xyz;
  wp.y = uWaterLevel + uOffset.y + heave - aMisc.x;
  vWorldPos = wp - uOffset;
  vDepth = depth;
  vec4 mvPosition = viewMatrix * vec4(wp, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
  #include <logdepthbuf_vertex>
}
`;

const frag = /* glsl */ `
#include <common>
${GLSL_LIGHT_UNIFORMS}
${GLSL_NOISE}
${GLSL_LIGHTING}
${WAVES}
varying vec3 vWorldPos;
varying float vDepth;
varying float vHeave;
#include <fog_pars_fragment>
#include <logdepthbuf_pars_fragment>

vec3 horizonColor_(){
  #ifdef USE_FOG
    return fogColor;
  #else
    return vec3(0.55, 0.68, 0.85);
  #endif
}
vec3 skyRefl_(vec3 R){
  float t = clamp(R.y, 0.0, 1.0);
  vec3 hor = horizonColor_();
  vec3 zen = uSkyColor * 1.5;
  vec3 c = mix(hor, zen, pow(t, 0.45));
  float sd = max(dot(R, normalize(uSunDir)), 0.0);
  c += uSunColor * (0.04 * pow(sd, 8.0) + 0.5 * pow(sd, 400.0));
  return c;
}

void main(){
  #include <logdepthbuf_fragment>
  float depth = vDepth;
  if (depth < -0.05) discard;
  vec3 P = vWorldPos;
  vec3 toCam = (cameraPosition - uOffset) - P;
  float dist = length(toCam);
  vec3 V = toCam / dist;

  // --- Gerstner wave normal (steepness Q) with distance based fade of the small waves
  float deep = smoothstep(0.0, 25.0, depth);
  float calm = mix(0.35, 1.0, deep);
  vec3 grad = vec3(0.0);
  float dydx = 0.0, dydz = 0.0, pinch = 0.0;
  float crest = 0.0;
  for (int i = 0; i < NW; i++){
    vec4 wv = WV[i];
    float k = 6.28318 / wv.z;
    float footprint = dist * 0.0012;               // approx pixel size in metres
    float fade = 1.0 - smoothstep(wv.z * 0.12, wv.z * 0.5, footprint * 6.0);
    float ph = k * dot(wv.xy, P.xz) - waveOmega_(k) * uTime + float(i) * 1.7;
    float wa = wv.w * k * fade * calm;
    float s = sin(ph), c = cos(ph);
    dydx += wv.x * wa * c;
    dydz += wv.y * wa * c;
    pinch += 0.8 * wa * s / float(NW) * 3.0;
    crest += wv.w * s * fade;
  }
  // capillary ripples from noise (animated, scrolled in different directions)
  float rf = 1.0 - smoothstep(25.0, 260.0, dist);
  float rf2 = 1.0 - smoothstep(8.0, 70.0, dist);
  vec2 rp = P.xz;
  vec4 r1 = noised3(vec3(rp * 0.55 + vec2(uTime * 0.35, uTime * 0.2), uTime * 0.25));
  vec4 r2 = noised3(vec3(rp * 1.7 - vec2(uTime * 0.5, -uTime * 0.3), uTime * 0.4 + 7.0));
  dydx += (r1.y * 0.05 * rf + r2.y * 0.02 * rf2) * calm;
  dydz += (r1.w * 0.05 * rf + r2.w * 0.02 * rf2) * calm;
  if (uWet > 0.001) {
    vec4 rr = noised3(vec3(P.xz * 2.4, uTime * 3.0));
    dydx += rr.y * 0.05 * uWet * rf; dydz += rr.w * 0.05 * uWet * rf;
  }
  vec3 N = normalize(vec3(-dydx, 1.0 - pinch * 0.25, -dydz));
  // flatten the normal in the far distance to hide shimmering
  N = normalize(mix(N, vec3(0.0, 1.0, 0.0), smoothstep(6000.0, 40000.0, dist) * 0.8));

  float NV = max(dot(N, V), 1e-3);
  float F = 0.02 + 0.98 * pow(1.0 - NV, 5.0);
  F = min(F, 0.95);

  // --- body colour: Beer-Lambert absorption of the seabed (red goes first) + in-scattered turquoise / deep blue
  vec3 sandBed = mix(vec3(0.34, 0.30, 0.20), vec3(0.16, 0.15, 0.12), smoothstep(0.0, 8.0, depth)) * (0.8 + 0.4 * noise2_(P.xz * 0.4));
  vec3 Tr = exp(-max(depth, 0.0) * vec3(0.46, 0.11, 0.075));
  vec3 scat = mix(vec3(0.045, 0.30, 0.30), vec3(0.008, 0.07, 0.13), smoothstep(0.5, 40.0, depth));
  vec3 lightIn = skyAmbient_(vec3(0.0, 1.0, 0.0)) * 0.9 + uSunColor * 0.26 * max(uSunDir.y, 0.0);
  vec3 body = (sandBed * Tr * 0.55 + scat * (1.0 - Tr * 0.6)) * lightIn;
  // murky green/brown near shallow shores & rivers
  body = mix(body, vec3(0.10, 0.20, 0.12) * lightIn, (1.0 - smoothstep(0.0, 2.5, depth)) * 0.2);
  // subsurface glow through wave crests towards the sun
  body += vec3(0.0, 0.08, 0.07) * uSunColor * max(crest, 0.0) * 0.12 * deep;

  float aDepth = 1.0 - exp(-depth * 0.42);
  aDepth = max(aDepth, 0.14) * smoothstep(0.0, 0.12, depth);

  // --- reflection + sun glitter
  vec3 R = reflect(-V, N);
  R.y = abs(R.y);
  vec3 refl = skyRefl_(R);
  vec3 L = normalize(uSunDir);
  vec3 H = normalize(L + V);
  float NH = max(dot(N, H), 0.0);
  float NL = max(dot(N, L), 0.0);
  float rough = 0.06 + 0.1 * smoothstep(500.0, 8000.0, dist);
  float a2 = rough * rough * rough * rough;
  float dd = NH * NH * (a2 - 1.0) + 1.0;
  float D = a2 / (PI * dd * dd);
  vec3 glitter = uSunColor * D * F * NL * 0.35 / (4.0 * NV + 0.05);
  glitter = min(glitter, vec3(30.0));

  // --- foam: breaking swell lines, swash residue and whitecaps
  float foamN = noise2_(P.xz * 0.9 + vec2(uTime * 0.12, 0.0)) * 0.6 + noise2_(P.xz * 3.1 - vec2(0.0, uTime * 0.2)) * 0.4;
  float shoreW = 1.0 - smoothstep(0.0, 1.5, depth);
  float surge = 0.5 + 0.5 * sin(depth * 3.1 - uTime * 1.2 + foamN * 4.0);
  float foam = shoreW * smoothstep(0.35, 0.8, foamN + 0.55 * surge * shoreW);
  foam += (1.0 - smoothstep(0.0, 0.3, depth)) * 0.85;
  float breaker = smoothstep(0.55, 0.9, 0.5 + 0.5 * sin(depth * 1.6 - uTime * 0.9 + foamN * 2.0)) * smoothstep(0.6, 1.4, depth) * (1.0 - smoothstep(2.0, 5.0, depth));
  foam += breaker * smoothstep(0.35, 0.7, foamN) * 0.75;
  float caps = smoothstep(0.62, 0.95, crest + (foamN - 0.5) * 0.5) * deep * (1.0 - smoothstep(3000.0, 9000.0, dist)) * 0.55;
  foam = clamp(foam + caps, 0.0, 1.0);
  vec3 foamCol = vec3(0.85, 0.88, 0.9) * (skyAmbient_(vec3(0.0, 1.0, 0.0)) * 0.8 + uSunColor * 0.35 * NL + 0.05);

  float alpha = clamp(aDepth * (1.0 - F) + F, 0.0, 1.0);
  vec3 col = body * (1.0 - F) * aDepth + refl * F;
  col += glitter;
  alpha = clamp(max(alpha, max(glitter.r, max(glitter.g, glitter.b)) * 0.25), 0.0, 1.0);
  col = col / max(alpha, 0.001);
  col = mix(col, foamCol, foam);
  alpha = max(alpha, foam * 0.95) * smoothstep(0.0, 0.1, depth + 0.05);

  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

export function createWaterMaterial(u: WorldUniforms, waterLevel: number): THREE.ShaderMaterial {
  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog]);
  Object.assign(uniforms, sharedUniforms(u), { uSplitK: { value: SPLIT_K }, uWaterLevel: { value: waterLevel } });
  return new THREE.ShaderMaterial({
    name: 'WaterMaterial',
    vertexShader: vert,
    fragmentShader: frag,
    uniforms,
    fog: true,
    lights: false,
    transparent: true,
    depthWrite: false,
  });
}
