import * as THREE from 'three';
import { createRenderer, createSky } from '../src/render/index';

const canvas = document.getElementById('c') as HTMLCanvasElement;
const params = new URLSearchParams(location.search);
const R = createRenderer(canvas);
R.setQuality((params.get('q') as any) ?? 'medium');
const sky = createSky(R.scene);
const scene = R.scene;

// plain ground + a few "mountains" for haze/depth tests
const ground = new THREE.Mesh(new THREE.PlaneGeometry(400000, 400000), new THREE.MeshStandardMaterial({ color: 0x4a5a35, roughness: 0.95 }));
ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
const rw = new THREE.Mesh(new THREE.PlaneGeometry(30, 1500), new THREE.MeshStandardMaterial({ color: 0x555558, roughness: 0.9 }));
rw.rotation.x = -Math.PI / 2; rw.position.y = 0.05; rw.receiveShadow = true; scene.add(rw);
for (let i = 0; i < 14; i++) {
  const h = 800 + (i * 137) % 900, r = 1500 + (i * 211) % 1800;
  const m = new THREE.Mesh(new THREE.ConeGeometry(r, h, 24), new THREE.MeshStandardMaterial({ color: 0x6a665c, roughness: 1 }));
  const a = i * 0.9 + 0.3, d = 9000 + i * 3500;
  m.position.set(Math.sin(a) * d, h / 2, -Math.cos(a) * d); scene.add(m);
}

const camera = new THREE.PerspectiveCamera(60, 960 / 540, 0.1, 400000);
(window as any).__ctx = { THREE, R, sky, scene, camera, params };

const num = (k: string, d: number) => (params.has(k) ? parseFloat(params.get(k)!) : d);
const t = num('t', 12);
sky.setCloudCoverage(num('cov', 0.5));
sky.setCirrusCoverage(num('cir', 0.5));
camera.position.set(num('x', 0), num('y', 30), num('z', 400));
const yaw = num('yaw', 0) * Math.PI / 180, pitch = num('pitch', 8) * Math.PI / 180;
camera.rotation.set(pitch, -yaw, 0, 'YXZ');
camera.fov = num('fov', 60); camera.updateProjectionMatrix();
const toSun = params.get('sun');
if (toSun) { sky.update(t, camera, 0); const s = sky.sunDirection; camera.lookAt(camera.position.clone().add(s.clone().multiplyScalar(100).add(new THREE.Vector3(0, num('lift', 0), 0)))); }

function frame(n: number) {
  for (let i = 0; i < n; i++) { sky.update(t, camera, 1 / 30); R.render(camera); }
}
(window as any).__frame = frame;
frame(3);
(window as any).__ready = true;
