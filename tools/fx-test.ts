// Harness page for the FX (rendering pipeline) work: own scene (terrain-like plane, runway, airliner stand-in, terminal,
// trees, lights) lit by the REAL sky / clouds / weather / post stack. Driven by tools/fx-shot.mjs. Not part of the game bundle.
// Every new API is feature-detected so the same page also renders the "before" pipeline.
import * as THREE from 'three';
import { createRenderer, createSky } from '../src/render/index';
import { createClearcoatPaint, makeWettable, addSpecularOcclusion } from '../src/render/materials';
import { GLSL_SHADOW_FRAG, GLSL_SHADOW_VERT, GLSL_SHADOW_VERT_PARS } from '../src/world/glslCommon';

const params = new URLSearchParams(location.search);
const num = (k: string, d: number) => (params.has(k) ? parseFloat(params.get(k)!) : d);
const vec = (k: string, d: number[]) => (params.has(k) ? params.get(k)!.split(',').map(parseFloat) : d);
const canvas = document.getElementById('c') as HTMLCanvasElement;
const R: any = createRenderer(canvas, { forceLogDepth: params.get('log') === '1' } as any);
R.setQuality(params.get('q') ?? 'high');
const scene: THREE.Scene = R.scene;
const sky: any = createSky(scene);

// ---- effect toggles: fx=ao:0;taa:1;bloom:0.3 ----
if (params.get('fx')) {
  const o: any = {};
  for (const kv of params.get('fx')!.split(';')) { const [k, v] = kv.split(':'); o[k] = isNaN(parseFloat(v)) ? v : parseFloat(v); }
  R.setPostEffects?.(o);
}
if (params.get('allfx') === '0') R.setPostEffects?.({ ao: 0, aa: 'none', godRays: 0, lensFlare: 0, chromatic: 0, dof: 0, motionBlur: 0, grade: 0, sharpen: 0 });
if (params.get('scale')) R.setRenderScale?.(num('scale', 1));

// ---- procedural ground ----
function noiseTex(): THREE.Texture {
  const N = 256, c = document.createElement('canvas'); c.width = c.height = N;
  const g = c.getContext('2d')!, img = g.createImageData(N, N);
  const h = (x: number, y: number) => { let n = (x * 374761393 + y * 668265263) | 0; n = (n ^ (n >> 13)) * 1274126177; return ((n ^ (n >> 16)) >>> 0) / 4294967296; };
  const vn = (x: number, y: number, p: number) => { const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi, u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf); const m = (i: number, j: number) => h(((xi + i) % p + p) % p, ((yi + j) % p + p) % p); return (m(0, 0) * (1 - u) + m(1, 0) * u) * (1 - v) + (m(0, 1) * (1 - u) + m(1, 1) * u) * v; };
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const f = vn(x / 4, y / 4, 64) * 0.5 + vn(x / 16, y / 16, 16) * 0.3 + vn(x / 64, y / 64, 4) * 0.2;
    const k = 0.55 + f * 0.7, i = (y * N + x) * 4;
    img.data[i] = 70 * k; img.data[i + 1] = 98 * k; img.data[i + 2] = 48 * k; img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.repeat.set(1200, 1200); t.anisotropy = 8;
  return t;
}
const groundMat = new THREE.MeshStandardMaterial({ map: noiseTex(), roughness: 0.95, metalness: 0 });
const ground = new THREE.Mesh(new THREE.PlaneGeometry(60000, 60000, 240, 240), groundMat);
ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
(scene.userData.registerWetSurface as any)?.(groundMat);

// world-style custom ShaderMaterial receiver (same GLSL the world module uses) for the runway
const sunU = { uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunColor: { value: new THREE.Color(1, 1, 1) }, uSkyColor: { value: new THREE.Color(0.3, 0.4, 0.6) }, uGroundColor: { value: new THREE.Color(0.1, 0.1, 0.1) },
  uCloudMap: { value: null as any }, uCloudCenter: { value: new THREE.Vector2() }, uCloudHalf: { value: 0 }, uTime: { value: 0 }, uOffset: { value: new THREE.Vector3() }, uBase: { value: new THREE.Color(0.2, 0.2, 0.21) } };
const rwUniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, THREE.UniformsLib.lights]);
Object.assign(rwUniforms, sunU);
const runwayMat = new THREE.ShaderMaterial({
  uniforms: rwUniforms, fog: true, lights: true,
  vertexShader: `#include <common>\n${GLSL_SHADOW_VERT_PARS}\n#include <fog_pars_vertex>\nvarying vec3 vN; varying vec3 vP; varying vec2 vUv;\nvoid main(){ vec4 wp = modelMatrix * vec4(position,1.0); vP = wp.xyz; vN = normalize(mat3(modelMatrix)*normal); vUv = uv; ${GLSL_SHADOW_VERT}\n vec4 mvPosition = viewMatrix * wp; gl_Position = projectionMatrix * mvPosition;\n #include <fog_vertex>\n }`,
  fragmentShader: `#include <common>\nuniform vec3 uSunDir; uniform vec3 uSunColor; uniform vec3 uSkyColor; uniform vec3 uBase; uniform sampler2D uCloudMap; uniform vec2 uCloudCenter; uniform float uCloudHalf;\n${GLSL_SHADOW_FRAG}\n#include <fog_pars_fragment>\nvarying vec3 vN; varying vec3 vP; varying vec2 vUv;\nvoid main(){ float sh = sunShadow_(); float nl = max(dot(normalize(vN), uSunDir), 0.0);\n float line = step(abs(vP.x), 0.45) * step(0.5, fract(vP.z / 40.0)) + step(abs(abs(vP.x) - 21.5), 0.3);\n vec3 alb = mix(uBase, vec3(0.85), line);\n vec3 col = alb * (uSkyColor + uSunColor * nl * sh * 0.32);\n gl_FragColor = vec4(col, 1.0);\n #include <fog_fragment>\n }`,
});
const runway = new THREE.Mesh(new THREE.PlaneGeometry(45, 3600), runwayMat);
runway.rotation.x = -Math.PI / 2; runway.position.y = 0.2; runway.receiveShadow = true; scene.add(runway);
(scene.userData.registerShadowReceiver as any)?.(runwayMat);
const apron = new THREE.Mesh(new THREE.PlaneGeometry(260, 160), new THREE.MeshStandardMaterial({ color: 0x77777a, roughness: 0.85 }));
apron.rotation.x = -Math.PI / 2; apron.position.set(150, 0.1, -120); apron.receiveShadow = true; scene.add(apron);
(scene.userData.registerWetSurface as any)?.(apron.material);

