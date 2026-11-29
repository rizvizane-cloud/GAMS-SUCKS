/**
 * TOGA take-off with the autopilot on a runway: full thrust, centreline / runway heading on the roll,
 * rotation at VR, climb at V2+10, then CLB to the selected altitude. The pilot only raises the gear.
 */
import { describe, expect, it } from 'vitest';
import { performanceNumbers, takeoffDetent } from '../src/sim';
import { altFt, angDiffDeg, harness, hdgDeg, iasKt, TERRAIN } from './autopilotHarness';
import { ctl, FPM, FT, onRunway, type Airliner } from './simHelpers';

const FLEET: [Airliner, number][] = [['corvid-n200', 70_000], ['albatross-w300', 230_000], ['kestrel-t70', 22_000]];

describe.each(FLEET)('%s TOGA take-off at %i kg', (id, massKg) => {
  it('rolls on the centreline, rotates at VR, climbs away at V2+10 holding the runway heading', () => {
    const fm = onRunway(id, massKg, undefined, TERRAIN);
    // line up at the south end of the 3,600 m runway (threshold z = +1800), 1.5 m right of the centreline
    fm.state.position.z = 1750; fm.state.position.x = 1.5;
    const n = fm.data.info.flapDetentsDeg.length;
    const det = takeoffDetent(id);
    const pilot = ctl({ throttle: 0, flaps: det / (n - 1), gear: 1, brakes: 0, speedbrakeArmed: false, autobrake: 0 });
    const h = harness(fm, pilot);
    const P = performanceNumbers(id, fm.massKg);
    h.ap.setTargets({ targetAltitudeFt: 6000 });
    h.ap.engageTakeoff();
    let rotKias = 0, liftZ = NaN, maxRollX = 0, maxHdgAir = 0, maxPitch = 0, tail = false, airborneT = -1, maxBank = 0;
    let climbFpm = 0, kias1000 = 0;
    h.run(420, () => {
      const s = fm.state, d = h.d;
      const ias = iasKt(h);
      if (!rotKias && d.pitch > 1.0 * Math.PI / 180 && s.onGround) rotKias = ias;
      if (s.onGround && airborneT < 0) maxRollX = Math.max(maxRollX, Math.abs(s.position.x));
      if (!s.onGround && airborneT < 0) { airborneT = h.t; liftZ = 1800 - s.position.z; }
      if (airborneT > 0 && h.t > airborneT + 3) maxHdgAir = Math.max(maxHdgAir, Math.abs(angDiffDeg(hdgDeg(h), 0)));
      maxBank = Math.max(maxBank, Math.abs(d.roll) * 57.3);
      maxPitch = Math.max(maxPitch, d.pitch * 57.3);
      if (fm.diagnostics.warnings.tailStrike && !tail) { tail = true; console.log(`tail strike t=${h.t.toFixed(2)} pitch ${(d.pitch * 57.3).toFixed(2)} gnd ${s.onGround} ra ${(d.radioAltitudeM ?? 0).toFixed(2)} ias ${ias.toFixed(0)}`); }
      if (airborneT > 0 && d.verticalSpeed > 2 && (d.radioAltitudeM ?? 0) > 15) h.pilot.gear = 0;
      if (!kias1000 && (d.radioAltitudeM ?? 0) > 1000 * FT) { kias1000 = ias; climbFpm = d.verticalSpeed / FPM; }
      if (altFt(h) > 5000) return true;
    });
    const st = h.ap.state;
    console.log(`${id} TOGA: VR(AP) ${h.ap.info.vrKt.toFixed(0)} (perf ${P.vr.toFixed(0)}) kt, rotate at ${rotKias.toFixed(0)} kt, lift-off ${liftZ.toFixed(0)} m from the threshold, roll max |xtk| ${maxRollX.toFixed(2)} m, max pitch ${maxPitch.toFixed(1)} deg, at 1,000 ft ${kias1000.toFixed(0)} kt (V2+10 = ${(h.ap.info.v2Kt + 10).toFixed(0)}) ${climbFpm.toFixed(0)} fpm, hdg dev ${maxHdgAir.toFixed(2)} deg, max bank ${maxBank.toFixed(1)}, ${st.lateral}/${st.vertical}/${st.speedMode} at ${altFt(h).toFixed(0)} ft`);
    expect(fm.state.crashed).toBe(false);
    expect(tail).toBe(false);
    expect(maxPitch).toBeLessThan(21);
    expect(rotKias).toBeGreaterThan(h.ap.info.vrKt - 3);
    expect(rotKias).toBeLessThan(h.ap.info.vrKt + 8);
    expect(maxRollX).toBeLessThan(3);
    expect(maxHdgAir).toBeLessThan(2);
    expect(climbFpm).toBeGreaterThan(1000);
    expect(Math.abs(kias1000 - (h.ap.info.v2Kt + 10))).toBeLessThan(10);
    expect(altFt(h)).toBeGreaterThan(5000);
    expect(st.ap).toBe(true);
    expect(st.vertical === 'CLB' || st.vertical === 'ALT').toBe(true);
  });
});
