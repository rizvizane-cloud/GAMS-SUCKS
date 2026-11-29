/**
 * Post-processing pipeline.
 *
 *   scene -> MSAA half-float HDR target (+ sampleable depth: float reversed-Z, 24-bit, or logarithmic)
 *         -> [AO: half-res horizon search + 2x bilateral blur]
 *         -> resolve (TAA: camera reprojection from depth, variance clip, depth rejection; AO-free history)  -> resolved RT (rgb, a = packed depth)
 *         -> sun probe (1x1, GPU only) -> bloom chain -> god rays (half-res) -> DOF (half-res, interiors) -> exposure meter (1x1)
 *         -> composite (AO, bloom, rays, flare, droplets, chroma, vignette, filmic tone map, grade, grain) -> canvas
 *
 * The canvas keeps its full drawing-buffer size; everything before the composite runs at `internal = canvas * renderScale`,
 * which is what dynamic resolution scaling changes (no canvas re-allocation).
 */
import {
  AdditiveBlending, BufferGeometry, Camera, ClampToEdgeWrapping, DepthFormat, DepthTexture, Float32BufferAttribute, FloatType, HalfFloatType,
  LinearFilter, Matrix4, Mesh, NearestFilter, NoBlending, OrthographicCamera, PerspectiveCamera, RGBAFormat, Scene, ShaderMaterial,
  UnsignedIntType, Vector2, Vector3, Vector4, Color, Quaternion, WebGLRenderTarget, WebGLRenderer, ACESFilmicToneMapping, AgXToneMapping, ToneMapping, IUniform,
} from 'three';
import {
  AO_BLUR_FRAG, AO_FRAG, COMPOSITE_FRAG, DOF_FRAG, DOWN_FRAG, FS_VERT, GODRAYS_FRAG, METER_FRAG, RESOLVE_FRAG, SUNVIS_FRAG, UP_FRAG,
} from './glsl';
import { GradeParams, gradeFor, luma, taaJitter } from './grade';
import type { QualityLevel } from '../renderer';

export interface PostSettings {
  /** bloom strength (0 = off) */
  bloom: number;
  vignette: number;
  grain: number;
  toneMapping: 'filmic' | 'aces' | 'agx';
  /** ambient occlusion strength 0..1.5 (0 = off) */
  ao: number;
  aoRadius: number;
  /** 0..3 : direction x step counts of the horizon search */
  aoQuality: number;
  /** temporal anti-aliasing on top of MSAA */
  taa: boolean;
  godRays: number;
  lensFlare: number;
  chromatic: number;
  /** interior depth of field strength 0..1 (needs setInteriorFocus) */
  dof: number;
  /** colour grade amount 0..1 */
  grade: number;
  sharpen: number;
  /** eye adaptation 0..1 (0 = off) */
  autoExposure: number;
  exposureBias: number;
  /** reserved (camera motion blur); accepted for API stability */
  motionBlur: number;
}

export const POST_PRESETS: Record<QualityLevel, PostSettings> = {
  low: { bloom: 0.10, vignette: 0.26, grain: 0.012, toneMapping: 'filmic', ao: 0, aoRadius: 1.5, aoQuality: 0, taa: true, godRays: 0, lensFlare: 0.7, chromatic: 0.0, dof: 0, grade: 1, sharpen: 0.15, autoExposure: 0, exposureBias: 1, motionBlur: 0 },
  medium: { bloom: 0.10, vignette: 0.28, grain: 0.016, toneMapping: 'filmic', ao: 0.8, aoRadius: 1.6, aoQuality: 1, taa: true, godRays: 0.7, lensFlare: 1, chromatic: 0.0035, dof: 0.8, grade: 1, sharpen: 0.2, autoExposure: 0.6, exposureBias: 1, motionBlur: 0 },
  high: { bloom: 0.11, vignette: 0.28, grain: 0.018, toneMapping: 'filmic', ao: 1.0, aoRadius: 1.8, aoQuality: 2, taa: true, godRays: 1, lensFlare: 1, chromatic: 0.0045, dof: 1, grade: 1, sharpen: 0.22, autoExposure: 0.8, exposureBias: 1, motionBlur: 0 },
  ultra: { bloom: 0.12, vignette: 0.28, grain: 0.018, toneMapping: 'filmic', ao: 1.1, aoRadius: 2.0, aoQuality: 3, taa: true, godRays: 1.1, lensFlare: 1, chromatic: 0.0055, dof: 1, grade: 1, sharpen: 0.25, autoExposure: 1, exposureBias: 1, motionBlur: 0 },
};

