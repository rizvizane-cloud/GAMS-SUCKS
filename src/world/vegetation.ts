/**
 * Instanced vegetation: spruce, pine, oak, columnar (poplar / birch) trees, shrubs, rocks.
 *  - Placement is generated per cell (deterministic, in the worker pool) from the shared land-cover model.
 *  - Near (< ~330 m): low-poly 3D instances that CAST shadows into the key light's shadow map (custom instanced depth
 *    material, within ~170 m of the camera). Mid/far: procedural camera-facing billboards (alpha-tested shapes computed in
 *    the fragment shader) with the same colours / seasonal tint as the 3D models, tier A = individual trees to ~1.5 km,
 *    tier B = big "stand" billboards to ~7 km.
 *  - Per-instance randomised LOD thresholds avoid visible popping rings. Wind sway in the vertex shader.
 *  - 8 draw calls total: 6 near meshes + 2 billboard meshes (instance data is merged per species group).
 */
import * as THREE from 'three';
import { GenPool } from './genPool';
import { buildBroadleaf, buildConifer, buildPine, buildRock, buildShrub, buildSlender } from './vegGeometry';
import { CELL_FAR, CELL_TREE, CELL_UNDER, CellType, VEG_REC } from './vegGen';
import { GLSL_LIGHT_UNIFORMS, GLSL_NOISE, GLSL_LIGHTING, GLSL_CLOUD_SHADOW } from './glslCommon';
import { sharedUniforms, type WorldUniforms } from './uniforms';

const R_TREES = 1750; // tier A cell radius
const R_FAR = 7500; // tier B cell radius
const R_FAR_MIN = 1250;
const R_UNDER = 500;
const NEAR_TREE = 300;
const NEAR_SHRUB = 230;
const NEAR_ROCK = 420;
const TIER_SPLIT = 1500;
const SHADOW_DIST = 170;

const CAP_NEAR = 12000;
const CAP_SHRUB = 16000;
const CAP_ROCK = 9000;
const CAP_BB = 140000;

interface Cell {
  type: CellType;
  ci: number;
  cj: number;
  cx: number;
  cz: number;
  state: 0 | 1 | 2;
  data: Float32Array | null;
  lastUsed: number;
}

/** seasonal foliage tint: autumn patches and yellower greens, shared by 3D trees and billboards */
const SEASON = /* glsl */ `
vec3 foliageSeason_(vec3 col, vec2 xz, float r, float broad){
  float green = step(col.r * 1.12, col.g);
  float a = smoothstep(0.66, 0.9, noise2_(xz * 0.00032 + 4.0) + 0.25 * (r - 0.5)) * broad * green;
  float y = smoothstep(0.42, 0.72, noise2_(xz * 0.0014 + 9.0)) * broad * green;
  vec3 autumn = mix(vec3(2.0, 1.25, 0.4), vec3(2.3, 0.85, 0.35), fract(r * 7.13));
  col = mix(col, col * autumn, a * 0.85);
  col *= mix(vec3(1.0), vec3(1.25, 1.12, 0.62), y * 0.55);
  return col;
}
`;

