/**
 * Renderer + post pipeline (see postfx/pipeline.ts for the pass graph, shadows.ts for cascaded shadows, shaderPatch.ts for the global
 * shader integration: shadow receivers, height fog, wetness).
 *
 * DEPTH PRECISION (0.1 m .. 200+ km): when the GPU exposes EXT_clip_control we use three's `reversedDepthBuffer`
 * together with a 32-bit FLOAT depth attachment. Reversed-Z puts the float's dense precision near zero at the far
 * plane, which cancels the 1/z non-linearity: precision is near-uniform in relative terms across 6 orders of
 * magnitude, with no fragment-shader depth writes (early-Z stays on, unlike logarithmic depth) and it works for
 * every custom ShaderMaterial automatically because the correction lives in the projection matrix. Where the extension is
 * missing (rare on desktop, common on old mobile) we fall back to `logarithmicDepthBuffer` - our own shaders include the
 * logdepth chunks, so they work in both modes. Custom ShaderMaterials written by other modules must keep using the
 * standard `projectionMatrix` (never `gl_FragCoord.z` arithmetic) and should `#include <logdepthbuf_*>` for the fallback.
 * The post passes read the scene depth in all three modes (reversed / standard / logarithmic).
 *
 * PUBLIC API ADDITIONS (all optional, signatures of the originals are unchanged):
 *   setPostEffects({ ao, aa, godRays, lensFlare, chromatic, dof, grade, sharpen, autoExposure, exposureBias, aoRadius, motionBlur, ... })
 *   setInteriorFocus({ distance, range, strength } | null)     gentle DOF for cockpit / cabin views
 *   setInsideAircraft(bool)                                     windscreen droplets + interior exposure
 *   setDynamicResolution({ targetMs, min, max, enabled } | null)
 *   getPostEffects(), snapAdaptation(), setTimeStep(dt | null), dynamicScale, postStats()
 *   scene.userData.registerShadowReceiver(material) / registerWetSurface(material) / wetness  (see shaderPatch.ts)
 */
import {
  ACESFilmicToneMapping, Camera, PCFShadowMap, PerspectiveCamera, SRGBColorSpace, Scene, Vector2, WebGLRenderer, ToneMapping,
} from 'three';
import type { SkyHooks } from './sky';
import { renderState } from './state';
import type { CloudQuality } from './clouds';
import { PostPipeline, POST_PRESETS, PostSettings, PostFrameInputs } from './postfx/pipeline';
import { dynResStep, DynResState } from './postfx/grade';
import { installShaderPatches, osUniforms, registerShadowReceiver, registerWetSurface } from './shaderPatch';

export type QualityLevel = 'low' | 'medium' | 'high' | 'ultra';

interface QualityPreset {
  maxPixelRatio: number; samples: number; shadowMap: number; clouds: CloudQuality; bloom: boolean; bloomLevels: number;
  /** cascaded shadow maps rendered (1..4) and PCF taps per lookup */
  cascades: number; shadowTaps: number;
  /** rain/snow particle budget */
  particles: number;
  post: PostSettings;
}
export const QUALITY_PRESETS: Record<QualityLevel, QualityPreset> = {
  low: { maxPixelRatio: 1, samples: 0, shadowMap: 1024, clouds: 'low', bloom: true, bloomLevels: 3, cascades: 2, shadowTaps: 4, particles: 2500, post: POST_PRESETS.low },
  medium: { maxPixelRatio: 1.25, samples: 2, shadowMap: 1024, clouds: 'medium', bloom: true, bloomLevels: 4, cascades: 3, shadowTaps: 6, particles: 6000, post: POST_PRESETS.medium },
  high: { maxPixelRatio: 2, samples: 4, shadowMap: 2048, clouds: 'high', bloom: true, bloomLevels: 5, cascades: 4, shadowTaps: 8, particles: 12000, post: POST_PRESETS.high },
  ultra: { maxPixelRatio: 2, samples: 4, shadowMap: 2048, clouds: 'ultra', bloom: true, bloomLevels: 6, cascades: 4, shadowTaps: 12, particles: 20000, post: POST_PRESETS.ultra },
};

