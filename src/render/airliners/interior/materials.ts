/**
 * Interior materials + lighting model for the airliner cabins / flight decks.
 *
 * The scene's sun / sky lights shine on the interior meshes like on anything else (the opaque interior shell casts shadows,
 * so sun only enters through the window openings), but because a cabin is a closed box the INDIRECT (sky/environment)
 * contribution is scaled down and replaced by a display-referred "cabin fill" that follows the cabin-light level and is
 * exposure-compensated (the renderer auto-exposes up to 38x at night; our lamps must not become blinding with it).
 * Emissive things (screens, annunciators, light strips, labels) are MeshBasic materials with a per-frame gain = base / exposure.
 */
import {
  CanvasTexture, Color, DoubleSide, FrontSide, Material, type Side, MeshBasicMaterial, MeshStandardMaterial, RepeatWrapping, SRGBColorSpace, Texture, Vector2,
  type WebGLProgramParametersWithUniforms,
} from 'three';

export type EmissiveKind = 'screen' | 'panel' | 'cabin' | 'floor' | 'label' | 'sign';

interface Emissive { gain: { value: number }; base: number; kind: EmissiveKind; mat: MeshBasicMaterial }

export class InteriorLighting {
  readonly direct = { value: 1 };
  readonly indirect = { value: 0.3 };
  readonly fill = { value: new Color(1, 0.96, 0.9) };
  readonly yRange = { value: new Vector2(-0.5, 1.7) };
  /** 0..1 cabin-light level (1 = full lights). */
  level = 0.8;
  manual = false;
  /** 0 = day .. 1 = night (from renderState). */
  night = 0;
  private emissives: Emissive[] = [];
  private materials: Material[] = [];
  private textures: Texture[] = [];

  constructor(floorY: number, ceilY: number) { this.yRange.value.set(floorY, ceilY); }

  track<T extends Material>(m: T): T { this.materials.push(m); return m; }
  trackTexture<T extends Texture>(t: T): T { this.textures.push(t); return t; }

