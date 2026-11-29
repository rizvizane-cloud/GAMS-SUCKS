/**
 * Global shader integration (installed once by createRenderer):
 *
 *  1. SHADOW RECEIVER CONTRACT  -  cascaded sun shadows, see shadows.ts. Cascades are carried by the key DirectionalLight, so:
 *       - three's built-in lit materials (MeshStandard/Physical/Lambert/Phong) with `receiveShadow = true` get them automatically;
 *       - a custom ShaderMaterial gets them when it follows the usual pattern, which the world module already does:
 *           uniforms: UniformsUtils.merge([UniformsLib.lights, ...]),  `lights: true`
 *           vertex:   #include <shadowmap_pars_vertex>      and, after computing the world position `wp` (vec4) and normal:
 *                     vDirectionalShadowCoord[0] = directionalShadowMatrix[0] * (wp + vec4(worldNormal * directionalLightShadows[0].shadowNormalBias, 0.0));
 *           fragment: #include <packing>  #include <shadowmap_pars_fragment>   then
 *                     float s = getShadow(directionalShadowMap[0], directionalLightShadows[0].shadowMapSize, directionalLightShadows[0].shadowIntensity,
 *                                         directionalLightShadows[0].shadowBias, directionalLightShadows[0].shadowRadius, vDirectionalShadowCoord[0]);
 *           (guard with `#if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0`).  `getShadow` returns 1 = lit .. 0 = shadowed and is
 *           cascade-aware, receiver-plane biased and soft. `scene.userData.registerShadowReceiver(material)` makes a ShaderMaterial
 *           light-aware (adds the missing light uniforms, sets `lights = true`) and tags it; call it for every custom receiver.
 *           The ready-made snippets are also exported (`SHADOW_RECEIVER_*`) and available as `#include <os_shadow_receiver_*>`.
 *
 *  2. HEIGHT FOG / AERIAL PERSPECTIVE  -  `fog_*` chunks are replaced: FogExp2 now integrates an exponential height profile along the view
 *     ray (thin air aloft), adds an optional ground-fog bank and a sun-side forward-scatter glow. Every material that includes the
 *     standard fog chunks (all three built-ins and the world's ShaderMaterials) picks it up. Extra uniforms (`osFogA/B/Sun`, `osSunDirW`)
 *     are injected into every program through a Material.onBeforeCompile hook, defaults make it identical to plain FogExp2.
 *
 *  3. WETNESS  -  `scene.userData.wetness` is a shared `{ value: 0..1 }` uniform object (== uniform `osWet`). Custom shaders read it with
 *     `uniforms.uWet = scene.userData.wetness`. For MeshStandard/Physical call `scene.userData.registerWetSurface(material)` to darken and
 *     gloss up upward-facing surfaces when it rains.
 *
 * All GLSL here is original; the chunk edits are string patches of three's own chunks and fail soft (a warning, plain three behaviour).
 */
import {
  Color, Material, ShaderChunk, ShaderMaterial, UniformsLib, Vector3, Vector4, IUniform,
} from 'three';
import { CASCADE_MARK, TILE_INSET_TEXELS } from './shadows';

/** Uniform objects shared by every program (by reference). Written each frame by the renderer / sky / weather. */
export const osUniforms: Record<string, IUniform> = {
  /** x: ref height (m MSL), y: height falloff (1/m), z: unused, w: unused */
  osFogA: { value: new Vector4(0, 0, 0, 0) },
  /** x: bank density (1/m), y: bank height falloff (1/m), z: bank base height (m MSL), w: bank brightness */
  osFogB: { value: new Vector4(0, 1 / 60, 0, 1) },
  /** rgb: in-scatter glow colour towards the key light (HDR), a: forward lobe sharpness exponent */
  osFogSun: { value: new Vector4(0, 0, 0, 6) },
  /** towards the key light, world space */
  osSunDirW: { value: new Vector3(0, 1, 0) },
  /** x: shadow PCF taps (0 -> 8), y,z: per-frame noise offset (temporal accumulation), w: reserved */
  osShadowParams: { value: new Vector4(8, 0, 0, 0) },
  /** global wetness 0..1 (same object as scene.userData.wetness) */
  osWet: { value: 0 },
};

