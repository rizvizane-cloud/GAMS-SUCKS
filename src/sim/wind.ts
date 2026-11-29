/**
 * Optional wind helper: uniform mean wind plus seeded, deterministic gusts/turbulence.
 * Turbulence is a first-order Gauss-Markov (Dryden-like) process per axis whose correlation
 * time is L/V, so the aircraft "flies through" frozen-ish eddies. The caller feeds the result to
 * FlightModel.step() as the `wind` argument. Units: m/s, m, s.
 */
import type { Wind } from '../contract';

/** Small, fast, seedable PRNG (mulberry32). Returns floats in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface WindModel {
  /** Advance the gust state by dt (s) and return the total wind (world frame, m/s, direction air moves towards). */
  sample(dt: number, airspeed: number, altitudeAGL: number): Wind;
  /** Mean wind (world frame) — mutable. */
  mean: Wind;
  /** RMS turbulence intensity at 300 m AGL and above, m/s — mutable. */
  intensity: number;
}

/**
 * Create a wind model.
 * @param mean       mean wind vector (world frame, m/s) at 10 m AGL and above (log-ish shear below)
 * @param intensity  turbulence RMS (m/s): ~0.5 light, 1.5 moderate, 3 severe
 * @param seed       PRNG seed (deterministic)
 */
export function createWindModel(mean: Wind = { x: 0, y: 0, z: 0 }, intensity = 0, seed = 1): WindModel {
  const rnd = mulberry32(seed);
  const gauss = (): number => {
    const u = Math.max(rnd(), 1e-12), v = rnd();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  const g = { x: 0, y: 0, z: 0 };
  const out: Wind = { x: 0, y: 0, z: 0 };
  const model: WindModel = {
    mean: { ...mean },
    intensity,
    sample(dt, airspeed, agl) {
      // Low-altitude scale lengths shrink near the ground (MIL-F-8785C style simplification).
      const h = Math.max(agl, 3);
      const Lh = Math.min(533, Math.max(30, 6 * h));
      const Lv = Math.min(533, Math.max(10, h));
      const sig = model.intensity * Math.min(1, 0.5 + h / 600);
      const V = Math.max(airspeed, 5);
      const step = (x: number, L: number, s: number): number => {
        const a = Math.exp(-(dt * V) / L);
        return a * x + Math.sqrt(1 - a * a) * s * gauss();
      };
      g.x = step(g.x, Lh, sig);
      g.z = step(g.z, Lh, sig);
      g.y = step(g.y, Lv, sig * 0.7);
      // Wind shear below 10 m (power law, exponent 1/7)
      const shear = agl < 10 ? Math.pow(Math.max(agl, 0.3) / 10, 1 / 7) : 1;
      out.x = model.mean.x * shear + g.x;
      out.y = model.mean.y + g.y;
      out.z = model.mean.z * shear + g.z;
      return out;
    },
  };
  return model;
}

/** Wind vector (world frame) for a meteorological report: direction the wind blows FROM (rad, 0 = N, clockwise), speed m/s. */
export function windFromReport(fromRad: number, speed: number): Wind {
  // Air moves TOWARDS fromRad + pi. North = -Z, East = +X.
  const to = fromRad + Math.PI;
  return { x: Math.sin(to) * speed, y: 0, z: -Math.cos(to) * speed };
}
