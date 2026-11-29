/**
 * Airports: for every entry of AIRPORT_SPECS a group (positioned/rotated into world) holding
 *  - one merged mesh of buildings + ground equipment (propMaterial)
 *  - instanced parked airliners (3 low-poly silhouettes) and car-park cars
 *  - ONE Points draw with all runway / taxiway / approach / PAPI / apron lights (flashing ALS "rabbit", day/night intensity)
 *  - animated cloth windsocks
 * The pavement and markings themselves are drawn in the terrain shader (flush with the ground).
 */
import * as THREE from 'three';
import { Mesher, V3 } from './mesher';
import { createPropMaterial } from './propMaterial';
import { AIRPORT_SPECS, localPavementSDF, type AirportSpec } from './airportLayout';
import { buildHubProps, buildRegionalProps, LIVERY_COLORS, CAR_PALETTE, type PropsResult } from './airportProps';
import { buildJet, JET_KINDS } from './jets';
import type { WorldUniforms } from './uniforms';

export interface Airport {
  group: THREE.Group;
  update(camera: THREE.PerspectiveCamera, dt: number): void;
  /** wind the air moves TOWARDS (m/s, world frame); drives the windsocks */
  setWind(x: number, z: number): void;
  setLightsVisible(v: boolean): void;
  stats(): { lights: number; instances: number };
  dispose(): void;
}

