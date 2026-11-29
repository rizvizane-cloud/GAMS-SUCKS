import { it } from 'vitest';
import { onRunway, takeoff, FLAT, KT, DEG, FPM } from './simHelpers';
import { performanceNumbers } from '../src/sim';
it('scratch', () => {
  for (const [id, m, vr, det, pit] of [['corvid-n200', 70000, 145, 1, 15], ['albatross-w300', 230000, 158, 2, 12], ['kestrel-t70', 22000, 108, 1, 9]] as const) {
    const P = performanceNumbers(id, m);
    const fm = onRunway(id, m);
    const r = takeoff(fm, vr, det, pit, 150, { atKias: vr - 8, engine: 1 }, P.v2 + 2);
    const d = fm.flightData(FLAT);
    console.log(id, 'OEI', JSON.stringify(r, (k, v) => typeof v === 'number' ? +v.toFixed(1) : v), 'grad %', (100 * d.verticalSpeed / d.tas).toFixed(2), 'beta', (d.sideslip / DEG).toFixed(2), 'roll', (d.roll / DEG).toFixed(1), 'hdg', (d.heading / DEG).toFixed(1), 'dr', (fm.diagnostics.dr / DEG).toFixed(1), 'x', fm.state.position.x.toFixed(1));
  }
});
