import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_KEYMAP, DEFAULT_TUNING, PAD_BUTTON, allMappedKeys, buildActionLookup, flapDetentIndex, flapDetentPositions, nextAutobrake,
  padEdges, readGamepad, stepFlapDetent, stepSpeedbrake, toggleEngineCut, CONTROL_HELP,
} from '../src/input/mapping';
import type { Action } from '../src/input/mapping';
import { AIRCRAFT_CATALOG } from '../src/aircraft/catalog';

describe('flap detents for any aircraft', () => {
  it('detent i sits at i / (n - 1)', () => {
    expect(flapDetentPositions(7)).toEqual([0, 1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6, 1]);
    expect(flapDetentPositions(3)).toEqual([0, 0.5, 1]);
    expect(flapDetentPositions(1)).toEqual([0]);
  });
  it('steps one detent per press through every catalog aircraft and stops at the ends', () => {
    for (const info of Object.values(AIRCRAFT_CATALOG)) {
      const n = info.flapDetentsDeg.length;
      const d = flapDetentPositions(n);
      let cmd = 0;
      for (let i = 1; i < n; i++) { cmd = stepFlapDetent(cmd, 1, d); expect(cmd).toBeCloseTo(i / (n - 1), 10); }
      expect(stepFlapDetent(cmd, 1, d)).toBe(1);
      for (let i = n - 2; i >= 0; i--) { cmd = stepFlapDetent(cmd, -1, d); expect(cmd).toBeCloseTo(i / (n - 1), 10); }
      expect(stepFlapDetent(0, -1, d)).toBe(0);
      expect(flapDetentIndex(cmd, d)).toBe(0);
    }
  });
});

describe('airliner lever helpers', () => {
  it('speedbrake steps in quarters and clamps', () => {
    expect(stepSpeedbrake(0, 1)).toBe(0.25);
    expect(stepSpeedbrake(0.75, 1)).toBe(1);
    expect(stepSpeedbrake(1, 1)).toBe(1);
    expect(stepSpeedbrake(0, -1)).toBe(0);
    expect(stepSpeedbrake(0.5, -1)).toBe(0.25);
  });
  it('autobrake cycles OFF-1-2-3-OFF', () => {
    let a: 0 | 1 | 2 | 3 = 0;
    const seq: number[] = [];
    for (let i = 0; i < 5; i++) { a = nextAutobrake(a); seq.push(a); }
    expect(seq).toEqual([1, 2, 3, 0, 1]);
  });
  it('engine cut toggles one engine and pads the array to the engine count', () => {
    expect(toggleEngineCut([], 1, 2)).toEqual([false, true]);
    expect(toggleEngineCut([false, true], 1, 2)).toEqual([false, false]);
    expect(toggleEngineCut([true], 3, 4)).toEqual([true, false, false, true]);
    expect(toggleEngineCut([false, false], 5, 2)).toEqual([false, false]);
  });
});

describe('airliner key map', () => {
  it('binds every autopilot / FCU action and documents them', () => {
    const want: Action[] = ['apToggle', 'athrToggle', 'fdToggle', 'hdgInc', 'hdgDec', 'altInc', 'altDec', 'spdInc', 'spdDec', 'vsInc', 'vsDec', 'locToggle', 'apprToggle', 'ndRange', 'gearToggle', 'spoilerArm', 'autobrake'];
    for (const a of want) expect(DEFAULT_KEYMAP.actions[a].length, a).toBeGreaterThan(0);
    const help = CONTROL_HELP.flatMap((g) => g.rows.map((r) => r.join(' '))).join('\n');
    expect(help).toMatch(/Autopilot/i);
    expect(CONTROL_HELP.map((g) => g.group)).toEqual(expect.arrayContaining(['Airliner', 'Autopilot (FCU)']));
  });
  it('moves the mouse yoke toggle from G to J and gear to G', () => {
    const l = buildActionLookup(DEFAULT_KEYMAP);
    expect(l.get('KeyG')).toBe('gearToggle');
    expect(l.get('KeyJ')).toBe('mouse');
    const all = allMappedKeys(DEFAULT_KEYMAP);
    for (const k of ['KeyZ', 'Backquote', 'Comma', 'Period', 'Semicolon', 'Quote', 'F6', 'Numpad4', 'KeyL']) expect(all.has(k), k).toBe(true);
  });
});

