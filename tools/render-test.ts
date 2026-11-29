// Test harness page for the render module (served by Vite; driven by tools/render-shot.mjs). Not part of the game bundle.
import * as THREE from 'three';
import { createRenderer, createSky, buildAircraft, createCameraRig, GEAR_BOTTOM_Y } from '../src/render/index';
import type { AircraftState, ControlInputs } from '../src/contract';
import { collectClouds } from '../src/render/cloudField';

const canvas = document.getElementById('c') as HTMLCanvasElement;
const params = new URLSearchParams(location.search);
const num = (k: string, d: number) => (params.has(k) ? parseFloat(params.get(k)!) : d);
const R = createRenderer(canvas, { forceLogDepth: params.get('log') === '1' });
R.setQuality((params.get('q') as any) ?? 'medium');
if (params.get('tm')) R.setPostEffects({ toneMapping: params.get('tm') as any });
const sky = createSky(R.scene);
const scene = R.scene;

// plain ground + runway strip + a few "mountains" for haze/depth tests
const ground = new THREE.Mesh(new THREE.PlaneGeometry(400000, 400000, 160, 160), new THREE.MeshStandardMaterial({ color: 0x4a5a35, roughness: 0.95 }));
ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
const rw = new THREE.Mesh(new THREE.PlaneGeometry(30, 1500), new THREE.MeshStandardMaterial({ color: 0x555558, roughness: 0.9 }));
rw.rotation.x = -Math.PI / 2; rw.position.y = 0.05; rw.receiveShadow = true; scene.add(rw);
if (params.get('mtn') !== '0') for (let i = 0; i < 14; i++) {
  const h = 800 + (i * 137) % 900, r = 1500 + (i * 211) % 1800;
  const m = new THREE.Mesh(new THREE.ConeGeometry(r, h, 24), new THREE.MeshStandardMaterial({ color: 0x6a665c, roughness: 1 }));
  const a = i * 0.9 + 0.3, d = 9000 + i * 3500;
  m.position.set(Math.sin(a) * d, h / 2, -Math.cos(a) * d); scene.add(m);
}

const rig = createCameraRig();
const camera = rig.camera;
const t = num('t', 12);
sky.setCloudCoverage(num('cov', 0.5));
sky.setCirrusCoverage(num('cir', 0.5));

// aircraft
const ac = params.get('ac') !== '0';
const model = buildAircraft();
const state: AircraftState = {
  position: { x: 0, y: -GEAR_BOTTOM_Y, z: num('az', 0) }, velocity: { x: 0, y: 0, z: -num('spd', 0) },
  quaternion: { x: 0, y: 0, z: 0, w: 1 }, angularVelocity: { x: 0, y: 0, z: 0 },
  engineRPM: num('rpm', 0), fuelKg: 80, flapsActual: num('flaps', 0), onGround: params.get('air') !== '1', stalled: false, crashed: false,
  engineRunning: num('rpm', 0) > 100, time: num('st', 3.1),
};
const controls: ControlInputs = {
  elevator: num('el', 0), aileron: num('ail', 0), rudder: num('rud', 0), throttle: num('thr', 0.3), mixture: 1, flaps: num('flaps', 0), brakes: 0, elevatorTrim: num('trim', 0),
};
const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(num('pitch_ac', 0) * Math.PI / 180, num('hdg', 0) * Math.PI / 180, -num('roll_ac', 0) * Math.PI / 180, 'YXZ'));
state.quaternion = { x: q.x, y: q.y, z: q.z, w: q.w };
if (params.get('air') === '1') state.position.y = num('ay', 200);
if (ac) {
  scene.add(model.group);
  model.group.position.set(state.position.x, state.position.y, state.position.z);
  model.group.quaternion.copy(q);
  model.group.updateMatrixWorld(true);
}

