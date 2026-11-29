/**
 * Sky: physically-based atmosphere dome, sun/moon/stars, cirrus, cumulus field (clouds.ts), and the lights/fog
 * that keep every other object in the scene lit consistently with what the sky shows.
 */
import {
  BackSide, Camera, Color, DirectionalLight, FogExp2, HemisphereLight, Matrix3, Mesh, PMREMGenerator, Scene,
  ShaderMaterial, SphereGeometry, Vector2, Vector3, WebGLRenderer, WebGLRenderTarget, IUniform,
} from 'three';
import { SKY_FRAG, SKY_VERT } from './shaders';
import { AtmosphereState, MOON_E, computeAtmosphere } from './atmosphere';
import { DEFAULT_LOCATION, Location, starRotation } from './solar';
import { CloudLayer, CloudQuality } from './clouds';
import { renderState } from './state';

export interface Sky {
  /** Advance the sky: `timeOfDayHours` is local solar time (0..24, 12 = solar noon). Call once per frame before render. */
  update(timeOfDayHours: number, camera: Camera, dt: number): void;
  /** Unit vector from the scene towards the sun (world frame: +X east, +Y up, -Z north). Updated by update(). */
  sunDirection: Vector3;
  dispose(): void;

  moonDirection: Vector3;
  clouds: CloudLayer;
  /** Resolves once the procedural cloud noise volume is generated (done in small slices after startup; clouds appear then). */
  ready: Promise<void>;
  /** Key light (sun by day, moon at night). Its shadow camera follows `shadowFocus`. */
  sunLight: DirectionalLight;
  hemiLight: HemisphereLight;
  fog: FogExp2;
  /** Latest atmosphere solution (colours, exposure, ...). */
  state: AtmosphereState;
  /** World point the shadow map is centred on (default: follows the camera). Set to the aircraft position for chase/tower views. */
  shadowFocus: Vector3 | null;
  /** Half-extent in metres of the shadow map coverage (default 70). */
  shadowRadius: number;
  /** World X/Z of the scene origin when a FloatingOrigin is used (see origin.ts); keeps clouds & cirrus fixed in world space. */
  originOffset: Vector2;
  setLocation(loc: Location): void;
  setMoonPhase(phase01: number): void;
  /** Horizontal visibility in km (haze). Default 45. */
  setVisibility(km: number): void;
  setCloudCoverage(c01: number): void;
  setCirrusCoverage(c01: number): void;
  setCloudQuality(q: CloudQuality): void;
  setShadowMapSize(px: number): void;
}

/** Per-scene hooks shared with createRenderer (stored in scene.userData.openSkies). */
export interface SkyHooks {
  exposure: number;
  prepare(renderer: WebGLRenderer): void;
  setShadowMapSize(px: number): void;
  setCloudQuality(q: CloudQuality): void;
  sun: DirectionalLight;
}

const _v = new Vector3();
const _camPos = new Vector3();
const _keyDir = new Vector3();
const _right = new Vector3();
const _up = new Vector3();
const _fwd = new Vector3();

/** Snap `center` so that it moves in whole shadow-texel steps along the light's right/up axes (prevents shimmering). */
export function snapToTexel(center: Vector3, lightDir: Vector3, texel: number, out = new Vector3()): Vector3 {
  _fwd.copy(lightDir).negate().normalize();
  _right.crossVectors(_fwd, Math.abs(_fwd.y) > 0.99 ? _v.set(1, 0, 0) : _v.set(0, 1, 0)).normalize();
  _up.crossVectors(_right, _fwd).normalize();
  const cr = center.dot(_right), cu = center.dot(_up);
  const sr = Math.floor(cr / texel) * texel, su = Math.floor(cu / texel) * texel;
  return out.copy(center).addScaledVector(_right, sr - cr).addScaledVector(_up, su - cu);
}

