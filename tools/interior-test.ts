// Harness page for the airliner interiors + camera views (served by Vite; driven by tools/interior-shot.mjs). Not part of the game bundle.
import * as THREE from 'three';
import { createRenderer, createSky, buildAircraft, createCameraRig } from '../src/render/index';
import type { AircraftState, ControlInputs } from '../src/contract';
import { AIRCRAFT_CATALOG, SCREEN_PIXELS, type AircraftId, type ScreenName } from '../src/aircraft/catalog';

const canvas = document.getElementById('c') as HTMLCanvasElement;
const params = new URLSearchParams(location.search);
const num = (k: string, d: number) => (params.has(k) ? parseFloat(params.get(k)!) : d);
const id = (params.get('id') ?? 'corvid-n200') as AircraftId;
const info = AIRCRAFT_CATALOG[id];
const R = createRenderer(canvas);
R.setQuality((params.get('q') as any) ?? 'medium');
const sky = createSky(R.scene);
const scene = R.scene;

const ground = new THREE.Mesh(new THREE.PlaneGeometry(400000, 400000, 80, 80), new THREE.MeshStandardMaterial({ color: 0x4a5a35, roughness: 0.95 }));
ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
const rw = new THREE.Mesh(new THREE.PlaneGeometry(45, 3600), new THREE.MeshStandardMaterial({ color: 0x555558, roughness: 0.9 }));
rw.rotation.x = -Math.PI / 2; rw.position.y = 0.05; scene.add(rw);
for (let i = 0; i < 12; i++) {
  const h = 800 + (i * 137) % 900, r = 1500 + (i * 211) % 1800;
  const m = new THREE.Mesh(new THREE.ConeGeometry(r, h, 24), new THREE.MeshStandardMaterial({ color: 0x6a665c, roughness: 1 }));
  const a = i * 0.9 + 0.3, d = 9000 + i * 3500; m.position.set(Math.sin(a) * d, h / 2, -Math.cos(a) * d); scene.add(m);
}
sky.setCloudCoverage(num('cov', 0.3)); sky.setCirrusCoverage(num('cir', 0.3));

const model = buildAircraft(id);
const air = params.get('air') !== '0';
const state: AircraftState = {
  position: { x: 0, y: air ? num('ay', 600) : -(-info.cgHeightAboveGroundM) + 0.1, z: num('az', 0) }, velocity: { x: 0, y: 0, z: air ? -num('spd', 80) : 0 },
  quaternion: { x: 0, y: 0, z: 0, w: 1 }, angularVelocity: { x: 0, y: 0, z: 0 }, engineRPM: 0, fuelKg: 5000, flapsActual: num('flaps', 0), onGround: !air, stalled: false,
  crashed: false, engineRunning: true, time: 3.1, gear: num('gearpos', air ? 0 : 1),
};
const controls: ControlInputs = {
  elevator: num('el', 0), aileron: num('ail', 0), rudder: num('rud', 0), throttle: num('thr', 0.3), mixture: 1, flaps: num('flaps', 0), brakes: num('brk', 0), elevatorTrim: num('trim', 0),
  gear: num('gear', air ? 0 : 1), speedbrake: num('sb', 0), speedbrakeArmed: params.get('arm') === '1', reverse: num('rev', 0),
};
const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(num('pitch_ac', 0) * Math.PI / 180, num('hdg', 0) * Math.PI / 180, -num('roll_ac', 0) * Math.PI / 180, 'YXZ'));
state.quaternion = { x: q.x, y: q.y, z: q.z, w: q.w };
scene.add(model.group);
model.group.position.set(state.position.x, state.position.y, state.position.z);
model.group.quaternion.copy(q);
model.group.updateMatrixWorld(true);