let installed = false;

const SHADOW_RECEIVER_FRAG_SRC = /* glsl */ `
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
  #include <packing>
#endif
#include <shadowmap_pars_fragment>
float osSunShadow(){
  #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
    DirectionalLightShadow dls = directionalLightShadows[ 0 ];
    return getShadow( directionalShadowMap[ 0 ], dls.shadowMapSize, dls.shadowIntensity, dls.shadowBias, dls.shadowRadius, vDirectionalShadowCoord[ 0 ] );
  #else
    return 1.0;
  #endif
}
`;
const SHADOW_RECEIVER_VERT_PARS_SRC = /* glsl */ `#include <shadowmap_pars_vertex>`;
const SHADOW_RECEIVER_VERT_SRC = /* glsl */ `
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
  {
    vec3 osSn = normalize( mat3( modelMatrix ) * normal );
    vDirectionalShadowCoord[ 0 ] = directionalShadowMatrix[ 0 ] * ( wp + vec4( osSn * directionalLightShadows[ 0 ].shadowNormalBias, 0.0 ) );
  }
#endif
`;
/** Ready-made GLSL for custom receivers (needs `vec4 wp` = world-space position and the `normal` attribute in scope in the vertex shader). */
export const SHADOW_RECEIVER_FRAG = SHADOW_RECEIVER_FRAG_SRC;
export const SHADOW_RECEIVER_VERT_PARS = SHADOW_RECEIVER_VERT_PARS_SRC;
export const SHADOW_RECEIVER_VERT = SHADOW_RECEIVER_VERT_SRC;

// ---------------------------------------------------------------------------------------------------------------------
// chunk patches
// ---------------------------------------------------------------------------------------------------------------------

const f1 = (v: number) => v.toFixed(1);

function cascadedGetShadowGLSL(): string {
  return /* glsl */ `
	// ---- Open Skies cascaded sun shadow (src/render/shadows.ts): 2x2 atlas, concentric cascades with ratio 4 ----
	uniform vec4 osShadowParams;
	float osCsmTile( sampler2DShadow sm, vec2 atlasSize, int k, vec3 c0, vec2 grad, float bias, float filt, float phi, int taps ) {
		float sc = k == 0 ? 1.0 : ( k == 1 ? 4.0 : ( k == 2 ? 16.0 : 64.0 ) );
		vec2 uv = ( c0.xy - 0.5 ) / sc + 0.5;
		float tilePx = atlasSize.x * 0.5;
		float inset = ${f1(TILE_INSET_TEXELS)} / tilePx;
		vec2 tile = vec2( float( k - ( k / 2 ) * 2 ), float( k / 2 ) );
		vec2 origin = ( tile + inset ) * 0.5;
		float inner = ( 1.0 - 2.0 * inset ) * 0.5;
		vec2 a = origin + uv * inner;
		float texel = 1.0 / atlasSize.x;
		float b = max( bias * sc, 1e-7 );
		float lit = 0.0;
		for ( int i = 0; i < 16; i ++ ) {
			if ( i >= taps ) break;
			vec2 o = vogelDiskSample( i, taps, phi ) * filt;
			vec2 duv0 = o * texel / inner * sc;
			float dz = clamp( dot( grad, duv0 ), - 16.0 * b, 16.0 * b );
			float z = c0.z + dz;
			#ifdef USE_REVERSED_DEPTH_BUFFER
				z -= b;
			#else
				z += b;
			#endif
			lit += texture( sm, vec3( a + o * texel, z ) );
		}
		return lit / float( taps );
	}
	float getShadow( sampler2DShadow shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {
		if ( shadowRadius < ${f1(CASCADE_MARK)} ) return getShadowPlain( shadowMap, shadowMapSize, shadowIntensity, shadowBias, shadowRadius, shadowCoord );
		int count = int( floor( shadowRadius / ${f1(CASCADE_MARK)} ) + 0.5 );
		float filt = shadowRadius - float( count ) * ${f1(CASCADE_MARK)};
		vec3 c0 = shadowCoord.xyz / shadowCoord.w;
		// derivatives must be taken in uniform control flow: before any early-out
		vec3 dx = dFdx( c0 ), dy = dFdy( c0 );
		float det = dx.x * dy.y - dx.y * dy.x;
		vec2 grad = vec2( 0.0 );
		if ( abs( det ) > 1e-16 ) grad = vec2( dx.z * dy.y - dy.z * dx.y, dy.z * dx.x - dx.z * dy.x ) / det;
		if ( c0.z > 1.0 || c0.z < 0.0 ) return 1.0;
		float m = max( abs( c0.x - 0.5 ), abs( c0.y - 0.5 ) );
		float sc = 1.0; int sel = - 1;
		for ( int i = 0; i < 4; i ++ ) {
			if ( i >= count ) break;
			if ( m < 0.5 * sc * 0.92 ) { sel = i; break; }
			sc *= ${f1(4)};
		}
		if ( sel < 0 ) return 1.0;
		float fade = smoothstep( 0.78, 0.92, m / ( 0.5 * sc ) );
		float phi = interleavedGradientNoise( gl_FragCoord.xy + osShadowParams.yz ) * PI2;
		int taps = osShadowParams.x < 1.0 ? 8 : int( osShadowParams.x );
		float s = osCsmTile( shadowMap, shadowMapSize, sel, c0, grad, shadowBias, filt, phi, taps );
		if ( fade > 0.001 ) {
			if ( sel + 1 < count ) s = mix( s, osCsmTile( shadowMap, shadowMapSize, sel + 1, c0, grad, shadowBias, filt, phi, taps ), fade );
			else s = mix( s, 1.0, fade );
		}
		return mix( 1.0, s, shadowIntensity );
	}
`;
}

