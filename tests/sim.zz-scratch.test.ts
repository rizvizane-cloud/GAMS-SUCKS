import { it } from 'vitest';
import { onRunway, fly, ctl, holdHeading, FLAT, KT, DEG } from './simHelpers';
it('scratch', () => {
  const fm = onRunway('corvid-n200', 70000);
  const c = ctl({ throttle: 1, flaps: 1 / 6 });
  let out = '';
  fly(fm, c, 60, (t) => {
    const d = fm.flightData(FLAT);
    holdHeading(fm, c);
    c.elevator = d.ias / KT > 118 ? 1 : 0;
    if (d.ias / KT > 115 && Math.round(t * 120) % 30 === 0) out += `\n t${t.toFixed(2)} ias ${(d.ias / KT).toFixed(0)} th ${(d.pitch / DEG).toFixed(2)} gnd ${fm.state.onGround} ts ${fm.diagnostics.warnings.tailStrike} ra ${d.radioAltitudeM!.toFixed(2)} loads ${fm.diagnostics.gearLoad.map(x => (x / 1000).toFixed(0)).join('/')} de ${(fm.diagnostics.de/DEG).toFixed(1)}`;
    if (!fm.state.onGround && d.radioAltitudeM! > 5) return true;
  });
  console.log('k' + out, fm.crashReason);
});
