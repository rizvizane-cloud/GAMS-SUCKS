/**
 * Airport props: hangars, tower, terminal, fuel tanks (merged into ONE mesh), emissive runway/taxiway/PAPI
 * lights (one Points draw + one instanced fixture draw) and an animated cloth windsock.
 * The pavement and markings themselves are drawn in the terrain shader (flush with the ground).
 */
import * as THREE from 'three';
import { Mesher, V3 } from './mesher';
import { createPropMaterial } from './propMaterial';
import { RUNWAY, RUNWAY_HALF_LEN, RUNWAY_HALF_W, PAVEMENT_BOXES } from './airportLayout';
import type { WorldUniforms } from './uniforms';

const E = RUNWAY.elevationM;

export interface Airport {
  group: THREE.Group;
  update(camera: THREE.PerspectiveCamera, dt: number): void;
  /** wind the air moves TOWARDS (m/s, world frame); drives the windsock */
  setWind(x: number, z: number): void;
  dispose(): void;
}

// ---------------------------------------------------------------------------------------------
function gableHangar(m: Mesher, cx: number, cz: number, lenX: number, widZ: number, wallH: number, ridgeH: number, wall: V3, roof: V3, doorWest: boolean) {
  const x0 = cx - lenX / 2, x1 = cx + lenX / 2, z0 = cz - widZ / 2, z1 = cz + widZ / 2;
  const y0 = E;
  const yw = y0 + wallH, yr = y0 + wallH + ridgeH;
  const zm = cz;
  const ov = 0.5;
  // concrete plinth
  m.box(cx, y0, cz, lenX + 0.6, 0.35, widZ + 0.6, [0.45, 0.45, 0.43], 4, 4);
  // long walls (+z, -z): corrugated
  m.quad([x0, y0 + 0.3, z1], [x1, y0 + 0.3, z1], [x1, yw, z1], [x0, yw, z1], wall, 1);
  m.quad([x1, y0 + 0.3, z0], [x0, y0 + 0.3, z0], [x0, yw, z0], [x1, yw, z0], wall, 1);
  // gable ends (+x, -x): triangle on top of a wall quad
  const mkEnd = (x: number, dir: number, door: boolean) => {
    // dir = +1 outward +x ; -1 outward -x
    const a: V3 = dir > 0 ? [x, y0 + 0.3, z1] : [x, y0 + 0.3, z0];
    const b: V3 = dir > 0 ? [x, y0 + 0.3, z0] : [x, y0 + 0.3, z1];
    const c: V3 = dir > 0 ? [x, yw, z0] : [x, yw, z1];
    const d: V3 = dir > 0 ? [x, yw, z1] : [x, yw, z0];
    m.quad(a, b, c, d, wall, door ? 1 : 1);
    m.tri(d, c, [x, yr, zm], wall, 1, [[0, 0], [widZ, 0], [widZ / 2, ridgeH]]);
    if (door) {
      // big sliding door: opening is 80% of width, height wallH - 0.4 + part of the gable
      const dw = widZ * 0.82, dh = wallH + ridgeH * 0.35;
      const za = zm + dw / 2, zb = zm - dw / 2;
      const ox = x + dir * 0.06;
      const dark: V3 = [0.32, 0.34, 0.36];
      const zs = dir > 0 ? za : zb, ze = dir > 0 ? zb : za;
      m.quad([ox, y0 + 0.3, zs], [ox, y0 + 0.3, ze], [ox, y0 + dh, ze], [ox, y0 + dh, zs], dark, 5, [[0, 0], [dw, 0], [dw, dh], [0, dh]]);
    }
  };
  mkEnd(x1, +1, !doorWest);
  mkEnd(x0, -1, doorWest);
  // roof (ridge along x), slightly overhanging
  const zo0 = z0 - ov, zo1 = z1 + ov;
  const slope = Math.hypot(widZ / 2 + ov, ridgeH);
  m.quad([x0 - ov, yw - 0.15, zo1], [x1 + ov, yw - 0.15, zo1], [x1 + ov, yr, zm], [x0 - ov, yr, zm], roof, 1, [[0, 0], [lenX + 2 * ov, 0], [lenX + 2 * ov, slope], [0, slope]]);
  m.quad([x1 + ov, yw - 0.15, zo0], [x0 - ov, yw - 0.15, zo0], [x0 - ov, yr, zm], [x1 + ov, yr, zm], roof, 1, [[0, 0], [lenX + 2 * ov, 0], [lenX + 2 * ov, slope], [0, slope]]);
  // ridge cap
  m.box(cx, yr - 0.05, cz, lenX + 2 * ov, 0.22, 0.5, [0.5, 0.5, 0.5], 1, 1);
}