type Amount = number | boolean;
export interface PostEffectOptions {
  bloom?: number; vignette?: number; grain?: number;
  toneMapping?: 'filmic' | 'aces' | 'agx';
  /** ambient occlusion strength (0/false = off) */
  ao?: Amount; aoRadius?: number;
  /** anti-aliasing on top of MSAA: 'taa' | 'none' (or boolean) */
  aa?: 'taa' | 'none' | boolean;
  godRays?: Amount; lensFlare?: Amount; chromatic?: Amount; dof?: Amount; grade?: Amount; sharpen?: Amount;
  autoExposure?: Amount; exposureBias?: number; motionBlur?: Amount;
  /** forget every override set so far (back to the quality preset) */
  reset?: boolean;
}

export interface InteriorFocus { distance: number; range: number; strength: number }
export interface DynamicResolutionOptions { targetMs?: number; min?: number; max?: number; enabled?: boolean }

export interface RendererHandle {
  renderer: WebGLRenderer;
  scene: Scene;
  /** Re-measure the canvas (CSS size x pixel ratio) and resize every target. Call on window resize. */
  resize(): void;
  /** Render the scene from `camera` through the post pipeline to the canvas. */
  render(camera: Camera): void;
  setQuality(q: QualityLevel): void;
  quality: QualityLevel;
  /** 0.35..1 multiplier on the internal render resolution (the canvas keeps its size), e.g. for the integrator's own scaling. */
  setRenderScale(s: number): void;
  setPostEffects(o: PostEffectOptions): void;
  getPostEffects(): PostSettings;
  /** Gentle depth of field for cockpit/cabin views: focus at `distance` m, sharp within +/- `range`, `strength` 0..1. Pass null to disable. */
  setInteriorFocus(o: Partial<InteriorFocus> | null): void;
  /** true while the camera is inside the aircraft: enables windscreen rain droplets and the interior exposure behaviour. */
  setInsideAircraft(inside: boolean): void;
  /** Hold a target frame time by scaling the internal resolution (steps of 5 %, hysteresis). `null` / `{enabled:false}` turns it off. */
  setDynamicResolution(o: DynamicResolutionOptions | null): void;
  /** Resolution scale chosen by dynamic resolution (1 when off). */
  readonly dynamicScale: number;
  /** Skip eye-adaptation / grade smoothing on the next frame (scene load, teleports, screenshots). */
  snapAdaptation(): void;
  /** Use a fixed delta time (s) for post temporal filters instead of the wall clock (deterministic captures); null = wall clock. */
  setTimeStep(dt: number | null): void;
  /** true when reversed-Z + float depth is active (otherwise logarithmic depth). */
  readonly reversedDepth: boolean;
  /** Draw calls / triangles of the last render() (summed over passes), for the integrator's perf overlay. */
  stats(): { calls: number; triangles: number };
  postStats(): { frameMs: number; internalWidth: number; internalHeight: number; scale: number; taa: boolean };
  dispose(): void;
}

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

const DEFAULT_ON: Partial<Record<keyof PostSettings, number>> = { ao: 1, godRays: 1, lensFlare: 1, chromatic: 0.004, dof: 1, grade: 1, sharpen: 0.2, autoExposure: 0.8, motionBlur: 0.5 };

