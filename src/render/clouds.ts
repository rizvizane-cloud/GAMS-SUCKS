/**
 * Volumetric cumulus field.
 *
 * Technique: every cloud is an instanced bounding ellipsoid (rendered back-faces only so the camera may sit
 * inside it). The fragment shader intersects the view ray with the ellipsoid analytically and ray-marches a
 * procedural density field (tileable 3D noise volume, see cloudNoise.ts) inside it, with a 5-tap sun march,
 * multi-octave multiple-scattering approximation, dual-lobe Henyey-Greenstein phase and a powder term.
 * Output is premultiplied-alpha so a camera inside a cloud smoothly whites out the world behind it.
 *
 * Cost control: steps/quality via setQuality(); early-out when transmittance < 3%; clouds are sorted far-to-near
 * (at most ~4 Hz) so blending is correct. Occlusion by terrain/aircraft uses the ordinary hardware depth test.
 */
import {
  AdditiveBlending, BackSide, Color, CustomBlending, DynamicDrawUsage, FloatType, InstancedBufferAttribute, InstancedMesh, Matrix4,
  OneFactor, OneMinusSrcAlphaFactor, ShaderMaterial, SphereGeometry, Vector2, Vector3, DataTexture, RedFormat, LinearFilter, Camera, UnsignedByteType,
} from 'three';
import { ATMO_CONSTS_GLSL, NOISE_GLSL } from './shaders';
import { generateCloudNoise } from './cloudNoise';
import { CloudFieldParams, CloudInst, DEFAULT_CLOUD_PARAMS, cloudShadowAt, collectClouds } from './cloudField';
import type { AtmosphereState } from './atmosphere';

export type CloudQuality = 'off' | 'low' | 'medium' | 'high' | 'ultra';
const STEPS: Record<CloudQuality, number> = { off: 0, low: 12, medium: 18, high: 26, ultra: 36 };
const MAX_INSTANCES = 360;
const FIELD_RADIUS = 34000;
const BOUND_SCALE = 1.12; // proxy sphere is slightly bigger than the density ellipsoid so the polygonal silhouette never clips it

const CLOUD_VERT = /* glsl */ `
attribute vec4 aCloud; // x seed, y density
varying vec3 vWorld;
varying vec3 vCenter;
varying vec3 vRadii;
varying vec2 vCloud;
#include <logdepthbuf_pars_vertex>
void main(){
  mat4 im = instanceMatrix;
  vCenter = im[3].xyz;
  vRadii = vec3(length(im[0].xyz), length(im[1].xyz), length(im[2].xyz)) / ${BOUND_SCALE.toFixed(2)};
  vCloud = aCloud.xy;
  vec4 wp = im * vec4(position, 1.0);
  vWorld = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
  #include <logdepthbuf_vertex>
}
`;

