/**
 * Localizer capture from a 30 deg intercept, and fully coupled ILS-style approaches (APPR = LOC + 3 deg glide
 * slope) with auto-flare, touchdown and rollout on the centreline, calm and with a 10 kt crosswind + 12 kt
 * headwind. Runway: 3,600 m x 45 m centred at the origin, landing north, threshold at z = +1800 m.
 */
import { describe, expect, it } from 'vitest';
import { performanceNumbers } from '../src/sim';
import { harness, iasKt, NMI, spawnAir, vrefOf } from './autopilotHarness';
import { DEG, FT, KT, type Airliner } from './simHelpers';

const FLEET: Airliner[] = ['corvid-n200', 'albatross-w300', 'kestrel-t70'];
const THR_Z = 1800;

describe.each(FLEET)('%s localizer', (id) => {
  it('captures the localizer from a 30 deg intercept at ~8 nm and tracks it within 8 m at 2 nm', () => {
    const probe = spawnAir(id, 200, 2500);
    const v = Math.round(vrefOf(probe.fm) + 50);
    // 10 nm out, 1 nm left of the centreline, heading 030: crosses the centreline ~8.3 nm from the threshold
    const { fm, pilot } = spawnAir(id, v, 2500, { x: -1 * NMI, z: THR_Z + 10 * NMI, headingDeg: 30 });
    const h = harness(fm, pilot);
    h.ap.setTargets({ targetAltitudeFt: 2500, targetHeadingDeg: 30, targetSpeedKt: v });
    h.ap.action('apToggle'); h.ap.action('athrToggle'); h.ap.action('locToggle');
    let capZ = 0, maxOver = 0, at2 = NaN, maxBank = 0, late = 0;
    h.run(600, () => {
      const s = fm.state;
      if (!capZ && h.ap.state.lateral === 'LOC') capZ = s.position.z;
      if (capZ) maxOver = Math.max(maxOver, s.position.x); // overshoot = crossing to the right side
      maxBank = Math.max(maxBank, Math.abs(h.d.roll) / DEG);
      const toThr = s.position.z - THR_Z;
      if (toThr < 3 * NMI) late = Math.max(late, Math.abs(s.position.x));
      if (isNaN(at2) && toThr <= 2 * NMI) { at2 = Math.abs(s.position.x); return true; }
    });
    console.log(`${id} LOC: armed at 10 nm, captured ${((capZ - THR_Z) / NMI).toFixed(1)} nm out, overshoot ${maxOver.toFixed(1)} m, |xtk| at 2 nm ${at2.toFixed(2)} m (max ${late.toFixed(2)} m inside 3 nm), max bank ${maxBank.toFixed(1)} deg`);
    expect(fm.state.crashed).toBe(false);
    expect(capZ).toBeGreaterThan(THR_Z + 6 * NMI);
    expect(at2).toBeLessThan(8);
    expect(late).toBeLessThan(8);
    expect(maxBank).toBeLessThanOrEqual(25);
  });
});

function approach(id: Airliner, xwKt: number, hwKt: number) {
  const probe = spawnAir(id, 200, 3000);
  const n = probe.fm.data.info.flapDetentsDeg.length;
  const P = performanceNumbers(id, probe.fm.massKg);
  const vapp = P.vref + 5 + Math.min(15, hwKt / 2);
  const { fm, pilot } = spawnAir(id, vapp, 3000, { z: THR_Z + 10 * NMI, flapsDetent: n - 1, gearDown: true });
  pilot.speedbrakeArmed = true; pilot.autobrake = 2;
  // wind: crosswind from the right (east, air moving -x), headwind from the north (air moving +z)
  const h = harness(fm, pilot, { x: -xwKt * KT, y: 0, z: hwKt * KT });
  h.ap.setTargets({ targetAltitudeFt: 3000, targetHeadingDeg: 0, targetSpeedKt: Math.round(vapp) });
  h.ap.action('apToggle'); h.ap.action('athrToggle'); h.ap.action('apprToggle');
  let td = false, tdDist = NaN, tdFpm = NaN, tdKias = 0, rollX = 0, gsMax = 0, locMax = 0, established = false, capT = -1;
  let spdMax = 0, flareFt = 0;
  h.run(600, () => {
    const s = fm.state, d = h.d, st = h.ap.state;
    const ra = (d.radioAltitudeM ?? 0) / FT;
    if (capT < 0 && st.vertical === 'GS') capT = h.t;
    if (st.vertical === 'GS' && Math.abs(h.ap.info.gsDots) < 0.1) established = true;
    if (established && st.vertical === 'GS' && ra >= 100) {
      gsMax = Math.max(gsMax, Math.abs(h.ap.info.gsDots));
      locMax = Math.max(locMax, Math.abs(s.position.x));
      if (h.t > capT + 30) spdMax = Math.max(spdMax, Math.abs(iasKt(h) - st.targetSpeedKt));
    }
    if (!flareFt && st.vertical === 'FLARE') flareFt = ra;
    if (!td && fm.diagnostics.wowMain > 0) {
      td = true; tdDist = THR_Z - s.position.z; tdFpm = fm.diagnostics.lastTouchdownFpm; tdKias = iasKt(h);
    }
    if (td) rollX = Math.max(rollX, Math.abs(s.position.x));
    if (td && d.groundSpeed < 30 * KT) return true;
  });
  return { fm, h, vapp, td, tdDist, tdFpm, tdKias, rollX, gsMax, locMax, spdMax, flareFt };
}

