/**
 * GPU-instanced precipitation around the camera: rain streaks (screen-space ribbons, >= 1 px wide, tilted by the aircraft's own motion)
 * or snow flakes. No per-frame CPU particle updates: every drop is a world-fixed lattice point wrapped into a box around the camera
 * in the vertex shader, so parallax is correct and the cost is one draw call.
 */
import {
  BufferAttribute, Camera, Color, CustomBlending, DoubleSide, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, OneFactor, OneMinusSrcAlphaFactor,
  ShaderMaterial, Vector2, Vector3,
} from 'three';

const VERT = /* glsl */ `
attribute vec2 aCorner;
attribute vec4 aSeed;
uniform vec3 uCamPos;
uniform vec3 uCamMod;      // camera position modulo the lattice period
uniform vec3 uOff;         // fall displacement modulo the lattice period
uniform vec3 uFall;        // fall velocity of the air-borne water (m/s)
uniform vec3 uCamVel;
uniform vec3 uHalf;        // half extents of the wrap box
uniform float uAmount;
uniform float uSnow;
uniform float uTime;
uniform float uLenScale;
uniform float uWidthPx;
uniform vec2 uViewport;
varying vec2 vP;
varying float vA;
#include <common>
#include <logdepthbuf_pars_vertex>
void main(){
  vec3 period = 2.0 * uHalf;
  vec3 p0 = aSeed.xyz * period;
  vec3 rel = mod(p0 + uOff - uCamMod + uHalf, period) - uHalf;
  float visible = step(aSeed.w, uAmount);
  float sway = uSnow * (sin(uTime * (0.7 + aSeed.w * 1.3) + aSeed.x * 40.0) * 0.5);
  rel.x += sway; rel.z += uSnow * cos(uTime * 0.9 + aSeed.z * 31.0) * 0.35;
  vec3 head = uCamPos + rel;
  vec3 rv = uFall - uCamVel;
  float speed = length(rv);
  vec3 dir = rv / max(speed, 1e-3);
  float len = mix(clamp(speed * 0.045, 0.25, 2.4) * uLenScale * (0.75 + 0.5 * aSeed.w), 0.05, uSnow);
  vec3 tail = head - dir * len;
  vec4 ch = projectionMatrix * viewMatrix * vec4(head, 1.0);
  vec4 ct = projectionMatrix * viewMatrix * vec4(tail, 1.0);
  float dist = length(rel);
  float ok = visible * step(0.1, ch.w) * step(0.1, ct.w);
  vec2 sh = ch.xy / max(ch.w, 0.1) * uViewport * 0.5;
  vec2 st = ct.xy / max(ct.w, 0.1) * uViewport * 0.5;
  vec2 sd = sh - st;
  float sl = length(sd);
  vec2 sdir = sl > 1e-3 ? sd / sl : vec2(0.0, 1.0);
  vec2 perp = vec2(-sdir.y, sdir.x);
  float wpx = mix(uWidthPx, uWidthPx * 2.6 * (0.7 + aSeed.w), uSnow);
  // corner.y: 0 = tail, 1 = head
  vec4 base = mix(ct, ch, aCorner.y);
  vec2 off = (perp * aCorner.x * wpx + sdir * (aCorner.y * 2.0 - 1.0) * wpx * 0.5 * uSnow) / uViewport * 2.0;
  gl_Position = vec4(base.xy + off * base.w, base.z, base.w);
  if (ok < 0.5) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vP = aCorner;
  // fade with distance and wrap-box edges so drops never pop
  vec3 e = abs(rel) / uHalf;
  float edge = 1.0 - smoothstep(0.75, 1.0, max(e.x, max(e.y, e.z)));
  vA = edge * (1.0 - smoothstep(0.35, 1.0, dist / uHalf.x)) * (0.35 + 0.65 * aCorner.y) * (sl < 0.5 ? clamp(sl * 2.0, 0.0, 1.0) * (1.0 - uSnow) + uSnow : 1.0);
  #include <logdepthbuf_vertex>
}
`;
const FRAG = /* glsl */ `
precision highp float;
varying vec2 vP;
varying float vA;
uniform vec3 uColor;
uniform float uSnow;
uniform float uBright;
#include <logdepthbuf_pars_fragment>
void main(){
  #include <logdepthbuf_fragment>
  float side = 1.0 - vP.x * vP.x;
  float round = 1.0 - smoothstep(0.55, 1.0, length(vec2(vP.x, (vP.y - 0.5) * 2.0)));
  float a = mix(side * (0.25 + 0.75 * vP.y), round, uSnow) * vA;
  a *= mix(0.85, 0.9, uSnow);
  gl_FragColor = vec4(uColor * uBright * a, a);
}
`;