// ---------------------------------------------------------------------------------------------------------------
// Lights (additive points; day/night intensity)
const lightVert = /* glsl */ `
attribute vec3 aColor;
attribute vec3 aDir;
attribute float aSize;
attribute float aPapi;
attribute float aFlash;
uniform float uScale;
uniform float uIntensity;
uniform float uTime;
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
  vec3 dW = mat3(modelMatrix) * aDir;
  if (dot(dW, dW) > 0.5) facing = smoothstep(0.05, 0.5, dot(normalize(dW), tc));
  vec3 col = aColor;
  if (aPapi > 0.0) {
    float horiz = length(toCam.xz);
    float ang = atan(cameraPosition.y - wp.y, max(horiz, 1.0));
    col = ang > aPapi ? vec3(1.0, 0.95, 0.85) : vec3(1.0, 0.05, 0.03);
  }
  vCol = col;
  vI = uIntensity * facing;
  if (aFlash >= 0.0) {                      // sequenced flashers: a bright "rabbit" running towards the threshold
    float ph = fract(uTime * 2.0 - aFlash * 0.45);
    vI *= 0.1 + 2.4 * smoothstep(0.1, 0.0, ph);
  }
  float px = aSize * 2.2 * uScale / max(dist, 1.0);
  gl_PointSize = clamp(px, 3.5, 90.0);
  vI *= clamp(px / 3.5, 0.0, 1.0);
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

interface LightSpec { p: V3; c: V3; dir?: V3; size?: number; papi?: number; flash?: number }

const WHITE: V3 = [1.0, 0.92, 0.75], AMBER: V3 = [1.0, 0.6, 0.12], GREEN: V3 = [0.1, 1.0, 0.25], RED: V3 = [1.0, 0.08, 0.05], BLUE: V3 = [0.15, 0.3, 1.0];

function runwayLights(sp: AirportSpec, L: LightSpec[]) {
  const half = sp.lengthM / 2, W = sp.widthM / 2;
  const y = 0.35;
  // edge lights every 60 m (amber for the last 600 m)
  for (let z = -half; z <= half + 0.1; z += 60) {
    const endDist = half - Math.abs(z);
    for (const sx of [-1, 1]) L.push({ p: [sx * (W + 1.8), y, z], c: endDist < 600 ? AMBER : WHITE, size: 0.55 });
  }
  for (const end of [-1, 1]) {
    // threshold (green, facing the approach) and runway end (red, facing along the runway)
    for (let x = -W + 1.5; x <= W - 1.4; x += 3) {
      L.push({ p: [x, y, end * (half + 0.8)], c: GREEN, dir: [0, 0, end], size: 0.6 });
      L.push({ p: [x, y, end * (half - 0.4)], c: RED, dir: [0, 0, -end], size: 0.5 });
    }
    // wing bars
    for (const sx of [-1, 1]) for (let k = 0; k < 4; k++) L.push({ p: [sx * (W + 3 + k * 2.2), y, end * (half + 1.5)], c: GREEN, dir: [0, 0, end], size: 0.6 });
  }
  // centre line lights every 15 m: white, then alternating red/white (900..300 m), then red (last 300 m)
  for (let z = -half + 15; z < half; z += 15) {
    const endDist = half - Math.abs(z);
    let c = WHITE;
    if (endDist < 300) c = RED;
    else if (endDist < 900) c = Math.round(z / 15) % 2 === 0 ? RED : WHITE;
    L.push({ p: [0, 0.06, z], c, size: 0.38 });
  }
  // touchdown zone lights: barrettes of 3 each side every 30 m for 900 m from each threshold
  for (const end of [-1, 1]) {
    for (let d = 60; d <= 900; d += 30) {
      for (const sx of [-1, 1]) for (let k = 0; k < 3; k++) L.push({ p: [sx * (4.5 + k * 1.5), 0.06, end * (half - d)], c: WHITE, size: 0.32 });
    }
  }
  // approach light system (~900 m): centre-line barrettes every 30 m, 300 m crossbar, side rows, sequenced flashers
  for (const end of [-1, 1]) {
    for (let k = 1; k <= 30; k++) {
      const z = end * (half + k * 30);
      const dirv: V3 = [0, 0, end];
      for (let i = -2; i <= 2; i++) L.push({ p: [i * 1.5, 1.2, z], c: WHITE, size: 0.8, dir: dirv });
      if (k === 10 || k === 20) for (let i = -10; i <= 10; i++) { if (Math.abs(i) > 2) L.push({ p: [i * 1.5, 1.2, z], c: WHITE, size: 0.75, dir: dirv }); }
      if (k <= 9) for (const sx of [-1, 1]) for (let i = 0; i < 3; i++) L.push({ p: [sx * (9 + i * 1.5), 1.2, z], c: RED, size: 0.7, dir: dirv });
      if (k >= 10) L.push({ p: [0, 2.6, z], c: [1.6, 1.6, 1.5], size: 1.5, dir: dirv, flash: (30 - k) / 20 });
    }
    // PAPI (4 units, 15 m off the edge, 380 m past the threshold)
    const angles = [2.5, 2.83, 3.17, 3.5];
    angles.forEach((a, i) => L.push({ p: [-end * (W + 15 + i * 9), 0.9, end * (half - 380)], c: WHITE, size: 1.1, dir: [0, 0.3, end], papi: (a * Math.PI) / 180 }));
  }
}

function taxiLights(sp: AirportSpec, L: LightSpec[]) {
  const W = sp.widthM / 2, half = sp.lengthM / 2;
  const nearRunway = (x: number, z: number) => Math.abs(x) < W + 6 && Math.abs(z) < half + 4;
  const keep = (x: number, z: number) => Math.abs(localPavementSDF(sp, x, z)) < 2.2 && !nearRunway(x, z);
  for (const b of sp.boxes) {
    if (b.cls === 2) continue;
    const c = Math.cos(b.ang), s = Math.sin(b.ang);
    const at = (across: number, along: number): [number, number] => [b.cx + across * c + along * s, b.cz - across * s + along * c];
    const step = b.cls === 1 ? 45 : 30;
    if (b.cls === 0 && (b.hx === sp.widthM / 2 || b.hz > half - 1)) continue; // runway itself
    for (let a = -b.hz; a <= b.hz + 0.1; a += step) {
      for (const sx of [-1, 1]) {
        const [x, z] = at(sx * (b.hx + 0.2), a);
        if (keep(x, z)) L.push({ p: [x, 0.3, z], c: BLUE, size: 0.45 });
      }
    }
    if (b.taxi) {
      for (let a = -b.hz + 7; a <= b.hz - 6; a += 15) {
        const [x, z] = at(0, a);
        if (!nearRunway(x, z) && localPavementSDF(sp, x, z) < -1) L.push({ p: [x, 0.05, z], c: GREEN, size: 0.28 });
      }
    }
    if (b.cls === 1) {
      for (let a = -b.hx; a <= b.hx + 0.1; a += step) {
        for (const sz of [-1, 1]) {
          const [x, z] = at(a, sz * (b.hz + 0.2));
          if (keep(x, z)) L.push({ p: [x, 0.3, z], c: BLUE, size: 0.45 });
        }
      }
    }
  }
}

function createLights(sp: AirportSpec, floods: [number, number, number][]) {
  const L: LightSpec[] = [];
  runwayLights(sp, L);
  taxiLights(sp, L);
  for (const f of floods) for (let i = -1; i <= 1; i++) L.push({ p: [f[0] + i * 1.35, f[1] - 0.4, f[2]], c: [1.0, 0.85, 0.55], size: 2.2 });
  const n = L.length;
  const pos = new Float32Array(n * 3), col = new Float32Array(n * 3), dir = new Float32Array(n * 3), size = new Float32Array(n), papi = new Float32Array(n), flash = new Float32Array(n);
  L.forEach((s, i) => {
    pos.set(s.p, i * 3);
    col.set(s.c, i * 3);
    if (s.dir) dir.set(s.dir, i * 3);
    size[i] = s.size ?? 0.5;
    papi[i] = s.papi ?? 0;
    flash[i] = s.flash ?? -1;
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aDir', new THREE.BufferAttribute(dir, 3));
  g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  g.setAttribute('aPapi', new THREE.BufferAttribute(papi, 1));
  g.setAttribute('aFlash', new THREE.BufferAttribute(flash, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(150, 0, 0), sp.lengthM);
  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog]);
  const own = { uScale: { value: 800 }, uIntensity: { value: 0.3 }, uTime: { value: 0 } };
  Object.assign(uniforms, own);
  const mat = new THREE.ShaderMaterial({
    name: 'AirportLights', vertexShader: lightVert, fragmentShader: lightFrag, uniforms, fog: true,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(g, mat);
  points.frustumCulled = false;
  points.renderOrder = 3;
  return { points, uniforms: own, count: n };
}

// ---------------------------------------------------------------------------------------------------------------
// Windsock (cloth-ish; bending computed in the vertex shader)
const sockVert = /* glsl */ `
attribute float aS;
attribute float aAng;
uniform vec3 uBase;     // local base position
uniform vec2 uDir;      // WORLD horizontal unit direction the sock points (downwind)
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
  vec3 c = vec3(0.0);
  float ds = s * L / 6.0;
  for (int i = 0; i < 6; i++){
    float t = (float(i) + 0.5) / 6.0 * s;
    float a = droop * pow(t, 1.4) + 0.06 * sin(uTime * 1.3 + t * 3.0) * (0.3 + uWind);
    c += (dirH * cos(a) - vec3(0.0, 1.0, 0.0) * sin(a)) * ds;
  }
  float flut = sin(uTime * (4.0 + uWind * 7.0) - s * 8.0) * 0.14 * s * (0.25 + uWind);
  float flut2 = sin(uTime * (3.1 + uWind * 5.0) - s * 6.0 + 1.3) * 0.09 * s * (0.25 + uWind);
  float r = mix(0.42, 0.2, s) * (0.8 + 0.2 * uWind) * (1.0 + 0.06 * sin(uTime * 6.0 + s * 9.0));
  vec3 radial = cos(aAng) * side + sin(aAng) * vec3(0.0, 1.0, 0.0);
  vec3 baseW = (modelMatrix * vec4(uBase, 1.0)).xyz;
  vec3 wp = baseW + c + side * flut + vec3(0.0, flut2, 0.0) + radial * r;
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
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(x, 6, z), 8);
  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog]);
  const own = {
    uBase: { value: new THREE.Vector3(x, 6.2, z) },
    uDir: { value: new THREE.Vector2(0, -1) },
    uWind: { value: 0.5 },
    uTime: u.time,
    uSunDir: u.sunDir, uSunColor: u.sunColor, uSkyColor: u.skyColor, uGroundColor: u.groundColor,
  };
  Object.assign(uniforms, own);
  const mat = new THREE.ShaderMaterial({ name: 'Windsock', vertexShader: sockVert, fragmentShader: sockFrag, uniforms, fog: true, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(g, mat);
  mesh.frustumCulled = false;
  return { mesh, uniforms: own, geom: g, mat };
}

function buildCarGeometry(): THREE.BufferGeometry {
  const m = new Mesher();
  m.obox(0, 0.28, 0, 1.8, 0.75, 4.4, 0, [1, 1, 1], 14, 14);
  m.obox(0, 0.95, 0.15, 1.6, 0.6, 2.4, 0, [0.07, 0.1, 0.13], 2, 14);
  m.obox(0, 0.1, 0, 1.6, 0.35, 4.2, 0, [0.04, 0.04, 0.04], 12, 12);
  return m.build();
}

// ---------------------------------------------------------------------------------------------------------------
export function createAirports(u: WorldUniforms, register?: (m: THREE.Material) => void): Airport {
  const root = new THREE.Group();
  root.name = 'airports';
  const propMat = createPropMaterial(u);
  register?.(propMat);
  const disposables: { dispose(): void }[] = [propMat];
  const socks: ReturnType<typeof createWindsock>[] = [];
  const lightSets: ReturnType<typeof createLights>[] = [];
  const lightMeshes: THREE.Points[] = [];
  const jetGeoms = JET_KINDS.map((k) => buildJet(k));
  const carGeo = buildCarGeometry();
  disposables.push(carGeo, ...jetGeoms);
  let instances = 0, lightCount = 0;
  const tmpM = new THREE.Matrix4(), tmpQ = new THREE.Quaternion(), tmpP = new THREE.Vector3(), tmpS = new THREE.Vector3(1, 1, 1), tmpC = new THREE.Color(), axisY = new THREE.Vector3(0, 1, 0);

  AIRPORT_SPECS.forEach((sp) => {
    const g = new THREE.Group();
    g.name = 'airport-' + sp.id;
    g.position.set(sp.x, sp.elevationM, sp.z);
    g.rotation.y = -sp.headingRad;
    const props: PropsResult = sp.tier === 0 ? buildHubProps() : buildRegionalProps();
    const geo = props.mesher.build();
    disposables.push(geo);
    const mesh = new THREE.Mesh(geo, propMat);
    mesh.name = 'airport-props';
    mesh.castShadow = false;
    g.add(mesh);

    // parked jets
    for (let kind = 0; kind < JET_KINDS.length; kind++) {
      const list = props.jets.filter((j) => j.kind === kind);
      if (!list.length) continue;
      const im = new THREE.InstancedMesh(jetGeoms[kind], propMat, list.length);
      list.forEach((j, i) => {
        tmpQ.setFromAxisAngle(axisY, j.yaw);
        tmpP.set(j.x, 0, j.z);
        tmpM.compose(tmpP, tmpQ, tmpS);
        im.setMatrixAt(i, tmpM);
        const c = LIVERY_COLORS[j.livery % LIVERY_COLORS.length];
        im.setColorAt(i, tmpC.setRGB(c[0], c[1], c[2]));
      });
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.frustumCulled = false;
      im.name = 'parked-jets-' + kind;
      g.add(im);
      instances += list.length;
    }
    // cars
    if (props.cars.length) {
      const im = new THREE.InstancedMesh(carGeo, propMat, props.cars.length);
      props.cars.forEach((c, i) => {
        tmpQ.setFromAxisAngle(axisY, c.yaw);
        tmpP.set(c.x, 0, c.z);
        tmpM.compose(tmpP, tmpQ, tmpS);
        im.setMatrixAt(i, tmpM);
        const col = CAR_PALETTE[c.color % CAR_PALETTE.length];
        im.setColorAt(i, tmpC.setRGB(col[0], col[1], col[2]));
      });
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.frustumCulled = false;
      im.name = 'carpark-cars';
      g.add(im);
      instances += props.cars.length;
    }
    // lights
    const lights = createLights(sp, props.floodlights);
    g.add(lights.points);
    lightSets.push(lights);
    lightMeshes.push(lights.points);
    lightCount += lights.count;
    disposables.push(lights.points.geometry, lights.points.material as THREE.Material);
    // windsocks (+ poles are merged in the prop mesh? add pole geometry here)
    for (const [x, z] of props.windsocks) {
      const s = createWindsock(u, x, z);
      g.add(s.mesh);
      socks.push(s);
      disposables.push(s.geom, s.mat);
      const pole = new Mesher();
      pole.cylinder(x, 0, z, 0.09, 6.2, 8, [0.85, 0.85, 0.85], 7, 7);
      pole.cylinder(x, 0, z, 0.4, 0.35, 8, [0.5, 0.5, 0.5], 4, 4);
      const pg = pole.build();
      disposables.push(pg);
      g.add(new THREE.Mesh(pg, propMat));
    }
    root.add(g);
  });

  let windX = 0, windZ = -1, windSpd = 4.0;
  const windTarget = new THREE.Vector2(0, -1);
  const fov = { v: 800 };

  return {
    group: root,
    setWind(x, z) {
      const s = Math.hypot(x, z);
      windSpd = s;
      if (s > 0.1) windTarget.set(x / s, z / s);
    },
    setLightsVisible(v) { for (const l of lightMeshes) l.visible = v; },
    stats() { return { lights: lightCount, instances }; },
    update(camera, dt) {
      const t = u.time.value;
      const gust = 0.5 + 0.5 * Math.sin(t * 0.6) * Math.sin(t * 0.37 + 1.0);
      const wob = Math.sin(t * 0.43) * 0.12;
      const ca = Math.cos(wob), sa = Math.sin(wob);
      const tx = windTarget.x * ca - windTarget.y * sa, tz = windTarget.x * sa + windTarget.y * ca;
      windX += (tx - windX) * Math.min(1, dt * 1.5);
      windZ += (tz - windZ) * Math.min(1, dt * 1.5);
      const l = Math.hypot(windX, windZ) || 1;
      for (const s of socks) {
        s.uniforms.uDir.value.set(windX / l, windZ / l);
        s.uniforms.uWind.value = Math.min(1, (windSpd * (0.8 + 0.4 * gust)) / 7.0);
      }
      fov.v = (typeof window !== 'undefined' ? window.innerHeight * (window.devicePixelRatio || 1) : 720) / (2 * Math.tan((camera.fov * Math.PI) / 360));
      for (const ls of lightSets) {
        ls.uniforms.uScale.value = fov.v;
        ls.uniforms.uIntensity.value = 0.22 + 0.78 * u.lights.value;
        ls.uniforms.uTime.value = t;
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
      root.clear();
    },
  };
}