describe.each(FLEET)('%s coupled approach and autoland', (id) => {
  it.each([[0, 0], [10, 12]])('APPR from 10 nm / 3,000 ft, crosswind %i kt, headwind %i kt: lands in the touchdown zone on the centreline', (xw, hw) => {
    const r = approach(id, xw, hw);
    console.log(`${id} APPR xw ${xw} hw ${hw}: Vapp ${r.vapp.toFixed(0)} (AP ${r.h.ap.info.vappKt.toFixed(0)}) kt, GS max ${r.gsMax.toFixed(3)} dot, LOC max ${r.locMax.toFixed(2)} m, spd +-${r.spdMax.toFixed(1)} kt, flare at ${r.flareFt.toFixed(0)} ft, touchdown ${r.tdDist.toFixed(0)} m past threshold at ${r.tdFpm.toFixed(0)} fpm / ${r.tdKias.toFixed(0)} kt (${r.fm.diagnostics.landing}), rollout max |xtk| ${r.rollX.toFixed(2)} m, state ${r.h.ap.state.lateral}/${r.h.ap.state.vertical}`);
    expect(r.fm.state.crashed).toBe(false);
    expect(r.td).toBe(true);
    expect(r.gsMax).toBeLessThan(0.3);
    expect(r.tdDist).toBeGreaterThan(0);
    expect(r.tdDist).toBeLessThan(600);
    expect(r.tdFpm).toBeLessThan(400);
    expect(r.rollX).toBeLessThan(6);
    expect(r.h.ap.state.lateral).toBe('ROLLOUT');
    expect(r.h.ap.info.configWarning).toBe(false);
  });
});

describe('approach without landing configuration', () => {
  it('arming APPR clean raises the config warning (no crash, still guides)', () => {
    const { fm, pilot } = spawnAir('corvid-n200', 190, 3000, { z: THR_Z + 10 * NMI });
    const h = harness(fm, pilot);
    h.ap.action('apToggle'); h.ap.action('athrToggle'); h.ap.action('apprToggle');
    h.run(30);
    expect(h.ap.info.gsArmed || h.ap.state.vertical === 'GS').toBe(true);
    expect(h.ap.info.configWarning).toBe(true);
    expect(fm.state.crashed).toBe(false);
  });
});

describe('go-around', () => {
  it('TOGA on short final: full thrust, climbs away at V2+10 on the runway heading', () => {
    const id: Airliner = 'corvid-n200';
    const probe = spawnAir(id, 200, 3000);
    const n = probe.fm.data.info.flapDetentsDeg.length;
    const vapp = performanceNumbers(id, probe.fm.massKg).vref + 5;
    const { fm, pilot } = spawnAir(id, vapp, 1500, { z: THR_Z + 5 * NMI, flapsDetent: n - 1, gearDown: true });
    const h = harness(fm, pilot);
    h.ap.setTargets({ targetAltitudeFt: 3000, targetSpeedKt: Math.round(vapp) });
    h.ap.action('apToggle'); h.ap.action('athrToggle'); h.ap.action('apprToggle');
    h.run(300, () => (h.d.radioAltitudeM ?? 999) < 300 * FT);
    expect(h.ap.state.vertical).toBe('GS');
    h.ap.engageTakeoff();
    let minRa = 1e9, maxHdg = 0;
    h.run(90, () => { minRa = Math.min(minRa, h.d.radioAltitudeM ?? 0); maxHdg = Math.max(maxHdg, Math.abs(h.d.heading - 0 > Math.PI ? h.d.heading - 2 * Math.PI : h.d.heading)); });
    console.log(`${id} go-around from 300 ft: min height ${(minRa / FT).toFixed(0)} ft, now ${(h.d.altitudeMSL / FT).toFixed(0)} ft ${h.ap.state.lateral}/${h.ap.state.vertical}/${h.ap.state.speedMode}, thr ${h.last.throttle.toFixed(2)}`);
    expect(fm.state.crashed).toBe(false);
    expect(minRa / FT).toBeGreaterThan(150);
    expect(h.d.altitudeMSL / FT).toBeGreaterThan(1500);
    expect(maxHdg / DEG).toBeLessThan(3);
    expect(h.ap.info.gsArmed).toBe(false);
  });
});
