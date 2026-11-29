/**
 * Procedural material for man-made props (terminal, hangars, tower, tanks, aircraft, cars, signs). Everything is computed
 * in the fragment shader from metre-space UVs + a per-vertex material id: no textures.
 *  ids: 0 painted plaster/concrete, 1 corrugated metal, 2 glass, 3 roof membrane, 4 dark concrete/asphalt,
 *       5 hangar door, 6 window facade, 7 painted steel (tanks), 8 emissive fixture lens,
 *       9 livery colour (instance colour), 10 airliner fuselage, 11 taxiway sign, 12 rubber / bridge bellows,
 *       13 curtain-wall glass facade (terminal), 14 car body (instance colour), 15 engine nacelle / dark metal
 */
import * as THREE from 'three';
import { GLSL_LIGHT_UNIFORMS, GLSL_NOISE, GLSL_LIGHTING, GLSL_SHADOW_FRAG, GLSL_SHADOW_VERT, GLSL_SHADOW_VERT_PARS } from './glslCommon';
import { sharedUniforms, type WorldUniforms } from './uniforms';

const vert = /* glsl */ `
attribute vec3 color;
attribute vec3 aTan;
attribute float aMatId;
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying vec3 vTanW;
varying vec3 vCol;
varying vec3 vInst;
varying vec2 vUv;
varying float vMat;
varying float vHy;
#include <fog_pars_vertex>
#include <logdepthbuf_pars_vertex>
${GLSL_SHADOW_VERT_PARS}
void main(){
  vec4 lp = vec4(position, 1.0);
  vec3 ln = normal;
  vec3 lt = aTan;
  vInst = vec3(1.0);
  #ifdef USE_INSTANCING
    lp = instanceMatrix * lp;
    ln = mat3(instanceMatrix) * ln;
    lt = mat3(instanceMatrix) * lt;
  #endif
  #ifdef USE_INSTANCING_COLOR
    vInst = instanceColor;
  #endif
  vHy = lp.y;
  vec4 wp = modelMatrix * lp;
  vWorldPos = wp.xyz;
  vNormalW = normalize(mat3(modelMatrix) * ln);
  vTanW = normalize(mat3(modelMatrix) * lt);
  vCol = color;
  vUv = uv;
  vMat = aMatId;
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
${GLSL_SHADOW_FRAG}
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying vec3 vTanW;
varying vec3 vCol;
varying vec3 vInst;
varying vec2 vUv;
varying float vMat;
varying float vHy;
#include <fog_pars_fragment>
#include <logdepthbuf_pars_fragment>
void main(){
  #include <logdepthbuf_fragment>
  vec3 P = vWorldPos;
  vec3 V = normalize(cameraPosition - P);
  float dcam = distance(cameraPosition, P);
  vec3 N = normalize(vNormalW);
  if (!gl_FrontFacing) N = -N;
  vec3 T = normalize(vTanW);
  vec3 B = normalize(cross(N, T));
  int id = int(vMat + 0.5);
  vec2 uv = vUv;
  vec3 albedo = vCol;
  float rough = 0.85, f0 = 0.04, metal = 0.0;
  vec3 emis = vec3(0.0);
  float n1 = noise2_(uv * 2.3 + vHy * 0.2);
  float n2 = noise2_(uv * 0.35 + 3.0);
  float h = vHy;
  float grime = 1.0 - 0.28 * (1.0 - smoothstep(0.0, 2.2, h)) - 0.18 * (1.0 - n2);
  float lights = uLights;
  vec3 skyRefl = skyAmbient_(reflect(-V, N)) * 1.2;

  if (id == 0) {                       // plaster / concrete
    albedo *= (0.86 + 0.28 * n1) * grime;
    float streak = noise2_(vec2(uv.x * 3.0, uv.y * 0.18));
    albedo *= 1.0 - 0.18 * smoothstep(0.55, 0.9, streak);
    rough = 0.9;
  } else if (id == 1) {                // corrugated metal
    float ph = uv.x * 34.9;            // ~0.18 m pitch
    float aaR = 1.0 - smoothstep(1.2, 3.5, fwidth(ph));
    float rib = sin(ph) * aaR;
    N = normalize(N + T * (0.55 * cos(ph) * aaR));
    albedo *= (0.8 + 0.22 * rib) * (0.9 + 0.2 * n1) * grime;
    rough = 0.42; f0 = 0.05; metal = 0.55;
  } else if (id == 2) {                // glass
    albedo = vec3(0.012, 0.03, 0.05);
    rough = 0.04; f0 = 0.07;
    emis = vec3(0.9, 0.7, 0.35) * 0.25 * lights;
  } else if (id == 3) {                // roof membrane / gravel
    albedo *= (0.8 + 0.35 * noise2_(uv * 6.0)) * (0.9 + 0.2 * n2);
    rough = 0.95;
  } else if (id == 4) {                // dark concrete
    albedo *= (0.8 + 0.3 * noise2_(uv * 5.0)) * grime;
    rough = 0.92;
  } else if (id == 5) {                // hangar door: vertical panels with seams
    float fx = fract(uv.x / 4.0);
    float edge = min(fx, 1.0 - fx);
    float aaD = 1.0 - smoothstep(1.2, 3.5, fwidth(uv.x * 34.9));
    albedo *= (0.8 + 0.12 * sin(uv.x * 34.9) * aaD) * grime;
    albedo *= 0.65 + 0.35 * smoothstep(0.0, 0.03, edge);
    N = normalize(N + T * (0.4 * cos(uv.x * 34.9) * aaD));
    rough = 0.5; metal = 0.4;
  } else if (id == 6) {                // window facade (ribbon windows) on plaster
    vec2 cell = vec2(uv.x / 3.2, uv.y / 3.0);
    vec2 f = fract(cell);
    vec2 cid = floor(cell);
    float win = step(0.12, f.x) * step(f.x, 0.88) * step(0.28, f.y) * step(f.y, 0.86);
    albedo *= (0.86 + 0.28 * n1) * grime;
    float lit = step(0.55, hash21_(cid + 11.0)) * lights;
    vec3 glass = vec3(0.015, 0.035, 0.055);
    albedo = mix(albedo, glass, win);
    rough = mix(0.9, 0.05, win); f0 = mix(0.04, 0.07, win);
    emis = win * lit * vec3(1.0, 0.8, 0.45) * 0.5;
  } else if (id == 7) {                // painted steel tank
    albedo *= (0.85 + 0.2 * n1);
    rough = 0.5; metal = 0.25; f0 = 0.05;
  } else if (id == 9) {                // livery colour
    albedo = vInst * (0.9 + 0.1 * n1);
    rough = 0.35; f0 = 0.05; metal = 0.1;
  } else if (id == 10) {               // airliner fuselage: white paint, belly grey, window row, cheat line, panel lines
    float arc = uv.y;                   // metres around the cross section from the belly (0) over the roof
    vec3 paint = vec3(0.74, 0.75, 0.77);
    float belly = 1.0 - smoothstep(0.35, 0.6, vCol.g);   // vertex colour marks belly
    albedo = mix(paint, vec3(0.38, 0.39, 0.41), belly);
    float panel = 1.0 - smoothstep(0.0, 0.03, min(abs(fract(uv.x / 3.2) - 0.5) - 0.48 + 0.02, 0.0) * -1.0);
    albedo *= 0.93 + 0.07 * hash21_(floor(vec2(uv.x / 3.2, arc / 1.7)));
    float wy = vCol.r;                  // 0..1 position on the side (set to 1 near the window row)
    float winRow = step(0.5, vCol.b);
    vec2 wc = vec2(uv.x / 0.53, 0.0);
    float wx = abs(fract(wc.x) - 0.5);
    float win = step(wx, 0.28) * winRow;
    albedo = mix(albedo, vec3(0.02, 0.03, 0.045), win);
    emis = win * vec3(1.0, 0.82, 0.55) * 0.35 * lights;
    float cheat = vCol.b > 0.2 && vCol.b < 0.45 ? 1.0 : 0.0;
    albedo = mix(albedo, vInst * 0.9, cheat);
    rough = 0.32; f0 = 0.05; metal = 0.15;
  } else if (id == 11) {               // taxiway / runway sign (backlit)
    vec2 g = floor(uv * vec2(1.6, 1.4));
    float blk = step(0.45, hash21_(g + 5.0)) * step(0.12, fract(uv.x * 1.6)) * step(fract(uv.x * 1.6), 0.88) * step(0.15, fract(uv.y * 1.4)) * step(fract(uv.y * 1.4), 0.85);
    vec3 bg = vCol;
    vec3 fg = (bg.r > 0.6 && bg.g < 0.3) ? vec3(0.95) : vec3(0.02);
    albedo = mix(bg, fg, blk);
    emis = albedo * (0.2 + 1.4 * lights);
    albedo *= 0.5;
    rough = 0.4;
  } else if (id == 12) {               // rubber / bellows
    albedo *= 0.85 + 0.2 * n1;
    rough = 0.9;
  } else if (id == 13) {               // curtain-wall glass facade
    vec2 cell = vec2(uv.x / 1.5, uv.y / 4.0);
    vec2 f = fract(cell);
    vec2 cid = floor(cell);
    float mull = 1.0 - step(0.045, min(f.x, 1.0 - f.x)) * step(0.02, min(f.y, 1.0 - f.y));
    vec3 tint = mix(vec3(0.02, 0.05, 0.065), vec3(0.04, 0.07, 0.075), hash21_(cid + 4.0));
    albedo = mix(tint, vec3(0.12, 0.12, 0.13), mull);
    rough = mix(0.03, 0.45, mull); f0 = mix(0.06, 0.04, mull); metal = mull * 0.4;
    float lit = step(0.28, hash21_(cid + 37.0)) * (0.5 + 0.5 * hash21_(cid + 3.0));
    emis = (1.0 - mull) * lit * mix(vec3(1.0, 0.78, 0.45), vec3(0.8, 0.9, 1.0), step(0.8, hash21_(cid + 9.0))) * 0.75 * lights;
  } else if (id == 14) {               // car body
    albedo = vInst * (0.6 + 0.4 * n1);
    rough = 0.25; f0 = 0.05; metal = 0.3;
  } else if (id == 15) {               // dark metal / engines
    albedo *= 0.8 + 0.3 * n1;
    rough = 0.35; metal = 0.6; f0 = 0.05;
  } else {                             // emissive fixture lens
    emis = albedo * (0.4 + 1.6 * lights);
    albedo *= 0.2;
    rough = 0.2;
  }
  if (uWet > 0.001) { albedo *= 1.0 - 0.3 * uWet; rough = mix(rough, rough * 0.5, uWet); }

  float shadow = min(sunShadow_(), cloudShadow_(P.xz - uOffset.xz));
  vec3 col = shadePBR_(albedo, N, V, rough, f0, 0.9 + 0.1 * n2, shadow, metal) + emis;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

export function createPropMaterial(u: WorldUniforms): THREE.ShaderMaterial {
  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, THREE.UniformsLib.lights]);
  Object.assign(uniforms, sharedUniforms(u));
  return new THREE.ShaderMaterial({
    name: 'PropMaterial',
    vertexShader: vert,
    fragmentShader: frag,
    uniforms,
    fog: true,
    lights: true,
    side: THREE.DoubleSide,
  });
}
