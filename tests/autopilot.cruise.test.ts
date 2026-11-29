/**
 * Autopilot in cruise: altitude / heading / speed hold, 90 deg turn, VS select, pilot override disconnect,
 * A/THR lever disconnect, the inert trainer autopilot and the per-update cost. Flies the real airliner sim.
 */
import { describe, expect, it } from 'vitest';
import { createAutopilot } from '../src/autopilot';
import { createFlightModel } from '../src/sim';
import { angDiffDeg, altFt, CTX, harness, hdgDeg, iasKt, spawnAir, TERRAIN, vrefOf } from './autopilotHarness';
import { ctl, FPM, type Airliner } from './simHelpers';

const FLEET: Airliner[] = ['corvid-n200', 'albatross-w300', 'kestrel-t70'];

function cruise(id: Airliner, altitudeFt: number) {
  const probe = spawnAir(id, 200, altitudeFt);
  const v = Math.round(vrefOf(probe.fm) + 60);
  const { fm, pilot } = spawnAir(id, v, altitudeFt);
  const h = harness(fm, pilot);
  h.ap.setTargets({ targetAltitudeFt: altitudeFt, targetHeadingDeg: 0, targetSpeedKt: v });
  h.ap.action('apToggle'); h.ap.action('athrToggle');
  return { h, v, fm };
}