describe('gamepad airliner layer', () => {
  const btn = (down: number[]) => Array.from({ length: 16 }, (_, i) => ({ pressed: down.includes(i), value: down.includes(i) ? 1 : 0 }));
  const set = (...b: number[]) => new Set(b);
  it('maps L3/R3 to speedbrake/reverse holds and masks them when Back is held', () => {
    const r = readGamepad({ axes: [0, 0, 0, 0], buttons: btn([PAD_BUTTON.L3, PAD_BUTTON.R3]) }, DEFAULT_TUNING);
    expect(r.speedbrake).toBe(true);
    expect(r.reverse).toBe(true);
    const s = readGamepad({ axes: [0, 0, 0, 0], buttons: btn([PAD_BUTTON.BACK, PAD_BUTTON.A, PAD_BUTTON.L3]) }, DEFAULT_TUNING);
    expect(s.shift).toBe(true);
    expect(s.brakes).toBe(false);
    expect(s.speedbrake).toBe(false);
  });
  it('B toggles the gear; RB/LB step flaps; edges fire once', () => {
    let e = padEdges(set(PAD_BUTTON.B), set(), false);
    expect(e.actions).toEqual(['gearToggle']);
    e = padEdges(set(PAD_BUTTON.B), set(PAD_BUTTON.B), false);
    expect(e.actions).toEqual([]);
    expect(padEdges(set(PAD_BUTTON.RB), set(), false).flap).toBe(1);
    expect(padEdges(set(PAD_BUTTON.LB), set(), false).flap).toBe(-1);
  });
  it('Back is a shift key: autopilot layer when chorded, reset when tapped', () => {
    let used = false;
    let e = padEdges(set(PAD_BUTTON.BACK), set(), used);
    expect(e.actions).toEqual([]); // nothing on press
    e = padEdges(set(PAD_BUTTON.BACK, PAD_BUTTON.A), set(PAD_BUTTON.BACK), used); used = e.shiftUsed;
    expect(e.actions).toEqual(['apToggle']);
    e = padEdges(set(PAD_BUTTON.BACK, PAD_BUTTON.RIGHT), set(PAD_BUTTON.BACK), used); used = e.shiftUsed;
    expect(e.actions).toEqual(['hdgInc']);
    e = padEdges(set(), set(PAD_BUTTON.BACK), used); used = e.shiftUsed;
    expect(e.actions).toEqual([]); // chord used: no reset
    expect(used).toBe(false);
    padEdges(set(PAD_BUTTON.BACK), set(), used);
    e = padEdges(set(), set(PAD_BUTTON.BACK), used);
    expect(e.actions).toEqual(['reset']);
  });
});

