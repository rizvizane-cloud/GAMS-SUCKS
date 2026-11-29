/**
 * CASCADED SHADOW MAPS for the key light (sun / moon).
 *
 * Scheme: FOCUS-CENTRED CONCENTRIC cascades. Cascade k covers a square of half-extent R0 * 4^k (light space) around the shared,
 * texel-snapped focus point, all with ONE common orientation and ONE common depth mapping. Because the cascades differ only by a
 * fixed power-of-two-ish scale, the shader needs no per-cascade uniform: it derives cascade k's coordinates from cascade 0's
 * (`vDirectionalShadowCoord[0]`, produced by three's own `directionalShadowMatrix[0]` = `shadow.matrix`) with `(uv - 0.5) / 4^k + 0.5`.
 * That keeps three's built-in lit materials AND every ShaderMaterial that already follows the "key DirectionalLight shadow" pattern
 * (`lights: true`, `#include <shadowmap_pars_fragment>`, `getShadow(directionalShadowMap[0], ...)`) cascaded without any change.
 *
 * Atlas: 2x2 tiles (4 cascades max) in ONE depth texture; tile k = (k % 2, k / 2). Each tile's inner area is inset by 4 texels so
 * PCF taps never cross tiles. The decision "this light is cascaded" and its cascade count travel in `shadow.radius`:
 *   radius = CASCADE_MARK * count + filterRadiusTexels   (three only uses `radius` as the PCF kernel size, so a plain
 * DirectionalLight, spot light etc. are untouched). See shaderPatch.ts for the GLSL.
 *
 * Texel snapping: the focus is snapped, in light space, to the texel grid of the COARSEST cascade. Because the cascade scales are
 * integer powers of the ratio, that grid is also a grid of every finer cascade, so ALL cascades are shimmer-free at once.
 */
import {
  DirectionalLight, Frustum, LightShadow, Matrix4, OrthographicCamera, Vector2, Vector3, Vector4,
} from 'three';

/** three keeps these members internal (untyped); the multi-viewport shadow protocol of WebGLShadowMap relies on them. */
interface ShadowInternals {
  _frameExtents: Vector2; _viewportCount: number; _viewports: Vector4[];
  _updateMatrix(cam: OrthographicCamera, m: Matrix4, f: Frustum, viewport?: Vector4): void;
}
interface CamInternals { _reversedDepth: boolean }

export const CASCADE_RATIO = 4;
export const MAX_CASCADES = 4;
/** shadow.radius = CASCADE_MARK * cascadeCount + filter radius (texels). Must match the GLSL in shaderPatch.ts. */
export const CASCADE_MARK = 100;
/** Texels of padding inside every atlas tile. Must match the GLSL. */
export const TILE_INSET_TEXELS = 4;

// ---------------------------------------------------------------------------------------------------------------------
// Pure helpers (unit-tested in tests/fx.test.ts)
// ---------------------------------------------------------------------------------------------------------------------

/** Half-extents (m) of the cascades: r0, r0*ratio, r0*ratio^2 ... */
export function cascadeRadii(r0: number, count: number, ratio = CASCADE_RATIO): number[] {
  const out: number[] = [];
  for (let i = 0; i < Math.max(1, Math.min(MAX_CASCADES, count)); i++) out.push(r0 * Math.pow(ratio, i));
  return out;
}

/** World size (m) of one shadow texel of a cascade of half-extent `radius` rendered into a tile of `tilePx` texels. */
export function cascadeTexelSize(radius: number, tilePx: number, insetTexels = TILE_INSET_TEXELS): number {
  return (2 * radius) / Math.max(1, tilePx - 2 * insetTexels);
}

/** Snap a light-space coordinate onto a texel grid (round to nearest). */
export function snapToGrid(v: number, texel: number): number {
  return Math.round(v / texel) * texel;
}