export function createRenderer(canvas: HTMLCanvasElement, options: RendererOptions = {}): RendererHandle {
  installShaderPatches();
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
  scene.userData.registerShadowReceiver = registerShadowReceiver;
  scene.userData.registerWetSurface = registerWetSurface;
  /** shared `{ value: 0..1 }` uniform object: surface wetness (rain). Custom shaders: `uniforms.uWet = scene.userData.wetness`. */
  scene.userData.wetness = osUniforms.osWet;

  let quality: QualityLevel = 'high';
  let preset = QUALITY_PRESETS[quality];
  let userScale = 1;
  let overrides: Partial<PostSettings> = {};
  const effective = (): PostSettings => ({ ...preset.post, ...overrides });
  let post = new PostPipeline(renderer, reversedDepth, !reversedDepth, effective());
  post.setSamples(preset.samples);
  post.setBloomLevels(preset.bloomLevels);

  // dynamic resolution
  let dyn: { opts: Required<DynamicResolutionOptions>; state: DynResState } | null = null;
  let dynScale = 1;
  let lastNow = 0;
  let frameMs = 16.7;
  let fixedDt: number | null = null;
  let inside = false;
  let interior: InteriorFocus | null = null;
  let snap = false;

  let canvasW = 1, canvasH = 1;
  const effScale = () => Math.max(0.35, Math.min(1, userScale * dynScale));

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, preset.maxPixelRatio);
    const cssW = canvas.clientWidth || canvas.width || 1, cssH = canvas.clientHeight || canvas.height || 1;
    renderer.setPixelRatio(dpr);
    renderer.setSize(cssW, cssH, false);
    const v = renderer.getDrawingBufferSize(new Vector2());
    canvasW = Math.max(2, v.x); canvasH = Math.max(2, v.y);
    post.resize(canvasW, canvasH, effScale());
  }

  let started = false;
  function render(camera: Camera) {
    const now = performance.now();
    if (lastNow > 0) {
      const ms = Math.min(250, now - lastNow);
      frameMs += (ms - frameMs) * 0.1;
      if (dyn && dyn.opts.enabled) {
        dyn.state = dynResStep(dyn.state, ms, { targetMs: dyn.opts.targetMs, minScale: dyn.opts.min, maxScale: dyn.opts.max });
        if (Math.abs(dyn.state.scale - dynScale) > 1e-6) { dynScale = dyn.state.scale; post.resize(canvasW, canvasH, effScale()); }
      }
    }
    const dt = fixedDt ?? (lastNow > 0 ? Math.min(0.1, Math.max(0.001, (now - lastNow) / 1000)) : 1 / 60);
    lastNow = now;

    const hooks = scene.userData.openSkies as SkyHooks | undefined;
    hooks?.prepare(renderer);
    const exposure = hooks?.exposure ?? 0.5;
    renderer.toneMappingExposure = exposure;
    renderState.exposure = exposure;
    renderState.reversedDepth = reversedDepth;
    if (!post.sceneTarget) resize();
    if ((camera as PerspectiveCamera).isPerspectiveCamera) {
      const pc = camera as PerspectiveCamera;
      const aspect = canvasW / canvasH;
      if (Math.abs(pc.aspect - aspect) > 1e-4) { pc.aspect = aspect; pc.updateProjectionMatrix(); }
    }
    renderer.info.reset();

    const hp = hooks?.post;
    const fi: PostFrameInputs = {
      dt, exposure,
      sunDir: hp?.sunDir ?? DEFAULT_SUN, sunLum: hp?.sunLum ?? 0, sunTint: hp?.sunTint ?? [1, 0.95, 0.85], sunElevDeg: hp?.sunElevDeg ?? 30,
      night: hp?.night ?? 0, overcast: hp?.overcast ?? 0, fog: hp?.fog ?? 0, rain: hp?.rain ?? 0, flash: hp?.flash ?? 0,
      insideAircraft: inside, insideCloud: hp?.insideCloud ?? 0, interior,
    };
    // shadow filter parameters (taps + per-frame noise offset so TAA integrates the pattern)
    const sp = osUniforms.osShadowParams.value as { x: number; y: number; z: number; set(x: number, y: number, z: number, w: number): void };
    const [nx, ny] = post.settings.taa ? post.noiseOffset() : [0, 0];
    sp.set(preset.shadowTaps, nx, ny, 0);
    post.settings = effective();
    if (snap) { post.snapAdaptation(); snap = false; }
    started = true;
    post.render(scene, camera, fi, post.settings.toneMapping === 'agx' ? PostPipeline.toneMappingFor('agx') : PostPipeline.toneMappingFor('aces'));
  }

  function amount(key: keyof PostSettings, v: Amount | undefined): number | undefined {
    if (v === undefined) return undefined;
    if (typeof v === 'number') return v;
    return v ? (preset.post[key] as number) > 0 ? (preset.post[key] as number) : (DEFAULT_ON[key] ?? 1) : 0;
  }

  function setQuality(q: QualityLevel) {
    quality = q; preset = QUALITY_PRESETS[q];
    handle.quality = q;
    scene.userData.qualityPreset = { shadowMap: preset.shadowMap, clouds: preset.clouds, cascades: preset.cascades, particles: preset.particles };
    const hooks = scene.userData.openSkies as SkyHooks | undefined;
    hooks?.setShadowMapSize(preset.shadowMap);
    hooks?.setCascadeCount?.(preset.cascades);
    hooks?.setCloudQuality(preset.clouds);
    hooks?.setParticleBudget?.(preset.particles);
    post.setSamples(preset.samples);
    post.setBloomLevels(preset.bloomLevels);
    post.settings = effective();
    resize();
  }

  const handle: RendererHandle = {
    renderer, scene, quality, reversedDepth,
    resize, render, setQuality,
    stats: () => ({ calls: renderer.info.render.calls, triangles: renderer.info.render.triangles }),
    postStats: () => ({ frameMs, internalWidth: post.W, internalHeight: post.H, scale: effScale(), taa: post.settings.taa }),
    setRenderScale(s) { userScale = Math.max(0.35, Math.min(1, s)); post.resize(canvasW, canvasH, effScale()); },
    setPostEffects(o) {
      if (o.reset) overrides = {};
      const set = <K extends keyof PostSettings>(k: K, v: PostSettings[K] | undefined) => { if (v !== undefined) overrides[k] = v; };
      set('bloom', o.bloom); set('vignette', o.vignette); set('grain', o.grain); set('aoRadius', o.aoRadius); set('exposureBias', o.exposureBias);
      if (o.toneMapping) { overrides.toneMapping = o.toneMapping; renderer.toneMapping = o.toneMapping === 'agx' ? PostPipeline.toneMappingFor('agx') : ACESFilmicToneMapping; }
      set('ao', amount('ao', o.ao)); set('godRays', amount('godRays', o.godRays)); set('lensFlare', amount('lensFlare', o.lensFlare));
      set('chromatic', amount('chromatic', o.chromatic)); set('dof', amount('dof', o.dof)); set('grade', amount('grade', o.grade));
      set('sharpen', amount('sharpen', o.sharpen)); set('autoExposure', amount('autoExposure', o.autoExposure)); set('motionBlur', amount('motionBlur', o.motionBlur));
      if (o.aa !== undefined) overrides.taa = o.aa === true || o.aa === 'taa';
      post.settings = effective();
    },
    getPostEffects: () => effective(),
    setInteriorFocus(o) { interior = o === null ? null : { distance: o.distance ?? interior?.distance ?? 0.9, range: o.range ?? interior?.range ?? 0.5, strength: o.strength ?? interior?.strength ?? 1 }; },
    setInsideAircraft(v) { inside = v; },
    setDynamicResolution(o) {
      if (!o || o.enabled === false) { dyn = null; if (dynScale !== 1) { dynScale = 1; post.resize(canvasW, canvasH, effScale()); } return; }
      dyn = { opts: { targetMs: o.targetMs ?? 16.7, min: o.min ?? 0.5, max: o.max ?? 1, enabled: true }, state: { scale: dynScale, avgMs: 0, cooldown: 30 } };
    },
    get dynamicScale() { return dynScale; },
    snapAdaptation() { snap = true; },
    setTimeStep(dt) { fixedDt = dt; },
    dispose() {
      post.dispose();
      renderer.dispose();
    },
  };
  void started; void (undefined as unknown as ToneMapping);
  scene.userData.qualityPreset = { shadowMap: preset.shadowMap, clouds: preset.clouds, cascades: preset.cascades, particles: preset.particles };
  resize();
  return handle;
}

const DEFAULT_SUN = { x: 0, y: 1, z: 0 } as unknown as import('three').Vector3;