// ---- airliner stand-in (58 m long, 52 m span) ----
function airliner(): THREE.Group {
  const g = new THREE.Group();
  const paint = params.get('cc') === '0' ? new THREE.MeshPhysicalMaterial({ color: 0xe9ecef, roughness: 0.38, metalness: 0.0, clearcoat: 0.8, clearcoatRoughness: 0.12 }) : makeWettable(createClearcoatPaint(0xe9ecef, { roughness: 0.34, peel: 0.15 }), { darken: 0.2, gloss: 0.7 });
  const dark = addSpecularOcclusion(new THREE.MeshStandardMaterial({ color: 0x1a1c20, roughness: 0.6, metalness: 0.2 }), 0.7);
  const metal = new THREE.MeshStandardMaterial({ color: 0x9fa4aa, roughness: 0.35, metalness: 1 });
  const mk = (geo: THREE.BufferGeometry, m: THREE.Material, p: number[] = [0, 0, 0], r: number[] = [0, 0, 0]) => { const o = new THREE.Mesh(geo, m); o.position.set(p[0], p[1], p[2]); o.rotation.set(r[0], r[1], r[2]); o.castShadow = o.receiveShadow = true; g.add(o); return o; };
  const fus = new THREE.CapsuleGeometry(2.0, 46, 12, 28); fus.rotateX(Math.PI / 2);
  mk(fus, paint, [0, 4.8, 0]);
  const nose = new THREE.SphereGeometry(2.0, 28, 16); nose.scale(1, 1, 1.4); mk(nose, paint, [0, 4.8, -25.6]);
  // swept wings as extruded polygons
  for (const s of [-1, 1]) {
    const sh = new THREE.Shape(); sh.moveTo(0, 0); sh.lineTo(26 * s, 12); sh.lineTo(26 * s, 14.2); sh.lineTo(0, 8); sh.closePath();
    const geo = new THREE.ExtrudeGeometry(sh, { depth: 0.5, bevelEnabled: false }); geo.rotateX(Math.PI / 2);
    mk(geo, paint, [0, 3.6, -8]);
    const eng = new THREE.CylinderGeometry(1.25, 1.1, 5.2, 24, 1, true); eng.rotateX(Math.PI / 2);
    mk(eng, paint, [s * 10, 2.4, -3.2]);
    const inner = new THREE.CylinderGeometry(1.0, 1.0, 5.0, 16); inner.rotateX(Math.PI / 2); mk(inner, dark, [s * 10, 2.4, -3.0]);
    const pylon = new THREE.BoxGeometry(0.5, 1.2, 3.5); mk(pylon, paint, [s * 10, 3.4, -2.4]);
    const stab = new THREE.Shape(); stab.moveTo(0, 0); stab.lineTo(9 * s, 5); stab.lineTo(9 * s, 6.4); stab.lineTo(0, 3.6); stab.closePath();
    const sg = new THREE.ExtrudeGeometry(stab, { depth: 0.3, bevelEnabled: false }); sg.rotateX(Math.PI / 2);
    mk(sg, paint, [0, 6.0, 20]);
  }
  const fin = new THREE.Shape(); fin.moveTo(0, 0); fin.lineTo(7.5, 0); fin.lineTo(3.2, 9); fin.lineTo(0, 9); fin.closePath();
  const fg = new THREE.ExtrudeGeometry(fin, { depth: 0.4, bevelEnabled: false }); fg.rotateY(-Math.PI / 2); fg.translate(0.2, 0, 0);
  mk(fg, paint, [0, 6.4, 16.5]);
  // windows, gear
  for (let i = 0; i < 30; i++) for (const s of [-1, 1]) mk(new THREE.BoxGeometry(0.05, 0.5, 0.7), dark, [s * 1.99, 5.7, -20 + i * 1.5]);
  mk(new THREE.BoxGeometry(2.6, 0.9, 0.1), dark, [0, 5.4, -27.1]);
  const wheel = new THREE.CylinderGeometry(0.55, 0.55, 0.4, 20); wheel.rotateZ(Math.PI / 2);
  const strut = new THREE.CylinderGeometry(0.12, 0.12, 2.6, 8);
  for (const [x, z] of [[-4.2, -2], [4.2, -2], [0, -19]] as number[][]) {
    mk(strut, metal, [x, 1.7, z]);
    for (const dx of x === 0 ? [-0.35, 0.35] : [-0.5, 0.5]) mk(wheel, dark, [x + dx * 1.3, 0.55, z]);
  }
  g.position.y = 0;
  return g;
}
const plane = airliner();
plane.position.set(num('px', 0), 0, num('pz', 0));
plane.rotation.y = num('pyaw', 0) * Math.PI / 180;
if (params.get('plane') !== '0') scene.add(plane);

