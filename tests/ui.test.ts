import { describe, it, expect } from 'vitest';
import { Spring, AngleSpring, lag, wrap360, wrapPi, angleDiffDeg } from '../src/ui/dynamics';
import {
  asiAngle, vsiAngle, tachAngle, turnTiltDeg, indicatedAltitudeFt, altimeterHands, engineTargets, inHgToHpa, STD_BARO_INHG,
} from '../src/ui/scales';
import { stallWarning, overspeedWarning, VSPEEDS_KT, MS_TO_KT } from '../src/ui/warnings';
import { firingFrequency, bladePassFrequency } from '../src/ui/audio';
import type { AircraftState, FlightData } from '../src/contract';

const fd = (o: Partial<FlightData> = {}): FlightData => ({
  ias: 50, tas: 52, groundSpeed: 50, mach: 0.15, aoa: 0.05, sideslip: 0, verticalSpeed: 0, heading: 0, pitch: 0, roll: 0,
  altitudeMSL: 1000, altitudeAGL: 500, nz: 1, airDensity: 1.2, pressure: 100000, temperature: 288, rpm: 2400,
  manifoldPressure: 80000, fuelFlowKgPerHour: 20, fuelKg: 50, flaps: 0, turnRate: 0, slipBall: 0, ...o,
});
const st = (o: Partial<AircraftState> = {}): AircraftState => ({
  position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, quaternion: { x: 0, y: 0, z: 0, w: 1 }, angularVelocity: { x: 0, y: 0, z: 0 },
  engineRPM: 2400, fuelKg: 50, flapsActual: 0, onGround: false, stalled: false, crashed: false, engineRunning: true, time: 100, ...o,
});

describe('needle dynamics', () => {
  it('spring converges without blowing up for large dt', () => {
    const s = new Spring(0, 10, 0.9);
    for (let i = 0; i < 20; i++) s.step(5, 1);
    expect(s.x).toBeCloseTo(5, 3);
  });
  it('critically damped spring does not overshoot', () => {
    const s = new Spring(0, 6, 1);
    let max = 0;
    for (let i = 0; i < 300; i++) max = Math.max(max, s.step(1, 1 / 60));
    expect(max).toBeLessThanOrEqual(1.0001);
  });
  it('angle spring takes the short way across north', () => {
    const s = new AngleSpring(350, 9, 1);
    s.stepAngle(10, 0.05);
    expect(s.x).toBeGreaterThan(350);
    for (let i = 0; i < 400; i++) s.stepAngle(10, 0.05);
    expect(wrap360(s.x)).toBeCloseTo(10, 2);
  });
  it('angle helpers', () => {
    expect(wrap360(-10)).toBe(350);
    expect(angleDiffDeg(350, 10)).toBe(20);
    expect(angleDiffDeg(10, 350)).toBe(-20);
    expect(wrapPi(3 * Math.PI)).toBeCloseTo(-Math.PI);
    expect(lag(0, 1, 1e9, 10)).toBeCloseTo(1);
  });
});

describe('dial scales', () => {
  it('airspeed dial is monotonic with the V-speeds in order', () => {
    let prev = -999;
    for (let kt = 0; kt <= 190; kt += 5) { const a = asiAngle(kt); expect(a).toBeGreaterThan(prev); prev = a; }
    const { vs0, vs, vfe, vno, vne } = VSPEEDS_KT;
    expect([vs0, vs, vfe, vno, vne]).toEqual([40, 48, 85, 129, 163]);
    expect(asiAngle(vne)).toBeGreaterThan(asiAngle(vno));
    expect(asiAngle(0)).toBe(-150);
    expect(asiAngle(180)).toBeCloseTo(150);
  });
  it('VSI: zero at 9 o\'clock, up clockwise, down counter-clockwise, symmetric', () => {
    expect(vsiAngle(0)).toBe(-90);
    expect(vsiAngle(1000)).toBeGreaterThan(-90);
    expect(vsiAngle(-1000)).toBeLessThan(-90);
    expect(vsiAngle(1000) + 90).toBeCloseTo(-(vsiAngle(-1000) + 90));
  });
  it('tach is 270 degree sweep', () => {
    expect(tachAngle(0)).toBe(-135);
    expect(tachAngle(3500)).toBe(135);
  });
  it('turn coordinator: standard rate = 20 deg tilt, sign follows turn direction', () => {
    expect(turnTiltDeg((3 * Math.PI) / 180)).toBeCloseTo(20);
    expect(turnTiltDeg((-3 * Math.PI) / 180)).toBeCloseTo(-20);
    expect(turnTiltDeg(10)).toBe(48);
  });
  it('altimeter: Kollsman offset and hand angles', () => {
    expect(indicatedAltitudeFt(1000, STD_BARO_INHG)).toBeCloseTo(3280.84, 1);
    expect(indicatedAltitudeFt(0, 30.92)).toBeCloseTo(1000, 3); // +1 inHg reads 1000 ft higher
    const h = altimeterHands(5500);
    expect(h.h100).toBeCloseTo(180);
    expect(h.h1000).toBeCloseTo(198);
    expect(h.h10000).toBeCloseTo(19.8);
    expect(inHgToHpa(29.92)).toBeCloseTo(1013.2, 0);
  });
});

describe('engine monitor', () => {
  it('running engine is hotter and has oil pressure; stopped engine reads ambient / zero', () => {
    const on = engineTargets(fd(), st());
    const off = engineTargets(fd({ rpm: 0 }), st({ engineRunning: false }));
    expect(on.oilTempF).toBeGreaterThan(off.oilTempF + 50);
    expect(on.oilPressPsi).toBeGreaterThan(30);
    expect(on.oilPressPsi).toBeLessThan(100);
    expect(off.oilPressPsi).toBe(0);
    expect(on.egtF).toBeGreaterThan(1000);
    expect(on.amps).toBeGreaterThan(0);
    expect(off.amps).toBeLessThan(0);
    expect(on.mpInHg).toBeCloseTo(80000 / 3386.389, 3);
  });
});

describe('warnings', () => {
  it('stall horn triggers on high AoA / stalled flag / very low speed, not on the ground', () => {
    expect(stallWarning(fd(), st())).toBe(false);
    expect(stallWarning(fd({ aoa: 0.3 }), st())).toBe(true);
    expect(stallWarning(fd(), st({ stalled: true }))).toBe(true);
    expect(stallWarning(fd({ ias: 20 / MS_TO_KT * 1.9438 }), st())).toBe(true);
    expect(stallWarning(fd({ aoa: 0.3 }), st({ onGround: true }))).toBe(false);
    expect(stallWarning(fd({ aoa: 0.3 }), st({ crashed: true }))).toBe(false);
  });
  it('overspeed above Vne', () => {
    expect(overspeedWarning(fd({ ias: 160 / MS_TO_KT }))).toBe(false);
    expect(overspeedWarning(fd({ ias: 170 / MS_TO_KT }))).toBe(true);
  });
});

describe('engine audio frequencies', () => {
  it('4-cylinder 4-stroke fires twice per revolution', () => {
    expect(firingFrequency(2400)).toBeCloseTo(80);
    expect(firingFrequency(1200)).toBeCloseTo(40);
    expect(firingFrequency(2400, 6)).toBeCloseTo(120);
    expect(bladePassFrequency(2400, 2)).toBeCloseTo(80);
  });
});
