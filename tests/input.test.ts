import { describe, it, expect } from 'vitest';
import {
  applyDeadzone, expoCurve, shapeAxis, approach, lowPass, keyDirection, stepKeyAxis, stepLever,
  stepFlapDetent, buildActionLookup, allMappedKeys, DEFAULT_KEYMAP, DEFAULT_TUNING, readGamepad, PAD_BUTTON, clamp,
} from '../src/input/mapping';

describe('deadzone', () => {
  it('zeroes inside the zone and rescales to full range', () => {
    expect(applyDeadzone(0.05, 0.1)).toBe(0);
    expect(applyDeadzone(-0.1, 0.1)).toBe(0);
    expect(applyDeadzone(1, 0.1)).toBeCloseTo(1, 12);
    expect(applyDeadzone(-1, 0.1)).toBeCloseTo(-1, 12);
    expect(applyDeadzone(0.55, 0.1)).toBeCloseTo(0.5, 12);
  });
  it('is odd-symmetric and monotonic', () => {
    let prev = -2;
    for (let v = -1; v <= 1; v += 0.01) {
      const o = applyDeadzone(v, 0.15);
      expect(o).toBeGreaterThanOrEqual(prev);
      expect(applyDeadzone(-v, 0.15)).toBeCloseTo(-o, 12);
      prev = o;
    }
  });
});

describe('expo curve', () => {
  it('keeps end points and is linear at expo 0', () => {
    expect(expoCurve(1, 0.6)).toBeCloseTo(1);
    expect(expoCurve(-1, 0.6)).toBeCloseTo(-1);
    expect(expoCurve(0.3, 0)).toBeCloseTo(0.3);
  });
  it('softens the centre for expo > 0', () => {
    expect(expoCurve(0.5, 0.5)).toBeLessThan(0.5);
    expect(expoCurve(0.5, 1)).toBeCloseTo(0.125);
    expect(expoCurve(-0.5, 1)).toBeCloseTo(-0.125);
  });
  it('shapeAxis composes deadzone and expo and clamps', () => {
    expect(shapeAxis(0.08, 0.1, 0.5)).toBe(0);
    expect(shapeAxis(5, 0.1, 0.5)).toBeCloseTo(1);
  });
});

describe('ramps', () => {
  it('approach never overshoots', () => {
    expect(approach(0, 1, 0.3)).toBeCloseTo(0.3);
    expect(approach(0.9, 1, 0.3)).toBe(1);
    expect(approach(0, -1, 5)).toBe(-1);
  });
  it('lowPass converges and is frame-rate independent', () => {
    let a = 0, b = 0;
    for (let i = 0; i < 100; i++) a = lowPass(a, 1, 0.01, 0.2);
    for (let i = 0; i < 10; i++) b = lowPass(b, 1, 0.1, 0.2);
    expect(a).toBeCloseTo(b, 6);
    expect(lowPass(0, 1, 0.1, 0)).toBe(1);
  });
  it('keyboard axis ramps at the attack rate', () => {
    let v = 0;
    for (let i = 0; i < 30; i++) v = stepKeyAxis(v, 1, 1 / 60, 2, 3, 2);
    expect(v).toBeCloseTo(1, 6); // 0.5 s * 2/s = 1
    v = stepKeyAxis(0, 1, 0.1, 2, 3, 2);
    expect(v).toBeCloseTo(0.2);
  });
  it('self-centres at the centring rate without overshoot', () => {
    let v = 1;
    v = stepKeyAxis(v, 0, 0.1, 2, 4, 2);
    expect(v).toBeCloseTo(0.6);
    for (let i = 0; i < 100; i++) v = stepKeyAxis(v, 0, 0.1, 2, 4, 2);
    expect(v).toBe(0);
    expect(stepKeyAxis(-0.2, 0, 1, 2, 4, 2)).toBe(0);
  });
  it('reversal is faster than build-up', () => {
    const normal = stepKeyAxis(0.5, 1, 0.1, 2, 3, 2) - 0.5;
    const reverse = 0.5 - stepKeyAxis(0.5, -1, 0.1, 2, 3, 2);
    expect(reverse).toBeCloseTo(normal * 2);
  });
  it('levers clamp to range', () => {
    expect(stepLever(0.95, true, false, 1, 1, 0, 1)).toBe(1);
    expect(stepLever(0.05, false, true, 1, 1, 0, 1)).toBe(0);
    expect(stepLever(0.5, true, true, 1, 1, 0, 1)).toBe(0.5);
    expect(stepLever(-0.99, false, true, 1, 1, -1, 1)).toBe(-1);
  });
});

describe('flaps detents', () => {
  const d = DEFAULT_TUNING.flapDetents;
  it('steps through detents and stops at the ends', () => {
    expect(stepFlapDetent(0, 1, d)).toBeCloseTo(1 / 3);
    expect(stepFlapDetent(1 / 3, 1, d)).toBeCloseTo(2 / 3);
    expect(stepFlapDetent(1, 1, d)).toBe(1);
    expect(stepFlapDetent(0, -1, d)).toBe(0);
    expect(stepFlapDetent(2 / 3, -1, d)).toBeCloseTo(1 / 3);
  });
  it('snaps an arbitrary command to the nearest detent first', () => {
    expect(stepFlapDetent(0.4, 1, d)).toBeCloseTo(2 / 3);
  });
});