const nearVert = /* glsl */ `
attribute vec3 color;
attribute vec4 iPos;
attribute vec4 iAux;
uniform float uNearMax;
uniform float uSway;
uniform float uTime;
uniform vec3 uOffset;
varying vec3 vCol;
varying vec3 vNormalW;
varying vec3 vWorldPos;
varying float vTint;
varying float vHf;
#include <fog_pars_vertex>
#include <logdepthbuf_pars_vertex>
void main(){
  vec3 base = iPos.xyz;
  float scale = iPos.w;
  vHf = max(position.y, 0.0);
  float dist = distance(base, cameraPosition - uOffset);
  float cutoff = uNearMax * (0.85 + 0.3 * iAux.y);
  vTint = iAux.y;
  if (dist > cutoff) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vCol = vec3(0.0); vNormalW = vec3(0,1,0); vWorldPos = base; return; }
  float c = cos(iAux.x), s = sin(iAux.x);
  vec3 p = position;
  vec3 n = normal;
  p.xz *= iAux.z;
  p = vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z);
  n = vec3(c * n.x + s * n.z, n.y, -s * n.x + c * n.z);
  float hf = max(position.y, 0.0);
  float t = uTime;
  float gust = 0.6 + 0.4 * sin(t * 0.37 + base.x * 0.01);
  vec2 wind = vec2(sin(t * 1.3 + base.x * 0.05 + base.z * 0.031), cos(t * 1.1 + base.z * 0.047 + base.x * 0.02)) * gust;
  p.xz += wind * (uSway * hf * hf);
  p += n * (0.012 * uSway * hf * sin(t * 6.0 + position.x * 31.0 + position.z * 27.0 + iAux.y * 20.0));
  vec3 wp = (modelMatrix * vec4(base + p * scale, 1.0)).xyz;
  vCol = color * (0.82 + 0.36 * iAux.y) * vec3(1.0 + 0.1 * (iAux.y - 0.5), 1.0, 1.0 - 0.15 * (iAux.y - 0.5));
  vNormalW = normalize(mat3(modelMatrix) * n);
  vWorldPos = wp;
  vec4 mvPosition = viewMatrix * vec4(wp, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
  #include <logdepthbuf_vertex>
}
`;
const nearFrag = /* glsl */ `
#include <common>
${GLSL_LIGHT_UNIFORMS}
${GLSL_NOISE}
${GLSL_LIGHTING}
${GLSL_CLOUD_SHADOW}
${SEASON}
uniform float uRough;
uniform float uBroad;
varying vec3 vCol;
varying vec3 vNormalW;
varying vec3 vWorldPos;
varying float vTint;
varying float vHf;
#include <fog_pars_fragment>
#include <logdepthbuf_pars_fragment>
void main(){
  #include <logdepthbuf_fragment>
  vec3 N = normalize(vNormalW);
  if (!gl_FrontFacing) N = -N;
  vec3 V = normalize(cameraPosition - vWorldPos);
  float grain = noise3_(vWorldPos * 6.0);
  vec3 alb = vCol * (0.88 + 0.24 * grain);
  alb = foliageSeason_(alb, vWorldPos.xz - uOffset.xz, vTint, uBroad);
  float occ = mix(0.5, 1.0, smoothstep(0.08, 0.8, vHf)) * (0.85 + 0.15 * grain);
  float cs = cloudShadow_(vWorldPos.xz - uOffset.xz);
  vec3 col = shadePBR_(alb, N, V, uRough, 0.03, occ, cs, 0.0);
  float tr = max(dot(-N, normalize(uSunDir)), 0.0) * max(dot(-V, normalize(uSunDir)), 0.0);
  col += uSunColor * alb * vec3(0.8, 1.0, 0.4) * tr * 0.35 * step(0.5, uRough * 2.0) * cs;
  if (uWet > 0.001) col *= 1.0 - 0.18 * uWet;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

const bbVert = /* glsl */ `
attribute vec2 corner;
attribute vec4 iPos;
attribute vec4 iAux;   // yaw, tint, widthScale, tier (0 = near tier, 1 = far tier)
uniform float uNearCut;
uniform float uTierSplit;
uniform float uWidth;
uniform float uSway;
uniform float uTime;
uniform vec3 uOffset;
varying vec2 vUv;
varying float vTint;
varying float vWs;
varying vec3 vRight;
varying vec3 vToCam;
varying vec3 vWorldPos;
#include <fog_pars_vertex>
#include <logdepthbuf_pars_vertex>
void main(){
  vec3 base = iPos.xyz;
  float scale = iPos.w;
  vec3 toCam = (cameraPosition - uOffset) - base;
  float dist = length(toCam);
  float r = iAux.y;
  float split = uTierSplit * (0.9 + 0.2 * r);
  bool cull = false;
  if (iAux.w < 0.5) { cull = dist < uNearCut * (0.85 + 0.3 * r) || dist > split; }
  else { cull = dist < split; }
  vTint = r; vWs = iAux.z;
  if (cull) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vUv = vec2(0.0); vRight = vec3(1,0,0); vToCam = vec3(0,0,1); vWorldPos = base; return; }
  vec2 d = normalize(toCam.xz + vec2(1e-4));
  vec3 right = vec3(d.y, 0.0, -d.x);
  float w = scale * uWidth * iAux.z;
  vec3 wp = base + right * corner.x * w + vec3(0.0, corner.y * scale, 0.0);
  float t = uTime;
  vec2 wind = vec2(sin(t * 1.3 + base.x * 0.05 + base.z * 0.031), cos(t * 1.1 + base.z * 0.047)) * (0.6 + 0.4 * sin(t * 0.37 + base.x * 0.01));
  wp.xz += wind * uSway * corner.y * corner.y * scale;
  vUv = vec2(corner.x + 0.5, corner.y);
  vRight = right;
  vToCam = vec3(d.x, 0.0, d.y);
  wp = (modelMatrix * vec4(wp, 1.0)).xyz;
  vWorldPos = wp;
  vec4 mvPosition = viewMatrix * vec4(wp, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
  #include <logdepthbuf_vertex>
}
`;
const bbFrag = /* glsl */ `
#include <common>
${GLSL_LIGHT_UNIFORMS}
${GLSL_NOISE}
${GLSL_LIGHTING}
${GLSL_CLOUD_SHADOW}
${SEASON}
uniform float uKind;   // 0 conifer, 1 broadleaf
varying vec2 vUv;
varying float vTint;
varying float vWs;
varying vec3 vRight;
varying vec3 vToCam;
varying vec3 vWorldPos;
#include <fog_pars_fragment>
#include <logdepthbuf_pars_fragment>
void main(){
  #include <logdepthbuf_fragment>
  vec2 uv = vUv;
  float x = uv.x - 0.5;
  float y = uv.y;
  float ns = noise2_(uv * 14.0 + vTint * 50.0);
  float ns2 = noise2_(uv * 38.0 + vTint * 17.0);
  float inside = 0.0;
  float shadeY = 0.0;
  float slender = 1.0 - smoothstep(0.55, 0.9, vWs);
  if (uKind < 0.5) {
    // conifer: stacked tiers (pines show a bare trunk with an umbrella crown instead)
    float tiers = 7.0;
    float ty = fract(y * tiers * 0.82 + 0.05);
    float half_ = 0.5 * (1.0 - smoothstep(0.1, 1.0, y)) * (0.78 + 0.28 * (1.0 - ty)) ;
    half_ = max(half_, 0.0) * (0.9 + 0.25 * ns);
    inside = step(abs(x), half_ - 0.01) * step(0.1, y) * step(y, 0.99);
    inside = max(inside, step(abs(x), 0.03) * step(y, 0.14));
    shadeY = ty;
  } else {
    // broadleaf: lumpy crown on a trunk; slender (poplar / birch) crowns are tall ellipses
    float cy = mix(0.62, 0.62, slender);
    vec2 q = vec2(x / 0.5, (y - cy) / mix(0.38, 0.4, slender));
    float rr = length(q) + (ns - 0.5) * 0.35 + (ns2 - 0.5) * 0.12;
    inside = step(rr, 1.0);
    inside = max(inside, step(abs(x), 0.035) * step(y, 0.34));
    shadeY = ns2;
  }
  if (inside < 0.5) discard;
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 up = vec3(0.0, 1.0, 0.0);
  vec3 N = normalize(vRight * x * 1.7 + up * (y - 0.45) * 0.9 + vToCam * 0.75);
  vec3 base;
  if (uKind < 0.5) base = mix(vec3(0.014, 0.036, 0.020), vec3(0.03, 0.07, 0.038), y);
  else base = mix(vec3(0.022, 0.055, 0.015), vec3(0.055, 0.105, 0.028), smoothstep(0.35, 0.95, y));
  base *= (0.82 + 0.36 * vTint) * (0.75 + 0.5 * ns);
  base *= 0.7 + 0.3 * shadeY;
  base = foliageSeason_(base, vWorldPos.xz - uOffset.xz, vTint, uKind);
  if (y < 0.3 && uKind > 0.5 && abs(x) < 0.04) base = mix(vec3(0.1, 0.07, 0.05), vec3(0.5, 0.48, 0.44), slender);
  float cs = cloudShadow_(vWorldPos.xz - uOffset.xz);
  vec3 col = shadePBR_(base, N, V, 0.9, 0.03, 0.55 + 0.45 * smoothstep(0.0, 0.8, y), cs, 0.0);
  float tr = max(dot(-N, normalize(uSunDir)), 0.0) * max(dot(-V, normalize(uSunDir)), 0.0);
  col += uSunColor * base * vec3(0.8, 1.0, 0.4) * tr * 0.3 * cs;
  if (uWet > 0.001) col *= 1.0 - 0.18 * uWet;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

function makeUniforms(u: WorldUniforms, extra: Record<string, { value: unknown }>) {
  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog]);
  Object.assign(uniforms, sharedUniforms(u), extra);
  return uniforms;
}

