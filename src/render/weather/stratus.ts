/**
 * Stratus / overcast deck: a large horizontal slab drawn as one transparent plane that follows the camera. The plane is analytically
 * shaded from below (grey underside, bright where thin, sun glow through gaps) and from above (bright white top), fades into the haze
 * at the horizon, and is depth-tested so mountains and aircraft poke through it correctly. Cover 0..1 controls the gaps.
 */
import {
  Camera, CircleGeometry, Color, CustomBlending, Mesh, OneFactor, OneMinusSrcAlphaFactor, ShaderMaterial, Vector2, Vector3,
} from 'three';
import { NOISE_GLSL } from '../shaders';

const RADIUS = 160000;

const VERT = /* glsl */ `
varying vec3 vWorld;
#include <common>
#include <logdepthbuf_pars_vertex>
void main(){
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
  #include <logdepthbuf_vertex>
}
`;
const FRAG = /* glsl */ `
precision highp float;
varying vec3 vWorld;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uAmbient;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uCover;
uniform float uDark;
uniform float uSide;        // -1 camera below the deck, +1 above
uniform float uTime;
uniform vec2 uOrigin;       // world xz of the render origin + wind drift
uniform float uRadius;
uniform float uFlash;
${NOISE_GLSL}
#include <logdepthbuf_pars_fragment>
float cloudNoise(vec2 p, float pix){
  float a = 0.5, s = 0.0, norm = 0.0;
  for (int i = 0; i < 6; i++){
    float fade = 1.0 - smoothstep(0.35, 1.2, pix);       // octaves finer than a pixel fade out (no shimmer / fan streaks)
    float w = a * (i < 2 ? 1.0 : fade);
    s += w * vnoise2(p); norm += w;
    p = mat2(1.6, 1.2, -1.2, 1.6) * p + 17.3; a *= 0.5; pix *= 1.9;
  }
  return s / max(norm, 1e-3);
}
void main(){
  #include <logdepthbuf_fragment>
  vec3 ro = cameraPosition;
  vec3 rd = vWorld - ro;
  float dist = length(rd);
  rd /= dist;
  vec2 p = (vWorld.xz + uOrigin) / 4200.0;
  vec2 dp = fwidth(p);
  float pix = max(dp.x, dp.y) * 3.0;
  float n = cloudNoise(p * 0.6 + vec2(3.1, 7.7), pix * 0.6);
  float m = cloudNoise(p * 2.3 + vec2(11.0, 2.0), pix * 2.3);
  float thr = 1.0 - uCover * 0.92;
  float d = smoothstep(thr - 0.10, thr + 0.22, n * 0.85 + m * 0.15);
  float tau = d * (3.0 + 6.0 * m);
  float alpha = 1.0 - exp(-tau * (0.9 + 0.5 * uDark));
  float mu = dot(rd, uSunDir);
  vec3 col;
  float thick = clamp(d * (0.30 + 0.95 * m), 0.0, 1.0);
  float thin = exp(-tau * 0.35);
  float fineN = cloudNoise(p * 7.0 + vec2(5.0, 9.0), pix * 7.0);
  vec3 amb = mix(uAmbient, vec3(dot(uAmbient, vec3(0.3333))), 0.72);
  if (uSide < 0.0) {
    // underside: ambient-lit grey, darker where thick, ragged brighter patches where thin; sun leaks through with a forward lobe
    float glow = pow(max(mu, 0.0), 6.0) * thin * 0.35 + pow(max(mu, 0.0), 40.0) * thin * 1.1;
    float lightK = mix(1.55, 0.38, smoothstep(0.08, 0.95, thick)) * (0.82 + 0.36 * fineN);
    col = amb * lightK * (1.0 - 0.72 * uDark) + uSunColor * 0.05 * (0.3 + glow) * (1.0 - uDark);
  } else {
    col = uSunColor * 0.085 * (1.0 - 0.35 * d) * (1.0 - 0.5 * uDark) * (0.88 + 0.24 * fineN) + amb * 1.25;
  }
  col += vec3(0.7, 0.78, 1.0) * uFlash * (0.6 + 0.8 * d);
  // aerial perspective to the horizon, and the deck fades out at its rim
  float fogF = 1.0 - exp(-pow(dist * uFogDensity, 2.0));
  col = mix(col, uFogColor, fogF * 0.85);
  alpha *= 1.0 - smoothstep(0.55 * uRadius, uRadius, dist);
  alpha *= smoothstep(20.0, 260.0, dist);              // no hard cut when the camera is skimming the deck
  alpha *= uCover > 0.01 ? 1.0 : 0.0;
  gl_FragColor = vec4(col * alpha, alpha);
}
`;

