// Test harness page for the airliner exteriors (served by Vite; driven by tools/exterior-shot.mjs). Not part of the game bundle.
// Uses its own tiny renderer/sky so it does not depend on the game's renderer module.
import * as THREE from 'three';
import { buildAirlinerExterior, triCount } from '../src/render/airliners/exterior';
import { renderState } from '../src/render/state';
import { AIRCRAFT_CATALOG, type AircraftId } from '../src/aircraft/catalog';
import type { AircraftState, ControlInputs } from '../src/contract';

const params = new URLSearchParams(location.search);
const num = (k: string, d: number) => (params.has(k) ? parseFloat(params.get(k)!) : d);
const W = num('w', 1280), H = num('h', 720);
const canvas = document.getElementById('c') as HTMLCanvasElement;
canvas.width = W; canvas.height = H; canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: params.get('ld') !== '0' });
renderer.setPixelRatio(1);
renderer.setSize(W, H, false);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
const night = num('night', 0);
renderer.toneMappingExposure = num('exp', night > 0.5 ? 2.2 : 0.75);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderState.night = night;

const scene = new THREE.Scene();
// sky dome + PMREM environment (gradient)
const skyMat = new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false,
  uniforms: { uN: { value: night } },
  vertexShader: 'varying vec3 vD; void main(){ vD = position; gl_Position = projectionMatrix * vec4(mat3(modelViewMatrix) * position, 1.0); }',
  fragmentShader: `varying vec3 vD; uniform float uN;
    void main(){ vec3 d = normalize(vD); float h = clamp(d.y, -0.2, 1.0);
      vec3 day = mix(vec3(0.78, 0.86, 0.95), vec3(0.18, 0.38, 0.78), pow(max(h, 0.0), 0.5));
      vec3 nt = mix(vec3(0.03, 0.04, 0.07), vec3(0.004, 0.008, 0.03), pow(max(h, 0.0), 0.5));
      vec3 c = mix(day, nt, uN); if (d.y < 0.0) c = mix(c, mix(vec3(0.35, 0.37, 0.3), vec3(0.02, 0.025, 0.02), uN), smoothstep(0.0, -0.2, d.y));
      gl_FragColor = vec4(c, 1.0); }`,
});
const skyScene = new THREE.Scene();
skyScene.add(new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), skyMat));
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(skyScene, 0.02).texture;
scene.environmentIntensity = night > 0.5 ? 0.25 : 1.0;
scene.background = new THREE.Color(night > 0.5 ? 0x02040a : 0x9fbfe0);
if (params.get('fog') !== '0') scene.fog = new THREE.FogExp2(night > 0.5 ? 0x02040a : 0xb8cde4, num('fogd', 0.0006));
const sun = new THREE.DirectionalLight(0xfff2e0, night > 0.5 ? 0.15 : 3.2);
sun.position.set(num('sx', 60), num('sy', 90), num('sz', 40));
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
const sc = 45; Object.assign(sun.shadow.camera, { left: -sc, right: sc, top: sc, bottom: -sc, near: 1, far: 300 });
sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.05;
scene.add(sun);
scene.add(new THREE.HemisphereLight(0xbcd4ee, 0x4a5030, night > 0.5 ? 0.05 : 0.6));

// ground with a runway strip
const bare = params.get('bare') === '1';
const ground = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), new THREE.MeshStandardMaterial({ color: 0x4f6338, roughness: 0.95 }));
ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; ground.position.y = -0.02; if (!bare) scene.add(ground);
const rw = new THREE.Mesh(new THREE.PlaneGeometry(60, 1200), new THREE.MeshStandardMaterial({ color: 0x4d4d52, roughness: 0.9 }));
rw.rotation.x = -Math.PI / 2; rw.receiveShadow = true; if (!bare) scene.add(rw);
for (let i = -10; i <= 10 && !bare; i++) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 12), new THREE.MeshBasicMaterial({ color: 0xcfcfcf }));
  m.rotation.x = -Math.PI / 2; m.position.set(0, 0.01, i * 30); scene.add(m);
}

const id = (params.get('ac') ?? 'corvid-n200') as AircraftId;
const info = AIRCRAFT_CATALOG[id];
const t0 = performance.now();
const model = buildAirlinerExterior(id);
const buildMs = performance.now() - t0;
scene.add(model.group);
const air = params.get('air') === '1';
const gearY = -Math.min(...info.gear.map((g) => g.contact.y));
model.group.position.set(0, air ? num('ay', 120) : gearY, 0);
const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(num('pitch_ac', 0) * Math.PI / 180, num('hdg', 0) * Math.PI / 180, -num('roll_ac', 0) * Math.PI / 180, 'YXZ'));
model.group.quaternion.copy(q);
model.setInteriorView(params.get('inside') === '1');