const CLOUD_FRAG = /* glsl */ `
precision highp float;
precision highp sampler3D;
varying vec3 vWorld;
varying vec3 vCenter;
varying vec3 vRadii;
varying vec2 vCloud;
uniform sampler3D tNoise;
uniform vec3 uSunDir;
uniform vec3 uSunColor;      // irradiance colour of the key light at cloud altitude (light units)
uniform vec3 uAmbient;       // sky radiance for ambient
uniform vec3 uGroundBounce;  // radiance bounced up from the ground
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uTime;
uniform int uSteps;
uniform float uSigma;
uniform vec3 uWindOffset;
${ATMO_CONSTS_GLSL}
#include <logdepthbuf_pars_fragment>

float hgPhase(float mu, float g){ float g2 = g * g; return (1.0 / (4.0 * PI)) * (1.0 - g2) / pow(1.0 + g2 - 2.0 * g * mu, 1.5); }
float ign(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

// Density in [0,1] at metres-offset q from the cloud centre. 'detail' toggles the expensive erosion lookups.
float density(vec3 q, vec3 R, float seed, bool detail){
  vec3 u = q / R;
  float rr = length(u);
  if (rr >= 1.0) return 0.0;
  float env = smoothstep(1.0, 0.25, rr);
  env *= smoothstep(-0.62, -0.30, u.y);                 // flat cumulus base
  env *= 1.0 - 0.28 * smoothstep(0.2, 1.0, u.y) * (1.0 - rr); // slightly thinner towards the top
  vec3 np = (q + uWindOffset * 0.0) / 1850.0 + vec3(seed * 13.7, seed * 5.3, seed * 9.1) + vec3(uTime * 0.0045, 0.0, uTime * 0.0021);
  vec4 nz = texture(tNoise, np);
  float shape = env * 1.55 + (nz.r - 0.5) * 1.3 - 0.52;
  float d = clamp(shape * 1.5, 0.0, 1.0);
  if (detail && d > 0.0){
    vec4 nd = texture(tNoise, np * 3.7 + vec3(0.0, uTime * 0.006, 0.0));
    float det = nd.g * 0.52 + nd.b * 0.30 + nd.a * 0.18;
    float erode = (1.0 - det) * (0.5 + 0.35 * (1.0 - d));
    d = clamp((d - erode * 0.55) / (1.0 - erode * 0.55 + 1e-3), 0.0, 1.0);
    d = d * d * (3.0 - 2.0 * d) * 0.35 + d * 0.65;
  }
  return d;
}

void main(){
  #include <logdepthbuf_fragment>
  vec3 ro = cameraPosition;
  vec3 rd = normalize(vWorld - ro);
  vec3 R = vRadii;
  vec3 o = (ro - vCenter) / R;
  vec3 dd = rd / R;
  float a = dot(dd, dd), b = dot(o, dd), c = dot(o, o) - 1.0;
  float disc = b * b - a * c;
  if (disc <= 0.0) discard;
  float sq = sqrt(disc);
  float t0 = max((-b - sq) / a, 0.0), t1 = (-b + sq) / a;
  if (t1 <= 0.0) discard;
  float len = t1 - t0;
  float dt = len / float(uSteps);
  float jitter = ign(gl_FragCoord.xy);
  float t = t0 + dt * jitter;

  vec3 sun = normalize(uSunDir);
  float mu = dot(rd, sun);
  float phase = 0.55 * hgPhase(mu, 0.62) + 0.30 * hgPhase(mu, -0.28) + 0.15 * (1.0 / (4.0 * PI));
  float seed = vCloud.x, dens = vCloud.y;

  vec3 sunCol = uSunColor;
  float Tr = 1.0;
  vec3 acc = vec3(0.0);
  float tHit = -1.0;
  float sigma = uSigma * dens;
  float lightStep = max(R.y * 0.16, 60.0);

  for (int i = 0; i < 64; i++){
    if (i >= uSteps) break;
    vec3 p = ro + rd * t;
    vec3 q = p - vCenter;
    float d = density(q, R, seed, true);
    if (d > 0.002){
      float ext = d * sigma;
      // sun march: 5 samples with growing step, low-frequency density only
      float od = 0.0; float ls = lightStep * 0.5; vec3 lp = q;
      for (int k = 0; k < 5; k++){
        lp += sun * ls;
        od += density(lp, R, seed, false) * ls;
        ls *= 1.6;
      }
      od *= sigma;
      // multiple-scattering octaves: progressively less attenuated, more isotropic
      float msA = 1.0, msB = 1.0, msC = 1.0; vec3 Ls = vec3(0.0);
      float atten = 0.0;
      for (int s = 0; s < 3; s++){
        float oct = pow(0.5, float(s));
        float ph = mix(1.0 / (4.0 * PI), phase, oct);
        atten += oct * exp(-od * oct * 0.9) * ph;
      }
      // powder: darkens thin, sun-facing edges slightly, brightens the "inside glow" look
      float powder = 1.0 - 0.75 * exp(-d * sigma * 140.0 * (0.4 + 0.6 * max(mu, 0.0) * 0.0 + 0.6));
      powder = mix(1.0, powder, 0.55 * (1.0 - clamp(mu * 0.5 + 0.5, 0.0, 1.0)) + 0.25);
      float hf = clamp(q.y / R.y * 0.5 + 0.5, 0.0, 1.0);
      vec3 amb = uAmbient * (0.45 + 0.9 * hf) + uGroundBounce * (1.0 - hf) * 0.35;
      vec3 J = sunCol * atten * 3.3 * powder + amb * 1.6;
      float stepT = exp(-ext * dt);
      acc += Tr * (1.0 - stepT) * J;
      if (tHit < 0.0 && Tr < 0.7) tHit = t;
      Tr *= stepT;
      if (Tr < 0.03) break;
    }
    t += dt;
  }
  float alpha = 1.0 - Tr;
  if (alpha <= 0.0005) discard;
  // aerial perspective towards the horizon haze colour
  float dist = (tHit > 0.0 ? tHit : (t0 + t1) * 0.5);
  float fd = distance(ro, vCenter) ;
  float f = 1.0 - exp(-pow(max(dist + length(ro - (ro + rd * 0.0)) * 0.0, 0.0) * 0.0 + fd * uFogDensity, 2.0));
  acc = mix(acc, uFogColor * alpha, f);
  gl_FragColor = vec4(acc, alpha);
}
`;

