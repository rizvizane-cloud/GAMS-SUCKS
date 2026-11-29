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
renderer.toneMappingExposure = num('exp', 1.0);
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const fogColor = new THREE.Color(0.62, 0.74, 0.90);
scene.fog = new THREE.FogExp2(fogColor, num('fog', 1 / 26000));

// crude sky dome (the real sky lives in src/render)
const skyMat = new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false,
  uniforms: { top: { value: new THREE.Color(0.18, 0.38, 0.8) }, hor: { value: fogColor }, sun: { value: new THREE.Vector3() } },
  vertexShader: 'varying vec3 vD; void main(){ vD = position; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); gl_Position.z = gl_Position.w; }',
  fragmentShader: 'uniform vec3 top; uniform vec3 hor; uniform vec3 sun; varying vec3 vD; void main(){ vec3 d = normalize(vD); float t = pow(clamp(d.y,0.0,1.0),0.5); vec3 c = mix(hor, top, t); float s = max(dot(d,sun),0.0); c += vec3(1.0,0.9,0.7)*(pow(s,600.0)*30.0 + pow(s,8.0)*0.1); gl_FragColor = vec4(c,1.0);\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n}',
});
const sky = new THREE.Mesh(new THREE.SphereGeometry(1000, 16, 8), skyMat);
sky.frustumCulled = false;
sky.renderOrder = -10;
scene.add(sky);

const terrain = createTerrainProvider(1337);
const world = createWorld(scene, terrain);

const camera = new THREE.PerspectiveCamera(num('fov', 60), W / H, 1.0, 200000);
const pos = new THREE.Vector3(num('x', 0), num('y', 0), num('z', 0));
const agl = q.has('agl') ? num('agl', 300) : null;
if (agl !== null) pos.y = terrain.heightAt(pos.x, pos.z) + agl;
camera.position.copy(pos);
camera.rotation.order = 'YXZ';
camera.rotation.y = THREE.MathUtils.degToRad(-num('yaw', 0)); // yaw 0 = north (-Z), positive = clockwise (east)
camera.rotation.x = THREE.MathUtils.degToRad(num('pitch', 0));

const el = THREE.MathUtils.degToRad(num('sun', 40));
const az = THREE.MathUtils.degToRad(num('saz', 120));
const sunDir = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).normalize();
skyMat.uniforms.sun.value.copy(sunDir);

(window as any).__world = world;
(window as any).__ready = false;
let frames = 0;
let lastT = performance.now();
function frame() {
  const now = performance.now();
  const dt = Math.min(0.1, (now - lastT) / 1000);
  lastT = now;
  const f0 = performance.now();
  world.update(camera, dt, sunDir);
  sky.position.copy(camera.position);
  renderer.render(scene, camera);
  frames++;
  lastFrameMs = performance.now() - f0;
  const st = (world as any).stats?.();
  (window as any).__stats = st && { ...st, frames, frameMs: Math.round(lastFrameMs), calls: renderer.info.render.calls, tris: renderer.info.render.triangles };
  if (st && st.settled && st.vegPending === 0 && frames > 10) (window as any).__ready = true;
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
