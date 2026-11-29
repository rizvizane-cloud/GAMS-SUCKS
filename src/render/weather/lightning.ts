/**
 * Lightning: a scheduler (storm intensity -> random strikes), a flash envelope (illumination of sky, clouds and world) and a procedural
 * bolt (midpoint-displaced polyline with branches rendered as screen-space ribbons, HDR so it blooms).
 */
import {
  AdditiveBlending, BufferAttribute, Camera, DoubleSide, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, ShaderMaterial, Vector2, Vector3,
} from 'three';
import { flashEnvelope, nextStrikeDelay } from './state';

export interface BoltSegment { a: [number, number, number]; b: [number, number, number]; w: number }

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}

/**
 * Pure bolt generator. The main channel goes from (0, top, 0) to (0, 0, 0) in local coordinates, displaced by recursive midpoint
 * subdivision; branches split off with decaying brightness. Deterministic for a seed.
 */
export function generateBolt(seed: number, top = 1800, maxSegments = 260): BoltSegment[] {
  const r = rng(seed);
  const out: BoltSegment[] = [];
  const subdivide = (a: Vector3, b: Vector3, disp: number, w: number, depth: number, branchP: number) => {
    if (out.length >= maxSegments) return;
    if (depth === 0) { out.push({ a: [a.x, a.y, a.z], b: [b.x, b.y, b.z], w }); return; }
    const m = new Vector3().addVectors(a, b).multiplyScalar(0.5);
    m.x += (r() - 0.5) * 2 * disp; m.z += (r() - 0.5) * 2 * disp; m.y += (r() - 0.5) * disp * 0.4;
    subdivide(a, m, disp * 0.55, w, depth - 1, branchP);
    subdivide(m, b, disp * 0.55, w, depth - 1, branchP);
    if (depth >= 3 && depth <= 5 && r() < branchP && w > 0.3) {
      // a branch heads off sideways/down from the midpoint
      const dir = new Vector3(r() - 0.5, -(0.35 + r() * 0.5), r() - 0.5).normalize();
      const len = a.distanceTo(b) * (0.9 + r() * 1.2);
      const e = new Vector3().copy(m).addScaledVector(dir, len);
      if (e.y < 0) e.y = 0;
      subdivide(m, e, disp * 0.5, w * 0.55, depth - 2, branchP * 0.5);
    }
  };
  const start = new Vector3((r() - 0.5) * 300, top, (r() - 0.5) * 300);
  subdivide(start, new Vector3(0, 0, 0), top * 0.09, 1, 6, 0.55);
  return out;
}

const VERT = /* glsl */ `
attribute vec2 aCorner;
attribute vec3 aA;
attribute vec4 aB;       // xyz = end point, w = width weight
uniform vec2 uViewport;
uniform float uWidthPx;
uniform vec3 uOrigin;    // strike position (render space)
varying vec2 vC;
varying float vW;
#include <common>
#include <logdepthbuf_pars_vertex>
void main(){
  vec4 ca = projectionMatrix * viewMatrix * vec4(uOrigin + aA, 1.0);
  vec4 cb = projectionMatrix * viewMatrix * vec4(uOrigin + aB.xyz, 1.0);
  vec4 base = mix(ca, cb, aCorner.y);
  vec2 sa = ca.xy / max(ca.w, 0.1), sb = cb.xy / max(cb.w, 0.1);
  vec2 d = (sb - sa) * uViewport * 0.5;
  float l = length(d);
  vec2 dir = l > 1e-4 ? d / l : vec2(0.0, 1.0);
  vec2 perp = vec2(-dir.y, dir.x);
  float wpx = uWidthPx * (0.35 + 0.9 * aB.w);
  vec2 off = perp * aCorner.x * wpx / uViewport * 2.0;
  gl_Position = vec4(base.xy + off * base.w, base.z, base.w);
  if (ca.w < 0.1 || cb.w < 0.1) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vC = aCorner; vW = aB.w;
  #include <logdepthbuf_vertex>
}
`;
const FRAG = /* glsl */ `
precision highp float;
varying vec2 vC;
varying float vW;
uniform float uIntensity;
#include <logdepthbuf_pars_fragment>
void main(){
  #include <logdepthbuf_fragment>
  float a = 1.0 - vC.x * vC.x;
  float core = pow(a, 3.0);
  vec3 col = mix(vec3(0.45, 0.55, 1.0), vec3(1.0, 1.0, 1.0), core) * (6.0 + 22.0 * core * vW) * uIntensity;
  gl_FragColor = vec4(col * a, a);
}
`;