// ---- terminal, hangars, trees, poles ----
const rnd = (() => { let s = 12345; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); })();
const termMat = new THREE.MeshStandardMaterial({ color: 0xb5b0a6, roughness: 0.8 });
const glassMat = new THREE.MeshStandardMaterial({ color: 0x223040, roughness: 0.15, metalness: 0.6, emissive: new THREE.Color(0xffc880), emissiveIntensity: 0 });
const addBox = (w: number, h: number, d: number, x: number, z: number, m: THREE.Material) => { const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); b.position.set(x, h / 2, z); b.castShadow = b.receiveShadow = true; scene.add(b); return b; };
if (params.get('bld') !== '0') {
  addBox(90, 14, 26, 150, -230, termMat); addBox(92, 4, 3, 150, -215.5, glassMat);
  addBox(40, 12, 40, 260, -90, termMat); addBox(40, 12, 40, 262, -20, termMat);
  addBox(14, 30, 14, 90, -290, termMat);
}
const treeTrunk = new THREE.CylinderGeometry(0.35, 0.5, 4, 8), treeCrown = new THREE.ConeGeometry(2.8, 9, 10);
const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4a3a2a, roughness: 1 }), crownMat = new THREE.MeshStandardMaterial({ color: 0x2c4a24, roughness: 0.9 });
const NT = params.get('trees') === '0' ? 0 : 260;
const trunks = new THREE.InstancedMesh(treeTrunk, trunkMat, NT), crowns = new THREE.InstancedMesh(treeCrown, crownMat, NT);
const mm = new THREE.Matrix4();
for (let i = 0; i < NT; i++) {
  const side = rnd() < 0.5 ? -1 : 1, x = side * (60 + rnd() * 500) + (rnd() - 0.5) * 20, z = -1400 + rnd() * 2800, s = 0.8 + rnd() * 0.8;
  mm.makeScale(s, s, s).setPosition(x, 2 * s, z); trunks.setMatrixAt(i, mm);
  mm.makeScale(s, s, s).setPosition(x, 8.2 * s, z); crowns.setMatrixAt(i, mm);
}
trunks.castShadow = crowns.castShadow = true; trunks.receiveShadow = crowns.receiveShadow = true; scene.add(trunks, crowns);
// hills
if (params.get('mtn') !== '0') for (let i = 0; i < 14; i++) {
  const h = 700 + (i * 137) % 900, r = 1500 + (i * 211) % 1800;
  const m = new THREE.Mesh(new THREE.ConeGeometry(r, h, 24), new THREE.MeshStandardMaterial({ color: 0x6a665c, roughness: 1 }));
  const a = i * 0.9 + 0.3, d = 9000 + i * 3500;
  m.position.set(Math.sin(a) * d, h / 2, -Math.cos(a) * d); scene.add(m);
}
// runway edge lights + approach lights (HDR emissive for bloom / night)
const lightMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(14, 12, 9), toneMapped: false, fog: true });
const redMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(14, 1.0, 0.6), toneMapped: false, fog: true });
const grnMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 12, 2.5), toneMapped: false, fog: true });
const NL = 2 * 60;
const lamps = new THREE.InstancedMesh(new THREE.SphereGeometry(0.25, 8, 6), lightMat, NL);
for (let i = 0; i < 60; i++) for (const s of [-1, 1]) { mm.makeTranslation(s * 23, 0.35, -1800 + i * 60); lamps.setMatrixAt(i * 2 + (s > 0 ? 1 : 0), mm); }
scene.add(lamps);
const thrLights = new THREE.InstancedMesh(new THREE.SphereGeometry(0.3, 8, 6), grnMat, 12);
for (let i = 0; i < 12; i++) { mm.makeTranslation(-20 + i * 3.6, 0.35, 1800); thrLights.setMatrixAt(i, mm); }
scene.add(thrLights);
const endLights = new THREE.InstancedMesh(new THREE.SphereGeometry(0.3, 8, 6), redMat, 12);
for (let i = 0; i < 12; i++) { mm.makeTranslation(-20 + i * 3.6, 0.35, -1800); endLights.setMatrixAt(i, mm); }
scene.add(endLights);
// light poles with emissive heads
const poleG = new THREE.CylinderGeometry(0.15, 0.2, 14, 8);
for (let i = 0; i < 14; i++) { const p = new THREE.Mesh(poleG, termMat); p.position.set(55, 7, -380 + i * 45); p.castShadow = true; scene.add(p); const l = new THREE.Mesh(new THREE.SphereGeometry(0.5, 8, 6), lightMat); l.position.set(55, 14.4, -380 + i * 45); scene.add(l); }

// ---- cockpit frame stand-in for interior views ----
const cockpit = new THREE.Group();
if (params.get('inside') === '1') {
  const m = new THREE.MeshStandardMaterial({ color: 0x1c1d20, roughness: 0.8 });
  const dash = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.5, 0.7), m); dash.position.set(0, -0.55, -0.9); cockpit.add(dash);
  const glare = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.12, 0.5), m); glare.position.set(0, -0.28, -1.0); cockpit.add(glare);
  const pillL = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.9, 0.12), m); pillL.position.set(-0.55, 0.1, -1.0); pillL.rotation.z = 0.15; cockpit.add(pillL);
  const pillR = pillL.clone(); pillR.position.x = 0.55; pillR.rotation.z = -0.15; cockpit.add(pillR);
  const roof = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.1, 1.2), m); roof.position.set(0, 0.55, -0.7); cockpit.add(roof);
  const pedestal = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.9), m); pedestal.position.set(0, -0.8, -0.2); cockpit.add(pedestal);
  // little emissive screens
  const scr = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.1, 0.7, 0.35), toneMapped: false });
  for (const x of [-0.7, -0.25, 0.25, 0.7]) { const s = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.26), scr); s.position.set(x, -0.38, -0.55); s.rotation.x = -0.5; cockpit.add(s); }
  scene.add(cockpit);
}