export class CloudLayer {
  readonly mesh: InstancedMesh;
  readonly material: ShaderMaterial;
  params: CloudFieldParams = { ...DEFAULT_CLOUD_PARAMS };
  quality: CloudQuality = 'high';
  windX = 0; windZ = 0;       // accumulated drift offset (m)
  windSpeed = new Vector2(7, 3); // m/s (towards +x east, +z south)
  /** Latest sun direction used for the shadow hook. */
  private sunDir: [number, number, number] = [0, 1, 0];
  private active: CloudInst[] = [];
  private lastSortPos = new Vector3(1e9, 0, 0);
  private lastSortTime = -1e9;
  private time = 0;
  private attr: InstancedBufferAttribute;
  private noise;
  private dummy = new Matrix4();
  private geom: SphereGeometry;
  private shadowTex: DataTexture;
  /** Ground cloud-shadow map: R8, 1 = sunlit, 0 = shadowed. Covers shadowCenter +/- shadowHalfSize metres (world XZ). */
  readonly shadowMap = { texture: null as unknown as DataTexture, center: new Vector2(), halfSize: 5000 };
  private shadowData = new Uint8Array(64 * 64);
  private shadowTimer = 0;

  constructor() {
    this.noise = generateCloudNoise();
    this.geom = new SphereGeometry(1, 20, 12);
    this.attr = new InstancedBufferAttribute(new Float32Array(MAX_INSTANCES * 4), 4);
    this.attr.setUsage(DynamicDrawUsage);
    this.geom.setAttribute('aCloud', this.attr);
    this.material = new ShaderMaterial({
      vertexShader: CLOUD_VERT,
      fragmentShader: CLOUD_FRAG,
      uniforms: {
        tNoise: { value: this.noise },
        uSunDir: { value: new Vector3(0, 1, 0) },
        uSunColor: { value: new Color(1, 1, 1) },
        uAmbient: { value: new Color(0.3, 0.4, 0.6) },
        uGroundBounce: { value: new Color(0.1, 0.1, 0.1) },
        uFogColor: { value: new Color(0.5, 0.6, 0.8) },
        uFogDensity: { value: 2e-5 },
        uTime: { value: 0 },
        uSteps: { value: STEPS.high },
        uSigma: { value: 0.022 },
        uWindOffset: { value: new Vector3() },
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: BackSide,
      blending: CustomBlending,
      blendSrc: OneFactor,
      blendDst: OneMinusSrcAlphaFactor,
      blendSrcAlpha: OneFactor,
      blendDstAlpha: OneMinusSrcAlphaFactor,
      fog: false,
    });
    (this.material as ShaderMaterial & { glslVersion: string | null }).glslVersion = null;
    this.mesh = new InstancedMesh(this.geom, this.material, MAX_INSTANCES);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10; // after opaque + ordinary transparents; aircraft glass uses renderOrder 20
    this.mesh.count = 0;
    this.mesh.name = 'clouds';

    this.shadowTex = new DataTexture(this.shadowData, 64, 64, RedFormat, UnsignedByteType);
    this.shadowTex.minFilter = this.shadowTex.magFilter = LinearFilter;
    this.shadowTex.needsUpdate = true;
    this.shadowMap.texture = this.shadowTex;
    void AdditiveBlending; void FloatType;
  }

  setQuality(q: CloudQuality) {
    this.quality = q;
    this.mesh.visible = q !== 'off';
    this.material.uniforms.uSteps.value = Math.max(1, STEPS[q]);
  }

  /** 0 = clear sky .. 1 = broken/overcast cumulus. */
  setCoverage(c: number) { this.params.coverage = Math.max(0, Math.min(1, c)); this.lastSortTime = -1e9; }
  /** Altitude MSL of the flat cloud bases in metres. */
  setBaseAltitude(m: number) { this.params.baseAltitude = m; this.lastSortTime = -1e9; }

  /** Fraction of direct sun reaching ground point (x,z) (0 shadowed .. 1 lit). CPU hook for terrain shading. */
  shadowAt(x: number, z: number, groundY = 0): number {
    return cloudShadowAt(x, z, groundY, this.sunDir, this.params, this.windX, this.windZ);
  }

  update(dt: number, camera: Camera, atmo: AtmosphereState, fogColor: Color, fogDensity: number, groundBounce: Color) {
    this.time += dt;
    this.windX += this.windSpeed.x * dt;
    this.windZ += this.windSpeed.y * dt;
    const u = this.material.uniforms;
    u.uTime.value = this.time;
    this.sunDir = [atmo.keyDir[0], atmo.keyDir[1], atmo.keyDir[2]];
    (u.uSunDir.value as Vector3).set(atmo.keyDir[0], atmo.keyDir[1], atmo.keyDir[2]);
    (u.uSunColor.value as Color).setRGB(atmo.cloudSunColor[0], atmo.cloudSunColor[1], atmo.cloudSunColor[2]);
    (u.uAmbient.value as Color).setRGB(atmo.cloudAmbient[0], atmo.cloudAmbient[1], atmo.cloudAmbient[2]);
    (u.uGroundBounce.value as Color).copy(groundBounce).multiplyScalar(0.3);
    (u.uFogColor.value as Color).copy(fogColor);
    u.uFogDensity.value = fogDensity;
    if (!this.mesh.visible) return;

    const cp = camera.position;
    const moved = this.lastSortPos.distanceToSquared(cp) > 60 * 60;
    if (moved || this.time - this.lastSortTime > 0.35) {
      this.rebuild(cp);
      this.lastSortPos.copy(cp);
      this.lastSortTime = this.time;
    }
    this.shadowTimer += dt;
    if (this.shadowTimer > 0.5) { this.shadowTimer = 0; this.updateShadowMap(cp); }
  }

  private rebuild(cp: Vector3) {
    collectClouds(cp.x, cp.z, FIELD_RADIUS, this.params, this.windX, this.windZ, this.active);
    // far -> near for correct premultiplied-over blending
    const cx = cp.x, cy = cp.y, cz = cp.z;
    this.active.sort((A, B) => {
      const da = (A.x - cx) ** 2 + (A.y - cy) ** 2 + (A.z - cz) ** 2;
      const db = (B.x - cx) ** 2 + (B.y - cy) ** 2 + (B.z - cz) ** 2;
      return db - da;
    });
    const n = Math.min(this.active.length, MAX_INSTANCES);
    // if over budget keep the nearest n
    const start = this.active.length - n;
    const arr = this.attr.array as Float32Array;
    for (let i = 0; i < n; i++) {
      const c = this.active[start + i];
      this.dummy.makeScale(c.rx * BOUND_SCALE, c.ry * BOUND_SCALE, c.rz * BOUND_SCALE);
      this.dummy.setPosition(c.x, c.y, c.z);
      this.mesh.setMatrixAt(i, this.dummy);
      arr[i * 4] = c.seed; arr[i * 4 + 1] = c.density; arr[i * 4 + 2] = 0; arr[i * 4 + 3] = 0;
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.attr.needsUpdate = true;
  }

  private updateShadowMap(cp: Vector3) {
    const N = 64, half = this.shadowMap.halfSize;
    this.shadowMap.center.set(cp.x, cp.z);
    const sd = this.sunDir;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const x = cp.x + ((i + 0.5) / N * 2 - 1) * half, z = cp.z + ((j + 0.5) / N * 2 - 1) * half;
      this.shadowData[j * N + i] = Math.round(255 * cloudShadowAt(x, z, 0, sd, this.params, this.windX, this.windZ));
    }
    this.shadowTex.needsUpdate = true;
  }

  dispose() {
    this.geom.dispose(); this.material.dispose(); this.noise.dispose(); this.shadowTex.dispose();
  }
}