export class StratusLayer {
  readonly mesh: Mesh;
  readonly material: ShaderMaterial;
  base = 1500;
  thickness = 650;
  private time = 0;
  readonly drift = new Vector2();

  constructor() {
    const geo = new CircleGeometry(RADIUS, 96);
    geo.rotateX(-Math.PI / 2);
    this.material = new ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG,
      uniforms: {
        uSunDir: { value: new Vector3(0, 1, 0) }, uSunColor: { value: new Color(1, 1, 1) }, uAmbient: { value: new Color(0.3, 0.35, 0.45) },
        uFogColor: { value: new Color(0.6, 0.7, 0.85) }, uFogDensity: { value: 2e-5 }, uCover: { value: 0 }, uDark: { value: 0 }, uSide: { value: -1 },
        uTime: { value: 0 }, uOrigin: { value: new Vector2() }, uRadius: { value: RADIUS }, uFlash: { value: 0 },
      },
      transparent: true, depthWrite: false, depthTest: true, fog: false, toneMapped: false, side: 2,
      blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor, blendSrcAlpha: OneFactor, blendDstAlpha: OneMinusSrcAlphaFactor,
    });
    this.mesh = new Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 9;
    this.mesh.visible = false;
    this.mesh.name = 'stratus-deck';
  }

  /**
   * @param cover 0..1; @param base altitude MSL of the underside; @param origin world xz of the render origin; @param wind m/s
   */
  update(dt: number, camera: Camera, cover: number, dark: number, base: number, origin: Vector2, wind: Vector2,
    sunDir: Vector3, sunColor: Color, ambient: Color, fogColor: Color, fogDensity: number, flash: number) {
    this.time += dt;
    this.base = base;
    this.mesh.visible = cover > 0.02;
    if (!this.mesh.visible) return;
    camera.updateMatrixWorld();
    const cp = new Vector3().setFromMatrixPosition(camera.matrixWorld);
    this.drift.x += wind.x * dt; this.drift.y += wind.y * dt;
    const mid = base + this.thickness * 0.5;
    const side = cp.y < mid ? -1 : 1;
    this.mesh.position.set(cp.x, side < 0 ? base : base + this.thickness, cp.z);
    const u = this.material.uniforms;
    u.uSide.value = side; u.uCover.value = cover; u.uDark.value = dark; u.uTime.value = this.time; u.uFlash.value = flash;
    (u.uOrigin.value as Vector2).set(origin.x + this.drift.x - cp.x * 0 , origin.y + this.drift.y);
    (u.uSunDir.value as Vector3).copy(sunDir);
    (u.uSunColor.value as Color).copy(sunColor);
    (u.uAmbient.value as Color).copy(ambient);
    (u.uFogColor.value as Color).copy(fogColor);
    u.uFogDensity.value = fogDensity;
  }

  /** 0..1: how deep the camera is inside the slab (whiteout fog). */
  insideFactor(camY: number, cover: number): number {
    const t = (camY - this.base) / this.thickness;
    if (t < -0.08 || t > 1.08) return 0;
    const edge = Math.min(Math.min(t + 0.08, 1.08 - t) / 0.2, 1);
    return Math.max(0, Math.min(1, edge)) * Math.min(1, cover * 1.2);
  }

  dispose() { this.mesh.geometry.dispose(); this.material.dispose(); }
}