// stand-in exterior (only if the real exterior model produced nothing yet)
if (model.exterior && model.exterior.group.children.length === 0 && params.get('fake') !== '0') {
  const g = model.exterior.group;
  const mat = new THREE.MeshStandardMaterial({ color: 0xdcdcdc, roughness: 0.5 });
  const L = info.lengthM, D = info.fuselageDiameterM;
  const fus = new THREE.Mesh(new THREE.CylinderGeometry(D / 2, D / 2, L, 24, 1, false), mat);
  fus.rotation.x = Math.PI / 2; fus.position.z = L / 2 - info.cgFromNoseM; fus.name = 'fake-hull'; g.add(fus);
  const wing = new THREE.Mesh(new THREE.BoxGeometry(info.wingspanM, 0.25, 4.5), mat);
  wing.position.set(0, info.category === 'regional-turboprop' ? D * 0.35 : -D * 0.3, 2); g.add(wing);
  for (const e of info.enginePos) { const en = new THREE.Mesh(new THREE.CylinderGeometry(info.fanDiameterM ? info.fanDiameterM / 2 : 0.5, info.fanDiameterM ? info.fanDiameterM / 2 : 0.5, 4, 20), mat); en.rotation.x = Math.PI / 2; en.position.set(e.x, e.y, e.z); g.add(en); }
  const tail = new THREE.Mesh(new THREE.BoxGeometry(0.3, 5, 4), mat); tail.position.set(0, D / 2 + 2, L - info.cgFromNoseM - 3); g.add(tail);
  const ghost = new THREE.Group(); ghost.name = 'fake-exterior';
  // 'fake-hull' is hidden in interior views like the real hull would be
  const baseSet = model.exterior.setInteriorView;
  model.exterior.setInteriorView = (inside: boolean) => { fus.visible = !inside; baseSet(inside); };
  fus.visible = true;
  (window as any).__fakeExterior = true;
}

