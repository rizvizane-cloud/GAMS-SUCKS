/**
 * Pure weather state machine (no three.js, unit-tested in tests/fx.test.ts).
 *
 * `WeatherParams` is the public request (`sky.setWeather(...)`); `WeatherState` is the smoothly interpolated state every renderer
 * subsystem reads (clouds, stratus deck, rain particles, lightning, fog, wetness, grade).
 */
export type WeatherPreset = 'clear' | 'scattered' | 'overcast' | 'rain' | 'storm' | 'fog';
export const WEATHER_PRESETS: WeatherPreset[] = ['clear', 'scattered', 'overcast', 'rain', 'storm', 'fog'];

export interface WeatherParams {
  preset?: WeatherPreset;
  /** 0..1 precipitation intensity (overrides the preset) */
  rain?: number;
  /** 0..1 fog (ground-fog bank + haze) */
  fog?: number;
  /** 0..1 cloud cover (cumulus + overcast deck) */
  cover?: number;
  /** wind the air moves TOWARDS, m/s (world X east / Z south) */
  wind?: { x: number; z: number };
  /** make the precipitation snow (slow, soft flakes) */
  snow?: boolean;
}

export interface WeatherState {
  /** cumulus cover 0..1 (CloudLayer.coverage) */
  cover: number;
  /** stratus deck cover 0..1 (overcast ceiling) */
  stratus: number;
  /** cirrus cover 0..1 */
  cirrus: number;
  /** 0 clear .. 1 fully overcast: dims the sun, greys the sky, softens shadows */
  overcast: number;
  rain: number;
  storm: number;
  fog: number;
  /** horizontal visibility in km */
  visibilityKm: number;
  /** cloud-base altitude MSL (m) */
  cloudBase: number;
  /** 0..1 darkening of cloud bodies (storm) */
  darken: number;
  /** extinction multiplier of the cumulus (denser towers in storms) */
  density: number;
  windX: number; windZ: number;
  /** surface wetness 0..1 (integrates rain with slow drying) */
  wetness: number;
  snow: boolean;
}

export const CLEAR_STATE: WeatherState = {
  cover: 0.12, stratus: 0, cirrus: 0.28, overcast: 0, rain: 0, storm: 0, fog: 0, visibilityKm: 60, cloudBase: 2200, darken: 0, density: 1,
  windX: 7, windZ: 3, wetness: 0, snow: false,
};

const P = (o: Partial<WeatherState>): WeatherState => ({ ...CLEAR_STATE, ...o });
export const PRESET_TARGETS: Record<WeatherPreset, WeatherState> = {
  clear: P({}),
  scattered: P({ cover: 0.42, cirrus: 0.4, visibilityKm: 45, cloudBase: 2000 }),
  overcast: P({ cover: 0.85, stratus: 0.85, cirrus: 0.1, overcast: 0.85, visibilityKm: 16, cloudBase: 1500, darken: 0.35, windX: 9, windZ: 4 }),
  rain: P({ cover: 0.92, stratus: 1, cirrus: 0.0, overcast: 0.95, rain: 0.65, fog: 0.12, visibilityKm: 7, cloudBase: 1200, darken: 0.55, density: 1.2, windX: 10, windZ: 5 }),
  storm: P({ cover: 1.0, stratus: 1, cirrus: 0.0, overcast: 1.0, rain: 1.0, storm: 1, fog: 0.18, visibilityKm: 4, cloudBase: 950, darken: 0.8, density: 1.5, windX: 16, windZ: 8 }),
  fog: P({ cover: 0.25, stratus: 0.2, cirrus: 0.1, overcast: 0.35, fog: 1, visibilityKm: 2.2, cloudBase: 1500, darken: 0.1, windX: 2, windZ: 1 }),
};

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/** The state a request converges to. Explicit `rain` / `fog` / `cover` / `wind` override the preset's values. */
export function resolveTarget(p: WeatherParams, base: WeatherState = CLEAR_STATE): WeatherState {
  const t = { ...(p.preset ? PRESET_TARGETS[p.preset] : base) };
  if (p.cover !== undefined) {
    const c = clamp01(p.cover);
    t.cover = c; t.stratus = c > 0.6 ? clamp01((c - 0.6) / 0.35) : 0; t.overcast = Math.max(t.overcast * 0, t.stratus * 0.9);
    t.cirrus = clamp01(0.45 * (1 - c));
    t.cloudBase = p.preset ? t.cloudBase : 2200 - 900 * c;
  }
  if (p.rain !== undefined) {
    const r = clamp01(p.rain);
    t.rain = r;
    // rain needs a ceiling: raise cover / overcast to at least what the intensity implies
    t.stratus = Math.max(t.stratus, clamp01(0.4 + r * 0.6)); t.cover = Math.max(t.cover, clamp01(0.5 + r * 0.45));
    t.overcast = Math.max(t.overcast, 0.5 + 0.5 * r); t.darken = Math.max(t.darken, 0.25 + 0.4 * r);
    t.visibilityKm = Math.min(t.visibilityKm, 14 - 10 * r); t.cloudBase = Math.min(t.cloudBase, 1500 - 400 * r);
  }
  if (p.fog !== undefined) {
    const f = clamp01(p.fog);
    t.fog = f; t.visibilityKm = Math.min(t.visibilityKm, 60 - 58 * f);
    t.overcast = Math.max(t.overcast, 0.35 * f);
  }
  if (p.wind) { t.windX = p.wind.x; t.windZ = p.wind.z; }
  if (p.snow !== undefined) t.snow = p.snow;
  if (t.storm > 0.5 || (p.rain !== undefined && p.rain > 0.9 && p.cover !== undefined && p.cover > 0.9)) t.storm = Math.max(t.storm, 0.0);
  return t;
}