class InstBuf {
  readonly array: Float32Array;
  readonly buffer: THREE.InstancedInterleavedBuffer;
  count = 0;
  constructor(readonly cap: number) {
    this.array = new Float32Array(cap * VEG_REC);
    this.buffer = new THREE.InstancedInterleavedBuffer(this.array, VEG_REC, 1);
    this.buffer.setUsage(THREE.DynamicDrawUsage);
  }
  reset() { this.count = 0; }
  push(src: Float32Array, o: number, tier: number) {
    if (this.count >= this.cap) return;
    const d = this.count * VEG_REC;
    const a = this.array;
    a[d] = src[o]; a[d + 1] = src[o + 1]; a[d + 2] = src[o + 2]; a[d + 3] = src[o + 3];
    a[d + 4] = src[o + 4]; a[d + 5] = src[o + 5]; a[d + 6] = src[o + 6]; a[d + 7] = tier;
    this.count++;
  }
  commit() { this.buffer.clearUpdateRanges?.(); this.buffer.addUpdateRange(0, Math.max(1, this.count) * VEG_REC); this.buffer.needsUpdate = true; }
}

type BufName = 'con' | 'pine' | 'broad' | 'slender' | 'shrub' | 'rock' | 'bbCon' | 'bbBroad';

export class Vegetation {
  readonly group = new THREE.Group();
  private cells = new Map<string, Cell>();
  private pool: GenPool;
  private geoms: THREE.BufferGeometry[] = [];
  private mats: THREE.Material[] = [];
  private bufs: Record<BufName, InstBuf>;
  private meshes: THREE.Mesh[] = [];
  private frame = 0;
  private queue: Cell[] = [];
  private dirtyBB = true;
  private dirtyNear = true;
  private lastRebuild = -10;
  private lastNearPos = new THREE.Vector3(1e9, 0, 0);
  private time = 0;
  private camRef = { value: new THREE.Vector3() };
  enabled = true;
  stats = { cells: 0, pendingCells: 0, treesNear: 0, billboards: 0 };