// camera
const mode = (params.get('mode') ?? 'free') as string;
if (mode !== 'free') rig.setMode(mode as any);
if (params.get('yawl')) { rig.look(-num('yawl', 0) / rig.lookSensitivity * Math.PI / 180, 0); }
if (params.get('pitl')) { rig.look(0, -num('pitl', 0) / rig.lookSensitivity * Math.PI / 180); }
if (mode === 'orbit') { rig.look(num('oyaw', 0), num('opit', 0)); }
if (mode === 'free') {
  camera.position.set(num('x', 0), num('y', 30), num('z', 400));
  const yaw = num('yaw', 0) * Math.PI / 180, pitch = num('pitch', 8) * Math.PI / 180;
  camera.rotation.set(pitch, -yaw, 0, 'YXZ');
  if (params.get('la')) { const [lx, ly, lz] = params.get('la')!.split(',').map(parseFloat); camera.lookAt(lx, ly, lz); }
  camera.fov = num('fov', 60); camera.updateProjectionMatrix();
  if (params.get('sun')) { sky.update(t, camera, 0); const s = sky.sunDirection; camera.lookAt(camera.position.clone().add(s.clone().multiplyScalar(100).add(new THREE.Vector3(0, num('lift', 0), 0)))); }
}
if (params.has('incloud')) {
  sky.update(t, camera, 0);
  const cl = sky.clouds;
  const list = collectClouds(0, 0, 9000, cl.params, cl.windX, cl.windZ).filter((c) => c.rx > 650).sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z));
  const c = list[Math.min(list.length - 1, num('incloud', 0))];
  camera.position.set(c.x + num('ix', 0), c.y + num('iy', 0), c.z + num('iz', 0));
  camera.rotation.set(num('pitch', 0) * Math.PI / 180, -num('yaw', 0) * Math.PI / 180, 0, 'YXZ');
  model.group.position.set(c.x + num('ax', 0), c.y + num('ay2', 0), c.z + num('az2', -40));
  model.group.updateMatrixWorld(true);
  (window as any).__cloud = c;
}
sky.shadowFocus = model.group.position.clone();
sky.shadowRadius = num('sr', 30);
const tw = params.get('tower'); if (tw) { const [a, b, c] = tw.split(',').map(parseFloat); rig.setTowerPosition(new THREE.Vector3(a, b, c)); }

if (params.get('panel') !== '0') {
  // stand-in instrument panel texture drawn on a canvas (the UI module does the real one)
  const c = document.createElement('canvas'); c.width = 1100; c.height = 500;
  const g = c.getContext('2d')!; g.fillStyle = '#101216'; g.fillRect(0, 0, 1100, 500);
  for (let i = 0; i < 6; i++) { const cx = 110 + (i % 3) * 190, cy = 125 + Math.floor(i / 3) * 215; g.fillStyle = '#05060a'; g.beginPath(); g.arc(cx, cy, 88, 0, 7); g.fill(); g.strokeStyle = '#ddd'; g.lineWidth = 3; g.stroke(); g.fillStyle = '#eee'; g.fillRect(cx - 2, cy - 70, 4, 70); }
  g.fillStyle = '#33ff66'; g.font = '36px monospace'; g.fillText('PANEL PLACEHOLDER', 640, 60);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; model.setPanelTexture(tex);
}

function frame(n: number) {
  for (let i = 0; i < n; i++) {
    state.time += 1 / 30;
    model.setControls(controls, state);
    model.group.updateMatrixWorld(true);
    if (mode !== 'free') rig.update(model.group, state, 1 / 30);
    sky.update(t, camera, 1 / 30);
    R.render(camera);
  }
}
(window as any).__frame = frame;
(window as any).__ctx = { THREE, R, sky, scene, camera, rig, model, state, controls };
await sky.ready;
const t0 = performance.now();
frame(num('n', 40));
(window as any).__ms = performance.now() - t0;
let tris = 0, meshes = 0;
model.group.traverse((o: any) => { if (o.isMesh) { meshes++; tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; } });
const tn0 = performance.now(); (await import('../src/render/cloudNoise')).generateCloudNoise(64, true); const noiseMs = performance.now() - tn0;
const tc0 = performance.now(); for (let i = 0; i < 200; i++) { sky.update(t, camera, 1 / 60); model.setControls(controls, state); } const cpuMs = (performance.now() - tc0) / 200;
(window as any).__info = { aircraftTris: tris, aircraftMeshes: meshes, noiseMs, cpuMsPerFrame_skyPlusAircraft: cpuMs, ...R.stats(), reversed: R.reversedDepth, ms: (window as any).__ms };
console.log('INFO', JSON.stringify((window as any).__info));
(window as any).__ready = true;
