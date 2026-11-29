import { describe, it, expect } from 'vitest';
import { createFlightModel } from '../src/sim';
import { createTerrainProvider } from '../src/world';
import { DEFAULT_CONTROLS } from '../src/contract';
import type { ControlInputs } from '../src/contract';

const KT = 1.9438;

/** Fly the real sim over the real procedural terrain with a simple pilot: full power, centreline, rotate, climb. */
function takeoff(seconds: number) {
  const terrain = createTerrainProvider();
  const m = createFlightModel();
  m.reset({ x: 0, z: 700, headingRad: 0, altitudeAGL: 0, airspeed: 0, engineRunning: true }, terrain);
  const c: ControlInputs = { ...DEFAULT_CONTROLS, throttle: 1, mixture: 1 };
  const dt = 1 / 120;
  let liftoffZ: number | null = null, liftoffIAS = 0, maxX = 0, crashed = false, airborneT = 0;
  for (let i = 0; i < seconds * 120; i++) {
    const d = m.flightData(terrain);
    const s = m.state;
    maxX = Math.max(maxX, Math.abs(s.position.x));
    // rudder holds the centreline & heading 0 (north is -Z)
    c.rudder = Math.max(-1, Math.min(1, -(s.position.x * 0.02) + (d.heading > Math.PI ? d.heading - 2 * Math.PI : d.heading) * -1.5));
    c.aileron = Math.max(-1, Math.min(1, -d.roll * 1.5));
    const ias = d.ias * KT;
    // Rotate at 55 kt toward ~9 deg pitch, then hold a speed-dependent climb attitude (~74 kt best-rate).
    const target = s.onGround ? (ias > 55 ? 0.16 : 0) : Math.max(0.03, Math.min(0.17, 0.10 + (ias - 74) * 0.01));
    c.elevator = Math.max(-1, Math.min(1, (target - d.pitch) * 4 + (s.onGround ? 0 : -s.angularVelocity.x * 1.0)));
    m.step(dt, c, terrain, { x: 0, y: 0, z: 0 });
    airborneT = m.state.onGround ? 0 : airborneT + dt;
    if (airborneT > 0.5 && liftoffZ === null) { liftoffZ = m.state.position.z; liftoffIAS = ias; } // sustained, not a bounce
    if (m.state.crashed) { crashed = true; break; }
  }
  return { m, terrain, liftoffZ, liftoffIAS, maxX, crashed, final: m.flightData(terrain) };
}

describe('takeoff on the real runway and terrain', () => {
  const r = takeoff(80);
  it('does not crash and stays on the runway while accelerating', () => {
    expect(r.crashed).toBe(false);
    expect(r.maxX).toBeLessThan(15); // within the 30 m wide runway
  });
  it('lifts off inside the runway length at a realistic speed', () => {
    expect(r.liftoffZ).not.toBeNull();
    const roll = 700 - (r.liftoffZ as number);
    expect(roll).toBeGreaterThan(150);
    expect(roll).toBeLessThan(550); // a light trainer at sea-level-ish density altitude
    expect(r.liftoffIAS).toBeGreaterThan(48);
    expect(r.liftoffIAS).toBeLessThan(75);
  });
  it('climbs away from the plateau', () => {
    expect(r.final.altitudeAGL).toBeGreaterThan(150); // after 80 s incl. the ground roll
    expect(r.final.verticalSpeed * 196.85).toBeGreaterThan(400); // ft/min, light trainer at full power
    expect(r.final.ias * KT).toBeGreaterThan(55);
  });
});