/** Encode / decode the "this light is cascaded" marker that travels in `shadow.radius`. */
export function encodeShadowRadius(count: number, filterTexels: number): number {
  return CASCADE_MARK * count + Math.min(CASCADE_MARK - 1, Math.max(0.5, filterTexels));
}
export function decodeShadowRadius(r: number): { count: number; filter: number } {
  const count = Math.floor(r / CASCADE_MARK);
  return { count, filter: r - count * CASCADE_MARK };
}

/** Atlas tile origin (in tile units) of cascade k in the 2x2 atlas. */
export function atlasTile(k: number): [number, number] {
  return [k % 2, Math.floor(k / 2)];
}

export interface CascadePick { cascade: number; fade: number; lit: boolean }
/**
 * CPU twin of the GLSL cascade selection. `m` = max(|u-0.5|, |v-0.5|) in CASCADE-0 tile coordinates (0.5 = the edge of cascade 0).
 * Returns the cascade to sample, the blend weight towards the next one (or towards "lit" past the last cascade) and `lit` when
 * the point is outside every cascade.
 */
export function pickCascade(m: number, count: number, ratio = CASCADE_RATIO, edge = 0.92, fadeStart = 0.78): CascadePick {
  for (let k = 0; k < count; k++) {
    const e = 0.5 * Math.pow(ratio, k);
    if (m < e * edge) {
      const t = Math.min(1, Math.max(0, (m / e - fadeStart) / (edge - fadeStart)));
      return { cascade: k, fade: t * t * (3 - 2 * t), lit: false };
    }
  }
  return { cascade: count - 1, fade: 1, lit: true };
}

/** Light-space basis for a light direction (`toSun` unit, world). x/y span the shadow plane, z points towards the sun. */
export function lightBasis(toSun: Vector3, x = new Vector3(), y = new Vector3(), z = new Vector3()): { x: Vector3; y: Vector3; z: Vector3 } {
  z.copy(toSun).normalize();
  const up = Math.abs(z.y) > 0.99 ? _upAlt : _upY;
  x.crossVectors(up, z).normalize();
  y.crossVectors(z, x).normalize();
  return { x, y, z };
}
const _upY = new Vector3(0, 1, 0), _upAlt = new Vector3(0, 0, 1);

/** Snap `focus` (world) in light space to the coarsest cascade's texel grid; returns the snapped light-space (x, y) and the unsnapped z. */
export function snapFocus(focus: Vector3, basis: { x: Vector3; y: Vector3; z: Vector3 }, texelCoarse: number, out = new Vector3()): Vector3 {
  const lx = focus.dot(basis.x), ly = focus.dot(basis.y), lz = focus.dot(basis.z);
  return out.set(snapToGrid(lx, texelCoarse), snapToGrid(ly, texelCoarse), lz);
}

// ---------------------------------------------------------------------------------------------------------------------
// three.js shadow class
// ---------------------------------------------------------------------------------------------------------------------

const _m4 = new Matrix4();
const _pos = new Vector3();
const _tmpB = { x: new Vector3(), y: new Vector3(), z: new Vector3() };
const _snap = new Vector3();

export class CascadedShadow extends LightShadow<OrthographicCamera> {
  /** Number of cascades actually rendered (1..4). */
  cascadeCount = 4;
  /** Half-extent (m) of cascade 0. */
  baseRadius = 50;
  /** World point the cascades are centred on. */
  readonly focus = new Vector3();
  /** Tile size in texels (the atlas is 2 tiles wide/high). Kept in sync with `mapSize`. */
  filterTexels = 1.6;
  /** Extra metres above the focus that still cast into the cascades (tall objects towards the sun). */
  casterMargin = 700;
  /** Bias in WORLD metres for cascade 0 (scaled x4 per cascade in the shader). */
  worldBias = 0.06;
  /** Depth range in metres of the shared ortho mapping (updated every frame). */
  depthRange = 1000;
  readonly cameras: OrthographicCamera[] = [];
  readonly matrices: Matrix4[] = [];
  readonly frustums: Frustum[] = [];
  /** true when the patched GLSL is active; otherwise behaves as a plain single-map directional shadow. */
  cascadedGlsl = true;