const n1 = num('n1', 0);
const state: AircraftState = {
  position: { x: 0, y: air ? num('ay', 120) : 0, z: 0 }, velocity: { x: 0, y: 0, z: -num('spd', 0) }, quaternion: { x: q.x, y: q.y, z: q.z, w: q.w },
  angularVelocity: { x: 0, y: 0, z: 0 }, engineRPM: n1 * 10.2, fuelKg: 1000, flapsActual: num('flaps', 0), onGround: !air, stalled: false, crashed: false,
  engineRunning: n1 > 1, time: num('st', 0.03),
  gear: num('gear', 1), speedbrake: params.has('spoil') ? num('spoil', 0) : undefined, reverser: num('rev', 0),
  engines: [0, 1].map(() => ({ running: n1 > 1, n1, egtC: 400, fuelFlowKgH: 1000, thrustN: 0 })),
};
if (params.has('slats')) state.slatsActual = num('slats', 0);
const controls: ControlInputs = {
  elevator: num('el', 0), aileron: num('ail', 0), rudder: num('rud', 0), throttle: num('thr', 0.3), mixture: 1, flaps: num('flaps', 0), brakes: 0, elevatorTrim: num('trim', 0),
  gear: num('gear', 1), speedbrake: num('spoil', 0), nwSteer: params.has('steer') ? num('steer', 0) : undefined,
};

const camera = new THREE.PerspectiveCamera(num('fov', 40), W / H, 0.5, 20000);
const view = params.get('view');
if (view) {
  const a = model.views.find((v) => v.id === view);
  if (a) { model.group.updateMatrixWorld(true); const p = new THREE.Vector3(), qq = new THREE.Quaternion(); a.object.getWorldPosition(p); a.object.getWorldQuaternion(qq); camera.position.copy(p); camera.quaternion.copy(qq); camera.fov = a.fov; camera.updateProjectionMatrix(); }
} else {
  // x/y/z and la are BODY-frame coordinates (origin at the CG), nose = -z
  const gp = model.group.position;
  camera.position.set(num('x', 40) + gp.x, num('y', 12) + gp.y, num('z', 55) + gp.z);
  const la = (params.get('la') ?? '0,2,0').split(',').map(parseFloat);
  camera.lookAt(la[0] + gp.x, la[1] + gp.y, la[2] + gp.z);
}

const steps = Math.max(2, num('n', 30));
const dt = 1 / 30;
let kick = false;
for (let i = 0; i < steps; i++) {
  state.time += dt;
  if (params.has('land') && !kick && i === steps - 6) { /* touchdown kick */ state.onGround = true; state.velocity.y = -2.5; kick = true; }
  model.update(controls, state, dt);
}
model.group.updateMatrixWorld(true);
sun.castShadow = false; renderer.render(scene, camera);
const mainCalls = renderer.info.render.calls, mainTris = renderer.info.render.triangles;
sun.castShadow = true; renderer.render(scene, camera);
renderer.render(scene, camera);
// measurements
const box = new THREE.Box3();
const lowest = { y: 1e9, name: '' };
model.group.traverse((o) => {
  const m = o as THREE.Mesh;
  if (!m.isMesh || m.userData.noBounds || !m.visible) return;
  const g = m.geometry; if (!g.boundingBox) g.computeBoundingBox();
  const b = g.boundingBox!.clone();
  if ((m as THREE.InstancedMesh).isInstancedMesh) { /* windows: ignore */ }
  b.applyMatrix4(m.matrixWorld);
  if (b.min.y < lowest.y) { lowest.y = b.min.y; lowest.name = m.name; }
  box.union(b);
});
(window as any).__info = {
  id, buildMs: Math.round(buildMs), tris: triCount(model.group), calls: mainCalls, triRender: mainTris,
  size: box.getSize(new THREE.Vector3()).toArray().map((v) => +v.toFixed(2)), min: box.min.toArray().map((v) => +v.toFixed(2)), max: box.max.toArray().map((v) => +v.toFixed(2)),
  geoms: renderer.info.memory.geometries, lowest,
};
(window as any).__ready = true;