  /** Standard (PBR) interior material with the interior-lighting patch. */
  standard(o: { color?: number; roughness?: number; metalness?: number; vertexColors?: boolean; map?: Texture | null; side?: Side; envMapIntensity?: number; flat?: boolean } = {}): MeshStandardMaterial {
    const m = new MeshStandardMaterial({
      color: o.color ?? 0xffffff, roughness: o.roughness ?? 0.7, metalness: o.metalness ?? 0, vertexColors: o.vertexColors ?? true,
      map: o.map ?? null, side: o.side ?? FrontSide, envMapIntensity: o.envMapIntensity ?? 0.6, flatShading: o.flat ?? false,
    });
    const L = this;
    m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
      shader.uniforms.uIntDirect = L.direct;
      shader.uniforms.uIntIndirect = L.indirect;
      shader.uniforms.uIntFill = L.fill;
      shader.uniforms.uIntY = L.yRange;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vIntP;\nvarying vec3 vIntN;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          vec3 intP = transformed;
          #ifdef USE_INSTANCING
            intP = (instanceMatrix * vec4(intP, 1.0)).xyz;
          #endif
          vIntP = intP; vIntN = normal;`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vIntP;\nvarying vec3 vIntN;\nuniform float uIntDirect;\nuniform float uIntIndirect;\nuniform vec3 uIntFill;\nuniform vec2 uIntY;')
        .replace('#include <aomap_fragment>', `
          {
            float intH = smoothstep(uIntY.x, uIntY.y, vIntP.y);
            float intShape = mix(0.58, 1.12, intH) * (0.86 + 0.14 * normalize(vIntN).y);
            reflectedLight.directDiffuse *= uIntDirect;
            reflectedLight.directSpecular *= uIntDirect;
            reflectedLight.indirectDiffuse = reflectedLight.indirectDiffuse * uIntIndirect + diffuseColor.rgb * uIntFill * intShape;
            reflectedLight.indirectSpecular *= uIntIndirect;
          }
          #include <aomap_fragment>`);
    };
    m.customProgramCacheKey = () => 'interior-std-v1';
    return this.track(m);
  }

  /** Self-lit material whose brightness is exposure-compensated and driven by `kind`. */
  emissive(o: { color?: number; base: number; kind: EmissiveKind; vertexColors?: boolean; map?: Texture | null; alphaTest?: number; side?: Side }): MeshBasicMaterial {
    const m = new MeshBasicMaterial({ color: o.color ?? 0xffffff, vertexColors: o.vertexColors ?? false, map: o.map ?? null, toneMapped: false, side: o.side ?? FrontSide, fog: false });
    if (o.alphaTest) m.alphaTest = o.alphaTest;
    const gain = { value: o.base };
    m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
      shader.uniforms.uIntGain = gain;
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uIntGain;')
        .replace('#include <opaque_fragment>', 'outgoingLight *= uIntGain;\n#include <opaque_fragment>');
    };
    m.customProgramCacheKey = () => 'interior-emissive-v1';
    this.emissives.push({ gain, base: o.base, kind: o.kind, mat: m });
    return this.track(m);
  }

  /** Faint reflective glass laid over screens: Fresnel-driven alpha so it is invisible head-on and mirror-like at grazing angles. */
  glass(): MeshStandardMaterial {
    const m = new MeshStandardMaterial({ color: 0x0a1210, roughness: 0.04, metalness: 0, transparent: true, opacity: 0.2, depthWrite: false, side: DoubleSide, envMapIntensity: 1.2 });
    m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `float gFres = pow(1.0 - abs(dot(normalize(vViewPosition), normal)), 3.0);
         diffuseColor.a = mix(0.05, 0.7, gFres);
         #include <opaque_fragment>`,
      );
    };
    m.customProgramCacheKey = () => 'interior-glass-v1';
    m.polygonOffset = true; m.polygonOffsetFactor = -2; m.polygonOffsetUnits = -2;
    return this.track(m);
  }

  setLevel(level: number) { this.level = Math.min(1, Math.max(0, level)); this.manual = true; }

  /** Per-frame update: recompute exposure-compensated gains. */
  apply(exposure: number, night: number) {
    this.night = night;
    const invExp = 1 / Math.min(40, Math.max(0.05, exposure));
    const lvl = this.manual ? this.level : this.level * (1 - 0.75 * night);
    const lamp = 0.24 + 0.42 * lvl;                // display-referred ambient from the cabin lamps
    this.fill.value.setRGB(1.0, 0.955, 0.88).multiplyScalar(lamp * invExp);
    // instrument / panel flood lighting comes up as the cabin lights go down (day = lights up = panel lamps barely needed)
    const flood = 0.55 + 0.45 * (1 - lvl);
    for (const e of this.emissives) {
      let g = 1;
      switch (e.kind) {
        case 'screen': g = invExp; break;
        case 'panel': g = flood * invExp; break;
        case 'label': g = (0.45 + 0.35 * (1 - lvl)) * invExp; break;
        case 'cabin': g = lvl * invExp; break;
        case 'floor': g = (0.25 + 0.75 * (1 - lvl)) * invExp; break;
        case 'sign': g = (0.7 + 0.3 * (1 - lvl)) * invExp; break;
      }
      e.gain.value = e.base * g;
    }
  }

  dispose() { this.materials.forEach((m) => m.dispose()); this.textures.forEach((t) => t.dispose()); }
}

// ---------------------------------------------------------------------------------------------------------------------
// Procedural textures (canvas; skipped when no DOM is available, e.g. in unit tests)
// ---------------------------------------------------------------------------------------------------------------------
export const hasDOM = () => typeof document !== 'undefined' && typeof document.createElement === 'function';

/** Subtle woven carpet: tiled, 1 tile = 0.5 m. */
export function carpetTexture(): CanvasTexture | null {
  if (!hasDOM()) return null;
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d'); if (!g) return null;
  g.fillStyle = '#8b8f99'; g.fillRect(0, 0, 128, 128);
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 900; i++) { const v = 120 + rnd() * 60; g.fillStyle = `rgb(${v},${v},${v + 8})`; g.fillRect(rnd() * 128, rnd() * 128, 2, 2); }
  g.strokeStyle = 'rgba(40,44,60,0.55)'; g.lineWidth = 3;
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
    const cx = 64 + i * 128, cy = 64 + j * 128;
    g.beginPath(); g.moveTo(cx, cy - 40); g.lineTo(cx + 40, cy); g.lineTo(cx, cy + 40); g.lineTo(cx - 40, cy); g.closePath(); g.stroke();
  }
  g.strokeStyle = 'rgba(40,44,60,0.35)'; g.lineWidth = 2;
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
    const cx = 64 + i * 128, cy = 64 + j * 128;
    g.beginPath(); g.moveTo(cx, cy - 18); g.lineTo(cx + 18, cy); g.lineTo(cx, cy + 18); g.lineTo(cx - 18, cy); g.closePath(); g.stroke();
  }
  const t = new CanvasTexture(c); t.wrapS = t.wrapT = RepeatWrapping; t.colorSpace = SRGBColorSpace; t.anisotropy = 4;
  return t;
}
