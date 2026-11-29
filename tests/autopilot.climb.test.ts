/**
 * Autopilot open climb (CLB, climb thrust, speed on pitch, IAS -> Mach crossover) from 3,000 ft to the cruise
 * level, level-off, Mach hold, then open descent (DES, idle) back to 10,000 ft with the Mach -> IAS switch.
 */
import { describe, expect, it } from 'vitest';
import { altFt, harness, iasKt, spawnAir, vrefOf } from './autopilotHarness';
import { FPM, type Airliner } from './simHelpers';

const CASES: { id: Airliner; cruiseFt: number; kt: number; mach: number }[] = [
  { id: 'corvid-n200', cruiseFt: 35_000, kt: 290, mach: 0.78 },
  { id: 'albatross-w300', cruiseFt: 35_000, kt: 300, mach: 0.82 },
  { id: 'kestrel-t70', cruiseFt: 22_000, kt: 200, mach: 0.5 },
];

describe.each(CASES)('$id climb / descent', ({ id, cruiseFt, kt, mach }) => {
  it(`climbs in CLB to FL${cruiseFt / 100}, levels off smoothly, holds speed; descends in DES to 10,000 ft`, () => {
    const probe = spawnAir(id, 200, 3000);
    const v0 = Math.round(vrefOf(probe.fm) + 60);
    const { fm, pilot } = spawnAir(id, v0, 3000);
    const h = harness(fm, pilot);
    h.ap.setTargets({ targetAltitudeFt: 3000, targetHeadingDeg: 0, targetSpeedKt: v0, targetMach: mach });
    h.ap.action('apToggle'); h.ap.action('athrToggle');
    h.run(20);
    h.ap.setTargets({ targetAltitudeFt: cruiseFt, targetSpeedKt: kt });
    h.run(1);
    expect(h.ap.state.vertical).toBe('CLB');
    expect(h.ap.state.speedMode).toBe('THR');
    let maxDnz = 0, over = 0, tCap = -1, sawMach = false, maxFpm = 0;
    const t0 = h.t;
    h.run(3000, () => {
      maxDnz = Math.max(maxDnz, Math.abs(h.d.nz - 1));
      maxFpm = Math.max(maxFpm, h.d.verticalSpeed / FPM);
      if (h.ap.state.speedMode === 'MACH') sawMach = true;
      over = Math.max(over, altFt(h) - cruiseFt);
      if (tCap < 0 && h.ap.state.vertical === 'ALT') tCap = h.t;
      if (tCap > 0 && h.t > tCap + 150) return true;
    });
    const climbMin = (tCap - t0) / 60;
    // level: hold altitude and Mach / IAS
    let altDev = 0, spdDev = 0;
    const machHold = id !== 'kestrel-t70';
    h.run(60, () => {
      altDev = Math.max(altDev, Math.abs(altFt(h) - cruiseFt));
      spdDev = Math.max(spdDev, machHold ? Math.abs(h.d.mach - mach) : Math.abs(iasKt(h) - kt));
    });
    console.log(`${id} CLB to FL${cruiseFt / 100}: ${climbMin.toFixed(1)} min, max VS ${maxFpm.toFixed(0)} fpm, max |nz-1| ${maxDnz.toFixed(3)} g, overshoot ${over.toFixed(0)} ft, level alt +-${altDev.toFixed(1)} ft, ${machHold ? `Mach +-${spdDev.toFixed(4)}` : `IAS +-${spdDev.toFixed(2)} kt`}, mach mode seen ${sawMach}`);
    expect(fm.state.crashed).toBe(false);
    expect(tCap).toBeGreaterThan(0);
    expect(maxDnz).toBeLessThan(0.35);
    expect(over).toBeLessThan(150);
    expect(altDev).toBeLessThan(40);
    if (machHold) { expect(sawMach).toBe(true); expect(h.ap.state.speedMode).toBe('MACH'); expect(spdDev).toBeLessThan(0.005); }
    else expect(spdDev).toBeLessThan(2);

    // descent
    h.ap.setTargets({ targetAltitudeFt: 10_000 });
    h.run(1);
    expect(h.ap.state.vertical).toBe('DES');
    let under = 0, maxDnzD = 0, tCapD = -1, minFpm = 0;
    h.run(3000, () => {
      maxDnzD = Math.max(maxDnzD, Math.abs(h.d.nz - 1));
      minFpm = Math.min(minFpm, h.d.verticalSpeed / FPM);
      under = Math.max(under, 10_000 - altFt(h));
      if (tCapD < 0 && h.ap.state.vertical === 'ALT') tCapD = h.t;
      if (tCapD > 0 && h.t > tCapD + 120) return true;
    });
    let altDevD = 0, iasDev = 0;
    h.run(60, () => { altDevD = Math.max(altDevD, Math.abs(altFt(h) - 10_000)); iasDev = Math.max(iasDev, Math.abs(iasKt(h) - kt)); });
    console.log(`${id} DES to 10,000 ft: max sink ${(-minFpm).toFixed(0)} fpm, max |nz-1| ${maxDnzD.toFixed(3)} g, undershoot ${under.toFixed(0)} ft, level alt +-${altDevD.toFixed(1)} ft, IAS +-${iasDev.toFixed(2)} kt (${h.ap.state.speedMode})`);
    expect(fm.state.crashed).toBe(false);
    expect(tCapD).toBeGreaterThan(0);
    expect(maxDnzD).toBeLessThan(0.35);
    expect(under).toBeLessThan(150);
    expect(altDevD).toBeLessThan(40);
    expect(h.ap.state.speedMode).toBe('SPEED');
    expect(iasDev).toBeLessThan(2);
  });
});