export function createSky(scene: Scene): Sky {
  // ---- dome -----------------------------------------------------------------------------------------------------
  const uniforms: Record<string, IUniform> = {
    uSunDir: { value: new Vector3(0, 1, 0) },
    uMoonDir: { value: new Vector3(0, -1, 0) },
    uCamH: { value: 10 },
    uSkyIrr: { value: new Color() },
    uCirrusSun: { value: new Color(1, 1, 1) },
    uCirrusCover: { value: 0.45 },
    uCamXZ: { value: new Vector2() },
    uWind: { value: new Vector2() },
    uNight: { value: 0 },
    uSunDisc: { value: 1 },
    uStarRot: { value: new Matrix3() },
    uTime: { value: 0 },
    uMoonE: { value: MOON_E },
    uReversed: { value: (scene.userData.renderer as WebGLRenderer | undefined)?.capabilities.reversedDepthBuffer ? 1 : 0 },
  };
  const domeMat = new ShaderMaterial({
    uniforms, vertexShader: SKY_VERT, fragmentShader: SKY_FRAG,
    side: BackSide, depthTest: true, depthWrite: false, fog: false, toneMapped: false,
  });
  const domeGeo = new SphereGeometry(1, 64, 32);
  const dome = new Mesh(domeGeo, domeMat);
  dome.frustumCulled = false;
  // Drawn LAST in the opaque queue with a depth test against the far plane, so the (expensive) atmosphere shader only runs
  // on pixels that no opaque geometry covers. Clouds/glass (transparent queue) then composite over it.
  dome.renderOrder = 100000;
  dome.name = 'sky-dome';
  scene.add(dome);

  // ---- lights & fog -----------------------------------------------------------------------------------------------
  const sunLight = new DirectionalLight(0xffffff, 1);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.bias = -0.0003;
  sunLight.shadow.normalBias = 0.03;
  sunLight.shadow.radius = 2.5;
  sunLight.name = 'sun-light';
  scene.add(sunLight);
  scene.add(sunLight.target);
  const hemiLight = new HemisphereLight(0xffffff, 0x888888, 1);
  hemiLight.name = 'hemi-light';
  scene.add(hemiLight);
  const fog = new FogExp2(0x9fb8d8, 2e-5);
  scene.fog = fog;

  const clouds = new CloudLayer();
  scene.add(clouds.mesh);

  // ---- state ------------------------------------------------------------------------------------------------------
  let location: Location = { ...DEFAULT_LOCATION };
  let moonPhase = 0.42;
  let visKm = 45;
  let hours = 12;
  let envTarget: WebGLRenderTarget | null = null;
  let pmrem: PMREMGenerator | null = null;
  const envScene = new Scene();
  const envUniforms: Record<string, IUniform> = { ...uniforms, uSunDisc: { value: 0 } };
  const envDome = new Mesh(domeGeo, new ShaderMaterial({
    uniforms: envUniforms, vertexShader: SKY_VERT, fragmentShader: SKY_FRAG,
    side: BackSide, depthTest: false, depthWrite: false, fog: false, toneMapped: false,
  }));
  envDome.frustumCulled = false;
  envScene.add(envDome);
  const envSun = new Vector3(0, -1, 0);
  let envAlt = -1e9;
  let envAge = 1e9;
  let envDirty = true;
  const groundBounce = new Color();
  const tmpColor = new Color();
  const cloudInsideColor = new Color();

  const sky: Sky = {
    sunDirection: new Vector3(0, 1, 0),
    moonDirection: new Vector3(0, -1, 0),
    clouds, sunLight, hemiLight, fog, ready: clouds.ready,
    state: undefined as unknown as AtmosphereState,
    shadowFocus: null,
    shadowRadius: 70,
    originOffset: new Vector2(),

    update(timeOfDayHours, camera, dt) {
      hours = timeOfDayHours;
      camera.updateMatrixWorld();
      const camPos = _camPos.setFromMatrixPosition(camera.matrixWorld);
      camera.getWorldDirection(_fwd);
      const heading = Math.atan2(_fwd.x, -_fwd.z);
      const camH = Math.max(camPos.y, 1);

      const st = computeAtmosphere({
        hours, camHeight: camH, camHeadingRad: heading, location, moonPhase, cloudBase: clouds.params.baseAltitude,
      });
      sky.state = st;
      sky.sunDirection.set(st.sunDir[0], st.sunDir[1], st.sunDir[2]);
      sky.moonDirection.set(st.moonDir[0], st.moonDir[1], st.moonDir[2]);

      // dome uniforms
      (uniforms.uSunDir.value as Vector3).copy(sky.sunDirection);
      (uniforms.uMoonDir.value as Vector3).copy(sky.moonDirection);
      uniforms.uCamH.value = camH;
      (uniforms.uSkyIrr.value as Color).setRGB(st.skyIrradiance[0], st.skyIrradiance[1], st.skyIrradiance[2]);
      (uniforms.uCirrusSun.value as Color).setRGB(st.cirrusSunColor[0], st.cirrusSunColor[1], st.cirrusSunColor[2]);
      (uniforms.uCamXZ.value as Vector2).set(camPos.x + sky.originOffset.x, camPos.z + sky.originOffset.y);
      (uniforms.uWind.value as Vector2).x += dt * 0.0011;
      (uniforms.uWind.value as Vector2).y += dt * 0.0004;
      uniforms.uNight.value = st.night;
      uniforms.uTime.value += dt;
      (uniforms.uStarRot.value as Matrix3).fromArray(starRotation(hours, location.latitudeDeg));

      // key light
      const keyDir = _keyDir.set(st.keyDir[0], st.keyDir[1], st.keyDir[2]).normalize();
      sunLight.color.setRGB(st.keyColor[0], st.keyColor[1], st.keyColor[2]);
      sunLight.intensity = 1;
      // shadow volume follows the focus (camera by default) snapped to shadow texels
      const R = sky.shadowRadius;
      const focus = sky.shadowFocus ?? camPos.clone().addScaledVector(_fwd, R * 0.35);
      const texel = (2 * R) / sunLight.shadow.mapSize.x;
      const snapped = snapToTexel(focus, keyDir, texel, new Vector3());
      const cam = sunLight.shadow.camera;
      if (cam.right !== R) {
        cam.left = -R; cam.right = R; cam.top = R; cam.bottom = -R;
        cam.near = 1; cam.far = 2 * (R + 400);
        cam.updateProjectionMatrix();
      }
      sunLight.target.position.copy(snapped);
      sunLight.position.copy(snapped).addScaledVector(keyDir, R + 400);
      sunLight.target.updateMatrixWorld();
      sunLight.castShadow = st.keyColor[0] + st.keyColor[1] + st.keyColor[2] > 0.02 && keyDir.y > -0.02;

      // hemisphere / ambient
      const iblOn = envTarget !== null;
      const ambScale = iblOn ? 0 : 1;
      hemiLight.color.setRGB(st.skyIrradiance[0], st.skyIrradiance[1], st.skyIrradiance[2]);
      hemiLight.groundColor.setRGB(st.groundIrradiance[0], st.groundIrradiance[1], st.groundIrradiance[2]);
      hemiLight.intensity = ambScale;
      groundBounce.setRGB(st.groundIrradiance[0] / Math.PI, st.groundIrradiance[1] / Math.PI, st.groundIrradiance[2] / Math.PI);

      // fog = aerial perspective
      fog.color.setRGB(st.fogColor[0], st.fogColor[1], st.fogColor[2]);
      const altFactor = 1 - 0.6 * Math.min(1, Math.max(0, camH / 4500));
      fog.density = (1.75 / (visKm * 1000)) * altFactor;

      // clouds
      tmpColor.copy(fog.color);
      clouds.origin.copy(sky.originOffset);
      clouds.update(dt, camera, st, tmpColor, fog.density, groundBounce);

      // IBL bookkeeping
      envAge += dt;
      const sunMoved = envSun.distanceToSquared(sky.sunDirection) > 0.00045; // ~1.2 deg
      const altMoved = Math.abs(envAlt - camH) > Math.max(300, camH * 0.2);
      if (sunMoved || altMoved || envAge > 20) envDirty = true;
      hooks.exposure = st.exposure;
      renderState.night = st.night;
    },

    setLocation(loc) { location = { ...loc }; envDirty = true; },
    setMoonPhase(p) { moonPhase = p; envDirty = true; },
    setVisibility(km) { visKm = Math.max(1, km); },
    setCloudCoverage(c) { clouds.setCoverage(c); },
    setCirrusCoverage(c) { uniforms.uCirrusCover.value = Math.max(0, Math.min(1, c)); },
    setCloudQuality(q) { clouds.setQuality(q); },
    setShadowMapSize(px) {
      if (sunLight.shadow.mapSize.x === px) return;
      sunLight.shadow.mapSize.set(px, px);
      sunLight.shadow.map?.dispose();
      (sunLight.shadow as unknown as { map: unknown }).map = null;
    },
    dispose() {
      scene.remove(dome, sunLight, sunLight.target, hemiLight, clouds.mesh);
      domeGeo.dispose(); domeMat.dispose(); (envDome.material as ShaderMaterial).dispose();
      clouds.dispose();
      envTarget?.dispose(); pmrem?.dispose();
      sunLight.shadow.map?.dispose();
      scene.environment = null;
      delete scene.userData.openSkies;
    },
  };
  sky.state = computeAtmosphere({ hours, camHeight: 10, camHeadingRad: 0 });

  const hooks: SkyHooks = {
    exposure: sky.state.exposure,
    sun: sunLight,
    prepare(renderer) {
      if (!envDirty) return;
      envDirty = false; envAge = 0;
      envSun.copy(sky.sunDirection);
      envAlt = uniforms.uCamH.value as number;
      pmrem ??= new PMREMGenerator(renderer);
      const prev = envTarget;
      // dome with the camera at the observer's altitude; no sun disc (the DirectionalLight supplies the highlight)
      envTarget = pmrem.fromScene(envScene, 0, 0.1, 10, { size: 128 });
      scene.environment = envTarget.texture;
      scene.environmentIntensity = 1;
      prev?.dispose();
    },
    setShadowMapSize: (px) => sky.setShadowMapSize(px),
    setCloudQuality: (q) => clouds.setQuality(q),
  };
  scene.userData.openSkies = hooks;
  const preset = scene.userData.qualityPreset as { shadowMap: number; clouds: CloudQuality } | undefined;
  if (preset) { sky.setShadowMapSize(preset.shadowMap); clouds.setQuality(preset.clouds); }
  return sky;
}
