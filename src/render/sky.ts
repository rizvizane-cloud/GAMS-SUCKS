/**
 * Sky: physically-based atmosphere dome, sun/moon/stars, cirrus, cumulus field (clouds.ts), stratus deck + weather (weather/),
 * cascaded sun shadows (shadows.ts), and the lights/fog that keep every other object in the scene lit consistently with what the sky shows.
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
import { CascadedShadow, cascadeTexelSize } from './shadows';
import { patchReport, setFogUniforms } from './shaderPatch';
import { WeatherParams, WeatherState, WeatherSystem, fogDensityForVisibility } from './weather';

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
  /** Key light (sun by day, moon at night). Its shadow is a 4-cascade CSM centred on `shadowFocus` (see shadows.ts). */
  sunLight: DirectionalLight;
  hemiLight: HemisphereLight;
  fog: FogExp2;
  /** Latest atmosphere solution (colours, exposure, ...). */
  state: AtmosphereState;
  /** World point the shadow cascades are centred on (default: follows the camera). Set to the aircraft position for chase/tower views. */
  shadowFocus: Vector3 | null;
  /**
   * Half-extent in metres of the FINEST shadow cascade (default 70). Cascade k covers radius * 4^k, e.g. 48 m -> 48 / 192 / 768 / 3072 m, so a
   * 60 m airliner is resolved at ~5 cm texels with `shadowRadius ~ 45`.
   */
  shadowRadius: number;
  /** World X/Z of the scene origin when a FloatingOrigin is used (see origin.ts); keeps clouds & cirrus fixed in world space. */
  originOffset: Vector2;
  /** Terrain elevation (m MSL) the ground-fog bank sits on (default 120 = airport elevation). */
  groundElevation: number;
  setLocation(loc: Location): void;
  setMoonPhase(phase01: number): void;
  /** Horizontal visibility in km (haze). Default 45. */
  setVisibility(km: number): void;
  setCloudCoverage(c01: number): void;
  setCirrusCoverage(c01: number): void;
  setCloudQuality(q: CloudQuality): void;
  /** Shadow map tile size in px per cascade (the atlas is 2x2 tiles). */
  setShadowMapSize(px: number): void;
  /** Number of cascades rendered, 1..4. */
  setCascadeCount(n: number): void;

  /**
   * Weather: `{ preset?: 'clear'|'scattered'|'overcast'|'rain'|'storm'|'fog', rain?, fog?, cover?, wind?: {x, z}, snow? }`. Explicit rain/fog/cover/wind
   * override the preset; the state converges smoothly (tens of seconds, see weather/state.ts). `scene.userData.wetness` follows rain.
   */
  setWeather(w: WeatherParams): void;
  getWeather(): WeatherState;
  /** The weather system (state, target, lightning, snap(), flash()). */
  weather: WeatherSystem;
}

/** Info the renderer's post stack reads each frame. */
export interface PostSkyInfo {
  sunDir: Vector3;
  /** luminance of the unobstructed sun disc (HDR, pre-exposure); 0 when the sun is below the horizon */
  sunLum: number;
  sunTint: [number, number, number];
  sunElevDeg: number;
  night: number;
  overcast: number;
  fog: number;
  rain: number;
  flash: number;
  insideCloud: number;
}

/** Per-scene hooks shared with createRenderer (stored in scene.userData.openSkies). */
export interface SkyHooks {
  exposure: number;
  prepare(renderer: WebGLRenderer): void;
  setShadowMapSize(px: number): void;
  setCloudQuality(q: CloudQuality): void;
  setCascadeCount?(n: number): void;
  setParticleBudget?(n: number): void;
  sun: DirectionalLight;
  post?: PostSkyInfo;
}