export class PrecipLayer {
  readonly mesh: Mesh;
  readonly material: ShaderMaterial;
  private geo: InstancedBufferGeometry;
  private maxCount: number;
  private t = 0;
  private prevCam = new Vector3(); private hasPrev = false;
  private camVel = new Vector3();
  private fall = new Vector3();
  private half = new Vector3(34, 22, 34);
  private _v = new Vector3();

  constructor(maxCount = 20000) {
    this.maxCount = maxCount;
    this.geo = new InstancedBufferGeometry();
    const corners = new Float32Array([-1, 0, 1, 0, 1, 1, -1, 1]);
    this.geo.setAttribute('aCorner', new BufferAttribute(corners, 2));
    this.geo.setAttribute('position', new BufferAttribute(new Float32Array(12), 3));
    this.geo.setIndex([0, 1, 2, 0, 2, 3]);
    const seed = new Float32Array(maxCount * 4);
    let s = 1234567;
    const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < maxCount; i++) {
      seed[i * 4] = rnd(); seed[i * 4 + 1] = rnd(); seed[i * 4 + 2] = rnd();
      seed[i * 4 + 3] = (i + 0.5) / maxCount;       // doubles as the intensity threshold: the first N*amount drops are visible
    }
    this.geo.setAttribute('aSeed', new InstancedBufferAttribute(seed, 4));
    this.geo.instanceCount = maxCount;
    this.material = new ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG,
      uniforms: {
        uCamPos: { value: new Vector3() }, uCamMod: { value: new Vector3() }, uOff: { value: new Vector3() }, uFall: { value: new Vector3(0, -9, 0) },
        uCamVel: { value: new Vector3() }, uHalf: { value: this.half }, uAmount: { value: 0 }, uSnow: { value: 0 }, uTime: { value: 0 }, uLenScale: { value: 1 },
        uWidthPx: { value: 1.4 }, uViewport: { value: new Vector2(960, 540) }, uColor: { value: new Color(0.8, 0.85, 0.95) }, uBright: { value: 1 },
      },
      transparent: true, depthWrite: false, depthTest: true, fog: false, toneMapped: false, side: DoubleSide,
      blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor, blendSrcAlpha: OneFactor, blendDstAlpha: OneMinusSrcAlphaFactor,
    });
    this.mesh = new Mesh(this.geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 15;
    this.mesh.name = 'precipitation';
    this.mesh.visible = false;
  }

  setBudget(n: number) { this.maxCount = Math.min(this.maxCount, Math.max(100, n | 0)); }

  /**
   * @param amount 0..1 intensity; @param wind world wind (towards) in m/s; @param tint HDR-ish colour of lit water (follows fog / sky);
   * @param viewport drawing-buffer size in px; @param flash lightning flash 0..1
   */
  update(camera: Camera, dt: number, amount: number, snow: boolean, wind: { x: number; z: number }, tint: Color, viewport: Vector2, flash: number) {
    this.t += dt;
    const visible = amount > 0.01;
    this.mesh.visible = visible;
    if (!visible) { this.hasPrev = false; return; }
    camera.updateMatrixWorld();
    this._v.setFromMatrixPosition(camera.matrixWorld);
    if (this.hasPrev && dt > 0) this.camVel.copy(this._v).sub(this.prevCam).divideScalar(Math.max(dt, 1e-3));
    else this.camVel.set(0, 0, 0);
    if (this.camVel.lengthSq() > 400 * 400) this.camVel.set(0, 0, 0); // teleport / origin rebase
    this.prevCam.copy(this._v); this.hasPrev = true;
    const u = this.material.uniforms;
    const fallSpeed = snow ? 1.6 : 8.5 + 2.5 * amount;
    this.fall.set(wind.x * (snow ? 0.8 : 0.5), -fallSpeed, wind.z * (snow ? 0.8 : 0.5));
    (u.uFall.value as Vector3).copy(this.fall);
    (u.uCamVel.value as Vector3).copy(this.camVel);
    (u.uCamPos.value as Vector3).copy(this._v);
    const px = 2 * this.half.x, py = 2 * this.half.y, pz = 2 * this.half.z;
    (u.uCamMod.value as Vector3).set(mod(this._v.x, px), mod(this._v.y, py), mod(this._v.z, pz));
    (u.uOff.value as Vector3).set(mod(this.fall.x * this.t, px), mod(this.fall.y * this.t, py), mod(this.fall.z * this.t, pz));
    u.uAmount.value = amount; u.uSnow.value = snow ? 1 : 0; u.uTime.value = this.t % 1000;
    (u.uViewport.value as Vector2).copy(viewport);
    (u.uColor.value as Color).copy(tint);
    u.uBright.value = 1 + flash * 5;
    u.uWidthPx.value = Math.max(1.1, viewport.y / 540 * 1.25);
    this.geo.instanceCount = Math.min(this.maxCount, Math.ceil(this.maxCount * Math.min(1, amount * 1.05)));
  }

  dispose() { this.geo.dispose(); this.material.dispose(); }
}

const mod = (a: number, n: number) => ((a % n) + n) % n;