const FOG_PARS_VERT = /* glsl */ `
#ifdef USE_FOG
	varying float vFogDepth;
	varying vec3 vFogPos;
#endif
`;
const FOG_VERT = /* glsl */ `
#ifdef USE_FOG
	vFogDepth = - mvPosition.z;
	vFogPos = mvPosition.xyz;
#endif
`;
const FOG_PARS_FRAG = /* glsl */ `
#ifdef USE_FOG
	uniform vec3 fogColor;
	varying float vFogDepth;
	varying vec3 vFogPos;
	uniform vec4 osFogA;
	uniform vec4 osFogB;
	uniform vec4 osFogSun;
	uniform vec3 osSunDirW;
	#ifdef FOG_EXP2
		uniform float fogDensity;
		// mean of exp(-max(k*(y-h0), lo)) along a ray going from height y0 to y1
		float osAvgExp( float y0, float y1, float h0, float k, float lo ) {
			float a = max( k * ( y0 - h0 ), lo );
			float b = max( k * ( y1 - h0 ), lo );
			float d = b - a;
			if ( abs( d ) < 1e-3 ) return exp( - 0.5 * ( a + b ) );
			return ( exp( - a ) - exp( - b ) ) / d;
		}
		vec3 osApplyFog( vec3 col ) {
			float dist = length( vFogPos );
			vec3 vdW = ( vFogPos / max( dist, 1e-4 ) ) * mat3( viewMatrix );
			float y0 = cameraPosition.y;
			float y1 = y0 + vdW.y * dist;
			float hz = osAvgExp( y0, y1, osFogA.x, osFogA.y, - 1.5 );
			float t1 = fogDensity * dist * hz;
			float f1 = 1.0 - exp( - t1 * t1 );
			float f2 = 0.0;
			if ( osFogB.x > 0.0 ) {
				float bm = osAvgExp( y0, y1, osFogB.z, osFogB.y, 0.0 );
				f2 = 1.0 - exp( - osFogB.x * dist * bm );
			}
			float f = 1.0 - ( 1.0 - f1 ) * ( 1.0 - f2 );
			float mu = max( dot( vdW, osSunDirW ), 0.0 );
			vec3 fc = fogColor + osFogSun.rgb * pow( mu, osFogSun.a );
			float share = f2 / ( f1 + f2 + 1e-4 );
			vec3 bankC = mix( fc, vec3( dot( fc, vec3( 0.3333 ) ) ) * osFogB.w, 0.6 );
			fc = mix( fc, bankC, share );
			return mix( col, fc, f );
		}
	#else
		uniform float fogNear;
		uniform float fogFar;
	#endif
#endif
`;
const FOG_FRAG = /* glsl */ `
#ifdef USE_FOG
	#ifdef FOG_EXP2
		gl_FragColor.rgb = osApplyFog( gl_FragColor.rgb );
	#else
		float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
		gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
	#endif
#endif
`;

