import { it } from 'vitest';
import { createFlightModel, isaAtmosphere } from '../src/sim';
import { fly, ctl, FLAT, FT, FPM, DEG } from './simHelpers';
it('scratch', () => {
  const alt = 35_000 * FT;
  const tas = 0.78 * isaAtmosphere(alt).a;
  const fm = createFlightModel('corvid-n200');
  fm.setLoadout({ fuelKg: 8000, payloadKg: 62_000 - fm.data.mass.oew - 8000 });
  fm.reset({ x: 0, z: 0, headingRad: 0, altitudeAGL: alt, airspeed: tas, engineRunning: true }, FLAT);
  fm.flightLaw = 'direct'; const c = ctl({ throttle: fm.lastTrim!.throttle, gear: 0, flaps: 0, elevatorTrim: fm.lastTrim!.elevatorTrim });
  let out = '';
  fly(fm, c, 180, (t) => { if (Math.round(t * 120) % 1200 === 0) { const d = fm.flightData(FLAT); out += `\n t${t.toFixed(0)} vs ${(d.verticalSpeed / FPM).toFixed(1)} M ${d.mach.toFixed(4)} th ${(d.pitch / DEG).toFixed(3)} a ${(d.aoa / DEG).toFixed(3)} T ${fm.diagnostics.thrustN.toFixed(0)} de ${(fm.diagnostics.de / DEG).toFixed(3)} ih ${(fm.diagnostics.ih / DEG).toFixed(3)} nz ${d.nz.toFixed(4)} gear ${d.gearPos} n2 ${fm.state.engines![0].n2!.toFixed(2)}`; } });
  console.log('trim', JSON.stringify(fm.lastTrim), out);
});