const _v = new Vector3();
const _camPos = new Vector3();
const _keyDir = new Vector3();
const _right = new Vector3();
const _up = new Vector3();
const _fwd = new Vector3();
const _vp = new Vector2();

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
  const renderer = scene.userData.renderer as WebGLRenderer | undefined;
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
    uOvercast: { value: 0 },
    uFlash: { value: 0 },
    uReversed: { value: renderer?.capabilities.reversedDepthBuffer ? 1 : 0 },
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
  const shadow = new CascadedShadow();
  shadow.cascadedGlsl = patchReport.shadow;
  sunLight.shadow = shadow as unknown as DirectionalLight["shadow"];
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
  const weather = new WeatherSystem();
  weather.attach(scene);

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
  let envOvercast = -1;
  let envDirty = true;
  const groundBounce = new Color();
  const tmpColor = new Color();
  const cloudSun = new Color();
  const cloudAmb = new Color();
  const fogTint = new Color();
  const post: PostSkyInfo = {
    sunDir: new Vector3(0, 1, 0), sunLum: 0, sunTint: [1, 0.95, 0.85], sunElevDeg: 30, night: 0, overcast: 0, fog: 0, rain: 0, flash: 0, insideCloud: 0,
  };
  let cascadeCount = 4;
  let tilePx = 2048;
  let frameCount = 0;

  const sky: Sky = {
    sunDirection: new Vector3(0, 1, 0),
    moonDirection: new Vector3(0, -1, 0),
    clouds, sunLight, hemiLight, fog, ready: clouds.ready, weather,
    state: undefined as unknown as AtmosphereState,
    shadowFocus: null,
    shadowRadius: 70,
    originOffset: new Vector2(),
    groundElevation: 120,

    update(timeOfDayHours, camera, dt) {
      hours = timeOfDayHours;
      frameCount++;
      camera.updateMatrixWorld();
      const camPos = _camPos.setFromMatrixPosition(camera.matrixWorld);
      camera.getWorldDirection(_fwd);
      const heading = Math.atan2(_fwd.x, -_fwd.z);
      const camH = Math.max(camPos.y, 1);
      const w = weather.state;
      const oc = weather.active ? w.overcast : 0;

      const st = computeAtmosphere({
        hours, camHeight: camH, camHeadingRad: heading, location, moonPhase, cloudBase: weather.active ? w.cloudBase : clouds.params.baseAltitude,
      });
      sky.state = st;
      sky.sunDirection.set(st.sunDir[0], st.sunDir[1], st.sunDir[2]);
      sky.moonDirection.set(st.moonDir[0], st.moonDir[1], st.moonDir[2]);
      const sunElev = st.sunElevation;
      const dayW = Math.min(1, Math.max(0, (sunElev + 0.05) / 0.3));        // how much daylight there is to be diffused
      const flash = weather.flashLevel * (1 - 0.65 * dayW);                 // lightning matters little in bright daylight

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
      uniforms.uOvercast.value = oc;
      uniforms.uFlash.value = flash;
      if (weather.active) uniforms.uCirrusCover.value = Math.max(0, Math.min(1, w.cirrus));
      (uniforms.uStarRot.value as Matrix3).fromArray(starRotation(hours, location.latitudeDeg));

      // key light (dimmed by an overcast deck; shadows soften with it)
      const keyDir = _keyDir.set(st.keyDir[0], st.keyDir[1], st.keyDir[2]).normalize();
      const dim = 1 - 0.62 * (weather.active ? w.darken : 0) * dayW;        // thick storm cloud also swallows diffuse light
      const sunDim = (1 - 0.9 * oc) * dim;
      sunLight.color.setRGB(st.keyColor[0] * sunDim, st.keyColor[1] * sunDim, st.keyColor[2] * sunDim);
      sunLight.intensity = 1;
      shadow.intensity = 1 - 0.92 * oc;
      // shadow cascades follow the focus (aircraft in chase / tower views, camera otherwise)
      const R = Math.max(6, sky.shadowRadius);
      const focus = sky.shadowFocus ?? camPos.clone().addScaledVector(_fwd, R * 0.35);
      shadow.focus.copy(focus);
      shadow.baseRadius = R;
      shadow.cascadeCount = cascadeCount;
      const texel0 = cascadeTexelSize(R, tilePx);
      shadow.worldBias = Math.max(0.01, texel0 * 1.2);
      sunLight.shadow.normalBias = Math.min(0.15, Math.max(0.01, texel0 * 1.1));
      shadow.filterTexels = 1.5;
      sunLight.target.position.copy(focus);
      sunLight.position.copy(focus).addScaledVector(keyDir, 200);
      sunLight.target.updateMatrixWorld();
      sunLight.updateMatrixWorld();
      sunLight.castShadow = st.keyColor[0] + st.keyColor[1] + st.keyColor[2] > 0.02 && keyDir.y > -0.02;

      // hemisphere / ambient: an overcast deck turns the sun's energy into diffuse sky light; lightning adds a blue-white pulse
      const iblOn = envTarget !== null;
      const ambBoost = (1 + 0.95 * oc * dayW) * dim;
      const ambScale = (iblOn ? 0 : 1) * ambBoost;
      hemiLight.color.setRGB(st.skyIrradiance[0], st.skyIrradiance[1], st.skyIrradiance[2]);
      hemiLight.groundColor.setRGB(st.groundIrradiance[0], st.groundIrradiance[1], st.groundIrradiance[2]);
      hemiLight.intensity = ambScale;
      if (flash > 0.01) {
        const irr = (2.4 / Math.max(st.exposure, 0.3)) * flash;
        hemiLight.color.r += irr * 0.8; hemiLight.color.g += irr * 0.9; hemiLight.color.b += irr * 1.2;
        hemiLight.groundColor.r += irr * 0.2; hemiLight.groundColor.g += irr * 0.22; hemiLight.groundColor.b += irr * 0.3;
        hemiLight.intensity = Math.max(hemiLight.intensity, flash);
      }
      scene.environmentIntensity = ambBoost * (1 + 3.5 * flash / Math.max(st.exposure * 2, 0.5));
      groundBounce.setRGB(st.groundIrradiance[0] / Math.PI, st.groundIrradiance[1] / Math.PI, st.groundIrradiance[2] / Math.PI);

      // visibility / fog = aerial perspective (height-integrated in the shader, see shaderPatch.ts)
      const weatherVis = weather.active ? w.visibilityKm : visKm;
      const vis = weather.active ? Math.min(weatherVis, visKm) : visKm;
      fog.color.setRGB(st.fogColor[0], st.fogColor[1], st.fogColor[2]);
      // grey the haze under cloud, brighten with lightning
      if (oc > 0 || flash > 0) {
        const l = (fog.color.r + fog.color.g + fog.color.b) / 3;
        fog.color.lerp(tmpColor.setRGB(l * 0.92, l * 0.96, l * 1.02), oc * 0.55 * dayW);
        fog.color.multiplyScalar((1 - 0.25 * oc * dayW) * dim);
        fog.color.addScalar(flash * 0.9 / Math.max(st.exposure * 3, 0.6));
      }
      const insideSt = weather.insideStratus;
      fog.density = fogDensityForVisibility(vis);
      if (insideSt > 0.001) {
        // inside the deck: white-out
        fog.density = Math.max(fog.density, 0.0006 + 0.0032 * insideSt);
        fog.color.lerp(tmpColor.setRGB(st.cloudAmbient[0] * 3.5 + 0.02, st.cloudAmbient[1] * 3.5 + 0.02, st.cloudAmbient[2] * 3.5 + 0.02), insideSt * 0.8);
      }
      // sun-side forward-scatter glow in the haze
      const sunUpness = Math.max(0, Math.min(1, (keyDir.y + 0.02) / 0.1));
      fogTint.setRGB(st.keyColor[0], st.keyColor[1], st.keyColor[2]).multiplyScalar(0.0105 * sunUpness * (1 - 0.7 * oc) * (1 + 0.6 * (weather.active ? w.fog : 0)));
      setFogUniforms({ refHeight: 0, falloff: 1 / 3600, glow: fogTint, glowPower: 7, sunDir: keyDir });

      // clouds (cumulus) + weather (stratus, rain, lightning, fog bank, wetness)
      tmpColor.copy(fog.color);
      clouds.origin.copy(sky.originOffset);
      cloudSun.setRGB(st.cloudSunColor[0], st.cloudSunColor[1], st.cloudSunColor[2]).multiplyScalar((1 - 0.55 * oc) * dim);
      cloudAmb.setRGB(st.cloudAmbient[0], st.cloudAmbient[1], st.cloudAmbient[2]).multiplyScalar((1 + 0.4 * oc) * dim);
      weather.update({
        dt, camera, viewport: renderer ? renderer.getDrawingBufferSize(_vp) : _vp.set(960, 540), originOffset: sky.originOffset,
        sunDir: keyDir, sunColor: cloudSun, ambient: cloudAmb, fogColor: tmpColor, fogDensity: fog.density, groundElevation: sky.groundElevation,
      }, clouds);
      clouds.update(dt, camera, st, tmpColor, fog.density, groundBounce, cloudSun, cloudAmb, flash, frameCount);

      // IBL bookkeeping: refresh the PMREM when the sun moved, the altitude changed, the sky got overcast or it is simply old
      envAge += dt;
      const sunMoved = envSun.distanceToSquared(sky.sunDirection) > 0.00045; // ~1.2 deg
      const altMoved = Math.abs(envAlt - camH) > Math.max(300, camH * 0.2);
      const ocMoved = Math.abs(envOvercast - oc) > 0.06;
      const fast = sunElev < 0.12 && sunElev > -0.12;                         // twilight: colours change quickly
      if (sunMoved || altMoved || ocMoved || envAge > (fast ? 8 : 20)) envDirty = true;
      hooks.exposure = st.exposure * (1 + 0.45 * oc * dayW) * (1 + 0.15 * (weather.active ? w.darken : 0) * dayW);
      renderState.night = st.night;

      // post-stack feed
      post.sunDir.copy(sky.sunDirection);
      const T = st.sunTransmittance;
      const tl = 0.2126 * T[0] + 0.7152 * T[1] + 0.0722 * T[2];
      post.sunLum = sky.sunDirection.y > -0.03 ? 620 * tl * (1 - oc) : 0;
      const tm = Math.max(T[0], T[1], T[2], 1e-4);
      post.sunTint = [0.35 + 0.65 * T[0] / tm, 0.35 + 0.65 * T[1] / tm, 0.35 + 0.65 * T[2] / tm];
      post.sunElevDeg = sunElev * 180 / Math.PI;
      post.night = st.night; post.overcast = oc; post.fog = weather.active ? w.fog : 0; post.rain = weather.active ? w.rain : 0;
      post.flash = flash; post.insideCloud = Math.max(clouds.insideFactor(), insideSt);
    },

    setLocation(loc) { location = { ...loc }; envDirty = true; },
    setMoonPhase(p) { moonPhase = p; envDirty = true; },
    setVisibility(km) { visKm = Math.max(0.3, km); },
    setCloudCoverage(c) { if (weather.active) weather.set({ cover: c }); else clouds.setCoverage(c); },
    setCirrusCoverage(c) { uniforms.uCirrusCover.value = Math.max(0, Math.min(1, c)); },
    setCloudQuality(q) { clouds.setQuality(q); },
    setShadowMapSize(px) {
      tilePx = px;
      if (sunLight.shadow.mapSize.x === px) return;
      sunLight.shadow.mapSize.set(px, px);
      sunLight.shadow.map?.dispose();
      (sunLight.shadow as unknown as { map: unknown }).map = null;
    },
    setCascadeCount(n) { cascadeCount = Math.max(1, Math.min(4, Math.round(n))); },
    setWeather(wp) { weather.set(wp); },
    getWeather() { return { ...weather.state }; },
    dispose() {
      scene.remove(dome, sunLight, sunLight.target, hemiLight, clouds.mesh);
      weather.detach();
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
    post,
    prepare(renderer) {
      if (!envDirty) return;
      envDirty = false; envAge = 0;
      envSun.copy(sky.sunDirection);
      envAlt = uniforms.uCamH.value as number;
      envOvercast = uniforms.uOvercast.value as number;
      pmrem ??= new PMREMGenerator(renderer);
      const prev = envTarget;
      // dome with the camera at the observer's altitude; no sun disc (the DirectionalLight supplies the highlight)
      envTarget = pmrem.fromScene(envScene, 0, 0.1, 10, { size: 128 });
      scene.environment = envTarget.texture;
      prev?.dispose();
    },
    setShadowMapSize: (px) => sky.setShadowMapSize(px),
    setCloudQuality: (q) => clouds.setQuality(q),
    setCascadeCount: (n) => sky.setCascadeCount(n),
    setParticleBudget: (n) => weather.setParticleBudget(n),
  };
  scene.userData.openSkies = hooks;
  const preset = scene.userData.qualityPreset as { shadowMap: number; clouds: CloudQuality; cascades?: number; particles?: number } | undefined;
  if (preset) {
    sky.setShadowMapSize(preset.shadowMap); clouds.setQuality(preset.clouds);
    if (preset.cascades) sky.setCascadeCount(preset.cascades);
    if (preset.particles) weather.setParticleBudget(preset.particles);
  }
  return sky;
}
