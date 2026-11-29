/**
 * Test harness for the autopilot: flies the real airliner sim on the flat-terrain stub with the AP in the loop.
 * The sim steps at 1/120 s; the autopilot is updated at 60 Hz (every second step) like the real frame loop.
 */
import type { ControlInputs, FlightData, Wind } from '../src/contract';
import { createAutopilot, type AutopilotContext, type RunwayRef } from '../src/autopilot';
import { AirlinerFlightModel, createFlightModel, isaAtmosphere, performanceNumbers, tasFromCas } from '../src/sim';
import { CALM, ctl, DEG, DT, flatTerrain, FT, KT, type Airliner } from './simHelpers';

export const TERRAIN = flatTerrain(0);
/** 3,600 m x 45 m runway centred at the origin, landing direction north (threshold at z = +1800). */
export const RWY: RunwayRef = { id: '36', x: 0, z: 0, headingRad: 0, lengthM: 3600, widthM: 45, elevationM: 0 };
export const CTX: AutopilotContext = { runways: [RWY] };
export const NMI = 1852;

export interface Harness {
  fm: AirlinerFlightModel;
  ap: ReturnType<typeof createAutopilot>;
  pilot: ControlInputs;
  wind: Wind;
  t: number;
  last: ControlInputs;
  d: FlightData;
  apTimeMs: number; apCalls: number;
  /** run for `seconds`; hook is called after every sim step, return true to stop */
  run(seconds: number, hook?: (h: Harness) => boolean | void): number;
}

export function harness(fm: AirlinerFlightModel, pilot: ControlInputs, wind: Wind = CALM, apHz = 60): Harness {
  const ap = createAutopilot(fm.aircraftId);
  const every = Math.max(1, Math.round(120 / apHz));
  let k = 0;
  const h: Harness = {
    fm, ap, pilot, wind, t: 0, last: pilot, d: fm.flightData(TERRAIN), apTimeMs: 0, apCalls: 0,
    run(seconds, hook) {
      const n = Math.round(seconds / DT);
      for (let i = 0; i < n; i++) {
        if (k++ % every === 0) {
          h.d = fm.flightData(TERRAIN);
          const t0 = performance.now();
          h.last = ap.update(every * DT, h.d, fm.state, h.pilot, CTX);
          h.apTimeMs += performance.now() - t0; h.apCalls++;
        }
        fm.step(DT, h.last, TERRAIN, h.wind);
        h.t += DT;
        h.d = fm.flightData(TERRAIN);
        if (fm.state.crashed) return h.t;
        if (hook && hook(h) === true) return h.t;
      }
      return h.t;
    },
  };
  return h;
}

/** Airborne spawn at an IAS (kt) / altitude (ft) / heading / position, clean unless opts say otherwise. */
export function spawnAir(id: Airliner, kias: number, altFt: number, o: { x?: number; z?: number; headingDeg?: number; flapsDetent?: number; gearDown?: boolean; massKg?: number } = {}) {
  const fm = createFlightModel(id);
  if (o.massKg !== undefined) {
    const m = fm.data.mass; const fuel = 0.4 * m.maxFuel;
    fm.setLoadout({ fuelKg: fuel, payloadKg: Math.max(0, o.massKg - m.oew - fuel) });
  }
  const alt = altFt * FT;
  const tas = tasFromCas(kias * KT, isaAtmosphere(alt));
  fm.reset({ x: o.x ?? 0, z: o.z ?? 0, headingRad: (o.headingDeg ?? 0) * DEG, altitudeAGL: alt, airspeed: tas, engineRunning: true }, TERRAIN,
    { flapsDetent: o.flapsDetent ?? 0, gearDown: o.gearDown ?? false });
  const n = fm.data.info.flapDetentsDeg.length;
  const pilot = ctl({
    throttle: fm.lastTrim!.throttle, elevatorTrim: fm.lastTrim!.elevatorTrim,
    flaps: (o.flapsDetent ?? 0) / (n - 1), gear: o.gearDown ? 1 : 0,
  });
  return { fm, pilot };
}

export const vrefOf = (fm: AirlinerFlightModel): number => performanceNumbers(fm.aircraftId, fm.massKg).vref;
export const altFt = (h: Harness): number => h.d.altitudeMSL / FT;
export const iasKt = (h: Harness): number => h.d.ias / KT;
export const hdgDeg = (h: Harness): number => (h.d.heading / DEG + 360) % 360;
export const angDiffDeg = (a: number, b: number): number => ((a - b + 540) % 360) - 180;