/** Time constants (seconds) per channel: sky changes over tens of seconds, fog/visibility a little slower, wetness slowest. */
const RATES: Record<string, number> = {
  cover: 25, stratus: 30, cirrus: 30, overcast: 20, rain: 12, storm: 18, fog: 35, visibilityKm: 25, cloudBase: 40, darken: 25, density: 25, windX: 15, windZ: 15,
};

/** Advance `cur` towards `target` (exponential approach per channel); wetness integrates rain separately. */
export function stepWeather(cur: WeatherState, target: WeatherState, dt: number): WeatherState {
  const out: WeatherState = { ...cur, snow: target.snow };
  for (const k of Object.keys(RATES)) {
    const key = k as keyof WeatherState;
    const a = cur[key] as number, b = target[key] as number;
    (out as unknown as Record<string, number>)[k] = a + (b - a) * (1 - Math.exp(-dt / RATES[k]));
  }
  // wetness: rises with rain (tau ~ 40 s at full rain), dries slowly (tau ~ 240 s); fog adds a little dampness
  const wetTarget = Math.min(1, cur.rain * 1.6 + target.fog * 0.15);
  const tau = wetTarget > cur.wetness ? 40 : 240;
  out.wetness = cur.wetness + (wetTarget - cur.wetness) * (1 - Math.exp(-dt / tau));
  return out;
}

/** Lightning scheduler: returns the time (s) until the next strike for the given storm intensity and a uniform random in [0,1). */
export function nextStrikeDelay(storm: number, u: number): number {
  const mean = 16 - 11 * Math.min(1, Math.max(0, storm));
  return Math.max(1.2, -Math.log(Math.max(1e-3, 1 - u)) * mean * 0.6 + 1.5);
}

/** Flash envelope (0..1) at time `t` seconds after a strike: sharp leader pulse, brief dip, bigger return stroke, exponential tail. */
export function flashEnvelope(t: number): number {
  if (t < 0) return 0;
  const pulse = (c: number, w: number, a: number) => a * Math.exp(-Math.pow((t - c) / w, 2));
  return Math.min(1, pulse(0.04, 0.025, 0.55) + pulse(0.16, 0.035, 1.0) + pulse(0.30, 0.05, 0.45) + 0.25 * Math.exp(-t * 6) * (t > 0.16 ? 1 : 0));
}

/** Visibility (km) -> exponential-squared fog density (1/m): the original `1.75 / (vis * 1000)` law. */
export function fogDensityForVisibility(km: number): number { return 1.75 / (Math.max(0.1, km) * 1000); }

/** Ground-fog bank density (1/m) for fog amount 0..1 (visibility inside the bank ~ 3/density). */
export function bankDensity(fog: number): number { return fog <= 0.02 ? 0 : 0.0006 + 0.0034 * clamp01(fog) * clamp01(fog); }