  readonly isDirectionalLightShadow = true;
  private get p(): ShadowInternals { return this as unknown as ShadowInternals; }

  constructor() {
    super(new OrthographicCamera(-5, 5, 5, -5, 0.5, 500));
    this.mapSize.set(2048, 2048);
    this.p._frameExtents.set(2, 2);
    this.p._viewportCount = 4;
    this.p._viewports = [];
    for (let i = 0; i < MAX_CASCADES; i++) {
      this.cameras.push(new OrthographicCamera());
      this.matrices.push(new Matrix4());
      this.frustums.push(new Frustum());
      this.p._viewports.push(new Vector4());
    }
  }

  override getCamera(i = 0): OrthographicCamera { return this.cameras[i]; }
  override getFrustum(i = 0): Frustum { return this.frustums[i]; }
  getMatrix(i = 0): Matrix4 { return this.matrices[i]; }

  /** Radii of the rendered cascades. */
  radii(): number[] { return cascadeRadii(this.baseRadius, this.cascadeCount); }

  override updateMatrices(light: DirectionalLight): void {
    const count = this.cascadedGlsl ? this.cascadeCount : 1;
    this.p._viewportCount = count;
    const tilePx = this.mapSize.x;
    const inset = TILE_INSET_TEXELS / tilePx;
    for (let i = 0; i < MAX_CASCADES; i++) {
      const [tx, ty] = atlasTile(i);
      this.p._viewports[i].set(tx + inset, ty + inset, 1 - 2 * inset, 1 - 2 * inset);
    }
    // direction towards the sun from the light's own position/target (the sky places them along the key direction)
    _pos.setFromMatrixPosition(light.matrixWorld).sub(_tmpB.z.setFromMatrixPosition(light.target.matrixWorld));
    if (_pos.lengthSq() < 1e-8) _pos.set(0, 1, 0);
    const basis = lightBasis(_pos.normalize(), _tmpB.x, _tmpB.y, _tmpB.z);

    const radii = cascadeRadii(this.baseRadius, count);
    const rMax = radii[radii.length - 1];
    const texelCoarse = cascadeTexelSize(rMax, tilePx);
    const c = snapFocus(this.focus, basis, texelCoarse, _snap);
    const top = c.z + rMax + this.casterMargin; // light-space height of the near plane
    const near = 0.5;
    const far = near + (top - (c.z - rMax * 1.0 - 50)) ;
    this.depthRange = far - near;
    // camera position = snapped (x,y) on the light plane, `top` along the light axis
    _pos.set(0, 0, 0).addScaledVector(basis.x, c.x).addScaledVector(basis.y, c.y).addScaledVector(basis.z, top);
    _m4.makeBasis(basis.x, basis.y, basis.z);
    for (let i = 0; i < count; i++) {
      const cam = this.cameras[i];
      cam.position.copy(_pos);
      cam.quaternion.setFromRotationMatrix(_m4);
      cam.left = -radii[i]; cam.right = radii[i]; cam.top = radii[i]; cam.bottom = -radii[i];
      cam.near = near; cam.far = far;
      (cam as unknown as CamInternals)._reversedDepth = (this.camera as unknown as CamInternals)._reversedDepth;
      cam.coordinateSystem = this.camera.coordinateSystem;
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld(true);
      this.p._updateMatrix(cam, i === 0 ? this.matrix : this.matrices[i], this.frustums[i]);
    }
    // keep `this.camera` (used by three for layers and as a fallback) consistent with cascade 0
    this.camera.position.copy(_pos);
    this.camera.updateMatrixWorld();
    // bias travels in normalized depth units; the shader multiplies it by 4^k
    const zUnit = 1 / Math.max(1, this.depthRange);
    this.bias = this.worldBias * zUnit;
    this.radius = this.cascadedGlsl ? encodeShadowRadius(count, this.filterTexels) : 1.5;
  }
}