export class LightningSystem {
  readonly mesh: Mesh;
  private material: ShaderMaterial;
  private geo: InstancedBufferGeometry;
  private aA: Float32Array; private aB: Float32Array;
  private aAattr: InstancedBufferAttribute; private aBattr: InstancedBufferAttribute;
  private timer = 6;
  private sinceStrike = 10;
  private strikes = 0;
  private origin = new Vector3();
  /** current flash intensity 0..1 (read by sky/renderer) */
  flash = 0;
  /** world-space-ish position of the last strike relative to the camera at the time (for audio / debugging) */
  lastStrike = { distance: 0, bearing: 0, time: -1 };
  private u = (n: number) => { let s = (n * 2654435761) >>> 0; s ^= s >>> 15; s = Math.imul(s, 2246822519) >>> 0; s ^= s >>> 13; return (s >>> 0) / 4294967296; };
  private seedBase = 7;

  constructor() {
    this.geo = new InstancedBufferGeometry();
    this.geo.setAttribute('aCorner', new BufferAttribute(new Float32Array([-1, 0, 1, 0, 1, 1, -1, 1]), 2));
    this.geo.setAttribute('position', new BufferAttribute(new Float32Array(12), 3));
    this.geo.setIndex([0, 1, 2, 0, 2, 3]);
    const N = 300;
    this.aA = new Float32Array(N * 3); this.aB = new Float32Array(N * 4);
    this.aAattr = new InstancedBufferAttribute(this.aA, 3); this.aBattr = new InstancedBufferAttribute(this.aB, 4);
    this.geo.setAttribute('aA', this.aAattr); this.geo.setAttribute('aB', this.aBattr);
    this.geo.instanceCount = 0;
    this.material = new ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, depthTest: true, blending: AdditiveBlending, fog: false, toneMapped: false, side: DoubleSide,
      uniforms: { uViewport: { value: new Vector2(960, 540) }, uWidthPx: { value: 2.2 }, uOrigin: { value: this.origin }, uIntensity: { value: 0 } },
    });
    this.mesh = new Mesh(this.geo, this.material);
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 16; this.mesh.visible = false; this.mesh.name = 'lightning-bolt';
  }

  /** Fire a strike now. `distance` metres from the camera towards `bearing` (rad, 0 = -Z north, clockwise); `cloudBase` is the bolt's top. */
  trigger(camPos: Vector3, cloudBase: number, distance?: number, bearing?: number) {
    this.strikes++;
    const k = this.seedBase + this.strikes * 7.31;
    const d = distance ?? 900 + this.u(k) * 5500;
    const b = bearing ?? this.u(k + 1) * Math.PI * 2;
    this.origin.set(camPos.x + Math.sin(b) * d, 0, camPos.z - Math.cos(b) * d);
    const top = Math.max(500, cloudBase - 40);
    const segs = generateBolt(Math.floor(this.u(k + 2) * 1e9), top, 290);
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      this.aA.set(s.a, i * 3); this.aB[i * 4] = s.b[0]; this.aB[i * 4 + 1] = s.b[1]; this.aB[i * 4 + 2] = s.b[2]; this.aB[i * 4 + 3] = s.w;
    }
    this.geo.instanceCount = segs.length;
    this.aAattr.needsUpdate = true; this.aBattr.needsUpdate = true;
    this.sinceStrike = 0;
    this.lastStrike = { distance: d, bearing: b, time: 0 };
  }

  /** Advance the scheduler. `storm` 0..1 controls the strike rate (0 = no automatic strikes). */
  update(dt: number, storm: number, camera: Camera, cloudBase: number, viewport: Vector2) {
    if (storm > 0.15) {
      this.timer -= dt;
      if (this.timer <= 0) {
        camera.updateMatrixWorld();
        this.trigger(new Vector3().setFromMatrixPosition(camera.matrixWorld), cloudBase);
        this.timer = nextStrikeDelay(storm, this.u(this.strikes * 3.1 + 11));
      }
    }
    this.sinceStrike += dt;
    const env = flashEnvelope(this.sinceStrike);
    // the bolt itself is visible for the leader + return stroke only (~0.45 s), the illumination lasts a bit longer
    this.flash = env;
    const boltEnv = this.sinceStrike < 0.5 ? env : 0;
    this.mesh.visible = boltEnv > 0.02 && this.geo.instanceCount > 0;
    const u = this.material.uniforms;
    u.uIntensity.value = boltEnv;
    (u.uViewport.value as Vector2).copy(viewport);
    u.uWidthPx.value = Math.max(2, viewport.y / 540 * 2.2);
  }

  dispose() { this.geo.dispose(); this.material.dispose(); }
}
