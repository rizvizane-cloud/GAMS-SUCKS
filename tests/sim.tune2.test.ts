import { it } from 'vitest';
import { trimFlight } from '../src/sim';
import { KT, flatTerrain, controls, airborne, fly, DT } from './simHelpers';

it('handsoff', () => {
  const terr = flatTerrain();
  const fm = airborne(100, 1500, true, terr);
  const tr = trimFlight(100 * KT, 1500 + 1.04);
  const c = controls({ throttle: tr.throttle, elevatorTrim: tr.elevatorTrim });
  fly(fm, terr, c, 240, (t) => {
    const d = fm.flightData(terr);
    if (Math.floor(t) !== Math.floor(t - DT) && t % 10 < DT) console.log(t.toFixed(0), 'ias', (d.ias / KT).toFixed(1), 'alt', d.altitudeMSL.toFixed(1), 'vs', (d.verticalSpeed / 0.00508).toFixed(0), 'aoa', (d.aoa*57.3).toFixed(2), 'pitch', (d.pitch * 57.3).toFixed(2), 'roll', (d.roll*57.3).toFixed(2), 'hdg', (d.heading*57.3).toFixed(1), 'beta', (d.sideslip*57.3).toFixed(2), 'ball', d.slipBall.toFixed(2), 'nz', d.nz.toFixed(3));
  });
  const t0 = performance.now();
  for (let i = 0; i < 12000; i++) fm.step(DT, c, terr, { x: 0, y: 0, z: 0 });
  console.log('us/step air', ((performance.now() - t0) / 12000 * 1000).toFixed(1));
  const g = airborne(0, 0, true, terr);
  const t1 = performance.now();
  for (let i = 0; i < 12000; i++) g.step(DT, controls({throttle:0.3}), terr, { x: 0, y: 0, z: 0 });
  console.log('us/step ground', ((performance.now() - t1) / 12000 * 1000).toFixed(1), g.state.position.z.toFixed(1));
});