export interface PatchReport { shadow: boolean; fog: boolean }
export const patchReport: PatchReport = { shadow: false, fog: false };

function patchShadowChunk(): boolean {
  const key = 'shadowmap_pars_fragment' as keyof typeof ShaderChunk;
  const src = ShaderChunk[key] as string;
  if (src.includes('osCsmTile')) return true;
  const decl = 'float getShadow( sampler2DShadow shadowMap';
  const i0 = src.indexOf(decl);
  if (i0 < 0) return false;
  const marker = '#elif defined( SHADOWMAP_TYPE_VSM )';
  const i1 = src.indexOf(marker, i0);
  if (i1 < 0) return false;
  const out = src.slice(0, i0) + 'float getShadowPlain( sampler2DShadow shadowMap' + src.slice(i0 + decl.length, i1) + cascadedGetShadowGLSL() + '\n\t' + src.slice(i1);
  (ShaderChunk as unknown as Record<string, string>)[key] = out;
  return true;
}

function patchFogChunks(): boolean {
  const C = ShaderChunk as unknown as Record<string, string>;
  if (!C.fog_fragment || !C.fog_pars_fragment || !C.fog_vertex || !C.fog_pars_vertex) return false;
  C.fog_pars_vertex = FOG_PARS_VERT;
  C.fog_vertex = FOG_VERT;
  C.fog_pars_fragment = FOG_PARS_FRAG;
  C.fog_fragment = FOG_FRAG;
  return true;
}

// ---------------------------------------------------------------------------------------------------------------------
// per-material hook
// ---------------------------------------------------------------------------------------------------------------------

type ObcFn = (shader: { uniforms: Record<string, IUniform>; vertexShader: string; fragmentShader: string }, renderer: unknown) => void;

function inject(shader: { uniforms: Record<string, IUniform>; vertexShader: string; fragmentShader: string }, material: Material): void {
  const u = shader.uniforms;
  for (const k in osUniforms) if (u[k] === undefined) u[k] = osUniforms[k];
  const ud = (material as unknown as { userData: Record<string, unknown> }).userData;
  if (ud && ud.osWet && ((material as unknown as { isMeshStandardMaterial?: boolean }).isMeshStandardMaterial) && !shader.fragmentShader.includes('osWetK')) {
    const gloss = typeof ud.osWet === 'object' && ud.osWet !== null && 'gloss' in (ud.osWet as object) ? (ud.osWet as { gloss: number }).gloss : 1;
    const dark = typeof ud.osWet === 'object' && ud.osWet !== null && 'darken' in (ud.osWet as object) ? (ud.osWet as { darken: number }).darken : 0.4;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float osWet;')
      .replace('#include <lights_physical_fragment>', `{
  vec3 osNW = inverseTransformDirection( normal, viewMatrix );
  float osWetK = osWet * clamp( 0.25 + 0.75 * osNW.y, 0.0, 1.0 );
  diffuseColor.rgb *= 1.0 - ${dark.toFixed(3)} * osWetK;
  roughnessFactor = mix( roughnessFactor, min( roughnessFactor, 0.10 ), osWetK * ${gloss.toFixed(3)} );
}
#include <lights_physical_fragment>`);
  }
}

