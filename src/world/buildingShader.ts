/**
 * Instanced building material + unit geometries. Facades are computed in the fragment shader (windows, floors, bays,
 * brick, corrugated metal, roofs) with random lit / unlit windows at night. Per-instance records: see cityGen.ts.
 */
import * as THREE from 'three';
import { GLSL_LIGHT_UNIFORMS, GLSL_NOISE, GLSL_LIGHTING, GLSL_SHADOW_FRAG, GLSL_SHADOW_VERT, GLSL_SHADOW_VERT_PARS } from './glslCommon';
import { sharedUniforms, type WorldUniforms } from './uniforms';

export const RIDGE_FRAC = 0.32;

const vert = /* glsl */ `
attribute vec4 iA;   // x, y, z (base centre incl. foundation), rotY
attribute vec4 iB;   // w, h, d, type
attribute vec4 iC;   // seed, mat, lit, foundation
attribute float aPart; // 0 wall, 1 roof
uniform float uCullBase;
uniform float uCullPerM;
uniform vec3 uOffset;
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying vec3 vLocal;
varying vec3 vNL;
varying vec4 vC;
varying vec3 vDim;
varying float vPart;
varying float vType;
#include <fog_pars_vertex>
#include <logdepthbuf_pars_vertex>
${GLSL_SHADOW_VERT_PARS}
void main(){
  vec3 base = iA.xyz;
  vec3 dim = iB.xyz;
  vec3 camL = cameraPosition - uOffset;
  float dist = distance(base, camL);
  float cutoff = (uCullBase + uCullPerM * min(iB.y, 260.0)) * (0.92 + 0.16 * fract(iC.x * 91.7));
  vPart = aPart; vType = iB.w; vC = iC; vDim = dim; vLocal = vec3(0.0); vNL = normal; vWorldPos = base; vNormalW = vec3(0.0, 1.0, 0.0);
  if (dist > cutoff) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec3 p = position;
  float ridge = ${RIDGE_FRAC.toFixed(3)} * dim.y;
  vec3 n = normal;
  float yUnit = p.y;
  vec3 loc;
  if (iB.w > 0.5) {   // gable: y in [0,1] wall, y in (1,2] ridge ramp encoded as 1 + t
    float wall = min(yUnit, 1.0);
    float roofT = max(yUnit - 1.0, 0.0);
    loc = vec3(p.x * dim.x, wall * dim.y + roofT * ridge, p.z * dim.z);
    if (abs(n.y) > 0.3 && abs(n.z) > 0.3) n = normalize(vec3(0.0, dim.z * 0.5, sign(n.z) * ridge));
  } else {
    loc = vec3(p.x * dim.x, p.y * dim.y, p.z * dim.z);
  }
  vLocal = loc;
  float c = cos(iA.w), s = sin(iA.w);
  vec3 lr = vec3(c * loc.x + s * loc.z, loc.y, -s * loc.x + c * loc.z);
  vec3 nr = vec3(c * n.x + s * n.z, n.y, -s * n.x + c * n.z);
  vec4 wp = modelMatrix * vec4(base + lr, 1.0);
  vWorldPos = wp.xyz;
  vNormalW = normalize(mat3(modelMatrix) * nr);
  // face normal in the building frame (for facade coordinates); roof planes keep their tilted normal
  vNL = normal;
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
  #include <logdepthbuf_vertex>
  #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
    vDirectionalShadowCoord[ 0 ] = directionalShadowMatrix[ 0 ] * ( wp + vec4( vNormalW * directionalLightShadows[ 0 ].shadowNormalBias, 0.0 ) );
  #endif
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
varying vec3 vLocal;
varying vec3 vNL;
varying vec4 vC;
varying vec3 vDim;
varying float vPart;
varying float vType;
#include <fog_pars_fragment>
#include <logdepthbuf_pars_fragment>

vec3 wallPalette_(int mat, float r){
  if (mat == 0) return mix(vec3(0.30, 0.30, 0.31), vec3(0.50, 0.47, 0.42), r);
  if (mat == 2) return mix(vec3(0.2, 0.125, 0.1), vec3(0.3, 0.21, 0.17), r);
  if (mat == 3) {
    if (r < 0.2) return vec3(0.55, 0.5, 0.4);
    if (r < 0.4) return vec3(0.6, 0.58, 0.52);
    if (r < 0.55) return vec3(0.5, 0.42, 0.3);
    if (r < 0.7) return vec3(0.42, 0.5, 0.52);
    if (r < 0.85) return vec3(0.6, 0.35, 0.28);
    return vec3(0.62, 0.62, 0.6);
  }
  if (mat == 4) return mix(vec3(0.34, 0.38, 0.42), vec3(0.5, 0.48, 0.42), r);
  return vec3(0.35, 0.35, 0.34);
}

void main(){
  #include <logdepthbuf_fragment>
  vec3 P = vWorldPos;
  vec3 V = normalize(cameraPosition - P);
  vec3 N = normalize(vNormalW);
  if (!gl_FrontFacing) N = -N;
  float seed = vC.x;
  int mat = int(vC.y + 0.5);
  float litFrac = vC.z;
  float found = vC.w;
  float yy = vLocal.y - found;                  // height above ground
  vec3 albedo; float rough = 0.85, f0 = 0.04, metal = 0.0;
  vec3 emis = vec3(0.0);
  float occ = 0.55 + 0.45 * smoothstep(0.0, 8.0, yy);
  float dist = distance(cameraPosition, P);
  float roofFlag = (vPart > 0.5 || (vType > 0.5 && abs(vNL.y) > 0.3 && abs(vNL.z) > 0.3)) ? 1.0 : 0.0;
  float flatTop = (vPart > 0.5 && vType < 0.5) ? 1.0 : 0.0;
  float gablePlane = (vType > 0.5 && abs(vNL.y) > 0.3 && abs(vNL.z) > 0.3) ? 1.0 : 0.0;
  float r1 = fract(seed * 17.31 + 0.13);
  float r2 = fract(seed * 5.77 + 0.71);
  vec3 wall = wallPalette_(mat, r1);

  if (flatTop > 0.5) {
    // flat roof: gravel / membrane with rooftop equipment squares
    vec2 q = vLocal.xz;
    float gn = noise2_(q * 2.5 + seed * 30.0);
    albedo = mix(vec3(0.16, 0.16, 0.16), vec3(0.28, 0.27, 0.25), gn);
    vec2 cc = floor(q / 6.0 + seed * 11.0);
    float eq = step(0.78, hash21_(cc + seed * 53.0));
    vec2 fc = fract(q / 6.0 + seed * 11.0);
    float box = eq * step(0.2, fc.x) * step(fc.x, 0.8) * step(0.2, fc.y) * step(fc.y, 0.8);
    albedo = mix(albedo, vec3(0.5, 0.5, 0.52), box);
    float edge = min(min(abs(vLocal.x) - 0.0, 0.0), 0.0);
    rough = 0.9;
    occ = 0.9;
  } else if (gablePlane > 0.5) {
    // pitched roof: tiles / slate
    float pick = fract(seed * 13.7);
    vec3 tile = pick < 0.4 ? vec3(0.22, 0.075, 0.045) : (pick < 0.65 ? vec3(0.07, 0.07, 0.085) : (pick < 0.85 ? vec3(0.15, 0.09, 0.06) : vec3(0.11, 0.125, 0.105)));
    if (mat == 4) tile = vec3(0.30, 0.31, 0.33);
    float rows = 0.5 + 0.5 * sin(vLocal.z * 7.0 * sign(vNL.z) + vLocal.y * 9.0);
    albedo = tile * (0.8 + 0.3 * noise2_(vLocal.xz * 3.0 + seed * 9.0)) * (0.9 + 0.1 * rows);
    rough = mat == 4 ? 0.45 : 0.85;
    if (mat == 4) metal = 0.4;
    occ = 0.95;
  } else {
    // walls
    bool alongX = abs(vNL.z) > 0.5;
    vec2 fc = vec2((alongX ? vLocal.x : vLocal.z) + seed * 41.0, yy);
    float bay = 3.0, flr = 3.6, ww = 0.62, wh = 0.55;
    vec3 glass = vec3(0.018, 0.032, 0.05);
    if (mat == 1) { bay = 1.8; flr = 3.8; ww = 0.93; wh = 0.82; glass = mix(vec3(0.03, 0.06, 0.08), vec3(0.05, 0.06, 0.04), r2) * (0.8 + 0.4 * noise2_(fc * 0.1 + seed)); }
    else if (mat == 2) { bay = 3.4; flr = 3.3; ww = 0.42; wh = 0.5; }
    else if (mat == 3) { bay = 4.2; flr = 2.8; ww = 0.36; wh = 0.42; }
    else if (mat == 4) { bay = 6.0; flr = 5.5; ww = 0.7; wh = 0.15; }
    else if (mat >= 5) { bay = 1000.0; flr = 1000.0; ww = 0.0; wh = 0.0; }
    vec2 cell = vec2(fc.x / bay, fc.y / flr);
    vec2 cid = floor(cell);
    vec2 f = fract(cell);
    float winX = step((1.0 - ww) * 0.5, f.x) * step(f.x, 1.0 - (1.0 - ww) * 0.5);
    float winY = step(0.3, f.y) * step(f.y, 0.3 + wh);
    if (mat == 4) winY = step(0.78, f.y) * step(f.y, 0.93);
    float win = winX * winY * step(0.0, yy - 0.2);
    // ground floor: shop fronts / doors on larger buildings
    if (yy < flr && mat != 3 && mat != 4 && mat != 5) { win = winX * step(0.12, f.y) * step(f.y, 0.78); }
    if (mat == 3 && yy < flr * 0.98 && cid.x == 1.0) { win = 0.0; }
    float fw = max(fwidth(cell.x), fwidth(cell.y));
    float aa = smoothstep(0.25, 0.85, fw);
    albedo = wall * (0.85 + 0.3 * noise2_(fc * 0.35 + seed * 7.0));
    if (mat == 2) { vec2 br = vec2(fc.x / 0.24, fc.y / 0.075 + 0.5 * floor(fc.x / 0.24)); float m = 1.0 - smoothstep(0.0, 0.07, min(fract(br.x), fract(br.y))) * 0.0; albedo *= 0.9 + 0.2 * hash21_(floor(br)); }
    if (mat == 4) { albedo *= 0.88 + 0.12 * sin(fc.x * 34.0); rough = 0.45; metal = 0.35; }
    if (mat == 5) { albedo = vec3(0.32, 0.32, 0.31) * (0.8 + 0.4 * noise2_(vLocal.xz * 0.5)); rough = 0.9; }
    if (mat == 6) { albedo = vec3(0.30, 0.32, 0.31) * (0.85 + 0.3 * noise2_(vLocal.xy * 2.0)); rough = 0.5; metal = 0.5; }
    // window panels
    float lit = step(hash21_(cid + seed * 97.0 + (alongX ? 0.0 : 37.0)), litFrac) * uLights;
    vec3 emCol = hash21_(cid + seed * 53.0 + 9.0) < 0.78 ? vec3(1.0, 0.76, 0.46) : (hash21_(cid + 4.0 + seed) < 0.6 ? vec3(0.85, 0.92, 1.0) : vec3(0.5, 0.65, 1.0));
    float lum = 0.55 + 0.9 * hash21_(cid + seed * 3.0);
    vec3 skyRefl = skyAmbient_(reflect(-V, N)) * 0.55;
    vec3 gcol = glass + skyRefl * (mat == 1 ? 0.6 : 0.25);
    float wf = win * (1.0 - aa);
    albedo = mix(albedo, glass, wf);
    // far away: blend to the average appearance
    float avgWin = ww * wh * (mat == 4 ? 0.2 : 1.0);
    albedo = mix(albedo, mix(albedo, glass, avgWin), aa * step(0.5, 1.0 - float(mat >= 5)));
    if (mat == 1) { rough = mix(0.5, 0.06, wf); f0 = mix(0.04, 0.08, wf); metal = 0.0; }
    else rough = mix(rough, 0.08, wf);
    emis += emCol * lum * lit * wf * 1.4;
    emis += emCol * litFrac * avgWin * aa * uLights * 0.075 * (0.6 + 0.8 * r2) * step(0.5, 1.0 - float(mat >= 5));
    albedo += gcol * wf * 0.0;
    // grime near the ground, rain streaks
    albedo *= 1.0 - 0.18 * (1.0 - smoothstep(0.0, 3.0, yy));
    // cornices
    float band = 1.0 - smoothstep(0.0, 0.1, abs(f.y - 0.0)) ;
    albedo *= 1.0 - 0.1 * band * (1.0 - wf) * (1.0 - aa);
  }
  if (uWet > 0.001) { albedo *= 1.0 - 0.28 * uWet; rough = mix(rough, rough * 0.55, uWet); }
  float shadow = min(sunShadow_(), cloudShadow_(P.xz - uOffset.xz));
  vec3 col = shadePBR_(albedo, N, V, rough, f0, occ, shadow, metal) + emis;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

export function createBuildingMaterial(u: WorldUniforms): THREE.ShaderMaterial {
  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, THREE.UniformsLib.lights]);
  Object.assign(uniforms, sharedUniforms(u), { uCullBase: { value: 3300 }, uCullPerM: { value: 140 } });
  return new THREE.ShaderMaterial({
    name: 'BuildingMaterial', vertexShader: vert, fragmentShader: frag, uniforms, fog: true, lights: true, side: THREE.DoubleSide,
  });
}

// ---------------------------------------------------------------------------------------------------------------------
function build(pos: number[], nor: number[], part: number[], idx: number[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('aPart', new THREE.Float32BufferAttribute(part, 1));
  g.setIndex(idx);
  return g;
}

/** Unit box: x,z in [-0.5, 0.5], y in [0, 1]; 4 walls + top (part 1). */
export function buildUnitBox(): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [], part: number[] = [], idx: number[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[], n: number[], p: number) => {
    const base = pos.length / 3;
    for (const v of [a, b, c, d]) { pos.push(...v); nor.push(...n); part.push(p); }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  quad([-0.5, 0, 0.5], [0.5, 0, 0.5], [0.5, 1, 0.5], [-0.5, 1, 0.5], [0, 0, 1], 0);
  quad([0.5, 0, -0.5], [-0.5, 0, -0.5], [-0.5, 1, -0.5], [0.5, 1, -0.5], [0, 0, -1], 0);
  quad([0.5, 0, 0.5], [0.5, 0, -0.5], [0.5, 1, -0.5], [0.5, 1, 0.5], [1, 0, 0], 0);
  quad([-0.5, 0, -0.5], [-0.5, 0, 0.5], [-0.5, 1, 0.5], [-0.5, 1, -0.5], [-1, 0, 0], 0);
  quad([-0.5, 1, 0.5], [0.5, 1, 0.5], [0.5, 1, -0.5], [-0.5, 1, -0.5], [0, 1, 0], 1);
  return build(pos, nor, part, idx);
}

/** Unit gable: walls y in [0,1]; the roof ramps from y = 1 (eaves, z = +-0.5) to y = 2 (ridge, z = 0) which the shader maps to RIDGE_FRAC*h. */
export function buildUnitGable(): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [], part: number[] = [], idx: number[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[], n: number[], p: number) => {
    const base = pos.length / 3;
    for (const v of [a, b, c, d]) { pos.push(...v); nor.push(...n); part.push(p); }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  const tri = (a: number[], b: number[], c: number[], n: number[], p: number) => {
    const base = pos.length / 3;
    for (const v of [a, b, c]) { pos.push(...v); nor.push(...n); part.push(p); }
    idx.push(base, base + 1, base + 2);
  };
  quad([-0.5, 0, 0.5], [0.5, 0, 0.5], [0.5, 1, 0.5], [-0.5, 1, 0.5], [0, 0, 1], 0);
  quad([0.5, 0, -0.5], [-0.5, 0, -0.5], [-0.5, 1, -0.5], [0.5, 1, -0.5], [0, 0, -1], 0);
  quad([0.5, 0, 0.5], [0.5, 0, -0.5], [0.5, 1, -0.5], [0.5, 1, 0.5], [1, 0, 0], 0);
  quad([-0.5, 0, -0.5], [-0.5, 0, 0.5], [-0.5, 1, 0.5], [-0.5, 1, -0.5], [-1, 0, 0], 0);
  tri([0.5, 1, 0.5], [0.5, 1, -0.5], [0.5, 2, 0], [1, 0, 0], 0);
  tri([-0.5, 1, -0.5], [-0.5, 1, 0.5], [-0.5, 2, 0], [-1, 0, 0], 0);
  // roof planes; stored normals (0, .7, +-.7) are replaced per instance in the vertex shader
  quad([-0.5, 1, 0.5], [0.5, 1, 0.5], [0.5, 2, 0], [-0.5, 2, 0], [0, 0.7, 0.7], 1);
  quad([0.5, 1, -0.5], [-0.5, 1, -0.5], [-0.5, 2, 0], [0.5, 2, 0], [0, 0.7, -0.7], 1);
  return build(pos, nor, part, idx);
}
