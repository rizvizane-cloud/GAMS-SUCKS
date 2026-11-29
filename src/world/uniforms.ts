import * as THREE from 'three';

/** Uniform objects shared (by reference) by every world material so one update lights everything. */
export interface WorldUniforms {
  sunDir: { value: THREE.Vector3 };
  sunColor: { value: THREE.Color };
  skyColor: { value: THREE.Color };
  groundColor: { value: THREE.Color };
  time: { value: number };
  /** 0 = full day, 1 = night (drives light intensity) */
  night: { value: number };
  offset: { value: THREE.Vector3 };
  /** 0..1 global wetness (rain): darkens and glossifies surfaces */
  wet: { value: number };
  /** 0..1 artificial lights level (windows, street lamps, cars); auto from the sun elevation unless overridden */
  lights: { value: number };
  /** manual override of `lights` (null = automatic) */
  lightsOverride: number | null;
  cloudMap: { value: THREE.Texture };
  cloudCenter: { value: THREE.Vector2 };
  cloudHalf: { value: number };
}

const WHITE = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
WHITE.needsUpdate = true;

export function createWorldUniforms(): WorldUniforms {
  return {
    sunDir: { value: new THREE.Vector3(0.4, 0.8, 0.2).normalize() },
    sunColor: { value: new THREE.Color(3, 2.8, 2.5) },
    skyColor: { value: new THREE.Color(0.3, 0.42, 0.62) },
    groundColor: { value: new THREE.Color(0.12, 0.11, 0.09) },
    time: { value: 0 },
    night: { value: 0 },
    offset: { value: new THREE.Vector3() },
    wet: { value: 0 },
    lights: { value: 0 },
    lightsOverride: null,
    cloudMap: { value: WHITE },
    cloudCenter: { value: new THREE.Vector2() },
    cloudHalf: { value: 0 },
  };
}

const tmpA = new THREE.Color();
const tmpB = new THREE.Color();
const tmpC = new THREE.Color();

function sstep(e0: number, e1: number, x: number): number {
  const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1);
  return t * t * (3 - 2 * t);
}

/** Derive sun colour / hemisphere ambient from the sun direction (and the scene fog colour if any). */
export function updateWorldLighting(u: WorldUniforms, sunDir: THREE.Vector3, fogColor: THREE.Color | null) {
  u.sunDir.value.copy(sunDir).normalize();
  const e = u.sunDir.value.y;
  const day = sstep(-0.06, 0.1, e);
  const warm = 1 - sstep(0.0, 0.45, e); // 1 near the horizon
  // direct sun: warm and dimmer near the horizon
  tmpA.setRGB(1.0, 0.93 - 0.42 * warm, 0.82 - 0.62 * warm);
  const atten = 0.35 + 0.65 * sstep(0.0, 0.35, e);
  u.sunColor.value.copy(tmpA).multiplyScalar(5.0 * day * atten);
  // sky ambient
  tmpA.setRGB(0.30, 0.42, 0.62).multiplyScalar(0.95);
  tmpB.setRGB(0.42, 0.30, 0.30).multiplyScalar(0.7);
  tmpA.lerp(tmpB, warm * 0.6 * day);
  tmpA.multiplyScalar((0.06 + 0.94 * day) * 2.2);
  // night tint
  const nightCol = tmpB.setRGB(0.012, 0.018, 0.04);
  tmpA.lerp(nightCol, 1 - day).addScalar(0.0);
  if (fogColor) {
    // let the atmosphere colour tint the ambient a little (aerial perspective consistency)
    const fc = tmpC.copy(fogColor).multiplyScalar(0.55 * (0.1 + 0.9 * day));
    tmpA.lerp(fc, 0.3);
  }
  u.skyColor.value.copy(tmpA);
  u.groundColor.value.setRGB(0.13, 0.115, 0.09).multiplyScalar((0.05 + 0.95 * day * (0.35 + 0.65 * sstep(0, 0.3, e))) * 2.2);
  u.night.value = 1 - day;
}

/** Artificial-light level from the sun elevation (lights come on around dusk), unless overridden. */
export function updateLights(u: WorldUniforms) {
  if (u.lightsOverride !== null) { u.lights.value = u.lightsOverride; return; }
  const e = u.sunDir.value.y;
  u.lights.value = 1 - sstep(-0.13, 0.06, e);
}

/** The uniform objects every world material shares (by reference). */
export function sharedUniforms(u: WorldUniforms) {
  return {
    uSunDir: u.sunDir, uSunColor: u.sunColor, uSkyColor: u.skyColor, uGroundColor: u.groundColor, uTime: u.time,
    uOffset: u.offset, uWet: u.wet, uLights: u.lights, uNight: u.night, uCloudMap: u.cloudMap, uCloudCenter: u.cloudCenter, uCloudHalf: u.cloudHalf,
  };
}

const _p = new THREE.Vector3();
const _t = new THREE.Vector3();

/**
 * Take key light + ambient from the scene's own lights when present (the render module's `sky` provides a
 * DirectionalLight whose colour is irradiance in "light units" and a HemisphereLight whose colour / groundColor hold the
 * sky / ground irradiance even when its intensity is 0 because IBL is active). Returns true when scene lights were used.
 */
export function updateFromSceneLights(
  u: WorldUniforms,
  sun: THREE.DirectionalLight | null,
  hemi: THREE.HemisphereLight | null,
): boolean {
  if (!sun) return false;
  sun.getWorldPosition(_p);
  sun.target.getWorldPosition(_t);
  _p.sub(_t);
  if (_p.lengthSq() > 1e-6) u.sunDir.value.copy(_p).normalize();
  const k = sun.intensity / Math.PI;
  u.sunColor.value.copy(sun.color).multiplyScalar(k);
  if (hemi) {
    u.skyColor.value.copy(hemi.color).multiplyScalar(1 / Math.PI);
    u.groundColor.value.copy(hemi.groundColor).multiplyScalar(1 / Math.PI);
  }
  const lum = u.sunColor.value.r + u.sunColor.value.g + u.sunColor.value.b;
  u.night.value = 1 - sstep(0.0, 0.6, lum);
  return true;
}
