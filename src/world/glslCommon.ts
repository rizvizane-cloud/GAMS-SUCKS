/**
 * Shared GLSL snippets: integer hashing, value noise with analytic derivatives, fBm, and the
 * PBR-ish lighting model used by every world material (terrain, water, buildings, vegetation).
 * All procedural: no textures anywhere.
 */

export const GLSL_LIGHT_UNIFORMS = /* glsl */ `
uniform vec3 uSunDir;      // unit vector pointing TOWARDS the sun
uniform vec3 uSunColor;    // linear radiance scale of direct light
uniform vec3 uSkyColor;    // hemisphere ambient (up)
uniform vec3 uGroundColor; // hemisphere ambient (down)
uniform float uTime;
uniform vec3 uOffset;      // render-space position of the world origin (floating origin support)
uniform sampler2D uCloudMap; // optional ground cloud-shadow map (R: 1 = sunlit); see World.setCloudShadow
uniform vec2 uCloudCenter;
uniform float uCloudHalf;
uniform float uWet;        // 0..1 rain wetness
uniform float uLights;     // 0..1 artificial lights level (night)
uniform float uNight;      // 0..1 darkness
`;

export const GLSL_NOISE = /* glsl */ `
uint pcg_(uint v){
  uint s = v * 747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
float hash31_(vec3 p){
  uvec3 q = uvec3(ivec3(floor(p)));
  uint h = pcg_(q.x + pcg_(q.y + pcg_(q.z)));
  return float(h) * (1.0 / 4294967295.0);
}
float hash21_(vec2 p){
  uvec2 q = uvec2(ivec2(floor(p)));
  uint h = pcg_(q.x + pcg_(q.y));
  return float(h) * (1.0 / 4294967295.0);
}
vec2 hash22_(vec2 p){
  uvec2 q = uvec2(ivec2(floor(p)));
  uint h = pcg_(q.x + pcg_(q.y + 7919u));
  uint h2 = pcg_(h + 104729u);
  return vec2(float(h), float(h2)) * (1.0 / 4294967295.0);
}

// 3D value noise in [0,1] with analytic gradient: returns (value, d/dx, d/dy, d/dz)
vec4 noised3(vec3 x){
  vec3 i = floor(x);
  vec3 f = x - i;
  vec3 u = f*f*f*(f*(f*6.0-15.0)+10.0);
  vec3 du = 30.0*f*f*(f*(f-2.0)+1.0);
  float a = hash31_(i + vec3(0,0,0));
  float b = hash31_(i + vec3(1,0,0));
  float c = hash31_(i + vec3(0,1,0));
  float d = hash31_(i + vec3(1,1,0));
  float e = hash31_(i + vec3(0,0,1));
  float f1 = hash31_(i + vec3(1,0,1));
  float g = hash31_(i + vec3(0,1,1));
  float h = hash31_(i + vec3(1,1,1));
  float k0 = a, k1 = b-a, k2 = c-a, k3 = e-a;
  float k4 = a-b-c+d, k5 = a-c-e+g, k6 = a-b-e+f1;
  float k7 = -a+b+c-d+e-f1-g+h;
  float v = k0 + k1*u.x + k2*u.y + k3*u.z + k4*u.x*u.y + k5*u.y*u.z + k6*u.z*u.x + k7*u.x*u.y*u.z;
  vec3 dd = du * vec3(k1 + k4*u.y + k6*u.z + k7*u.y*u.z,
                      k2 + k5*u.z + k4*u.x + k7*u.z*u.x,
                      k3 + k6*u.x + k5*u.y + k7*u.x*u.y);
  return vec4(v, dd);
}
float noise3_(vec3 x){
  vec3 i = floor(x); vec3 f = x - i;
  vec3 u = f*f*f*(f*(f*6.0-15.0)+10.0);
  float a = hash31_(i), b = hash31_(i+vec3(1,0,0)), c = hash31_(i+vec3(0,1,0)), d = hash31_(i+vec3(1,1,0));
  float e = hash31_(i+vec3(0,0,1)), f1 = hash31_(i+vec3(1,0,1)), g = hash31_(i+vec3(0,1,1)), h = hash31_(i+vec3(1,1,1));
  return mix(mix(mix(a,b,u.x), mix(c,d,u.x), u.y), mix(mix(e,f1,u.x), mix(g,h,u.x), u.y), u.z);
}
float noise2_(vec2 x){
  vec2 i = floor(x); vec2 f = x - i;
  vec2 u = f*f*f*(f*(f*6.0-15.0)+10.0);
  float a = hash21_(i), b = hash21_(i+vec2(1,0)), c = hash21_(i+vec2(0,1)), d = hash21_(i+vec2(1,1));
  return mix(mix(a,b,u.x), mix(c,d,u.x), u.y);
}
// fBm with derivatives, normalised to ~[0,1]; derivative is w.r.t. input p
vec4 fbmd3(vec3 p, int oct){
  float a = 0.5, f = 1.0, norm = 0.0;
  vec4 s = vec4(0.0);
  for (int i = 0; i < 6; i++){
    if (i >= oct) break;
    vec4 n = noised3(p);
    s.x += a * n.x;
    s.yzw += a * f * n.yzw;
    norm += a;
    p = p * 2.03 + vec3(17.1, 9.7, 13.3);
    f *= 2.03; a *= 0.5;
  }
  return s / norm;
}
float fbm2_(vec2 p, int oct){
  float a = 0.5, s = 0.0, norm = 0.0;
  for (int i = 0; i < 6; i++){
    if (i >= oct) break;
    s += a * noise2_(p);
    norm += a;
    p = mat2(0.8,-0.6,0.6,0.8) * p * 2.03 + vec2(5.3, 1.7);
    a *= 0.5;
  }
  return s / norm;
}
// perturb a normal by the gradient of a scalar height field g (gradient in world space)
vec3 bumpNormal_(vec3 n, vec3 grad, float k){
  vec3 t = grad - dot(grad, n) * n;
  return normalize(n - k * t);
}
`;