describe.each(FLEET)('%s cruise modes', (id) => {
  it('holds altitude, heading and speed, then turns 90 deg with <= 25 deg bank and no overshoot', () => {
    const { h, v } = cruise(id, 3000);
    h.run(60);
    let altDev = 0, hdgDev = 0, spdDev = 0;
    h.run(90, () => {
      altDev = Math.max(altDev, Math.abs(altFt(h) - 3000));
      hdgDev = Math.max(hdgDev, Math.abs(angDiffDeg(hdgDeg(h), 0)));
      spdDev = Math.max(spdDev, Math.abs(iasKt(h) - v));
    });
    expect(h.ap.state.ap).toBe(true);
    expect(h.ap.state.vertical).toBe('ALT');
    expect(h.ap.state.lateral).toBe('HDG');
    expect(h.ap.state.speedMode).toBe('SPEED');
    // turn
    h.ap.setTargets({ targetHeadingDeg: 90 });
    let maxBank = 0, overshoot = 0, turnAlt = 0;
    h.run(150, () => {
      maxBank = Math.max(maxBank, Math.abs(h.d.roll) * 57.2958);
      overshoot = Math.max(overshoot, angDiffDeg(hdgDeg(h), 90));
      turnAlt = Math.max(turnAlt, Math.abs(altFt(h) - 3000));
    });
    let hdgAfter = 0;
    h.run(30, () => { hdgAfter = Math.max(hdgAfter, Math.abs(angDiffDeg(hdgDeg(h), 90))); });
    console.log(`${id} hold @${v} kt: alt +-${altDev.toFixed(1)} ft, hdg +-${hdgDev.toFixed(2)} deg, spd +-${spdDev.toFixed(2)} kt | turn 90: max bank ${maxBank.toFixed(1)} deg, overshoot ${overshoot.toFixed(2)} deg, alt dev ${turnAlt.toFixed(0)} ft, hdg after +-${hdgAfter.toFixed(2)} | ${(1000 * h.apTimeMs / h.apCalls).toFixed(1)} us/update`);
    expect(h.fm.state.crashed).toBe(false);
    expect(altDev).toBeLessThan(40);
    expect(hdgDev).toBeLessThan(1);
    expect(spdDev).toBeLessThan(2);
    expect(maxBank).toBeLessThanOrEqual(25);
    expect(overshoot).toBeLessThan(2);
    expect(turnAlt).toBeLessThan(100);
    expect(hdgAfter).toBeLessThan(1);
    expect(h.apTimeMs / h.apCalls).toBeLessThan(0.1);
  });

  it('VS select holds +1500 / -1500 fpm within 150 fpm', () => {
    const { h } = cruise(id, 8000);
    h.run(10);
    h.ap.setTargets({ targetAltitudeFt: 14_000, targetVsFpm: 1500 });
    h.run(20);
    expect(h.ap.state.vertical).toBe('VS');
    let devUp = 0;
    h.run(60, () => { devUp = Math.max(devUp, Math.abs(h.d.verticalSpeed / FPM - 1500)); });
    h.ap.setTargets({ targetAltitudeFt: 3000, targetVsFpm: -1500 });
    h.run(20);
    let devDn = 0;
    h.run(60, () => { devDn = Math.max(devDn, Math.abs(h.d.verticalSpeed / FPM + 1500)); });
    console.log(`${id} VS select: +1500 dev ${devUp.toFixed(0)} fpm, -1500 dev ${devDn.toFixed(0)} fpm`);
    expect(h.ap.state.vertical).toBe('VS');
    expect(devUp).toBeLessThan(150);
    expect(devDn).toBeLessThan(150);
    // reaching the selected altitude in VS captures it
    h.ap.setTargets({ targetAltitudeFt: Math.round((altFt(h) - 1000) / 100) * 100 });
    const tgt = h.ap.state.targetAltitudeFt;
    let under = 0;
    h.run(120, () => { under = Math.max(under, tgt - altFt(h)); });
    expect(h.ap.state.vertical).toBe('ALT');
    expect(under).toBeLessThan(150);
    expect(Math.abs(altFt(h) - tgt)).toBeLessThan(40);
  });

  it('stick override disconnects the AP (FD and A/THR stay); thrust lever disconnects the A/THR', () => {
    const { h } = cruise(id, 5000);
    h.run(5);
    h.pilot.elevator = 0.5;
    h.run(0.2);
    expect(h.ap.state.ap).toBe(true); // a brief nudge is tolerated
    h.pilot.elevator = 0;
    h.run(1);
    h.pilot.aileron = -0.6;
    h.run(0.6);
    expect(h.ap.state.ap).toBe(false);
    expect(h.ap.state.athr).toBe(true);
    h.pilot.aileron = 0;
    h.run(1);
    expect(h.last.aileron).toBe(0); // pilot's own inputs pass through
    // FD bars are still computed with the AP off
    h.ap.action('fdToggle');
    expect(h.ap.state.fd).toBe(true);
    const hdg0 = Math.round(hdgDeg(h));
    h.ap.setTargets({ targetHeadingDeg: (hdg0 + 60) % 360 });
    h.run(6);
    expect(h.ap.state.fdRoll).toBeGreaterThan(0.05); // commands a right bank towards the new heading
    expect(h.ap.state.lateral).toBe('HDG');
    // thrust lever moved by the pilot -> A/THR off; with both off the pilot controls come back untouched
    h.pilot.throttle = Math.min(1, h.pilot.throttle + 0.25);
    h.run(0.5);
    expect(h.ap.state.athr).toBe(false);
    const d = h.fm.flightData(TERRAIN);
    expect(h.ap.update(1 / 60, d, h.fm.state, h.pilot, CTX)).toBe(h.pilot);
    expect(h.fm.state.crashed).toBe(false);
  });
});

describe('unsupported aircraft', () => {
  it('the trainer gets a harmless autopilot that stays OFF', () => {
    const ap = createAutopilot('sparrow-gs1');
    const fm = createFlightModel('sparrow-gs1');
    fm.reset({ x: 0, z: 0, headingRad: 0, altitudeAGL: 600, airspeed: 50, engineRunning: true }, TERRAIN);
    const pilot = ctl({ throttle: 0.7 });
    ap.action('apToggle'); ap.action('athrToggle'); ap.action('fdToggle'); ap.action('apprToggle'); ap.engageTakeoff();
    ap.setTargets({ targetAltitudeFt: 9000 });
    const out = ap.update(1 / 60, fm.flightData(TERRAIN), fm.state, pilot, CTX);
    expect(out).toBe(pilot);
    expect(ap.state.ap).toBe(false);
    expect(ap.state.athr).toBe(false);
    expect(ap.state.fd).toBe(false);
    expect(ap.state.lateral).toBe('OFF');
    expect(ap.state.vertical).toBe('OFF');
    // switching to an airliner enables it
    ap.setAircraft('corvid-n200');
    expect(ap.info.supported).toBe(true);
  });
});
