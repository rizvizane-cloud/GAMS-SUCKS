import { it } from 'vitest';
import { trimFlight, isaAtmosphere, createFlightModel } from '../src/sim';
import { KT, flatTerrain, controls, airborne, fly, DT, CALM } from './simHelpers';

it('explore', () => {
  for (const kt of [55, 65, 75, 90, 100, 110, 120]) {
    const t = trimFlight(kt * KT, 300);
    console.log(kt, 'alpha', (t.alpha * 57.3).toFixed(2), 'trim', t.elevatorTrim.toFixed(3), 'thr', t.throttle.toFixed(3), 'rpm', t.rpm.toFixed(0), 'T', t.thrust.toFixed(0), 'P kW', (t.shaftPower / 1000).toFixed(1), t.converged, t.residual.toExponential(2));
  }
  for (const kt of [55, 60, 65, 70, 75]) {
    const t = trimFlight(kt * KT, 300, { engineRunning: false });
    console.log('glide', kt, 'alpha', (t.alpha * 57.3).toFixed(2), 'gamma', (t.gamma * 57.3).toFixed(2), 'L/D', (1 / Math.tan(-t.gamma)).toFixed(2), 'rpm', t.rpm.toFixed(0), t.converged);
  }
  for (const kt of [60, 65, 70, 75, 80]) {
    const t = trimFlight(kt * KT, 300, { throttle: 1 });
    console.log('climb', kt, 'gamma', (t.gamma * 57.3).toFixed(2), 'ROC fpm', (kt * KT * Math.sin(t.gamma) / 0.00508).toFixed(0), 'rpm', t.rpm.toFixed(0), 'T', t.thrust.toFixed(0), 'P', (t.shaftPower/1000).toFixed(1), t.converged);
  }
  // static
  const terr = flatTerrain();
  const fm = createFlightModel();
  fm.reset({ x: 0, z: 0, headingRad: 0, altitudeAGL: 0, airspeed: 0, engineRunning: true }, terr);
  console.log('on ground y', fm.state.position.y, fm.state.onGround, fm.crashReason);
  const c = controls({ throttle: 1, brakes: 1 });
  fly(fm, terr, c, 5);
  console.log('static rpm', fm.state.engineRPM.toFixed(0), 'T', fm.diagnostics.thrust.toFixed(0), 'pos z', fm.state.position.z.toFixed(3));
  c.brakes = 0;
  let lo = -1;
  const z0 = fm.state.position.z;
  let thetaT = 0.16;
  fly(fm, terr, c, 60, (t) => {
    const d = fm.flightData(terr);
    let he = -d.heading; if (he < -Math.PI) he += 2*Math.PI; if (he > Math.PI) he -= 2*Math.PI;
    he = Math.atan2(Math.sin(d.heading), Math.cos(d.heading));
    c.rudder = Math.max(-1, Math.min(1, -3 * he - 1.0 * d.turnRate - 2*d.sideslip* (fm.state.onGround?0:1)));
    c.aileron = Math.max(-1, Math.min(1, -2.0 * d.roll + 0.6 * fm.state.angularVelocity.z));
    if (d.ias > 55 * KT || !fm.state.onGround) {
      if (!fm.state.onGround) thetaT = Math.max(0.0, Math.min(0.25, thetaT + 0.002 * (d.ias - 74 * KT) * DT * 10));
      c.elevator = Math.max(-1, Math.min(1, 6 * (thetaT - d.pitch) - 2.0 * fm.state.angularVelocity.x));
    } else c.elevator = 0;
    if (lo < 0 && !fm.state.onGround) { lo = z0 - fm.state.position.z; console.log('liftoff', (d.ias / KT).toFixed(1), 'kt dist', lo.toFixed(0), 't', t.toFixed(1)); }
    if (Math.floor(t) !== Math.floor(t - DT) && t % 5 < DT) console.log(t.toFixed(0), 'ias', (d.ias / KT).toFixed(1), 'alt', d.altitudeAGL.toFixed(1), 'vs', (d.verticalSpeed / 0.00508).toFixed(0), 'pitch', (d.pitch * 57.3).toFixed(1), 'roll', (d.roll*57.3).toFixed(1), 'hdg', (d.heading*57.3).toFixed(1), 'rpm', d.rpm.toFixed(0), 'rud', c.rudder.toFixed(2), 'el', c.elevator.toFixed(2), fm.crashReason);
  });
  for (const flaps of [0, 1]) {
    const f2 = airborne(70, 1500, true, terr);
    const tr = trimFlight(70*KT, 1500+1.04, {flaps});
    const c2 = controls({ throttle: 0.0, flaps, elevatorTrim: tr.elevatorTrim });
    f2.state.flapsActual = flaps;
    let minIas = 1e9, tStall = -1, iasAtStall = 0, maxPitch = -9, pitchAtStall=0;
    fly(f2, terr, c2, 60, (t) => {
      const d = f2.flightData(terr);
      c2.elevator = Math.min(1, t / 30);
      c2.aileron = Math.max(-1, Math.min(1, -2.0 * d.roll + 0.6 * f2.state.angularVelocity.z));
      if (tStall < 0) { minIas = Math.min(minIas, d.ias); maxPitch=Math.max(maxPitch,d.pitch); }
      if (tStall < 0 && f2.state.stalled) { tStall = t; iasAtStall = d.ias; pitchAtStall=d.pitch; }
      if (Math.floor(t) !== Math.floor(t - DT) && t % 3 < DT) console.log('stall', flaps, t.toFixed(0), 'ias', (d.ias / KT).toFixed(1), 'aoa', (d.aoa*57.3).toFixed(1), 'vs', (d.verticalSpeed / 0.00508).toFixed(0), 'pitch', (d.pitch * 57.3).toFixed(1), 'roll', (d.roll*57.3).toFixed(1), 'el', c2.elevator.toFixed(2), f2.state.stalled, f2.diagnostics.sepAvg.toFixed(2), 'nz', d.nz.toFixed(2));
    });
    console.log('VS flaps', flaps, 'min', (minIas/KT).toFixed(1), 'stall at', tStall.toFixed(1), (iasAtStall/KT).toFixed(1));
  }
  void isaAtmosphere; void airborne; void CALM;
});