/** Per-frame inputs from the sky / weather / application. */
export interface PostFrameInputs {
  dt: number;
  /** base exposure (auto-exposure by sun elevation, from the sky) */
  exposure: number;
  sunDir: Vector3;
  /** luminance of the unobstructed sun disc as the sensor sees it (0 when the sun is below the horizon) */
  sunLum: number;
  sunTint: [number, number, number];
  sunElevDeg: number;
  night: number;
  overcast: number;
  fog: number;
  rain: number;
  /** lightning flash intensity 0..1 */
  flash: number;
  insideAircraft: boolean;
  /** inside a cloud 0..1 (reduces flare/rays) */
  insideCloud: number;
  interior: { distance: number; range: number; strength: number } | null;
}

const AO_DIRS = [0, 4, 6, 8];
const AO_STEPS = [0, 4, 5, 6];

function rt(w: number, h: number, depth: DepthTexture | null, samples = 0): WebGLRenderTarget {
  const t = new WebGLRenderTarget(Math.max(1, w), Math.max(1, h), {
    type: HalfFloatType, format: RGBAFormat, samples, depthBuffer: depth !== null, stencilBuffer: false,
    minFilter: LinearFilter, magFilter: LinearFilter, wrapS: ClampToEdgeWrapping, wrapT: ClampToEdgeWrapping, generateMipmaps: false,
  });
  if (depth) t.depthTexture = depth;
  return t;
}

function fsMat(frag: string, uniforms: Record<string, IUniform>, blend: 'none' | 'add' = 'none', toneMapped = false): ShaderMaterial {
  return new ShaderMaterial({
    vertexShader: FS_VERT, fragmentShader: frag, uniforms, depthTest: false, depthWrite: false, toneMapped,
    blending: blend === 'add' ? AdditiveBlending : NoBlending,
  });
}

const U = <T,>(v: T): IUniform<T> => ({ value: v });