function tower(m: Mesher, cx: number, cz: number) {
  const y0 = E;
  const conc: V3 = [0.62, 0.61, 0.58];
  m.box(cx, y0, cz, 9, 6, 9, conc, 0, 3, [0.3, 0.3, 0.3]); // base building
  m.box(cx, y0 + 6, cz, 4, 14, 4, [0.7, 0.7, 0.68], 0, 3);  // shaft
  // cab: glass band
  const cabY = y0 + 20;
  const gl: V3 = [1, 1, 1];
  const s = 4.0; // half size
  m.box(cx, cabY - 0.15, cz, 9.2, 0.55, 9.2, [0.55, 0.55, 0.55], 0, 3);   // floor slab
  // 4 glass walls slightly slanted outwards
  const yb = cabY + 0.4, yt = cabY + 3.5, o = 0.9;
  m.quad([cx - s, yb, cz + s], [cx + s, yb, cz + s], [cx + s + o, yt, cz + s + o], [cx - s - o, yt, cz + s + o], gl, 2);
  m.quad([cx + s, yb, cz - s], [cx - s, yb, cz - s], [cx - s - o, yt, cz - s - o], [cx + s + o, yt, cz - s - o], gl, 2);
  m.quad([cx + s, yb, cz + s], [cx + s, yb, cz - s], [cx + s + o, yt, cz - s - o], [cx + s + o, yt, cz + s + o], gl, 2);
  m.quad([cx - s, yb, cz - s], [cx - s, yb, cz + s], [cx - s - o, yt, cz + s + o], [cx - s - o, yt, cz - s - o], gl, 2);
  // mullions (thin posts at corners)
  for (const [px, pz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    m.box(cx + px * (s + o / 2), yb, cz + pz * (s + o / 2), 0.25, yt - yb, 0.25, [0.2, 0.2, 0.22], 4, 4);
  }
  // roof slab + mast
  m.box(cx, yt, cz, 10.6, 0.5, 10.6, [0.55, 0.55, 0.55], 0, 3, [0.28, 0.28, 0.3]);
  m.box(cx, yt + 0.5, cz, 3, 1.2, 3, [0.5, 0.5, 0.5], 0, 3);
  m.cylinder(cx, yt + 1.7, cz, 0.12, 6, 6, [0.8, 0.8, 0.8], 7, 7);
  m.box(cx + 2.4, yt + 0.5, cz - 2.4, 0.2, 2.5, 0.2, [0.7, 0.7, 0.7], 7, 7);
  // red/white band on shaft
  m.box(cx, y0 + 10, cz, 4.15, 1.2, 4.15, [0.65, 0.12, 0.1], 0, 3);
  m.box(cx, y0 + 14, cz, 4.15, 1.2, 4.15, [0.65, 0.12, 0.1], 0, 3);
}

function terminal(m: Mesher, cx: number, cz: number) {
  const y0 = E;
  m.box(cx, y0, cz, 42, 5.2, 15, [0.78, 0.76, 0.7], 6, 3, [0.25, 0.25, 0.27]);
  m.box(cx, y0 + 5.2, cz, 44.5, 0.45, 17, [0.4, 0.4, 0.42], 0, 3); // roof overhang
  m.box(cx - 10, y0, cz + 9.5, 14, 3.6, 4, [0.55, 0.12, 0.1], 0, 3, [0.25, 0.25, 0.27]); // entrance canopy base
  m.box(cx + 17, y0 + 5.65, cz, 6, 1.4, 6, [0.6, 0.6, 0.6], 0, 3); // rooftop plant
}

function fuelTanks(m: Mesher, cx: number, cz: number) {
  for (let i = 0; i < 2; i++) {
    m.cylinder(cx + i * 10, E, cz, 3.6, 4.8, 18, i === 0 ? [0.82, 0.82, 0.8] : [0.75, 0.78, 0.82], 7, 7);
    m.box(cx + i * 10, E, cz, 8.4, 0.35, 8.4, [0.4, 0.4, 0.4], 4, 4);
  }
  m.box(cx + 5, E, cz + 7, 3, 2, 2, [0.7, 0.14, 0.1], 0, 3);
}

function floodlightPole(m: Mesher, x: number, z: number) {
  m.cylinder(x, E, z, 0.18, 14, 8, [0.55, 0.55, 0.55], 7, 7);
  m.box(x, E + 14, z, 2.2, 0.4, 0.6, [0.3, 0.3, 0.3], 4, 4);
  m.box(x, E + 13.7, z - 0.35, 2.0, 0.35, 0.1, [1.0, 0.95, 0.8], 8, 8);
}

// ---------------------------------------------------------------------------------------------
// Lights (additive points; dayness-dependent intensity)
const lightVert = /* glsl */ `
attribute vec3 aColor;
attribute vec3 aDir;
attribute float aSize;
attribute float aPapi;
uniform float uScale;
uniform float uIntensity;
varying vec3 vCol;
varying float vI;
#include <fog_pars_vertex>
#include <logdepthbuf_pars_vertex>
void main(){
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  vec3 toCam = cameraPosition - wp.xyz;
  float dist = length(toCam);
  vec3 tc = toCam / max(dist, 0.01);
  float facing = 1.0;
  if (dot(aDir, aDir) > 0.5) facing = smoothstep(0.05, 0.5, dot(aDir, tc));
  vec3 col = aColor;
  if (aPapi > 0.0) {
    float horiz = length(toCam.xz);
    float ang = atan(cameraPosition.y - wp.y, max(horiz, 1.0));
    col = ang > aPapi ? vec3(1.0, 0.95, 0.85) : vec3(1.0, 0.05, 0.03);
  }
  vCol = col;
  vI = uIntensity * facing;
  float px = aSize * 2.2 * uScale / max(dist, 1.0);
  gl_PointSize = clamp(px, 3.5, 80.0);
  vI *= clamp(px / 3.5, 0.0, 1.0);   // fade out when sub-pixel instead of shrinking forever
  #include <fog_vertex>
  #include <logdepthbuf_vertex>
}
`;
const lightFrag = /* glsl */ `
varying vec3 vCol;
varying float vI;
#include <fog_pars_fragment>
#include <logdepthbuf_pars_fragment>
void main(){
  #include <logdepthbuf_fragment>
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float d2 = dot(q, q);
  if (d2 > 1.0) discard;
  float core = exp(-d2 * 7.0);
  float halo = exp(-d2 * 2.2) * 0.35;
  vec3 c = vCol * (core * 4.0 + halo * 1.5) * vI;
  float fogF = 0.0;
  #ifdef USE_FOG
    #ifdef FOG_EXP2
      fogF = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
    #else
      fogF = smoothstep(fogNear, fogFar, vFogDepth);
    #endif
  #endif
  c *= (1.0 - fogF);
  gl_FragColor = vec4(c, 1.0);
}
`;

interface LightSpec { p: V3; c: V3; dir?: V3; size?: number; papi?: number }

function buildLights(): LightSpec[] {
  const L: LightSpec[] = [];
  const white: V3 = [1.0, 0.92, 0.75], amber: V3 = [1.0, 0.6, 0.12], green: V3 = [0.1, 1.0, 0.25], red: V3 = [1.0, 0.08, 0.05], blue: V3 = [0.15, 0.3, 1.0];
  const y = E + 0.35;
  // runway edge lights every 60 m (yellow for the last 300 m of each end)
  for (let z = -RUNWAY_HALF_LEN; z <= RUNWAY_HALF_LEN + 0.1; z += 60) {
    const endDist = RUNWAY_HALF_LEN - Math.abs(z);
    const col = endDist < 300 ? amber : white;
    for (const sx of [-1, 1]) L.push({ p: [sx * (RUNWAY_HALF_W + 1.6), y, z], c: col, size: 0.55 });
  }
  // threshold (green, facing the approach) & runway end (red, facing the other way)
  for (const end of [-1, 1]) {
    for (let x = -RUNWAY_HALF_W + 1.5; x <= RUNWAY_HALF_W - 1.4; x += 3) {
      L.push({ p: [x, y, end * (RUNWAY_HALF_LEN + 0.8)], c: green, dir: [0, 0, end], size: 0.6 });
      L.push({ p: [x, y, end * (RUNWAY_HALF_LEN - 0.4)], c: red, dir: [0, 0, -end], size: 0.5 });
    }
  }
  // centreline lights every 15 m
  for (let z = -RUNWAY_HALF_LEN + 15; z < RUNWAY_HALF_LEN; z += 15) {
    const endDist = RUNWAY_HALF_LEN - Math.abs(z);
    L.push({ p: [0, E + 0.06, z], c: endDist < 300 ? red : white, size: 0.35 });
  }
  // approach lights: centreline row + cross bars, 300 m from each threshold
  for (const end of [-1, 1]) {
    for (let k = 1; k <= 10; k++) {
      const z = end * (RUNWAY_HALF_LEN + k * 30);
      L.push({ p: [0, E + 1.2, z], c: white, size: 0.8, dir: [0, 0, end] });
      if (k === 5 || k === 10) for (const sx of [-4.5, -3, -1.5, 1.5, 3, 4.5]) L.push({ p: [sx, E + 1.2, z], c: white, size: 0.7, dir: [0, 0, end] });
    }
  }
  // taxiway edge lights (blue)
  for (let z = -700; z <= 700; z += 40) for (const sx of [-1, 1]) L.push({ p: [60 + sx * 10, y, z], c: blue, size: 0.5 });
  for (const zc of [-690, -250, 250, 690]) for (let x = 20; x < 52; x += 16) for (const sz of [-1, 1]) L.push({ p: [x, y, zc + sz * 10], c: blue, size: 0.45 });
  // apron edge lights
  for (let x = 70; x <= 200; x += 25) { L.push({ p: [x, y, 211], c: blue, size: 0.5 }); L.push({ p: [x, y, 429], c: blue, size: 0.5 }); }
  // apron floodlights (warm, bright)
  for (const [x, z] of [[100, 230], [170, 230], [100, 410], [170, 410]]) L.push({ p: [x, E + 13.7, z], c: [1, 0.85, 0.55], size: 3.2 });
  // tower beacon + hangar corner lights
  L.push({ p: [178, E + 29.5, 196], c: [0.2, 1, 0.3], size: 1.2 });
  // PAPI (left of runway at 300 m from the south threshold), 3 degrees
  const papiAngles = [2.5, 2.83, 3.17, 3.5];
  papiAngles.forEach((a, i) => L.push({ p: [-RUNWAY_HALF_W - 12 - i * 3, E + 0.8, RUNWAY_HALF_LEN - 300], c: white, size: 0.9, dir: [0, 0.3, 1], papi: (a * Math.PI) / 180 }));
  papiAngles.forEach((a, i) => L.push({ p: [RUNWAY_HALF_W + 12 + i * 3, E + 0.8, -(RUNWAY_HALF_LEN - 300)], c: white, size: 0.9, dir: [0, 0.3, -1], papi: (a * Math.PI) / 180 }));
  return L;
}

function createLights(): { points: THREE.Points; fixtures: THREE.InstancedMesh | null; uniforms: { uScale: { value: number }; uIntensity: { value: number } } } {
  const specs = buildLights();
  const n = specs.length;
  const pos = new Float32Array(n * 3), col = new Float32Array(n * 3), dir = new Float32Array(n * 3), size = new Float32Array(n), papi = new Float32Array(n);
  specs.forEach((s, i) => {
    pos.set(s.p, i * 3);
    col.set(s.c, i * 3);
    if (s.dir) dir.set(s.dir, i * 3);
    size[i] = s.size ?? 0.5;
    papi[i] = s.papi ?? 0;
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aDir', new THREE.BufferAttribute(dir, 3));
  g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  g.setAttribute('aPapi', new THREE.BufferAttribute(papi, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(60, E, 0), 1200);
  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog]);
  const own = { uScale: { value: 800 }, uIntensity: { value: 0.3 } };
  Object.assign(uniforms, own);
  const mat = new THREE.ShaderMaterial({
    name: 'AirportLights', vertexShader: lightVert, fragmentShader: lightFrag, uniforms, fog: true,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(g, mat);
  points.frustumCulled = false;
  points.renderOrder = 3;

  // fixture housings for the edge lights (instanced)
  const edge = specs.filter((s) => s.size && s.size >= 0.45 && s.size <= 0.6 && s.p[1] === E + 0.35);
  let fixtures: THREE.InstancedMesh | null = null;
  void edge;
  return { points, fixtures, uniforms: own };
}

// ---------------------------------------------------------------------------------------------
// Windsock (cloth-ish; bending computed in the vertex shader)
const sockVert = /* glsl */ `
attribute float aS;
attribute float aAng;
uniform vec3 uBase;
uniform vec2 uDir;      // horizontal unit direction the sock points (downwind)
uniform float uWind;    // 0..1 extension (0 = hanging limp)
uniform float uTime;
varying float vS;
varying vec3 vN;
varying vec3 vWorldPos;
#include <fog_pars_vertex>
#include <logdepthbuf_pars_vertex>
void main(){
  float s = aS;
  vec3 dirH = vec3(uDir.x, 0.0, uDir.y);
  vec3 side = vec3(-uDir.y, 0.0, uDir.x);
  float droop = (1.0 - uWind) * 1.35;
  float L = 3.6;
  // centre line: integrate a drooping curve in 6 steps
  vec3 c = vec3(0.0);
  float ds = s * L / 6.0;
  for (int i = 0; i < 6; i++){
    float t = (float(i) + 0.5) / 6.0 * s;
    float a = droop * pow(t, 1.4) + 0.06 * sin(uTime * 1.3 + t * 3.0) * (0.3 + uWind);
    c += (dirH * cos(a) - vec3(0.0, 1.0, 0.0) * sin(a)) * ds;
  }
  float flut = sin(uTime * (4.0 + uWind * 7.0) - s * 8.0) * 0.14 * s * (0.25 + uWind);
  float flut2 = sin(uTime * (3.1 + uWind * 5.0) - s * 6.0 + 1.3) * 0.09 * s * (0.25 + uWind);
  vec3 up2 = normalize(cross(dirH, side)) ;
  float r = mix(0.42, 0.2, s) * (0.8 + 0.2 * uWind) * (1.0 + 0.06 * sin(uTime * 6.0 + s * 9.0));
  vec3 radial = cos(aAng) * side + sin(aAng) * vec3(0.0, 1.0, 0.0);
  vec3 wp = uBase + c + side * flut + vec3(0.0, flut2, 0.0) + radial * r;
  vWorldPos = wp;
  vN = radial;
  vS = s;
  vec4 mvPosition = viewMatrix * vec4(wp, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
  #include <logdepthbuf_vertex>
}
`;
const sockFrag = /* glsl */ `
uniform vec3 uSunDir; uniform vec3 uSunColor; uniform vec3 uSkyColor; uniform vec3 uGroundColor;
varying float vS;
varying vec3 vN;
varying vec3 vWorldPos;
#include <fog_pars_fragment>
#include <logdepthbuf_pars_fragment>
void main(){
  #include <logdepthbuf_fragment>
  float band = mod(floor(vS * 5.0), 2.0);
  vec3 base = mix(vec3(0.75, 0.22, 0.04), vec3(0.8, 0.78, 0.74), band);
  vec3 N = normalize(vN);
  if (!gl_FrontFacing) N = -N;
  float ndl = max(dot(N, normalize(uSunDir)), 0.0);
  // cloth is translucent: add some back-light
  float back = max(dot(-N, normalize(uSunDir)), 0.0) * 0.45;
  vec3 amb = mix(uGroundColor, uSkyColor, N.y * 0.5 + 0.5);
  vec3 col = base * (uSunColor * (ndl * 0.9 + back) + amb);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

function createWindsock(u: WorldUniforms, x: number, z: number) {
  const SEG = 12, RING = 9;
  const pos: number[] = [], aS: number[] = [], aAng: number[] = [], idx: number[] = [];
  for (let r = 0; r <= RING; r++) for (let s = 0; s <= SEG; s++) {
    pos.push(0, 0, 0);
    aS.push(r / RING);
    aAng.push((s / SEG) * Math.PI * 2);
  }
  for (let r = 0; r < RING; r++) for (let s = 0; s < SEG; s++) {
    const a = r * (SEG + 1) + s, b = a + 1, c = a + SEG + 1, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aS', new THREE.Float32BufferAttribute(aS, 1));
  g.setAttribute('aAng', new THREE.Float32BufferAttribute(aAng, 1));
  g.setIndex(idx);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(x, E + 6, z), 8);
  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog]);
  const own = {
    uBase: { value: new THREE.Vector3(x, E + 6.2, z) },
    uDir: { value: new THREE.Vector2(0, -1) },
    uWind: { value: 0.5 },
    uTime: u.time,
    uSunDir: u.sunDir, uSunColor: u.sunColor, uSkyColor: u.skyColor, uGroundColor: u.groundColor,
  };
  Object.assign(uniforms, own);
  const mat = new THREE.ShaderMaterial({ name: 'Windsock', vertexShader: sockVert, fragmentShader: sockFrag, uniforms, fog: true, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(g, mat);
  mesh.frustumCulled = true;
  return { mesh, uniforms: own, geom: g, mat };
}

// ---------------------------------------------------------------------------------------------
export function createAirport(u: WorldUniforms): Airport {
  const group = new THREE.Group();
  group.name = 'airport';
  const m = new Mesher();
  // hangars on the east side of the apron, doors facing the apron (west)
  gableHangar(m, 238, 262, 36, 42, 7.5, 2.6, [0.78, 0.8, 0.78], [0.55, 0.57, 0.6], true);
  gableHangar(m, 238, 336, 36, 34, 7.0, 2.4, [0.68, 0.72, 0.78], [0.5, 0.52, 0.55], true);
  gableHangar(m, 232, 398, 24, 24, 5.6, 2.0, [0.8, 0.77, 0.7], [0.42, 0.28, 0.24], true);
  terminal(m, 135, 190);
  tower(m, 178, 196);
  fuelTanks(m, 255, 440);
  for (const [x, z] of [[100, 230], [170, 230], [100, 410], [170, 410]]) floodlightPole(m, x, z);
  // pole for the windsock
  const sx = -38, sz = -180;
  m.cylinder(sx, E, sz, 0.09, 6.2, 8, [0.85, 0.85, 0.85], 7, 7);
  m.cylinder(sx, E, sz, 0.4, 0.35, 8, [0.5, 0.5, 0.5], 4, 4);
  // PAPI housings
  for (let i = 0; i < 4; i++) {
    m.box(-RUNWAY_HALF_W - 12 - i * 3, E, RUNWAY_HALF_LEN - 300, 1.0, 0.7, 1.0, [0.5, 0.5, 0.5], 7, 7);
    m.box(RUNWAY_HALF_W + 12 + i * 3, E, -(RUNWAY_HALF_LEN - 300), 1.0, 0.7, 1.0, [0.5, 0.5, 0.5], 7, 7);
  }
  // edge-light fixtures (little housings) for runway + taxiway
  for (let z = -RUNWAY_HALF_LEN; z <= RUNWAY_HALF_LEN + 0.1; z += 60) for (const s of [-1, 1]) m.box(s * (RUNWAY_HALF_W + 1.6), E, z, 0.3, 0.3, 0.3, [0.55, 0.55, 0.55], 7, 7);
  const geo = m.build();
  const propMat = createPropMaterial(u);
  const props = new THREE.Mesh(geo, propMat);
  props.name = 'airport-props';
  group.add(props);
  void PAVEMENT_BOXES;

  const lights = createLights();
  group.add(lights.points);

  const sock = createWindsock(u, sx, sz);
  group.add(sock.mesh);

  let windX = 0, windZ = -1, windSpd = 4.0, gust = 0;
  const windTarget = new THREE.Vector2(0, -1);

  return {
    group,
    setWind(x, z) {
      const s = Math.hypot(x, z);
      windSpd = s;
      if (s > 0.1) windTarget.set(x / s, z / s);
    },
    update(camera, dt) {
      // sock direction eases towards the target, with gentle gusting direction wobble
      const t = u.time.value;
      gust = 0.5 + 0.5 * Math.sin(t * 0.6) * Math.sin(t * 0.37 + 1.0);
      const wob = Math.sin(t * 0.43) * 0.12;
      const ca = Math.cos(wob), sa = Math.sin(wob);
      const tx = windTarget.x * ca - windTarget.y * sa, tz = windTarget.x * sa + windTarget.y * ca;
      windX += (tx - windX) * Math.min(1, dt * 1.5);
      windZ += (tz - windZ) * Math.min(1, dt * 1.5);
      const l = Math.hypot(windX, windZ) || 1;
      sock.uniforms.uDir.value.set(windX / l, windZ / l);
      sock.uniforms.uWind.value = Math.min(1, (windSpd * (0.8 + 0.4 * gust)) / 7.0);
      // lights
      const fovScale = (typeof window !== 'undefined' ? window.innerHeight * (window.devicePixelRatio || 1) : 720) / (2 * Math.tan((camera.fov * Math.PI) / 360));
      lights.uniforms.uScale.value = fovScale;
      lights.uniforms.uIntensity.value = 0.22 + 0.78 * u.night.value;
    },
    dispose() {
      geo.dispose();
      propMat.dispose();
      lights.points.geometry.dispose();
      (lights.points.material as THREE.Material).dispose();
      sock.geom.dispose();
      sock.mat.dispose();
    },
  };
}