// ---- camera ----
const camera = new THREE.PerspectiveCamera(num('fov', 55), 960 / 540, 0.1, 400000);
const cp = vec('cam', [-60, 14, 90]);
camera.position.set(cp[0], cp[1], cp[2]);
const t = num('t', 12);
sky.setCloudCoverage?.(num('cov', 0.4));
sky.setCirrusCoverage?.(num('cir', 0.4));
if (params.get('vis')) sky.setVisibility?.(num('vis', 45));
const weather = params.get('w');
if (weather || params.get('rain') || params.get('fog') || params.get('wcover')) {
  const w: any = {};
  if (weather) w.preset = weather;
  if (params.get('rain')) w.rain = num('rain', 0);
  if (params.get('fog')) w.fog = num('fog', 0);
  if (params.get('wcover')) w.cover = num('wcover', 0);
  sky.setWeather?.(w);
  sky.weather?.snap?.();
}
function aim() {
  if (params.get('sun') === '1') {
    sky.update(t, camera, 0);
    const s = sky.sunDirection as THREE.Vector3;
    const tgt = camera.position.clone().addScaledVector(s, 100); tgt.y += num('lift', 0);
    camera.lookAt(tgt);
    if (params.get('yawoff')) { camera.rotateOnWorldAxis(new THREE.Vector3(0, 1, 0), num('yawoff', 0) * Math.PI / 180); }
  } else {
    const la = vec('la', [0, 6, 0]);
    camera.lookAt(la[0], la[1], la[2]);
  }
  if (params.get('inside') === '1') cockpit.position.copy(camera.position);
}
aim();
if (params.get('inside') === '1') {
  R.setInsideAircraft?.(true);
  cockpit.quaternion.copy(camera.quaternion);
  if (params.get('focus')) R.setInteriorFocus?.({ distance: num('focus', 0.9), range: num('frange', 0.5), strength: num('fstr', 1) });
}
(sky as any).groundElevation = 0;
R.setTimeStep?.(1 / 30);
R.snapAdaptation?.();
if (params.get('snow')) sky.setWeather?.({ ...(params.get('w') ? { preset: params.get('w') } : {}), rain: num('rain', 0.6), snow: true });
if (params.get('dyn')) R.setDynamicResolution?.({ targetMs: num('dyn', 16.7), enabled: true });
sky.shadowFocus = plane.position.clone().add(new THREE.Vector3(0, 3, 0));
sky.shadowRadius = num('sr', 45);

const dt = 1 / num('fps', 30);
let simT = 0;
function frame(n: number) {
  for (let i = 0; i < n; i++) {
    simT += dt;
    sky.update(t, camera, dt);
    sunU.uSunDir.value.copy(sky.sunDirection);
    const sl = sky.sunLight as THREE.DirectionalLight;
    sunU.uSunColor.value.copy(sl.color);
    sunU.uSkyColor.value.set(sky.state.skyIrradiance[0] / 3.14, sky.state.skyIrradiance[1] / 3.14, sky.state.skyIrradiance[2] / 3.14);
    sunU.uTime.value = simT;
    if (params.get('shake')) { camera.position.x += Math.sin(simT * 5) * 0.2; camera.updateMatrixWorld(); }
    if (params.get('bolt') && i === n - 3) sky.weather?.flash?.(num('bolt', 1));
    R.render(camera);
  }
}
(window as any).__frame = frame;
(window as any).__ctx = { THREE, R, sky, scene, camera };
await sky.ready;
const t0 = performance.now();
frame(num('n', 6));
(window as any).__ms = performance.now() - t0;
console.log('INFO', JSON.stringify({ reversed: R.reversedDepth, ...R.stats(), ms: (window as any).__ms, glErr: R.renderer.getContext().getError() }));
(window as any).__ready = true;