// stand-in display textures
const FAKE: Record<string, (g: CanvasRenderingContext2D, w: number, h: number) => void> = {
  pfd: (g, w, h) => { g.fillStyle = '#2a6fc0'; g.fillRect(0, 0, w, h / 2); g.fillStyle = '#7a5230'; g.fillRect(0, h / 2, w, h / 2); g.strokeStyle = '#fff'; g.lineWidth = 3; g.beginPath(); g.moveTo(0, h / 2); g.lineTo(w, h / 2); g.stroke();
    g.fillStyle = 'rgba(10,12,16,0.8)'; g.fillRect(0, 0, w * 0.16, h); g.fillRect(w * 0.84, 0, w * 0.16, h); g.fillStyle = '#fff'; g.font = `${h * 0.05}px monospace`; for (let i = 0; i < 12; i++) { g.fillText(String(100 + i * 10), 8, h * 0.9 - i * h * 0.07); g.fillText(String(30 + i), w * 0.86, h * 0.9 - i * h * 0.07); }
    g.strokeStyle = '#ff0'; g.lineWidth = 5; g.beginPath(); g.moveTo(w * 0.3, h / 2); g.lineTo(w * 0.45, h / 2); g.lineTo(w * 0.5, h / 2 + 12); g.lineTo(w * 0.55, h / 2); g.lineTo(w * 0.7, h / 2); g.stroke(); },
  nd: (g, w, h) => { g.fillStyle = '#04080c'; g.fillRect(0, 0, w, h); g.strokeStyle = '#ddd'; g.lineWidth = 2; g.beginPath(); g.arc(w / 2, h * 0.75, h * 0.6, Math.PI * 1.15, Math.PI * 1.85); g.stroke(); g.strokeStyle = '#3f3'; g.beginPath(); g.moveTo(w / 2, h * 0.75); g.lineTo(w / 2, h * 0.1); g.stroke(); g.fillStyle = '#f0f'; g.font = `${h * 0.06}px monospace`; g.fillText('HDG 360  GS 250', 20, 40); },
  eicas: (g, w, h) => { g.fillStyle = '#05080a'; g.fillRect(0, 0, w, h); g.fillStyle = '#3f3'; g.font = `${h * 0.05}px monospace`; ['N1 84.2 84.0', 'EGT 612 608', 'FF 2400 2380', 'FUEL 12400 KG', 'FLAPS 0  GEAR UP'].forEach((t, i) => g.fillText(t, 20, 60 + i * h * 0.09)); g.strokeStyle = '#3f3'; g.lineWidth = 6; g.beginPath(); g.arc(w * 0.3, h * 0.75, h * 0.14, 0, 5); g.stroke(); g.beginPath(); g.arc(w * 0.7, h * 0.75, h * 0.14, 0, 5); g.stroke(); },
  fcu: (g, w, h) => { g.fillStyle = '#050505'; g.fillRect(0, 0, w, h); g.fillStyle = '#ffb000'; g.font = `${h * 0.5}px monospace`; g.fillText('SPD 250  HDG 360  ALT 35000  VS +0', 20, h * 0.65); },
};
function fakeTex(name: ScreenName): THREE.Texture {
  const [w, h] = SCREEN_PIXELS[name];
  const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d')!;
  const k = name.startsWith('pfd') ? 'pfd' : name.startsWith('nd') ? 'nd' : name === 'fcu' ? 'fcu' : 'eicas';
  FAKE[k](g, w, h);
  g.strokeStyle = '#f00'; g.lineWidth = 4; g.strokeRect(2, 2, w - 4, h - 4); g.fillStyle = '#0ff'; g.font = '700 28px monospace'; g.fillText(name, w - 90, 30);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
if (params.get('screens') !== '0') for (const n of info.screens) model.setScreenTexture(n, fakeTex(n));

// camera
const rig = createCameraRig();
const camera = rig.camera;
rig.setAircraftViews(model.views);
const view = params.get('view') ?? 'captain';
const mode = params.get('mode');
if (mode) rig.setMode(mode as any); else rig.setView(view);
if (params.has('yawl')) rig.look(-num('yawl', 0) / rig.lookSensitivity * Math.PI / 180, 0);
if (params.has('pitl')) rig.look(0, -num('pitl', 0) / rig.lookSensitivity * Math.PI / 180);
if (params.has('zoom')) rig.zoom(num('zoom', 0));
if (params.has('lights')) model.interior?.setCabinLights(num('lights', 1));
if (params.has('direct')) (model.interior as any).lighting.direct.value = num('direct', 1);
if (params.has('indirect')) (model.interior as any).lighting.indirect.value = num('indirect', 0.3);

// free local camera (aircraft frame) for close-ups: cam=x,y,z & la=x,y,z
let freeCam: { p: THREE.Vector3; la: THREE.Vector3; fov: number } | null = null;
if (params.get('cam')) {
  const [x, y, z] = params.get('cam')!.split(',').map(parseFloat); const [lx, ly, lz] = (params.get('la') ?? '0,0,-1').split(',').map(parseFloat);
  freeCam = { p: new THREE.Vector3(x, y, z), la: new THREE.Vector3(lx, ly, lz), fov: num('fov', 60) };
}
if (params.get('hide')) for (const n of params.get('hide')!.split(',')) { const o = model.interior?.group.getObjectByName(n); if (o) o.visible = false; }
if (params.get('hideext') === '1' && model.exterior) model.exterior.group.visible = false;
if (params.get('dbl') === '1') model.interior?.group.traverse((o: any) => { if (o.isMesh && o.material && o.material.side === 0) o.material.side = THREE.DoubleSide; });
const t = num('t', 12);
sky.shadowRadius = 40;

function place() {
  model.group.updateMatrixWorld(true);
  if (freeCam) {
    model.setInteriorView(params.get('inside') !== '0');
    camera.position.copy(freeCam.p).applyMatrix4(model.group.matrixWorld);
    camera.up.set(0, 1, 0); camera.lookAt(freeCam.la.clone().applyMatrix4(model.group.matrixWorld));
    camera.fov = freeCam.fov; camera.near = 0.05; camera.updateProjectionMatrix(); camera.updateMatrixWorld(true);
    sky.shadowFocus = camera.position.clone();
  } else {
    rig.update(model.group, state, 1 / 30);
    model.setInteriorView(rig.insideAircraft);
    sky.shadowFocus = rig.focus; sky.shadowRadius = rig.shadowRadius;
  }
}
// settle the camera blend without rendering
for (let i = 0; i < 50; i++) { state.time += 1 / 30; model.setControls(controls, state); place(); }

function frame(n: number) {
  for (let i = 0; i < n; i++) {
    state.time += 1 / 30;
    model.setControls(controls, state);
    place();
    sky.update(t, camera, 1 / 30);
    R.render(camera);
  }
}
(window as any).__frame = frame;
(window as any).__ctx = { THREE, R, sky, scene, camera, rig, model, state, controls };
await sky.ready;
frame(num('n', 6));
const s = model.interior && (model.interior as any).stats ? (model.interior as any).stats() : null;
(window as any).__info = { interior: s, views: model.views.map((v) => v.id), inside: rig.insideAircraft, current: rig.currentId, ...R.stats() };
console.log('INFO', JSON.stringify((window as any).__info));
(window as any).__ready = true;