describe('key map', () => {
  it('direction handling', () => {
    const p = new Set(['ArrowLeft']);
    const a = DEFAULT_KEYMAP.axes.aileron;
    expect(keyDirection(p, a.neg, a.pos)).toBe(-1);
    p.add('KeyD');
    expect(keyDirection(p, a.neg, a.pos)).toBe(0);
    p.delete('ArrowLeft');
    expect(keyDirection(p, a.neg, a.pos)).toBe(1);
  });
  it('has no key bound to two different roles', () => {
    const seen = new Map<string, string>();
    const reg = (role: string, keys: string[]) => keys.forEach((k) => {
      expect(seen.has(k), `${k} bound to ${seen.get(k)} and ${role}`).toBe(false);
      seen.set(k, role);
    });
    const m = DEFAULT_KEYMAP;
    for (const [n, a] of Object.entries(m.axes)) { reg(n + '-', a.neg); reg(n + '+', a.pos); }
    reg('thr+', m.throttleUp); reg('thr-', m.throttleDown); reg('mixR', m.mixtureRich); reg('mixL', m.mixtureLean);
    reg('brk', m.brakes); reg('trim+', m.trimUp); reg('trim-', m.trimDown); reg('fl+', m.flapsDown); reg('fl-', m.flapsUp);
    reg('thrSet', Object.keys(m.throttleSet));
    reg('sbHold', m.speedbrakeHold); reg('sbUp', m.speedbrakeUp); reg('sbDown', m.speedbrakeDown); reg('rev', m.reverse);
    reg('tillL', m.tillerLeft); reg('tillR', m.tillerRight);
    for (const [n, k] of Object.entries(m.actions)) reg(n, k);
  });
  it('lookup finds actions and the mapped key set is complete', () => {
    const l = buildActionLookup(DEFAULT_KEYMAP);
    expect(l.get('KeyP')).toBe('pause');
    expect(l.get('F1')).toBe('help');
    expect(l.get('KeyN')).toBe('mute');
    const all = allMappedKeys(DEFAULT_KEYMAP);
    for (const k of ['KeyW', 'ShiftLeft', 'PageUp', 'KeyF', 'KeyB', 'KeyT', 'KeyY', 'KeyM', 'KeyR', 'KeyC', 'KeyH']) expect(all.has(k)).toBe(true);
  });
});

describe('gamepad decoding', () => {
  const btn = (n: number, down: number[] = [], vals: Record<number, number> = {}) =>
    Array.from({ length: n }, (_, i) => ({ pressed: down.includes(i) || (vals[i] ?? 0) > 0.5, value: vals[i] ?? (down.includes(i) ? 1 : 0) }));
  const t = DEFAULT_TUNING;
  it('applies dead-zone to sticks', () => {
    const r = readGamepad({ axes: [0.05, -0.08, 0, 0], buttons: btn(16) }, t);
    expect(r.aileron).toBe(0);
    expect(r.elevator).toBe(0);
  });
  it('full deflection maps to +-1 with stick-back = nose up', () => {
    const r = readGamepad({ axes: [1, 1, 0, 0], buttons: btn(16) }, t);
    expect(r.aileron).toBeCloseTo(1);
    expect(r.elevator).toBeCloseTo(1);
  });
  it('triggers give rudder, right stick up gives throttle up', () => {
    const r = readGamepad({ axes: [0, 0, 0, -1], buttons: btn(16, [], { [PAD_BUTTON.RT]: 1 }) }, t);
    expect(r.rudder).toBeCloseTo(1);
    expect(r.throttleRate).toBeCloseTo(1);
    const l = readGamepad({ axes: [0, 0, 0, 0], buttons: btn(16, [], { [PAD_BUTTON.LT]: 0.5 }) }, t);
    expect(l.rudder).toBeLessThan(0);
    expect(l.rudder).toBeGreaterThan(-1);
  });
  it('tolerates short / NaN pads', () => {
    const r = readGamepad({ axes: [NaN], buttons: [] }, t);
    expect(r.aileron).toBe(0);
    expect(r.rudder).toBe(0);
  });
  it('reports held buttons', () => {
    const r = readGamepad({ axes: [0, 0, 0, 0], buttons: btn(16, [PAD_BUTTON.A, PAD_BUTTON.UP]) }, t);
    expect(r.brakes).toBe(true);
    expect(r.trimUp).toBe(true);
    expect(r.down.has(PAD_BUTTON.A)).toBe(true);
  });
});

describe('misc', () => {
  it('clamp', () => { expect(clamp(5, 0, 1)).toBe(1); expect(clamp(-5, 0, 1)).toBe(0); });
});