function installHook(): void {
  const proto = Material.prototype as unknown as Record<string, unknown>;
  const desc = Object.getOwnPropertyDescriptor(proto, 'onBeforeCompile');
  if (desc && desc.get) return; // already installed
  const base = (desc && typeof desc.value === 'function' ? desc.value : () => {}) as ObcFn;
  Object.defineProperty(proto, 'onBeforeCompile', {
    configurable: true,
    enumerable: false,
    get(this: Material & { __osObc?: ObcFn }) {
      const mat = this;
      return mat.__osObc ?? function (shader: Parameters<ObcFn>[0], renderer: unknown) { inject(shader, mat); base.call(mat, shader, renderer); };
    },
    set(this: Material & { __osObc?: ObcFn }, fn: ObcFn) {
      const mat = this;
      mat.__osObc = function (shader: Parameters<ObcFn>[0], renderer: unknown) { inject(shader, mat); fn.call(mat, shader, renderer); };
    },
  });
}

/** Register a custom ShaderMaterial (or tag a standard one) as a cascaded-shadow receiver. Safe to call repeatedly. */
export function registerShadowReceiver(material: Material): void {
  const m = material as ShaderMaterial & { userData: Record<string, unknown> };
  m.userData.osShadowReceiver = true;
  if (m.isShaderMaterial && !(m as unknown as { isRawShaderMaterial?: boolean }).isRawShaderMaterial) {
    let changed = false;
    if (!m.lights) { m.lights = true; changed = true; }
    const lib = UniformsLib.lights as Record<string, IUniform>;
    for (const k in lib) {
      if (m.uniforms[k] === undefined) {
        const v = lib[k].value as unknown;
        m.uniforms[k] = { value: v && typeof (v as { clone?: unknown }).clone === 'function' ? (v as { clone(): unknown }).clone() : v };
        changed = true;
      }
    }
    if (changed) m.needsUpdate = true;
  }
}

/** Make a MeshStandard/Physical material darker + glossier on upward-facing surfaces with `scene.userData.wetness`. */
export function registerWetSurface(material: Material, opts: { darken?: number; gloss?: number } = {}): void {
  const m = material as Material & { userData: Record<string, unknown> };
  m.userData.osWet = { darken: opts.darken ?? 0.4, gloss: opts.gloss ?? 1 };
  m.needsUpdate = true;
}

/** Install the chunk patches and the compile hook (idempotent). Must run before the first material compiles. */
export function installShaderPatches(): PatchReport {
  if (installed) return patchReport;
  installed = true;
  try { patchReport.shadow = patchShadowChunk(); } catch { patchReport.shadow = false; }
  try { patchReport.fog = patchFogChunks(); } catch { patchReport.fog = false; }
  if (!patchReport.shadow) console.warn('[fx] shadow chunk patch failed: falling back to single-map sun shadow');
  const C = ShaderChunk as unknown as Record<string, string>;
  C.os_shadow_receiver_pars_vertex = SHADOW_RECEIVER_VERT_PARS_SRC;
  C.os_shadow_receiver_vertex = SHADOW_RECEIVER_VERT_SRC;
  C.os_shadow_receiver_fragment = SHADOW_RECEIVER_FRAG_SRC;
  installHook();
  return patchReport;
}

/** Colour helper used by sky/weather to push fog parameters. */
export function setFogUniforms(o: { refHeight?: number; falloff?: number; bank?: { density: number; falloff: number; base: number; brightness: number } | null; glow?: Color | null; glowPower?: number; sunDir?: Vector3 }): void {
  const a = osUniforms.osFogA.value as Vector4, b = osUniforms.osFogB.value as Vector4, s = osUniforms.osFogSun.value as Vector4;
  if (o.refHeight !== undefined) a.x = o.refHeight;
  if (o.falloff !== undefined) a.y = o.falloff;
  if (o.bank !== undefined) {
    if (o.bank === null) b.x = 0; else { b.x = o.bank.density; b.y = o.bank.falloff; b.z = o.bank.base; b.w = o.bank.brightness; }
  }
  if (o.glow !== undefined) { if (o.glow) s.set(o.glow.r, o.glow.g, o.glow.b, s.w); else s.set(0, 0, 0, s.w); }
  if (o.glowPower !== undefined) s.w = o.glowPower;
  if (o.sunDir) (osUniforms.osSunDirW.value as Vector3).copy(o.sunDir);
}
