/**
 * WeatherSystem: owns the smoothly interpolated weather state and every weather-driven visual that is not part of the sky dome:
 * stratus deck, rain/snow particles, lightning (flash + bolt), ground-fog bank, wetness. It also drives the cumulus layer
 * (coverage, base altitude, darkness, wind) once `setWeather` has been called; before that the legacy sky setters stay in charge.
 */
import { Camera, Color, Scene, Vector2, Vector3 } from 'three';
import type { CloudLayer } from '../clouds';
import { osUniforms, setFogUniforms } from '../shaderPatch';
import { LightningSystem } from './lightning';
import { PrecipLayer } from './precip';
import { StratusLayer } from './stratus';
import {
  CLEAR_STATE, WeatherParams, WeatherState, bankDensity, resolveTarget, stepWeather,
} from './state';

export * from './state';
export { generateBolt } from './lightning';

export interface WeatherContext {
  dt: number;
  camera: Camera;
  /** drawing-buffer size, for pixel-width particles */
  viewport: Vector2;
  originOffset: Vector2;
  sunDir: Vector3;
  /** irradiance colour of the key light at cloud altitude */
  sunColor: Color;
  ambient: Color;
  fogColor: Color;
  fogDensity: number;
  /** metres MSL of the terrain under the airport (ground-fog bank base) */
  groundElevation: number;
}

const _tint = new Color();
const _wind = new Vector2();

export class WeatherSystem {
  /** true after the first setWeather(): from then on the weather drives clouds / fog / visibility. */
  active = false;
  state: WeatherState = { ...CLEAR_STATE };
  target: WeatherState = { ...CLEAR_STATE };
  params: WeatherParams = {};
  readonly stratus = new StratusLayer();
  readonly precip = new PrecipLayer(20000);
  readonly lightning = new LightningSystem();
  /** current lightning flash 0..1 (read by sky / renderer) */
  flashLevel = 0;
  /** 0..1: the camera is inside the stratus slab (whiteout) */
  insideStratus = 0;
  private scene: Scene | null = null;

  attach(scene: Scene) {
    this.scene = scene;
    scene.add(this.stratus.mesh, this.precip.mesh, this.lightning.mesh);
  }
  detach() {
    this.scene?.remove(this.stratus.mesh, this.precip.mesh, this.lightning.mesh);
    this.stratus.dispose(); this.precip.dispose(); this.lightning.dispose();
  }

  setParticleBudget(n: number) { this.precip.setBudget(n); }

  /** Request a weather change; the state converges smoothly (tens of seconds). Merges with the previous request. */
  set(p: WeatherParams) {
    this.active = true;
    // a new preset replaces the previous request; bare overrides merge into it
    this.params = p.preset ? { ...p } : { ...this.params, ...p };
    this.target = resolveTarget(this.params, this.params.preset ? CLEAR_STATE : this.target);
  }

  /** Jump to the target state immediately (scene load, tests, screenshots). */
  snap() { this.state = { ...this.target }; }

  /** Trigger a strike now (testing / scripted events). `intensity` 0..1 scales the flash. */
  flash(intensity = 1, camera?: Camera, cloudBase = 1000) {
    const cam = camera ?? undefined;
    const pos = new Vector3();
    if (cam) { cam.updateMatrixWorld(); pos.setFromMatrixPosition(cam.matrixWorld); }
    const fwd = new Vector3(0, 0, -1);
    if (cam) fwd.applyQuaternion(cam.quaternion);
    const bearing = Math.atan2(fwd.x, -fwd.z);
    this.lightning.trigger(pos, cloudBase, 1400, bearing + 0.1);
    (this.lightning as unknown as { sinceStrike: number }).sinceStrike = 0.16 + (1 - intensity) * 0.4;
  }

  update(c: WeatherContext, clouds: CloudLayer) {
    if (this.active) {
      this.state = stepWeather(this.state, this.target, c.dt);
      const s = this.state;
      clouds.setCoverage(s.cover);
      clouds.setBaseAltitude(s.cloudBase);
      clouds.windSpeed.set(s.windX, s.windZ);
      clouds.setWeatherLook(s.darken, s.density);
    }
    const s = this.state;
    osUniforms.osWet.value = s.wetness;

    // lightning: only in storms (scheduler) but a manual flash() always plays out
    this.lightning.update(c.dt, this.active ? s.storm : 0, c.camera, s.cloudBase, c.viewport);
    this.flashLevel = this.lightning.flash * (0.35 + 0.65 * Math.max(s.storm, this.lightning.lastStrike.time >= 0 ? 1 : 0));

    // stratus deck
    _wind.set(s.windX, s.windZ);
    this.stratus.update(c.dt, c.camera, this.active ? s.stratus : 0, s.darken, s.cloudBase + 160, c.originOffset, _wind, c.sunDir, c.sunColor, c.ambient, c.fogColor, c.fogDensity, this.flashLevel);
    const camY = c.camera.matrixWorld.elements[13];
    this.insideStratus = this.active ? this.stratus.insideFactor(camY, s.stratus) : 0;

    // precipitation
    const amount = this.active ? s.rain : 0;
    _tint.copy(c.fogColor).multiplyScalar(0.85).addScalar(0.02);
    this.precip.update(c.camera, c.dt, amount, s.snow, { x: s.windX, z: s.windZ }, _tint, c.viewport, this.flashLevel);

    // ground-fog bank
    const bd = this.active ? bankDensity(s.fog) : 0;
    setFogUniforms({
      bank: bd > 0 ? { density: bd, falloff: 1 / (90 + 140 * s.fog), base: c.groundElevation + 4, brightness: 1.05 } : null,
    });
  }
}
