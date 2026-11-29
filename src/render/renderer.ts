/**
 * Renderer + lightweight HDR post pipeline.
 *
 * DEPTH PRECISION (0.1 m .. 200+ km): when the GPU exposes EXT_clip_control we use three's `reversedDepthBuffer`
 * together with a 32-bit FLOAT depth attachment. Reversed-Z puts the float's dense precision near zero at the far
 * plane, which cancels the 1/z non-linearity: precision is near-uniform in relative terms across 6 orders of
 * magnitude, with no fragment-shader depth writes (early-Z stays on, unlike logarithmic depth) and it works for
 * every custom ShaderMaterial automatically because the correction lives in the projection matrix. Where the extension is
 * missing (rare on desktop, common on old mobile) we fall back to `logarithmicDepthBuffer` - our own shaders include the
 * logdepth chunks, so they work in both modes. Custom ShaderMaterials written by other modules must keep using the
 * standard `projectionMatrix` (never `gl_FragCoord.z` arithmetic) and should `#include <logdepthbuf_*>` for the fallback.
 *
 * PIPELINE: scene -> MSAA half-float HDR target -> (soft-threshold + 13-tap dual-filter bloom chain) -> composite
 * (bloom add, vignette, tone mapping, sRGB, film grain) -> canvas.
 */
import {
  ACESFilmicToneMapping, AgXToneMapping, BufferGeometry, DepthFormat, DepthTexture, Float32BufferAttribute, FloatType, HalfFloatType,
  LinearFilter, Mesh, NoBlending, AdditiveBlending, OrthographicCamera, PCFShadowMap, PerspectiveCamera, RGBAFormat, Scene, ShaderMaterial,
  SRGBColorSpace, Vector2, Camera, WebGLRenderTarget, WebGLRenderer, ToneMapping, ClampToEdgeWrapping,
} from 'three';
import type { SkyHooks } from './sky';
import { renderState } from './state';
import type { CloudQuality } from './clouds';

export type QualityLevel = 'low' | 'medium' | 'high' | 'ultra';

interface QualityPreset {
  maxPixelRatio: number; samples: number; shadowMap: number; clouds: CloudQuality; bloom: boolean; bloomLevels: number;
}
export const QUALITY_PRESETS: Record<QualityLevel, QualityPreset> = {
  low: { maxPixelRatio: 1, samples: 0, shadowMap: 1024, clouds: 'low', bloom: false, bloomLevels: 3 },
  medium: { maxPixelRatio: 1.25, samples: 2, shadowMap: 2048, clouds: 'medium', bloom: true, bloomLevels: 4 },
  high: { maxPixelRatio: 2, samples: 4, shadowMap: 2048, clouds: 'high', bloom: true, bloomLevels: 5 },
  ultra: { maxPixelRatio: 2, samples: 4, shadowMap: 4096, clouds: 'ultra', bloom: true, bloomLevels: 5 },
};

export interface RendererHandle {
  renderer: WebGLRenderer;
  scene: Scene;
  /** Re-measure the canvas (CSS size x pixel ratio) and resize every target. Call on window resize. */
  resize(): void;
  /** Render the scene from `camera` through the post pipeline to the canvas. */
  render(camera: Camera): void;
  setQuality(q: QualityLevel): void;
  quality: QualityLevel;
  /** 0.5..1 multiplier on the pixel ratio, for dynamic resolution scaling driven by the integrator's frame timer. */
  setRenderScale(s: number): void;
  setPostEffects(o: { bloom?: number; vignette?: number; grain?: number; toneMapping?: 'aces' | 'agx' }): void;
  /** true when reversed-Z + float depth is active (otherwise logarithmic depth). */
  readonly reversedDepth: boolean;
  /** Draw calls / triangles of the last render() (summed over passes), for the integrator's perf overlay. */
  stats(): { calls: number; triangles: number };
  dispose(): void;
}