export const GLSL_LIGHTING = /* glsl */ `
vec3 skyAmbient_(vec3 n){
  float t = clamp(n.y * 0.5 + 0.5, 0.0, 1.0);
  t = t*t*(3.0-2.0*t);
  return mix(uGroundColor, uSkyColor, t);
}
// Cook-Torrance GGX + Lambert, hemisphere ambient with fake environment reflection.
vec3 shadePBR_(vec3 albedo, vec3 N, vec3 V, float rough, float f0, float occ, float shadow, float metal){
  vec3 L = normalize(uSunDir);
  float NL = max(dot(N, L), 0.0);
  float NV = max(dot(N, V), 1e-3);
  vec3 H = normalize(L + V);
  float NH = max(dot(N, H), 0.0);
  float VH = max(dot(V, H), 0.0);
  float a = max(rough * rough, 0.003);
  float a2 = a * a;
  float dd = NH * NH * (a2 - 1.0) + 1.0;
  float D = a2 / (PI * dd * dd);
  float k = (rough + 1.0) * (rough + 1.0) * 0.125;
  float G = (NL / (NL * (1.0 - k) + k)) * (NV / (NV * (1.0 - k) + k));
  vec3 F0 = mix(vec3(f0), albedo, metal);
  vec3 F = F0 + (1.0 - F0) * pow(1.0 - VH, 5.0);
  vec3 spec = D * G * F / (4.0 * NV + 1e-3) * PI;
  vec3 diffAlbedo = albedo * (1.0 - metal);
  float sun = NL * shadow;
  vec3 direct = uSunColor * (diffAlbedo * (1.0 - F) * sun + spec * step(0.0, NL) * shadow);
  vec3 amb = skyAmbient_(N) * diffAlbedo * occ;
  vec3 R = reflect(-V, N);
  vec3 Fe = F0 + (max(vec3(1.0 - rough), F0) - F0) * pow(1.0 - NV, 5.0);
  vec3 envSpec = skyAmbient_(R) * Fe * occ * (1.0 - rough * 0.6);
  return direct + amb + envSpec;
}
`;

/** Cloud ground-shadow only (for materials that do not receive the key light's shadow map). */
export const GLSL_CLOUD_SHADOW = /* glsl */ `
float cloudShadow_(vec2 worldXZ){
  if (uCloudHalf <= 0.0) return 1.0;
  vec2 uv = (worldXZ - uCloudCenter) / (2.0 * uCloudHalf) + 0.5;
  vec2 e = min(uv, 1.0 - uv);
  float edge = smoothstep(0.0, 0.08, min(e.x, e.y));
  return mix(1.0, texture2D(uCloudMap, uv).r, edge);
}
`;

/** Requires <common> to be included first (PI, PI2). Receives the key DirectionalLight shadow map + cloud shadows. */
export const GLSL_SHADOW_FRAG = /* glsl */ `
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
  #include <packing>
#endif
#include <shadowmap_pars_fragment>
float sunShadow_(){
  #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
    DirectionalLightShadow dls = directionalLightShadows[ 0 ];
    return getShadow( directionalShadowMap[ 0 ], dls.shadowMapSize, dls.shadowIntensity, dls.shadowBias, dls.shadowRadius, vDirectionalShadowCoord[ 0 ] );
  #else
    return 1.0;
  #endif
}
float cloudShadow_(vec2 worldXZ){
  if (uCloudHalf <= 0.0) return 1.0;
  vec2 uv = (worldXZ - uCloudCenter) / (2.0 * uCloudHalf) + 0.5;
  vec2 e = min(uv, 1.0 - uv);
  float edge = smoothstep(0.0, 0.08, min(e.x, e.y));
  return mix(1.0, texture2D(uCloudMap, uv).r, edge);
}
`;

export const GLSL_SHADOW_VERT_PARS = /* glsl */ `
#include <shadowmap_pars_vertex>
`;
/** needs `vec4 wp` (render-space world position) and the `normal` attribute (world-aligned or local) in scope */
export const GLSL_SHADOW_VERT = /* glsl */ `
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
  {
    vec3 sn_ = normalize( mat3( modelMatrix ) * normal );
    vDirectionalShadowCoord[ 0 ] = directionalShadowMatrix[ 0 ] * ( wp + vec4( sn_ * directionalLightShadows[ 0 ].shadowNormalBias, 0.0 ) );
  }
#endif
`;