/* ---------- createInput with a stubbed window ---------- */
describe('createInput (airliner controls)', () => {
  let win: EventTarget & { innerWidth: number; innerHeight: number };
  const g = globalThis as unknown as Record<string, unknown>;
  const saved: Record<string, unknown> = {};
  beforeEach(() => {
    for (const k of ['window', 'document', 'navigator']) saved[k] = g[k];
    win = Object.assign(new EventTarget(), { innerWidth: 1000, innerHeight: 800 });
    g.window = win;
    g.document = new EventTarget();
    Object.defineProperty(globalThis, 'navigator', { value: { getGamepads: () => [] }, configurable: true, writable: true });
  });
  afterEach(() => {
    g.window = saved.window; g.document = saved.document;
    Object.defineProperty(globalThis, 'navigator', { value: saved.navigator, configurable: true, writable: true });
  });
  const key = (type: 'keydown' | 'keyup', code: string, repeat = false) => {
    const ev = Object.assign(new Event(type, { cancelable: true }), { code, repeat, ctrlKey: false, metaKey: false, altKey: false });
    win.dispatchEvent(ev);
  };
  const tap = (code: string) => { key('keydown', code); key('keyup', code); };

  it('always outputs the airliner fields', async () => {
    const { createInput } = await import('../src/input');
    const inp = createInput();
    const c = inp.poll(0.016);
    expect(c.gear).toBe(1);
    expect(c.speedbrake).toBe(0);
    expect(c.speedbrakeArmed).toBe(false);
    expect(c.reverse).toBe(0);
    expect(c.autobrake).toBe(0);
    expect(c.nwSteer).toBe(0);
    expect(Array.isArray(c.engineCut)).toBe(true);
    inp.dispose();
  });

  it('G toggles the gear lever, J the mouse yoke', async () => {
    const { createInput } = await import('../src/input');
    const inp = createInput({ aircraft: 'corvid-n200' });
    const acts: string[] = [];
    inp.onAction((a) => acts.push(a));
    tap('KeyG');
    expect(inp.poll(0.016).gear).toBe(0);
    tap('KeyG');
    expect(inp.poll(0.016).gear).toBe(1);
    expect(inp.mouseYoke).toBe(false);
    tap('KeyJ');
    expect(inp.mouseYoke).toBe(true);
    expect(acts).toEqual(['gearToggle', 'gearToggle', 'mouse']);
    inp.dispose();
  });

  it('fixed-gear aircraft ignore the gear key', async () => {
    const { createInput } = await import('../src/input');
    const inp = createInput({ aircraft: 'sparrow-gs1' });
    tap('KeyG');
    expect(inp.poll(0.016).gear).toBe(1);
    inp.dispose();
  });

  it('F / V step through the flap detents of the selected aircraft', async () => {
    const { createInput } = await import('../src/input');
    const inp = createInput();
    inp.setAircraft('corvid-n200'); // 7 detents
    const seen: number[] = [];
    for (let i = 0; i < 8; i++) { tap('KeyF'); seen.push(inp.poll(0.016).flaps); }
    expect(seen.map((v) => Math.round(v * 6))).toEqual([1, 2, 3, 4, 5, 6, 6, 6]);
    expect(inp.flapDetentIndex).toBe(6);
    tap('KeyV');
    expect(inp.poll(0.016).flaps).toBeCloseTo(5 / 6, 10);
    inp.setAircraft('kestrel-t70'); // 3 detents; lever reset
    expect(inp.poll(0.016).flaps).toBe(0);
    tap('KeyF'); tap('KeyF');
    expect(inp.poll(0.016).flaps).toBe(1);
    inp.dispose();
    const inp2 = createInput({ flapDetents: 4 });
    tap('KeyF');
    expect(inp2.poll(0.016).flaps).toBeCloseTo(1 / 3, 10);
    inp2.dispose();
  });

  it('speedbrake: hold ramps to full and returns to the stepped lever; arm toggles', async () => {
    const { createInput } = await import('../src/input');
    const inp = createInput({ aircraft: 'corvid-n200' });
    key('keydown', 'KeyZ');
    let c = inp.poll(0.1);
    expect(c.speedbrake).toBeGreaterThan(0.1);
    for (let i = 0; i < 20; i++) c = inp.poll(0.1);
    expect(c.speedbrake).toBe(1);
    key('keyup', 'KeyZ');
    for (let i = 0; i < 20; i++) c = inp.poll(0.1);
    expect(c.speedbrake).toBe(0);
    tap('Period'); tap('Period');
    for (let i = 0; i < 20; i++) c = inp.poll(0.1);
    expect(c.speedbrake).toBeCloseTo(0.5, 10);
    tap('Slash');
    expect(inp.poll(0.016).speedbrakeArmed).toBe(true);
    inp.dispose();
  });

  it('reverse thrust is a held, ramped demand; autobrake cycles; per-engine cut toggles', async () => {
    const { createInput } = await import('../src/input');
    const inp = createInput({ aircraft: 'corvid-n200' });
    key('keydown', 'Backquote');
    let c = inp.poll(0.1);
    expect(c.reverse).toBeGreaterThan(0.2);
    for (let i = 0; i < 20; i++) c = inp.poll(0.1);
    expect(c.reverse).toBe(1);
    key('keyup', 'Backquote');
    for (let i = 0; i < 20; i++) c = inp.poll(0.1);
    expect(c.reverse).toBe(0);
    const seq: number[] = [];
    for (let i = 0; i < 4; i++) { tap('Backslash'); seq.push(inp.poll(0.016).autobrake as number); }
    expect(seq).toEqual([1, 2, 3, 0]);
    tap('F7');
    expect(inp.poll(0.016).engineCut).toEqual([false, true]);
    tap('F7'); tap('F6');
    expect(inp.poll(0.016).engineCut).toEqual([true, false]);
    inp.dispose();
  });

  it('tiller adds to the nose-wheel steering and centres', async () => {
    const { createInput } = await import('../src/input');
    const inp = createInput({ aircraft: 'corvid-n200' });
    key('keydown', 'Quote');
    let c = inp.poll(0.1);
    expect(c.nwSteer).toBeGreaterThan(0.1);
    for (let i = 0; i < 10; i++) c = inp.poll(0.1);
    expect(c.nwSteer).toBe(1);
    key('keyup', 'Quote');
    for (let i = 0; i < 10; i++) c = inp.poll(0.1);
    expect(c.nwSteer).toBe(0);
    inp.dispose();
  });

  it('emits autopilot / FCU actions (and repeats the knobs when held)', async () => {
    const { createInput } = await import('../src/input');
    const inp = createInput({ aircraft: 'corvid-n200' });
    const acts: string[] = [];
    inp.onAction((a) => acts.push(a));
    for (const k of ['KeyL', 'KeyO', 'F4', 'Numpad5', 'Numpad0', 'NumpadDecimal', 'Numpad8', 'Numpad2', 'Numpad6', 'Numpad4', 'Numpad9', 'Numpad7', 'Numpad3', 'Numpad1']) tap(k);
    expect(acts).toEqual(['apToggle', 'athrToggle', 'fdToggle', 'locToggle', 'apprToggle', 'ndRange', 'altInc', 'altDec', 'hdgInc', 'hdgDec', 'spdInc', 'spdDec', 'vsInc', 'vsDec']);
    acts.length = 0;
    key('keydown', 'Numpad6'); key('keydown', 'Numpad6', true); key('keydown', 'Numpad6', true);
    expect(acts).toEqual(['hdgInc', 'hdgInc', 'hdgInc']);
    key('keydown', 'KeyL', true); // plain toggles do not auto-repeat
    expect(acts.length).toBe(3);
    inp.dispose();
  });

  it('reset restores levers and engine switches', async () => {
    const { createInput } = await import('../src/input');
    const inp = createInput({ aircraft: 'corvid-n200' });
    tap('KeyG'); tap('F6'); tap('Backslash');
    inp.reset();
    const c = inp.poll(0.016);
    expect(c.gear).toBe(1);
    expect(c.engineCut).toEqual([false, false]);
    expect(c.autobrake).toBe(0);
    inp.dispose();
  });

  it('ignores simulation actions while disabled (menus open) but still reports menu actions', async () => {
    const { createInput } = await import('../src/input');
    const inp = createInput({ aircraft: 'corvid-n200' });
    const acts: string[] = [];
    inp.onAction((a) => acts.push(a));
    inp.setEnabled(false);
    tap('KeyG'); tap('KeyL'); tap('KeyP');
    expect(acts).toEqual(['pause']);
    expect(inp.poll(0.016).gear).toBe(1);
    inp.dispose();
  });
});