const FS_VERT = /* glsl */ `
varying vec2 vUv;
void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const DOWN_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tSrc;
uniform vec2 uTexel;     // 1/size of the SOURCE
uniform float uFirst;    // 1 on the first level: soft threshold + firefly clamp
uniform float uThreshold;
uniform float uExposure;
vec3 pre(vec3 c){
  vec3 x = c * uExposure;
  float l = max(max(x.r, x.g), x.b);
  float soft = clamp(l - uThreshold + 0.5, 0.0, 1.0); soft = soft * soft * 0.5;
  float w = max(soft, l - uThreshold) / max(l, 1e-4);
  x = min(x * w, vec3(10.0));
  return x;
}
vec3 fetch(vec2 uv){ vec3 c = texture2D(tSrc, uv).rgb; return uFirst > 0.5 ? pre(c) : c; }
void main(){
  vec2 t = uTexel;
  vec3 a = fetch(vUv + t * vec2(-2.0, -2.0)), b = fetch(vUv + t * vec2(0.0, -2.0)), c = fetch(vUv + t * vec2(2.0, -2.0));
  vec3 d = fetch(vUv + t * vec2(-2.0, 0.0)),  e = fetch(vUv),                         f = fetch(vUv + t * vec2(2.0, 0.0));
  vec3 g = fetch(vUv + t * vec2(-2.0, 2.0)),  h = fetch(vUv + t * vec2(0.0, 2.0)),   i = fetch(vUv + t * vec2(2.0, 2.0));
  vec3 j = fetch(vUv + t * vec2(-1.0, -1.0)), k = fetch(vUv + t * vec2(1.0, -1.0));
  vec3 l = fetch(vUv + t * vec2(-1.0, 1.0)),  m = fetch(vUv + t * vec2(1.0, 1.0));
  vec3 col = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  gl_FragColor = vec4(col, 1.0);
}
`;

const UP_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tSrc;
uniform vec2 uTexel;   // 1/size of the SOURCE (the smaller mip)
uniform float uWeight;
void main(){
  vec2 t = uTexel * 1.0;
  vec3 col = texture2D(tSrc, vUv).rgb * 4.0;
  col += texture2D(tSrc, vUv + vec2(-t.x, 0.0)).rgb * 2.0 + texture2D(tSrc, vUv + vec2(t.x, 0.0)).rgb * 2.0;
  col += texture2D(tSrc, vUv + vec2(0.0, -t.y)).rgb * 2.0 + texture2D(tSrc, vUv + vec2(0.0, t.y)).rgb * 2.0;
  col += texture2D(tSrc, vUv + vec2(-t.x, -t.y)).rgb + texture2D(tSrc, vUv + vec2(t.x, -t.y)).rgb;
  col += texture2D(tSrc, vUv + vec2(-t.x, t.y)).rgb + texture2D(tSrc, vUv + vec2(t.x, t.y)).rgb;
  gl_FragColor = vec4(col * (1.0 / 16.0) * uWeight, 1.0);
}
`;

const COMPOSITE_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tScene;
uniform sampler2D tBloom;
uniform float uBloom;
uniform float uVignette;
uniform float uGrain;
uniform float uTime;
uniform float uAspect;
uniform float uExposure;
float hash12(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
void main(){
  vec3 c = texture2D(tScene, vUv).rgb;
  c += texture2D(tBloom, vUv).rgb * (uBloom / max(uExposure, 1e-4));
  vec2 q = (vUv - 0.5) * vec2(uAspect, 1.0);
  float v = smoothstep(0.35, 1.05, length(q) * 1.25);
  c *= 1.0 - uVignette * v;
  gl_FragColor = vec4(c, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  float g = hash12(gl_FragCoord.xy + fract(uTime) * 311.7) - 0.5;
  gl_FragColor.rgb += g * uGrain * (1.0 - 0.6 * dot(gl_FragColor.rgb, vec3(0.333)));
}
`;

function supportsClipControl(): boolean {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2');
    const ok = !!gl && !!gl.getExtension('EXT_clip_control');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return ok;
  } catch { return false; }
}

export interface RendererOptions {
  /** Force the logarithmic-depth fallback even when reversed-Z is available (testing / buggy drivers). */
  forceLogDepth?: boolean;
}

