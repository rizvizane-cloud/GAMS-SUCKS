// Standalone harness for src/world: renders the world with a simple sky dome + exponential fog.
import * as THREE from 'three';
import { createTerrainProvider, createWorld } from '../src/world';

const q = new URLSearchParams(location.search);
const num = (k: string, d: number) => (q.has(k) ? parseFloat(q.get(k)!) : d);
const W = num('w', 1280), H = num('h', 720);
let lastFrameMs = 0;

const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(1);
renderer.setSize(W, H);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = num('exp', 0.5);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
// light units like src/render: sun irradiance ~15, sky radiance a few units, exposure 0.5
const fogColor = new THREE.Color(1.7, 2.3, 3.3);
scene.fog = new THREE.FogExp2(fogColor, num('fog', 1 / 26000));

// crude sky dome (the real sky lives in src/render)
const skyMat = new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false,
  uniforms: { top: { value: new THREE.Color(0.7, 1.7, 4.2) }, hor: { value: fogColor }, sun: { value: new THREE.Vector3() } },
  vertexShader: 'varying vec3 vD; void main(){ vD = position; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); gl_Position.z = gl_Position.w; }',
  fragmentShader: 'uniform vec3 top; uniform vec3 hor; uniform vec3 sun; varying vec3 vD; void main(){ vec3 d = normalize(vD); float t = pow(clamp(d.y,0.0,1.0),0.5); vec3 c = mix(hor, top, t); float s = max(dot(d,sun),0.0); c += vec3(1.0,0.9,0.7)*(pow(s,600.0)*60.0 + pow(s,8.0)*0.3); gl_FragColor = vec4(c,1.0);\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n}',
});
const sky = new THREE.Mesh(new THREE.SphereGeometry(1000, 16, 8), skyMat);
sky.frustumCulled = false;
sky.renderOrder = -10;
scene.add(sky);

const terrain = createTerrainProvider(1337);
const world = createWorld(scene, terrain);
const useLights = num('lights', 1) === 1;
const sunLight = new THREE.DirectionalLight(new THREE.Color(15, 13.6, 11.8), 1);
sunLight.name = 'sun-light';
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(2048, 2048);
sunLight.shadow.bias = -0.0003;
sunLight.shadow.normalBias = 0.03;
sunLight.shadow.radius = 2.5;
const hemi = new THREE.HemisphereLight(new THREE.Color(4.0, 5.5, 8.5), new THREE.Color(1.6, 1.5, 1.2), 0);
if (useLights) { scene.add(sunLight, sunLight.target, hemi); }
let caster: THREE.Mesh | null = null;
if (num('caster', 0)) {
  caster = new THREE.Mesh(new THREE.BoxGeometry(9, 2, 3), new THREE.MeshStandardMaterial({ color: 0xcc3333 }));
  caster.castShadow = true;
  scene.add(caster);
}
// optional floating-origin emulation (as src/render/origin.ts does): world root shifted, camera in render space
const org = new THREE.Vector3();
if (num('org', 0)) { scene.remove(world.group); }
const root = new THREE.Group();
scene.add(root);
if (num('org', 0)) root.add(world.group);

const camera = new THREE.PerspectiveCamera(num('fov', 60), W / H, 1.0, 200000);
const pos = new THREE.Vector3(num('x', 0), num('y', 0), num('z', 0));
const agl = q.has('agl') ? num('agl', 300) : null;
if (agl !== null) pos.y = terrain.heightAt(pos.x, pos.z) + agl;
camera.position.copy(pos);
if (num('org', 0)) { org.set(Math.round(pos.x / 1000) * 1000, 0, Math.round(pos.z / 1000) * 1000); root.position.set(-org.x, 0, -org.z); camera.position.sub(org); }
camera.rotation.order = 'YXZ';
camera.rotation.y = THREE.MathUtils.degToRad(-num('yaw', 0)); // yaw 0 = north (-Z), positive = clockwise (east)
camera.rotation.x = THREE.MathUtils.degToRad(num('pitch', 0));

const el = THREE.MathUtils.degToRad(num('sun', 40));
const az = THREE.MathUtils.degToRad(num('saz', 120));
const sunDir = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).normalize();
skyMat.uniforms.sun.value.copy(sunDir);
if (el < 0) { // crude night: dim lights, fog and sky
  sunLight.intensity = 0; hemi.color.setRGB(0.04, 0.06, 0.12); hemi.groundColor.setRGB(0.02, 0.02, 0.03); hemi.intensity = 0.0;
  fogColor.setRGB(0.05, 0.07, 0.12); skyMat.uniforms.top.value.setRGB(0.01, 0.02, 0.05);
}

if (q.has('vd')) world.setViewDistance(num('vd', 100000));
if (q.has('nl')) world.setNightLights(num('nl', 0));
if (q.has('wet')) world.setWeather(num('wet', 0));
(window as any).__world = world;
(window as any).__ready = false;
let frames = 0;
let lastT = performance.now();
function frame() {
  const now = performance.now();
  const dt = Math.min(0.1, (now - lastT) / 1000);
  lastT = now;
  const f0 = performance.now();
  const R = 160;
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
  const focus = camera.position.clone().addScaledVector(fwd, 70);
  focus.y = Math.max(0, pos.y - 60);
  sunLight.target.position.copy(focus);
  sunLight.position.copy(focus).addScaledVector(sunDir, R + 400);
  const sc = sunLight.shadow.camera; sc.left = -R; sc.right = R; sc.top = R; sc.bottom = -R; sc.near = 1; sc.far = 2 * (R + 400); sc.updateProjectionMatrix();
  sunLight.target.updateMatrixWorld();
  if (caster) { caster.position.set(num('cx', 0) - org.x, terrain.heightAt(num('cx', 0), num('cz', 600)) + 6, num('cz', 600) - org.z); }
  const catchUp = (window as any).__ready ? 1 : 6; // generation is paced by update() calls; speed up the initial load
  for (let u = 0; u < catchUp; u++) world.update(camera, dt, sunDir);
  sky.position.copy(camera.position);
  renderer.render(scene, camera);
  frames++;
  lastFrameMs = performance.now() - f0;
  const st = (world as any).stats?.();
  (window as any).__stats = st && { ...st, frames, frameMs: Math.round(lastFrameMs), calls: renderer.info.render.calls, tris: renderer.info.render.triangles };
  if (st && st.settled && st.vegPending === 0 && (st.cityPending ?? 0) === 0 && frames > 10) (window as any).__ready = true;
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