  constructor(pool: GenPool, private u: WorldUniforms, register?: (m: THREE.Material) => void) {
    this.pool = pool;
    this.group.name = 'vegetation';
    this.bufs = {
      con: new InstBuf(CAP_NEAR), pine: new InstBuf(CAP_NEAR), broad: new InstBuf(CAP_NEAR), slender: new InstBuf(CAP_NEAR),
      shrub: new InstBuf(CAP_SHRUB), rock: new InstBuf(CAP_ROCK), bbCon: new InstBuf(CAP_BB), bbBroad: new InstBuf(CAP_BB),
    };
    const depthMat = (sway: number) => {
      // instanced depth material so trees cast shadows into the key light's shadow map (near the camera only)
      const m = new THREE.MeshDepthMaterial();
      m.onBeforeCompile = (shader) => {
        shader.uniforms.uSway = { value: sway };
        shader.uniforms.uTime = u.time;
        shader.uniforms.uOffset = u.offset;
        shader.uniforms.uCamPos = this.camRef;
        shader.uniforms.uShadowMax = { value: SHADOW_DIST };
        shader.vertexShader = `attribute vec4 iPos;\nattribute vec4 iAux;\nuniform float uSway;\nuniform float uTime;\nuniform float uShadowMax;\nuniform vec3 uCamPos;\n` + shader.vertexShader.replace(
          '#include <begin_vertex>',
          `
          vec3 transformed;
          {
            vec3 base = iPos.xyz;
            float scale = iPos.w;
            float dd = distance(base, uCamPos);
            if (dd > uShadowMax * (0.85 + 0.3 * iAux.y)) { transformed = vec3(1.0e9); }
            else {
              float c = cos(iAux.x), s = sin(iAux.x);
              vec3 p = position;
              p.xz *= iAux.z;
              p = vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z);
              float hf = max(position.y, 0.0);
              float gust = 0.6 + 0.4 * sin(uTime * 0.37 + base.x * 0.01);
              vec2 wind = vec2(sin(uTime * 1.3 + base.x * 0.05 + base.z * 0.031), cos(uTime * 1.1 + base.z * 0.047 + base.x * 0.02)) * gust;
              p.xz += wind * (uSway * hf * hf);
              transformed = base + p * scale;
            }
          }`,
        );
      };
      return m;
    };
    const addNear = (geo: THREE.BufferGeometry, buf: InstBuf, nearMax: number, sway: number, rough: number, broad: number, name: string, casts: boolean) => {
      const g = new THREE.InstancedBufferGeometry();
      g.index = geo.index;
      g.setAttribute('position', geo.getAttribute('position'));
      g.setAttribute('normal', geo.getAttribute('normal'));
      g.setAttribute('color', geo.getAttribute('color'));
      g.setAttribute('iPos', new THREE.InterleavedBufferAttribute(buf.buffer, 4, 0));
      g.setAttribute('iAux', new THREE.InterleavedBufferAttribute(buf.buffer, 4, 4));
      g.instanceCount = 0;
      const mat = new THREE.ShaderMaterial({
        name, vertexShader: nearVert, fragmentShader: nearFrag, fog: true, side: THREE.DoubleSide,
        uniforms: makeUniforms(u, { uNearMax: { value: nearMax }, uSway: { value: sway }, uRough: { value: rough }, uBroad: { value: broad } }),
      });
      const mesh = new THREE.Mesh(g, mat);
      mesh.frustumCulled = false;
      mesh.name = name;
      if (casts) {
        mesh.castShadow = true;
        const dm = depthMat(sway);
        mesh.customDepthMaterial = dm;
        this.mats.push(dm);
      }
      this.group.add(mesh);
      this.geoms.push(g, geo);
      this.mats.push(mat);
      this.meshes.push(mesh);
      register?.(mat);
      return g;
    };
    const gCon = addNear(buildConifer(), this.bufs.con, NEAR_TREE, 0.05, 0.9, 0, 'conifers', true);
    const gPine = addNear(buildPine(), this.bufs.pine, NEAR_TREE, 0.05, 0.9, 0, 'pines', true);
    const gBroad = addNear(buildBroadleaf(), this.bufs.broad, NEAR_TREE, 0.08, 0.9, 1, 'broadleafs', true);
    const gSlender = addNear(buildSlender(), this.bufs.slender, NEAR_TREE, 0.09, 0.9, 1, 'slender-trees', true);
    const gShrub = addNear(buildShrub(), this.bufs.shrub, NEAR_SHRUB, 0.1, 0.9, 1, 'shrubs', false);
    const gRock = addNear(buildRock(), this.bufs.rock, NEAR_ROCK, 0.0, 0.85, 0, 'rocks', false);
    this.nearGeoms = [gCon, gPine, gBroad, gSlender, gShrub, gRock];

    const corners = new Float32Array([-0.5, 0, 0.5, 0, 0.5, 1, -0.5, 1]);
    const addBB = (buf: InstBuf, kind: number, width: number, name: string) => {
      const g = new THREE.InstancedBufferGeometry();
      g.setIndex([0, 1, 2, 0, 2, 3]);
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3));
      g.setAttribute('corner', new THREE.BufferAttribute(corners, 2));
      g.setAttribute('iPos', new THREE.InterleavedBufferAttribute(buf.buffer, 4, 0));
      g.setAttribute('iAux', new THREE.InterleavedBufferAttribute(buf.buffer, 4, 4));
      g.instanceCount = 0;
      const mat = new THREE.ShaderMaterial({
        name, vertexShader: bbVert, fragmentShader: bbFrag, fog: true, side: THREE.DoubleSide,
        uniforms: makeUniforms(u, {
          uKind: { value: kind }, uNearCut: { value: NEAR_TREE }, uTierSplit: { value: TIER_SPLIT }, uWidth: { value: width }, uSway: { value: 0.025 },
        }),
      });
      const mesh = new THREE.Mesh(g, mat);
      mesh.frustumCulled = false;
      mesh.name = name;
      this.group.add(mesh);
      this.geoms.push(g);
      this.mats.push(mat);
      this.meshes.push(mesh);
      register?.(mat);
      return g;
    };
    this.bbGeoms = [addBB(this.bufs.bbCon, 0, 0.52, 'conifer-billboards'), addBB(this.bufs.bbBroad, 1, 0.95, 'broadleaf-billboards')];
  }
  private nearGeoms: THREE.InstancedBufferGeometry[] = [];
  private bbGeoms: THREE.InstancedBufferGeometry[] = [];

  private key(t: CellType, i: number, j: number) {
    return t + ':' + i + ':' + j;
  }

  private ensure(t: CellType, size: number, ci: number, cj: number): Cell {
    const k = this.key(t, ci, cj);
    let c = this.cells.get(k);
    if (!c) {
      c = { type: t, ci, cj, cx: (ci + 0.5) * size, cz: (cj + 0.5) * size, state: 0, data: null, lastUsed: this.frame };
      this.cells.set(k, c);
    }
    c.lastUsed = this.frame;
    return c;
  }

  private cp = new THREE.Vector3();
  private inv = new THREE.Matrix4();

  update(camera: THREE.Camera, dt: number, parentMatrix?: THREE.Matrix4) {
    if (!this.enabled) return;
    this.frame++;
    this.time += dt;
    const cp = this.cp.setFromMatrixPosition(camera.matrixWorld);
    if (parentMatrix) cp.applyMatrix4(this.inv.copy(parentMatrix).invert());
    this.camRef.value.copy(cp);

    // gather wanted cells (only re-evaluated every few frames)
    if (this.frame % 6 === 1) {
      const want: Cell[] = [];
      const collect = (t: CellType, size: number, radius: number, minR: number) => {
        const i0 = Math.floor((cp.x - radius) / size), i1 = Math.floor((cp.x + radius) / size);
        const j0 = Math.floor((cp.z - radius) / size), j1 = Math.floor((cp.z + radius) / size);
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
          const cx = (i + 0.5) * size, cz = (j + 0.5) * size;
          const d = Math.hypot(cx - cp.x, cz - cp.z);
          if (d > radius + size * 0.5 || d < minR - size * 0.8) continue;
          const c = this.ensure(t, size, i, j);
          if (c.state === 0) want.push(c);
        }
      };
      collect(CellType.Trees, CELL_TREE, R_TREES, 0);
      collect(CellType.Under, CELL_UNDER, R_UNDER, 0);
      collect(CellType.Far, CELL_FAR, R_FAR, R_FAR_MIN);
      want.sort((a, b) => Math.hypot(a.cx - cp.x, a.cz - cp.z) - Math.hypot(b.cx - cp.x, b.cz - cp.z));
      this.queue = want;
      this.stats.pendingCells = want.length;
      if (this.cells.size > 2600) {
        for (const [k, c] of this.cells) {
          if (c.state === 2 && this.frame - c.lastUsed > 600) { this.cells.delete(k); this.dirtyBB = true; }
        }
      }
    }

    // feed the worker pool every frame from the (distance sorted) queue
    {
      let slots = this.pool.freeSlots();
      while (slots > 0 && this.queue.length > 0) {
        const c = this.queue.shift()!;
        if (c.state !== 0) continue;
        c.state = 1;
        slots--;
        this.pool.run({ type: 'veg', cellType: c.type, ci: c.ci, cj: c.cj }, (data) => {
          c.data = data as Float32Array;
          c.state = 2;
          this.dirtyBB = true;
          this.dirtyNear = true;
        });
      }
      let pend = 0;
      for (const c of this.queue) if (c.state === 0) pend++;
      this.stats.pendingCells = pend;
    }

    const moved = cp.distanceToSquared(this.lastNearPos) > 60 * 60;
    if ((this.dirtyBB || this.dirtyNear || moved) && this.time - this.lastRebuild > 0.35) {
      this.rebuild(cp, this.dirtyBB);
      this.lastRebuild = this.time;
      this.dirtyBB = false;
      this.dirtyNear = false;
      this.lastNearPos.copy(cp);
    }
  }

  private rebuild(cp: THREE.Vector3, bb: boolean) {
    const b = this.bufs;
    b.con.reset(); b.pine.reset(); b.broad.reset(); b.slender.reset(); b.shrub.reset(); b.rock.reset();
    if (bb) { b.bbCon.reset(); b.bbBroad.reset(); }
    let cellCount = 0;
    for (const c of this.cells.values()) {
      if (c.state !== 2 || !c.data) continue;
      cellCount++;
      const d = c.data;
      const dist = Math.hypot(c.cx - cp.x, c.cz - cp.z);
      if (c.type === CellType.Trees) {
        const near3D = dist < NEAR_TREE * 1.15 + CELL_TREE * 0.75;
        for (let o = 0; o < d.length; o += VEG_REC) {
          const sp = d[o + 7];
          if (near3D) {
            if (sp === 0) b.con.push(d, o, 0);
            else if (sp === 4) b.pine.push(d, o, 0);
            else if (sp === 1) b.broad.push(d, o, 0);
            else b.slender.push(d, o, 0);
          }
          if (bb) ((sp === 0 || sp === 4) ? b.bbCon : b.bbBroad).push(d, o, 0);
        }
      } else if (c.type === CellType.Far) {
        if (bb) for (let o = 0; o < d.length; o += VEG_REC) (d[o + 7] === 0 ? b.bbCon : b.bbBroad).push(d, o, 1);
      } else {
        if (dist > R_UNDER + CELL_UNDER) continue;
        for (let o = 0; o < d.length; o += VEG_REC) {
          if (d[o + 7] === 2) { if (dist < NEAR_SHRUB * 1.15 + CELL_UNDER * 0.75) b.shrub.push(d, o, 0); }
          else if (dist < NEAR_ROCK * 1.15 + CELL_UNDER * 0.75) b.rock.push(d, o, 0);
        }
      }
    }
    const list: [InstBuf, THREE.InstancedBufferGeometry][] = [
      [b.con, this.nearGeoms[0]], [b.pine, this.nearGeoms[1]], [b.broad, this.nearGeoms[2]], [b.slender, this.nearGeoms[3]],
      [b.shrub, this.nearGeoms[4]], [b.rock, this.nearGeoms[5]],
    ];
    if (bb) { list.push([b.bbCon, this.bbGeoms[0]], [b.bbBroad, this.bbGeoms[1]]); }
    for (const [buf, g] of list) { buf.commit(); g.instanceCount = buf.count; }
    this.stats.cells = cellCount;
    this.stats.treesNear = b.con.count + b.pine.count + b.broad.count + b.slender.count;
    this.stats.billboards = b.bbCon.count + b.bbBroad.count;
  }

  dispose() {
    for (const g of this.geoms) g.dispose();
    for (const m of this.mats) m.dispose();
    this.cells.clear();
    this.group.clear();
  }
}