export class PostPipeline {
  settings: PostSettings;
  samples = 4;
  readonly reversed: boolean;
  readonly logDepth: boolean;
  /** canvas drawing-buffer size */
  canvasW = 1; canvasH = 1;
  /** internal (scene) size */
  W = 1; H = 1;
  renderScale = 1;
  frameIndex = 0;
  private renderer: WebGLRenderer;
  private tri = new BufferGeometry();
  private quad: Mesh;
  private quadScene = new Scene();
  private quadCam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);

  private sceneRT: WebGLRenderTarget | null = null;
  private resolved: [WebGLRenderTarget, WebGLRenderTarget] | null = null;
  private aoA: WebGLRenderTarget | null = null;
  private aoB: WebGLRenderTarget | null = null;
  private raysRT: WebGLRenderTarget | null = null;
  private dofRT: WebGLRenderTarget | null = null;
  private mips: WebGLRenderTarget[] = [];
  private sunVis: [WebGLRenderTarget, WebGLRenderTarget] | null = null;
  private expRT: [WebGLRenderTarget, WebGLRenderTarget] | null = null;
  private cur = 0; private sunCur = 0; private expCur = 0;
  private histValid = false;
  private bloomLevels = 5;

  // matrices (doubles)
  private prevP = new Matrix4(); private prevView = new Matrix4(); private prevPos = new Vector3(); private hasPrev = false;
  private reproj = new Matrix4();
  private P0 = new Matrix4();
  private tmpM = new Matrix4();
  private tmpV = new Vector3();
  private tmpV4 = new Vector4();

  // materials
  private aoMat: ShaderMaterial; private aoBlurMat: ShaderMaterial; private resolveMat: ShaderMaterial;
  private downMat: ShaderMaterial; private upMat: ShaderMaterial; private sunMat: ShaderMaterial; private raysMat: ShaderMaterial;
  private dofMat: ShaderMaterial; private meterMat: ShaderMaterial; private compMat: ShaderMaterial;
  private depthInfo = new Vector4(); private tan = new Vector2();
  private wetGlass = 0;
  private time = 0;
  private grade: GradeParams = gradeFor({ sunElevDeg: 30 });
  private gradeSmooth: GradeParams | null = null;
  /** last sun probe inputs (exposed for tests / debugging) */
  lastSunUV = new Vector2(-1, -1);

  constructor(renderer: WebGLRenderer, reversed: boolean, logDepth: boolean, settings: PostSettings) {
    this.renderer = renderer; this.reversed = reversed; this.logDepth = logDepth; this.settings = { ...settings };
    this.tri.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.tri.setAttribute('uv', new Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
    this.quad = new Mesh(this.tri, undefined);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
    const depthU = { uDepthInfo: { value: this.depthInfo }, uTan: { value: this.tan } };
    this.aoMat = fsMat(AO_FRAG, {
      tDepth: U(null), uFullSize: U(new Vector2()), uRadius: U(1.5), uIntensity: U(1), uFrame: U(0), uFadeStart: U(150), uFadeEnd: U(600), uDirs: U(6), uSteps: U(5), ...depthU,
    });
    this.aoBlurMat = fsMat(AO_BLUR_FRAG, { tAO: U(null), uDir: U(new Vector2()) });
    this.resolveMat = fsMat(RESOLVE_FRAG, { tScene: U(null), tDepth: U(null), tHist: U(null), uSize: U(new Vector2()), uReproj: U(this.reproj), uTaa: U(0), uHistValid: U(0), uBlend: U(0.12), ...depthU });
    this.downMat = fsMat(DOWN_FRAG, { tSrc: U(null), uTexel: U(new Vector2()), uFirst: U(0), uThreshold: U(0.9), uExposure: U(1) });
    this.upMat = fsMat(UP_FRAG, { tSrc: U(null), uTexel: U(new Vector2()), uWeight: U(1) }, 'add');
    this.sunMat = fsMat(SUNVIS_FRAG, { tScene: U(null), tPrev: U(null), uSunUV: U(this.lastSunUV), uSunRadius: U(new Vector2()), uSunLum: U(0), uBlend: U(0.2) });
    this.raysMat = fsMat(GODRAYS_FRAG, { tScene: U(null), uSunUV: U(this.lastSunUV), uAspect: U(1), uExposure: U(1), uThreshold: U(0.5), uDecay: U(0.965), uDensity: U(0.95), uFrame: U(0), uSamples: U(32), ...depthU });
    this.dofMat = fsMat(DOF_FRAG, { tScene: U(null), uTexel: U(new Vector2()), uFocus: U(0.9), uRange: U(0.5), uStrength: U(6), ...depthU });
    this.meterMat = fsMat(METER_FRAG, { tScene: U(null), tPrev: U(null), uExposure: U(1), uAdapt: U(0.05), uKey: U(0.22), uLimits: U(new Vector2(0.7, 1.5)), uStrength: U(0.6), uCenterBias: U(new Vector2(4, 0.3)) });
    this.compMat = new ShaderMaterial({
      vertexShader: FS_VERT, fragmentShader: COMPOSITE_FRAG, depthTest: false, depthWrite: false, blending: NoBlending, toneMapped: true,
      uniforms: {
        tScene: U(null), tBloom: U(null), tRays: U(null), tDof: U(null), tAO: U(null), tSunVis: U(null), tExp: U(null),
        uHasBloom: U(0), uHasRays: U(0), uHasDof: U(0), uHasAO: U(0), uHasExp: U(0),
        uBloom: U(0.1), uVignette: U(0.28), uGrain: U(0.018), uChroma: U(0), uSharpen: U(0), uGradeAmt: U(1), uAOAmt: U(1), uRays: U(1), uFlare: U(0),
        uTime: U(0), uAspect: U(1), uExposure: U(1), uSize: U(new Vector2()), uSunUV: U(this.lastSunUV), uSunTint: U(new Vector3(1, 0.9, 0.75)),
        uRaysTint: U(new Vector3(1, 0.9, 0.75)), uFlash: U(0), uToneMode: U(0),
        uGGain: U(new Vector3(1, 1, 1)), uGLift: U(new Vector3()), uGParams: U(new Vector3(1, 1, 1)), uRain: U(0), uDropPhase: U(0),
        uFilmGrainLum: U(1), uMoBlurDummy: U(0), ...depthU,
      },
    });
  }

  // ---- allocation -----------------------------------------------------------------------------------------------------------
  setSamples(n: number) { if (n !== this.samples) { this.samples = n; this.disposeTargets(); } }

  resize(canvasW: number, canvasH: number, scale: number) {
    this.canvasW = canvasW; this.canvasH = canvasH; this.renderScale = scale;
    const W = Math.max(2, Math.round(canvasW * scale)), H = Math.max(2, Math.round(canvasH * scale));
    if (W === this.W && H === this.H && this.sceneRT) return;
    this.W = W; this.H = H;
    this.disposeTargets();
    this.histValid = false;
  }

  private disposeTargets() {
    this.sceneRT?.dispose(); this.sceneRT?.depthTexture?.dispose(); this.sceneRT = null;
    this.resolved?.forEach((r) => r.dispose()); this.resolved = null;
    this.aoA?.dispose(); this.aoB?.dispose(); this.aoA = this.aoB = null;
    this.raysRT?.dispose(); this.raysRT = null;
    this.dofRT?.dispose(); this.dofRT = null;
    this.mips.forEach((m) => m.dispose()); this.mips = [];
    this.histValid = false;
  }

  private ensureTargets() {
    const s = this.settings;
    if (!this.sceneRT) {
      const dt = new DepthTexture(this.W, this.H, this.reversed ? FloatType : UnsignedIntType);
      dt.format = DepthFormat; dt.minFilter = NearestFilter; dt.magFilter = NearestFilter;
      const t = rt(this.W, this.H, dt, this.samples);
      this.sceneRT = t;
    }
    if (!this.resolved) this.resolved = [rt(this.W, this.H, null), rt(this.W, this.H, null)];
    const hw = Math.max(1, this.W >> 1), hh = Math.max(1, this.H >> 1);
    if (s.ao > 0 && !this.aoA) { this.aoA = rt(hw, hh, null); this.aoB = rt(hw, hh, null); this.aoA.texture.minFilter = this.aoA.texture.magFilter = NearestFilter; this.aoB!.texture.minFilter = this.aoB!.texture.magFilter = NearestFilter; }
    if (s.godRays > 0 && !this.raysRT) this.raysRT = rt(hw, hh, null);
    if (s.dof > 0 && !this.dofRT) this.dofRT = rt(hw, hh, null);
    if (s.bloom > 0 && this.mips.length !== this.bloomLevels) {
      this.mips.forEach((m) => m.dispose()); this.mips = [];
      let w = hw, h = hh;
      for (let i = 0; i < this.bloomLevels; i++) { this.mips.push(rt(w, h, null)); w = Math.max(1, w >> 1); h = Math.max(1, h >> 1); }
    }
    if (!this.sunVis) {
      this.sunVis = [rt(1, 1, null), rt(1, 1, null)];
      this.expRT = [rt(1, 1, null), rt(1, 1, null)];
      // initial values: sun visibility 0, exposure multiplier 1
      for (const t of this.expRT) this.clearTo(t, 1, 0, 0, 1);
      for (const t of this.sunVis) this.clearTo(t, 0, 0, 0, 1);
    }
  }

  private clearTo(t: WebGLRenderTarget, r: number, g: number, b: number, a: number) {
    const R = this.renderer; const prev = R.getRenderTarget();
    const old = R.getClearColor(this.tmpColor).clone(); const pa = R.getClearAlpha();
    R.setClearColor(this.tmpColor.setRGB(r, g, b), a);
    R.setRenderTarget(t); R.clear(true, false, false);
    R.setClearColor(old, pa); R.setRenderTarget(prev);
  }
  private tmpColor = new Color();
  private tmpQ = new Quaternion();
  private tmpS = new Vector3();

  setBloomLevels(n: number) { if (n !== this.bloomLevels) { this.bloomLevels = n; this.mips.forEach((m) => m.dispose()); this.mips = []; } }

  /** Force the temporal history to be discarded on the next frame (camera cut, teleport, resolution change). */
  resetHistory() { this.histValid = false; this.hasPrev = false; }

  private pass(mat: ShaderMaterial, target: WebGLRenderTarget | null, clear = false) {
    this.quad.material = mat;
    const R = this.renderer;
    R.setRenderTarget(target);
    R.autoClear = clear;
    R.render(this.quadScene, this.quadCam);
    R.autoClear = true;
  }

  // ---- the frame ------------------------------------------------------------------------------------------------------------
  render(scene: Scene, camera: Camera, fi: PostFrameInputs, toneMapping: ToneMapping) {
    const R = this.renderer;
    const s = this.settings;
    this.ensureTargets();
    this.time += fi.dt;
    const pc = camera as PerspectiveCamera;
    const isPersp = (pc as PerspectiveCamera).isPerspectiveCamera === true;
    const W = this.W, H = this.H;

    // projection bookkeeping (unjittered) + sub-pixel jitter
    camera.updateMatrixWorld();
    if (this.reversed && (camera as unknown as { _reversedDepth: boolean })._reversedDepth !== true) {
      // three switches the camera to its reversed projection lazily on the first draw: do it now so the snapshot below is the real one
      (camera as unknown as { _reversedDepth: boolean })._reversedDepth = true;
      (camera as PerspectiveCamera).updateProjectionMatrix();
    }
    this.P0.copy(camera.projectionMatrix);
    const pe = this.P0.elements;
    this.depthInfo.set(pe[10], pe[14], this.reversed ? 1 : this.logDepth ? 2 : 0, Math.log2((isPersp ? pc.far : 4e5) + 1));
    this.tan.set(1 / pe[0], 1 / pe[5]);
    const useTaa = s.taa && isPersp;
    let jx = 0, jy = 0;
    if (useTaa) {
      const j = taaJitter(this.frameIndex);
      jx = j[0]; jy = j[1];
      const e = camera.projectionMatrix.elements;
      e[8] += jx * 2 / W; e[9] += jy * 2 / H;
    }
    R.setRenderTarget(this.sceneRT);
    R.clear();
    R.render(scene, camera);
    if (useTaa) { const e = camera.projectionMatrix.elements; e[8] -= jx * 2 / W; e[9] -= jy * 2 / H; }

    // reprojection matrix: current view space -> previous clip space, computed in double precision
    camera.matrixWorld.decompose(this.tmpV, this.tmpQ, this.tmpS);
    const camPos = this.tmpV;
    if (this.hasPrev && camPos.distanceTo(this.prevPos) > 800) this.histValid = false;
    const view = camera.matrixWorldInverse;
    this.reproj.multiplyMatrices(this.prevP, this.tmpM.multiplyMatrices(this.prevView, camera.matrixWorld));

    const depthTex = this.sceneRT!.depthTexture!;
    const hw = this.mips.length ? this.mips[0].width : Math.max(1, W >> 1), hh = Math.max(1, H >> 1);
    const frame = this.frameIndex;

    // ---- AO ----
    let aoTex: WebGLRenderTarget | null = null;
    if (s.ao > 0 && this.aoA && this.aoB && isPersp) {
      const m = this.aoMat.uniforms;
      m.tDepth.value = depthTex; (m.uFullSize.value as Vector2).set(W, H);
      m.uRadius.value = s.aoRadius; m.uIntensity.value = s.ao; m.uFrame.value = frame % 64;
      m.uDirs.value = AO_DIRS[Math.min(3, Math.max(1, s.aoQuality))]; m.uSteps.value = AO_STEPS[Math.min(3, Math.max(1, s.aoQuality))];
      this.pass(this.aoMat, this.aoA);
      const b = this.aoBlurMat.uniforms;
      b.tAO.value = this.aoA.texture; (b.uDir.value as Vector2).set(1 / this.aoA.width, 0); this.pass(this.aoBlurMat, this.aoB);
      b.tAO.value = this.aoB.texture; (b.uDir.value as Vector2).set(0, 1 / this.aoA.height); this.pass(this.aoBlurMat, this.aoA);
      aoTex = this.aoA;
    }

    // ---- resolve / TAA ----
    const res = this.resolved!;
    const dst = res[this.cur], hist = res[1 - this.cur];
    {
      const m = this.resolveMat.uniforms;
      m.tScene.value = this.sceneRT!.texture; m.tDepth.value = depthTex; m.tHist.value = hist.texture;
      (m.uSize.value as Vector2).set(W, H);
      m.uTaa.value = useTaa ? 1 : 0; m.uHistValid.value = this.histValid && this.hasPrev ? 1 : 0;
      m.uBlend.value = this.renderScale < 0.99 ? 0.16 : 0.12;
      this.pass(this.resolveMat, dst);
    }
    const color = dst.texture;

    // ---- sun probe / projection of the sun to the screen ----
    const sunDirView = this.tmpV4.set(fi.sunDir.x, fi.sunDir.y, fi.sunDir.z, 0).applyMatrix4(view);
    const facing = -sunDirView.z;                                           // > 0: the sun is in front of the camera
    let sunU = -1, sunV = -1; let onScreenFade = 0;
    if (isPersp && facing > 0.02) {
      const nx = (sunDirView.x * pe[0]) / facing, ny = (sunDirView.y * pe[5]) / facing;
      sunU = nx * 0.5 + 0.5; sunV = ny * 0.5 + 0.5;
      const edge = Math.max(Math.abs(nx), Math.abs(ny));
      onScreenFade = 1 - Math.min(1, Math.max(0, (edge - 1.0) / 0.35));      // fades over the 35 % beyond the frame edge
    }
    this.lastSunUV.set(sunU, sunV);
    const sunLum = fi.sunLum * (1 - fi.insideCloud);
    const wantFlare = s.lensFlare > 0 && sunLum > 0.5 && facing > 0.02;
    if (wantFlare && this.sunVis) {
      const pv = this.sunVis[this.sunCur ^ 1];
      const m = this.sunMat.uniforms;
      m.tScene.value = color; m.tPrev.value = this.sunVis[this.sunCur].texture;
      const rUv = 0.00465 * pe[5] * 0.5;                                      // sun angular radius -> v extent (uv = ndc * 0.5)
      (m.uSunRadius.value as Vector2).set(rUv * H / W, rUv);
      m.uSunLum.value = sunLum; m.uBlend.value = Math.min(1, 6 * fi.dt + 0.05);
      this.pass(this.sunMat, pv);
      this.sunCur ^= 1;
    } else if (this.sunVis) {
      // fade the stored visibility out so the flare does not linger
      const m = this.sunMat.uniforms;
      m.tScene.value = color; m.tPrev.value = this.sunVis[this.sunCur].texture;
      m.uSunLum.value = 0; m.uBlend.value = 0.4;
      (m.uSunRadius.value as Vector2).set(0.01, 0.01);
      this.lastSunUV.set(-1, -1);
      const pv = this.sunVis[this.sunCur ^ 1];
      this.pass(this.sunMat, pv); this.sunCur ^= 1;
      this.lastSunUV.set(sunU, sunV);
    }

    // ---- bloom ----
    let bloomTex = null;
    if (s.bloom > 0 && this.mips.length) {
      const d = this.downMat.uniforms;
      d.uExposure.value = fi.exposure; d.uThreshold.value = 0.9;
      let src: WebGLRenderTarget = dst;
      for (let i = 0; i < this.mips.length; i++) {
        d.tSrc.value = src.texture; (d.uTexel.value as Vector2).set(1 / src.width, 1 / src.height); d.uFirst.value = i === 0 ? 1 : 0;
        this.pass(this.downMat, this.mips[i], true); src = this.mips[i];
      }
      const u = this.upMat.uniforms;
      for (let i = this.mips.length - 1; i > 0; i--) {
        u.tSrc.value = this.mips[i].texture; (u.uTexel.value as Vector2).set(1 / this.mips[i].width, 1 / this.mips[i].height);
        u.uWeight.value = 1.0; this.pass(this.upMat, this.mips[i - 1], false);
      }
      bloomTex = this.mips[0].texture;
    }

    // ---- god rays ----
    let raysTex = null;
    const raysAmt = s.godRays * Math.min(1, Math.max(0, (facing - 0.02) / 0.35)) * (1 - fi.insideCloud) * Math.min(1, Math.max(0, fi.sunElevDeg / 3 + 0.3)) * (1 - 0.6 * fi.fog);
    if (raysAmt > 0.01 && this.raysRT && isPersp && sunLum > 0) {
      const m = this.raysMat.uniforms;
      m.tScene.value = color; (m.uSunUV.value as Vector2).set(sunU, sunV);
      m.uAspect.value = W / H; m.uExposure.value = fi.exposure; m.uFrame.value = frame % 64;
      m.uThreshold.value = 0.55; m.uSamples.value = s.aoQuality >= 3 ? 56 : s.aoQuality >= 2 ? 40 : 28;
      this.pass(this.raysMat, this.raysRT);
      raysTex = this.raysRT.texture;
    }

    // ---- depth of field (interior only) ----
    let dofTex = null;
    if (s.dof > 0 && fi.interior && this.dofRT && isPersp) {
      const m = this.dofMat.uniforms;
      m.tScene.value = color; (m.uTexel.value as Vector2).set(1 / W, 1 / H);
      m.uFocus.value = fi.interior.distance; m.uRange.value = fi.interior.range;
      m.uStrength.value = 7 * fi.interior.strength * s.dof * (H / 1080) * 1.5 + 0.0001;
      this.pass(this.dofMat, this.dofRT);
      dofTex = this.dofRT.texture;
    }

    // ---- auto exposure ----
    let expTex = null;
    if (s.autoExposure > 0 && this.expRT) {
      const m = this.meterMat.uniforms;
      m.tScene.value = color; m.tPrev.value = this.expRT[this.expCur].texture;
      m.uExposure.value = fi.exposure;
      m.uAdapt.value = this.snapNext ? 1 : 1 - Math.exp(-(fi.insideAircraft ? 2.2 : 1.1) * fi.dt);
      m.uStrength.value = 0.55 * s.autoExposure;
      (m.uLimits.value as Vector2).set(fi.insideAircraft ? 0.65 : 0.8, fi.insideAircraft ? 2.4 : 1.45);
      m.uKey.value = fi.night > 0.5 ? 0.12 : 0.2;
      (m.uCenterBias.value as Vector2).set(fi.insideAircraft ? 2.0 : 4.0, 0.3);
      const dstE = this.expRT[this.expCur ^ 1];
      this.pass(this.meterMat, dstE); this.expCur ^= 1;
      expTex = this.expRT[this.expCur].texture;
    }

    // ---- grade (smoothed so time-of-day changes never pop) ----
    const target = gradeFor({ sunElevDeg: fi.sunElevDeg, overcast: fi.overcast, fog: fi.fog, rain: fi.rain });
    this.gradeSmooth = this.gradeSmooth && !this.snapNext ? lerpGrade(this.gradeSmooth, target, 1 - Math.exp(-2.5 * fi.dt)) : target;
    this.grade = this.gradeSmooth;

    // ---- composite ----
    {
      const c = this.compMat.uniforms;
      c.tScene.value = color; c.tBloom.value = bloomTex; c.tRays.value = raysTex; c.tDof.value = dofTex; c.tAO.value = aoTex?.texture ?? null;
      c.tSunVis.value = this.sunVis![this.sunCur].texture; c.tExp.value = expTex;
      c.uHasBloom.value = bloomTex ? 1 : 0; c.uHasRays.value = raysTex ? 1 : 0; c.uHasDof.value = dofTex ? 1 : 0; c.uHasAO.value = aoTex ? 1 : 0; c.uHasExp.value = expTex ? 1 : 0;
      c.uBloom.value = bloomTex ? s.bloom : 0;
      c.uVignette.value = s.vignette; c.uGrain.value = s.grain; c.uChroma.value = s.chromatic;
      c.uSharpen.value = useTaa ? s.sharpen : s.sharpen * 0.4; c.uGradeAmt.value = s.grade; c.uAOAmt.value = s.ao > 0 ? Math.min(1, s.ao) : 0;
      c.uRays.value = raysAmt * 0.9;
      c.uFlare.value = wantFlare ? s.lensFlare * onScreenFade : 0;
      c.uTime.value = this.time; c.uAspect.value = this.canvasW / this.canvasH; c.uExposure.value = fi.exposure * s.exposureBias;
      (c.uSize.value as Vector2).set(W, H);
      (c.uSunTint.value as Vector3).set(fi.sunTint[0], fi.sunTint[1], fi.sunTint[2]);
      (c.uRaysTint.value as Vector3).set(fi.sunTint[0], fi.sunTint[1], fi.sunTint[2]);
      c.uFlash.value = fi.flash * 0.35;
      c.uToneMode.value = s.toneMapping === 'filmic' ? 0 : 1;
      const g = this.grade;
      (c.uGGain.value as Vector3).set(g.gain[0], g.gain[1], g.gain[2]); (c.uGLift.value as Vector3).set(g.lift[0], g.lift[1], g.lift[2]);
      (c.uGParams.value as Vector3).set(g.gamma, g.saturation, g.contrast);
      // windscreen: droplets build up while it rains and the camera is inside, dry out when not
      const target = fi.insideAircraft ? fi.rain : 0;
      this.wetGlass += (target - this.wetGlass) * (1 - Math.exp(-(target > this.wetGlass ? 0.5 : 0.25) * fi.dt));
      c.uRain.value = this.wetGlass > 0.01 ? this.wetGlass : 0; c.uDropPhase.value = this.time;
      R.toneMapping = toneMapping;
      this.pass(this.compMat, null, true);
    }

    // ---- history ----
    this.cur ^= 1;
    this.prevP.copy(this.P0); this.prevView.copy(view); this.prevPos.copy(camPos); this.hasPrev = true;
    this.histValid = useTaa;
    this.frameIndex++;
    this.snapNext = false;
    void hw; void hh;
  }

  /** Shadow-filter noise offset to advance each frame (temporal accumulation of the IGN pattern). */
  noiseOffset(): [number, number] {
    const f = this.frameIndex;
    return [(f * 0.7548776662) % 1 * 64, (f * 0.5698402909) % 1 * 64];
  }

  dispose() {
    this.disposeTargets();
    this.sunVis?.forEach((t) => t.dispose()); this.expRT?.forEach((t) => t.dispose());
    for (const m of [this.aoMat, this.aoBlurMat, this.resolveMat, this.downMat, this.upMat, this.sunMat, this.raysMat, this.dofMat, this.meterMat, this.compMat]) m.dispose();
    this.tri.dispose();
  }

  private snapNext = false;
  /** Skip eye-adaptation / grade smoothing on the next frame. */
  snapAdaptation() { this.snapNext = true; }

  /** Current effective grade (for tests / debug UIs). */
  currentGrade(): GradeParams { return this.grade; }
  get sceneTarget(): WebGLRenderTarget | null { return this.sceneRT; }
  toneName(): string { return this.settings.toneMapping; }
  static toneMappingFor(name: PostSettings['toneMapping']): ToneMapping { return (name === 'agx' ? AgXToneMapping : ACESFilmicToneMapping) as ToneMapping; }
  lumaOf(c: [number, number, number]) { return luma(c); }
}

function lerpGrade(a: GradeParams, b: GradeParams, t: number): GradeParams {
  const m = (x: number, y: number) => x + (y - x) * t;
  return {
    gain: [m(a.gain[0], b.gain[0]), m(a.gain[1], b.gain[1]), m(a.gain[2], b.gain[2])],
    lift: [m(a.lift[0], b.lift[0]), m(a.lift[1], b.lift[1]), m(a.lift[2], b.lift[2])],
    gamma: m(a.gamma, b.gamma), saturation: m(a.saturation, b.saturation), contrast: m(a.contrast, b.contrast),
  };
}