export function createRenderer(canvas: HTMLCanvasElement, options: RendererOptions = {}): RendererHandle {
  const wantReversed = !options.forceLogDepth && supportsClipControl();
  const renderer = new WebGLRenderer({
    canvas, antialias: false, alpha: false, stencil: false, depth: true,
    powerPreference: 'high-performance',
    reversedDepthBuffer: wantReversed,
    logarithmicDepthBuffer: !wantReversed,
  });
  const reversedDepth = renderer.capabilities.reversedDepthBuffer;
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.5;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.shadowMap.autoUpdate = true;
  renderer.setClearColor(0x000000, 1);
  renderer.info.autoReset = false;

  const scene = new Scene();
  scene.userData.renderer = renderer;

  let quality: QualityLevel = 'high';
  let preset = QUALITY_PRESETS[quality];
  let renderScale = 1;
  let bloomStrength = 0.10, vignette = 0.28, grain = 0.018;

  // ---- fullscreen helpers ---------------------------------------------------------------------------------------
  const triGeo = new BufferGeometry();
  triGeo.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  triGeo.setAttribute('uv', new Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
  const quadCam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quadScene = new Scene();
  const quad = new Mesh(triGeo, undefined);
  quad.frustumCulled = false;
  quadScene.add(quad);

  const downMat = new ShaderMaterial({
    vertexShader: FS_VERT, fragmentShader: DOWN_FRAG, depthTest: false, depthWrite: false, blending: NoBlending, toneMapped: false,
    uniforms: { tSrc: { value: null }, uTexel: { value: new Vector2() }, uFirst: { value: 0 }, uThreshold: { value: 1 }, uExposure: { value: 1 } },
  });
  const upMat = new ShaderMaterial({
    vertexShader: FS_VERT, fragmentShader: UP_FRAG, depthTest: false, depthWrite: false, blending: AdditiveBlending, toneMapped: false,
    uniforms: { tSrc: { value: null }, uTexel: { value: new Vector2() }, uWeight: { value: 1 } },
  });
  const compMat = new ShaderMaterial({
    vertexShader: FS_VERT, fragmentShader: COMPOSITE_FRAG, depthTest: false, depthWrite: false, blending: NoBlending, toneMapped: true,
    uniforms: {
      tScene: { value: null }, tBloom: { value: null }, uBloom: { value: bloomStrength }, uVignette: { value: vignette },
      uGrain: { value: grain }, uTime: { value: 0 }, uAspect: { value: 1 }, uExposure: { value: 1 },
    },
  });

  // ---- render targets -------------------------------------------------------------------------------------------
  let sceneRT: WebGLRenderTarget | null = null;
  let mips: WebGLRenderTarget[] = [];
  let width = 1, height = 1;

  function makeSceneTarget(w: number, h: number): WebGLRenderTarget {
    const rt = new WebGLRenderTarget(w, h, {
      type: HalfFloatType, format: RGBAFormat, samples: preset.samples, depthBuffer: true, stencilBuffer: false,
      minFilter: LinearFilter, magFilter: LinearFilter, generateMipmaps: false,
    });
    if (reversedDepth) {
      // 32-bit float depth is what makes reversed-Z worthwhile (see header comment).
      const dt = new DepthTexture(w, h, FloatType);
      dt.format = DepthFormat;
      rt.depthTexture = dt;
    }
    return rt;
  }
  function makeMip(w: number, h: number): WebGLRenderTarget {
    return new WebGLRenderTarget(Math.max(1, w), Math.max(1, h), {
      type: HalfFloatType, format: RGBAFormat, depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter,
      wrapS: ClampToEdgeWrapping, wrapT: ClampToEdgeWrapping, generateMipmaps: false,
    });
  }
  function allocTargets() {
    sceneRT?.dispose(); sceneRT?.depthTexture?.dispose();
    mips.forEach((m) => m.dispose());
    sceneRT = makeSceneTarget(width, height);
    mips = [];
    if (preset.bloom) {
      let w = width >> 1, h = height >> 1;
      for (let i = 0; i < preset.bloomLevels; i++) { mips.push(makeMip(w, h)); w >>= 1; h >>= 1; }
    }
  }

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, preset.maxPixelRatio) * renderScale;
    const cssW = canvas.clientWidth || canvas.width || 1, cssH = canvas.clientHeight || canvas.height || 1;
    renderer.setPixelRatio(dpr);
    renderer.setSize(cssW, cssH, false);
    const v = renderer.getDrawingBufferSize(new Vector2());
    width = Math.max(2, v.x); height = Math.max(2, v.y);
    allocTargets();
  }

  function pass(mat: ShaderMaterial, target: WebGLRenderTarget | null, clear: boolean) {
    quad.material = mat;
    renderer.setRenderTarget(target);
    renderer.autoClear = clear;
    renderer.render(quadScene, quadCam);
    renderer.autoClear = true;
  }

  let time = 0;
  function render(camera: Camera) {
    const hooks = scene.userData.openSkies as SkyHooks | undefined;
    hooks?.prepare(renderer);
    renderer.toneMappingExposure = hooks?.exposure ?? 0.5;
    renderState.exposure = renderer.toneMappingExposure;
    renderState.reversedDepth = reversedDepth;
    if ((camera as PerspectiveCamera).isPerspectiveCamera) {
      const pc = camera as PerspectiveCamera;
      const aspect = width / height;
      if (Math.abs(pc.aspect - aspect) > 1e-4) { pc.aspect = aspect; pc.updateProjectionMatrix(); }
    }
    if (!sceneRT) resize();
    time += 1 / 60;
    renderer.info.reset();

    renderer.setRenderTarget(sceneRT);
    renderer.clear();
    renderer.render(scene, camera);

    let bloomTex = null;
    if (preset.bloom && mips.length && bloomStrength > 0) {
      downMat.uniforms.uExposure.value = renderer.toneMappingExposure;
      downMat.uniforms.uThreshold.value = 0.9;
      let src: WebGLRenderTarget = sceneRT!;
      for (let i = 0; i < mips.length; i++) {
        downMat.uniforms.tSrc.value = src.texture;
        (downMat.uniforms.uTexel.value as Vector2).set(1 / src.width, 1 / src.height);
        downMat.uniforms.uFirst.value = i === 0 ? 1 : 0;
        pass(downMat, mips[i], true);
        src = mips[i];
      }
      for (let i = mips.length - 1; i > 0; i--) {
        upMat.uniforms.tSrc.value = mips[i].texture;
        (upMat.uniforms.uTexel.value as Vector2).set(1 / mips[i].width, 1 / mips[i].height);
        upMat.uniforms.uWeight.value = 1.0;
        pass(upMat, mips[i - 1], false);
      }
      bloomTex = mips[0].texture;
    }
    compMat.uniforms.tScene.value = sceneRT!.texture;
    compMat.uniforms.tBloom.value = bloomTex;
    compMat.uniforms.uBloom.value = bloomTex ? bloomStrength : 0;
    compMat.uniforms.uTime.value = time;
    compMat.uniforms.uAspect.value = width / height;
    compMat.uniforms.uExposure.value = renderer.toneMappingExposure;
    if (!bloomTex) compMat.uniforms.tBloom.value = sceneRT!.texture;
    pass(compMat, null, true);
  }

  function setQuality(q: QualityLevel) {
    quality = q; preset = QUALITY_PRESETS[q];
    handle.quality = q;
    scene.userData.qualityPreset = { shadowMap: preset.shadowMap, clouds: preset.clouds };
    const hooks = scene.userData.openSkies as SkyHooks | undefined;
    hooks?.setShadowMapSize(preset.shadowMap);
    hooks?.setCloudQuality(preset.clouds);
    resize();
  }

  const handle: RendererHandle = {
    renderer, scene, quality, reversedDepth,
    resize, render, setQuality,
    stats: () => ({ calls: renderer.info.render.calls, triangles: renderer.info.render.triangles }),
    setRenderScale(s) { renderScale = Math.max(0.35, Math.min(1, s)); resize(); },
    setPostEffects(o) {
      if (o.bloom !== undefined) bloomStrength = o.bloom;
      if (o.vignette !== undefined) { vignette = o.vignette; compMat.uniforms.uVignette.value = vignette; }
      if (o.grain !== undefined) { grain = o.grain; compMat.uniforms.uGrain.value = grain; }
      if (o.toneMapping) {
        renderer.toneMapping = (o.toneMapping === 'agx' ? AgXToneMapping : ACESFilmicToneMapping) as ToneMapping;
        compMat.needsUpdate = true;
      }
    },
    dispose() {
      sceneRT?.dispose(); mips.forEach((m) => m.dispose());
      downMat.dispose(); upMat.dispose(); compMat.dispose(); triGeo.dispose();
      renderer.dispose();
    },
  };
  void quality;
  // initial state
  scene.userData.qualityPreset = { shadowMap: preset.shadowMap, clouds: preset.clouds };
  resize();
  return handle;
}
