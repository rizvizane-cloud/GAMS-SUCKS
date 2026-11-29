import { it } from 'vitest';
import { onRunway, fly, ctl, holdHeading, FLAT, KT, DEG } from './simHelpers';
it('scratch', () => {
  const fm = onRunway('kestrel-t70', 22000);
  const c = ctl({ throttle: 1, flaps: 0.5 });
  let failed = false, out = '';
  fly(fm, c, 40, (t) => {
    const d = fm.flightData(FLAT);
    holdHeading(fm, c);
    if (!failed && d.ias / KT > 100) { fm.failEngine(1); failed = true; }
    if (failed && Math.round(t * 120) % 30 === 0) out += `\n t${t.toFixed(2)} ias ${(d.ias / KT).toFixed(0)} hdg ${(((d.heading / DEG) + 180) % 360 - 180).toFixed(2)} x ${fm.state.position.x.toFixed(2)} rud ${c.rudder.toFixed(2)} dr ${(fm.diagnostics.dr / DEG).toFixed(1)} steer ${(fm.diagnostics.steer / DEG).toFixed(1)} r ${(fm.state.angularVelocity.y / DEG).toFixed(2)} b ${(d.sideslip / DEG).toFixed(1)} T ${fm.engines.map(e => (e.force / 1000).toFixed(1)).join('/')} loads ${fm.diagnostics.gearLoad.map(x => (x / 1000).toFixed(0)).join('/')}`;
  });
  console.log('k' + out);
});
