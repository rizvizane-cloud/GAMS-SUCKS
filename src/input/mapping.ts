/**
 * Pure, DOM-free input logic: data-driven key map, dead-zone / expo shaping, keyboard ramping,
 * gamepad decoding. Everything here is unit-tested (tests/input.test.ts).
 */

export type Action =
  | 'pause' | 'reset' | 'camera' | 'help' | 'mute' | 'hud' | 'panel' | 'mouse' | 'baroUp' | 'baroDown'
  // airliner systems handled inside the input layer (also emitted so UI / audio can react)
  | 'gearToggle' | 'spoilerArm' | 'autobrake' | 'engineCut1' | 'engineCut2' | 'engineCut3' | 'engineCut4'
  // autopilot / FCU requests: only emitted; src/autopilot (integrator) acts on them
  | 'apToggle' | 'athrToggle' | 'fdToggle' | 'hdgInc' | 'hdgDec' | 'altInc' | 'altDec' | 'spdInc' | 'spdDec'
  | 'vsInc' | 'vsDec' | 'locToggle' | 'apprToggle' | 'ndRange';

/** Actions that are still emitted while input is disabled (menus open). */
export const MENU_ACTIONS: ReadonlySet<Action> = new Set<Action>(['pause', 'reset', 'camera', 'help', 'mute', 'hud', 'panel']);
/** Actions that repeat while the key is held (FCU knobs, baro). */
export const REPEAT_ACTIONS: ReadonlySet<Action> = new Set<Action>(['baroUp', 'baroDown', 'hdgInc', 'hdgDec', 'altInc', 'altDec', 'spdInc', 'spdDec', 'vsInc', 'vsDec']);
export const ENGINE_CUT_ACTIONS: readonly Action[] = ['engineCut1', 'engineCut2', 'engineCut3', 'engineCut4'];

export interface AxisKeys { neg: string[]; pos: string[] }

/** Key map keyed by KeyboardEvent.code (physical key) so it works on any layout. */
export interface KeyMap {
  /** elevator: pos = stick BACK (nose up). aileron: pos = roll right. rudder: pos = yaw right. */
  axes: { elevator: AxisKeys; aileron: AxisKeys; rudder: AxisKeys };
  throttleUp: string[]; throttleDown: string[];
  mixtureRich: string[]; mixtureLean: string[];
  brakes: string[];
  trimUp: string[]; trimDown: string[];
  flapsDown: string[]; flapsUp: string[];
  /** Jump straight to a throttle setting. */
  throttleSet: Record<string, number>;
  /** Airliner controls. speedbrakeHold ramps the lever to FULL while held; Up/Down step it in quarters. */
  speedbrakeHold: string[]; speedbrakeUp: string[]; speedbrakeDown: string[];
  /** Reverse thrust demand (hold). */
  reverse: string[];
  /** Nose-wheel tiller (blends with the rudder axis). */
  tillerLeft: string[]; tillerRight: string[];
  actions: Record<Action, string[]>;
}

export const DEFAULT_KEYMAP: KeyMap = {
  axes: {
    elevator: { neg: ['ArrowUp', 'KeyW'], pos: ['ArrowDown', 'KeyS'] },
    aileron: { neg: ['ArrowLeft', 'KeyA'], pos: ['ArrowRight', 'KeyD'] },
    rudder: { neg: ['KeyQ'], pos: ['KeyE'] },
  },
  throttleUp: ['ShiftLeft', 'ShiftRight', 'PageUp', 'Equal', 'NumpadAdd'],
  throttleDown: ['ControlLeft', 'ControlRight', 'PageDown', 'Minus', 'NumpadSubtract'],
  mixtureRich: ['KeyK'], mixtureLean: ['KeyM'],
  brakes: ['KeyB', 'Space'],
  trimUp: ['KeyY'], trimDown: ['KeyT'],
  flapsDown: ['KeyF'], flapsUp: ['KeyV'],
  throttleSet: { Digit0: 0, Digit1: 0.1, Digit2: 0.2, Digit3: 0.3, Digit4: 0.4, Digit5: 0.5, Digit6: 0.6, Digit7: 0.7, Digit8: 0.8, Digit9: 0.9 },
  speedbrakeHold: ['KeyZ'], speedbrakeUp: ['Period'], speedbrakeDown: ['Comma'],
  reverse: ['Backquote'],
  tillerLeft: ['Semicolon'], tillerRight: ['Quote'],
  actions: {
    pause: ['KeyP', 'Escape'], reset: ['KeyR'], camera: ['KeyC'], help: ['KeyH', 'F1'], mute: ['KeyN'],
    hud: ['KeyU'], panel: ['KeyI'], mouse: ['KeyJ'], baroUp: ['BracketRight'], baroDown: ['BracketLeft'],
    gearToggle: ['KeyG'], spoilerArm: ['Slash'], autobrake: ['Backslash'],
    engineCut1: ['F6'], engineCut2: ['F7'], engineCut3: ['F8'], engineCut4: ['F9'],
    apToggle: ['KeyL', 'F2'], athrToggle: ['KeyO', 'F3'], fdToggle: ['F4'],
    hdgDec: ['Numpad4'], hdgInc: ['Numpad6'], altInc: ['Numpad8'], altDec: ['Numpad2'],
    spdInc: ['Numpad9'], spdDec: ['Numpad7'], vsInc: ['Numpad3'], vsDec: ['Numpad1'],
    locToggle: ['Numpad5'], apprToggle: ['Numpad0'], ndRange: ['NumpadDecimal'],
  },
};

/** Human-readable control list (rendered by the help screen). [keys, description] */
export const CONTROL_HELP: { group: string; rows: [string, string][] }[] = [
  { group: 'Flight controls', rows: [
    ['\u2191 / W', 'Pitch down (stick forward)'], ['\u2193 / S', 'Pitch up (stick back)'],
    ['\u2190 / A', 'Roll left'], ['\u2192 / D', 'Roll right'],
    ['Q / E', 'Rudder left / right'],
    ['T / Y', 'Elevator trim nose-down / nose-up'],
  ] },
  { group: 'Engine & systems', rows: [
    ['Shift / PgUp', 'Throttle up'], ['Ctrl / PgDn', 'Throttle down'], ['0 - 9', 'Throttle 0 - 90 %'],
    ['K / M', 'Mixture richer / leaner (piston)'],
    ['F / V', 'Flaps down / up (one detent per press)'], ['B / Space', 'Wheel brakes (hold)'],
    ['[ / ]', 'Altimeter setting down / up'], ['X', 'Restart engine (if it has quit)'], ['Enter', 'Airliners: autopilot takeoff (TOGA) from the runway'],
  ] },
  { group: 'Airliner', rows: [
    ['G', 'Landing gear up / down'], ['Z (hold)', 'Speedbrake full while held'], [', / .', 'Speedbrake step in / out'],
    ['/', 'Arm ground spoilers'], ['`  (hold)', 'Reverse thrust'], ['\\', 'Autobrake: off / 1 / 2 / 3 (MAX)'],
    ['; / \'', 'Nose-wheel tiller left / right'], ['F6 - F9', 'Cut / restore engine 1 - 4'],
  ] },
  { group: 'Autopilot (FCU)', rows: [
    ['L  or F2', 'Autopilot on / off'], ['O  or F3', 'Autothrottle on / off'], ['F4', 'Flight director on / off'],
    ['Num 4 / 6', 'Heading \u2212 / +'], ['Num 8 / 2', 'Altitude + / \u2212'], ['Num 9 / 7', 'Speed + / \u2212'],
    ['Num 3 / 1', 'Vertical speed + / \u2212'], ['Num 5', 'LOC (localiser) mode'], ['Num 0', 'APPR (approach) mode'],
    ['Num .', 'Navigation display range 10-20-40-80 nm'],
  ] },
  { group: 'Simulator', rows: [
    ['P / Esc', 'Pause'], ['R', 'Reset flight'], ['C', 'Cycle camera'], ['H / F1', 'This help'],
    ['N', 'Mute sound'], ['U', 'Toggle HUD'], ['I', 'Toggle instrument panel'], ['J', 'Mouse yoke on / off'],
  ] },
  { group: 'Gamepad', rows: [
    ['Left stick', 'Roll / pitch'], ['Triggers / right stick X', 'Rudder / nose-wheel'], ['Right stick Y', 'Throttle'],
    ['LB / RB', 'Flaps up / down (detent)'], ['A', 'Brakes'], ['B', 'Gear'], ['L3 / R3 (hold)', 'Speedbrake / reverse thrust'],
    ['D-pad \u2191\u2193 / \u2190\u2192', 'Trim / mixture'], ['Y / X / Start', 'Camera / help / pause'],
    ['Back (tap)', 'Reset flight'], ['Back + A / B / X / Y', 'AP / A-THR / FD / ND range'],
    ['Back + D-pad', 'ALT \u00b1 / HDG \u00b1'], ['Back + LB / RB', 'Speed \u2212 / +'], ['Back + L3 / R3', 'Autobrake / arm spoilers'],
  ] },
];

/** ---------- Tunables ---------- */
export interface Tuning {
  /** Keyboard control-surface ramp rates, in full-deflections per second. */
  keyAttack: { elevator: number; aileron: number; rudder: number };
  /** Self-centring rates when no key is held. */
  keyCentre: { elevator: number; aileron: number; rudder: number };
  /** Multiplier on the attack rate when a key reverses the current deflection. */
  reversalBoost: number;
  throttleRate: number; mixtureRate: number; trimRate: number;
  brakeAttack: number; brakeRelease: number;
  /** Speedbrake lever slew (per second) and reverse-thrust demand slew. */
  speedbrakeRate: number; reverseRate: number;
  flapDetents: number[];
  padDeadzone: number; padExpo: number; padSmoothTau: number;
  padTriggerDeadzone: number; padThrottleRate: number;
  mouseDeadzone: number; mouseExpo: number; mouseSmoothTau: number;
}

export const DEFAULT_TUNING: Tuning = {
  keyAttack: { elevator: 1.6, aileron: 2.2, rudder: 2.6 },
  keyCentre: { elevator: 2.6, aileron: 3.2, rudder: 4.0 },
  reversalBoost: 2.0,
  throttleRate: 0.4, mixtureRate: 0.35, trimRate: 0.1,
  brakeAttack: 3.5, brakeRelease: 8,
  speedbrakeRate: 2.5, reverseRate: 3,
  flapDetents: [0, 1 / 3, 2 / 3, 1],
  padDeadzone: 0.1, padExpo: 0.35, padSmoothTau: 0.03,
  padTriggerDeadzone: 0.06, padThrottleRate: 0.6,
  mouseDeadzone: 0.04, mouseExpo: 0.4, mouseSmoothTau: 0.06,
};

/** ---------- Pure helpers ---------- */
export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** Radial-style dead-zone with rescale so output still reaches +-1: |v|<=dz -> 0, |v|=1 -> 1. */
export function applyDeadzone(v: number, dz: number): number {
  const a = Math.abs(v);
  if (a <= dz) return 0;
  const r = Math.min(1, (a - dz) / (1 - dz));
  return Math.sign(v) * r;
}

/** Blend of linear and cubic response: expo 0 = linear, 1 = pure cubic (soft around centre). */
export function expoCurve(v: number, expo: number): number {
  const a = clamp(Math.abs(v), 0, 1);
  return Math.sign(v) * ((1 - expo) * a + expo * a * a * a);
}

/** Dead-zone then expo. */
export function shapeAxis(v: number, dz: number, expo: number): number {
  return expoCurve(applyDeadzone(v, dz), expo);
}

/** Move `cur` toward `target` by at most `maxStep`. */
export function approach(cur: number, target: number, maxStep: number): number {
  const d = target - cur;
  if (Math.abs(d) <= maxStep) return target;
  return cur + Math.sign(d) * maxStep;
}

/** Exponential low-pass (time constant tau seconds), frame-rate independent. */
export function lowPass(cur: number, target: number, dt: number, tau: number): number {
  if (tau <= 0) return target;
  return target + (cur - target) * Math.exp(-Math.max(0, dt) / tau);
}

/** Keyboard direction from held keys: -1, 0 or +1 (both held cancel). */
export function keyDirection(pressed: ReadonlySet<string>, neg: readonly string[], pos: readonly string[]): number {
  let n = 0, p = 0;
  for (const k of neg) if (pressed.has(k)) n = 1;
  for (const k of pos) if (pressed.has(k)) p = 1;
  return p - n;
}

export function anyPressed(pressed: ReadonlySet<string>, keys: readonly string[]): boolean {
  for (const k of keys) if (pressed.has(k)) return true;
  return false;
}

/**
 * One step of a keyboard-driven surface: ramps toward the commanded direction (target = -1/0/+1),
 * self-centres at `centre` rate when released, and reverses faster than it builds.
 */
export function stepKeyAxis(cur: number, target: number, dt: number, attack: number, centre: number, reversalBoost: number): number {
  if (target === 0) return approach(cur, 0, centre * dt);
  const reversing = cur !== 0 && Math.sign(cur) !== Math.sign(target);
  return approach(cur, target, attack * (reversing ? reversalBoost : 1) * dt);
}

/** Integrate a hold-to-change lever (throttle, mixture, trim). */
export function stepLever(cur: number, up: boolean, down: boolean, rate: number, dt: number, lo: number, hi: number): number {
  const dir = (up ? 1 : 0) - (down ? 1 : 0);
  return clamp(cur + dir * rate * dt, lo, hi);
}

/** Step a flap command to the next/previous detent (dir = +1 down, -1 up). */
export function stepFlapDetent(cmd: number, dir: 1 | -1, detents: readonly number[]): number {
  let idx = 0, best = Infinity;
  for (let i = 0; i < detents.length; i++) {
    const e = Math.abs(detents[i] - cmd);
    if (e < best) { best = e; idx = i; }
  }
  return detents[clamp(idx + dir, 0, detents.length - 1)];
}

/** Lever positions (0..1) of an n-detent flap lever: detent i sits at i/(n-1). */
export function flapDetentPositions(n: number): number[] {
  const k = Math.max(1, Math.round(n));
  if (k === 1) return [0];
  return Array.from({ length: k }, (_, i) => i / (k - 1));
}
/** Index of the detent nearest to a lever command. */
export function flapDetentIndex(cmd: number, detents: readonly number[]): number {
  let idx = 0, best = Infinity;
  for (let i = 0; i < detents.length; i++) { const e = Math.abs(detents[i] - cmd); if (e < best) { best = e; idx = i; } }
  return idx;
}
/** Step the speedbrake lever in quarters (dir +1 = extend). */
export function stepSpeedbrake(lever: number, dir: 1 | -1): number {
  return clamp(Math.round((lever + dir * 0.25) * 4) / 4, 0, 1);
}
/** Autobrake selector: OFF -> 1 -> 2 -> 3 (MAX) -> OFF. */
export function nextAutobrake(cur: 0 | 1 | 2 | 3): 0 | 1 | 2 | 3 {
  return ((cur + 1) % 4) as 0 | 1 | 2 | 3;
}
/** Toggle one engine's fuel cut-off in a (copied) array sized for `n` engines. */
export function toggleEngineCut(cut: readonly boolean[], i: number, n: number): boolean[] {
  const out = Array.from({ length: n }, (_, k) => !!cut[k]);
  if (i >= 0 && i < n) out[i] = !out[i];
  return out;
}

/** code -> list of tags for quick dispatch of single key events. */
export function buildActionLookup(map: KeyMap): Map<string, Action> {
  const m = new Map<string, Action>();
  (Object.keys(map.actions) as Action[]).forEach((a) => map.actions[a].forEach((k) => m.set(k, a)));
  return m;
}

/** Every code the map uses, for preventDefault decisions. */
export function allMappedKeys(map: KeyMap): Set<string> {
  const s = new Set<string>();
  const add = (l: readonly string[]) => l.forEach((k) => s.add(k));
  for (const a of Object.values(map.axes)) { add(a.neg); add(a.pos); }
  add(map.throttleUp); add(map.throttleDown); add(map.mixtureRich); add(map.mixtureLean);
  add(map.brakes); add(map.trimUp); add(map.trimDown); add(map.flapsDown); add(map.flapsUp);
  add(map.speedbrakeHold); add(map.speedbrakeUp); add(map.speedbrakeDown); add(map.reverse); add(map.tillerLeft); add(map.tillerRight);
  Object.keys(map.throttleSet).forEach((k) => s.add(k));
  Object.values(map.actions).forEach(add);
  return s;
}

/** ---------- Gamepad decoding (Standard Gamepad mapping) ---------- */
export interface PadLike {
  axes: ArrayLike<number>;
  buttons: ArrayLike<{ pressed: boolean; value: number }>;
}

export const PAD_BUTTON = {
  A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, BACK: 8, START: 9, L3: 10, R3: 11,
  UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15,
} as const;

export interface PadReading {
  aileron: number; elevator: number; rudder: number;
  /** -1..1, + = increase throttle (right stick pushed up). */
  throttleRate: number;
  brakes: boolean;
  trimUp: boolean; trimDown: boolean; mixtureRich: boolean; mixtureLean: boolean;
  /** L3 / R3 held (unshifted): speedbrake and reverse thrust. */
  speedbrake: boolean; reverse: boolean;
  /** Back button held: selects the autopilot / FCU layer. */
  shift: boolean;
  /** Button indices currently down (for edge detection by the caller). */
  down: Set<number>;
}

export function readGamepad(pad: PadLike, t: Pick<Tuning, 'padDeadzone' | 'padExpo' | 'padTriggerDeadzone'>): PadReading {
  const ax = (i: number) => (Number.isFinite(pad.axes[i]) ? pad.axes[i] : 0);
  const btn = (i: number) => {
    const b = pad.buttons[i];
    return b ? (b.pressed ? Math.max(b.value, 0.0001) : b.value) : 0;
  };
  const down = new Set<number>();
  for (let i = 0; i < pad.buttons.length; i++) if (pad.buttons[i]?.pressed) down.add(i);
  const shift = down.has(PAD_BUTTON.BACK);
  const trig = (i: number) => applyDeadzone(btn(i), t.padTriggerDeadzone);
  const rudder = clamp(trig(PAD_BUTTON.RT) - trig(PAD_BUTTON.LT) + shapeAxis(ax(2), t.padDeadzone, t.padExpo), -1, 1);
  return {
    aileron: shapeAxis(ax(0), t.padDeadzone, t.padExpo),
    elevator: shapeAxis(ax(1), t.padDeadzone, t.padExpo), // stick pulled back (+1) = nose up
    rudder,
    throttleRate: -applyDeadzone(ax(3), 0.15),
    brakes: down.has(PAD_BUTTON.A) && !shift,
    trimUp: down.has(PAD_BUTTON.UP) && !shift, trimDown: down.has(PAD_BUTTON.DOWN) && !shift,
    mixtureRich: down.has(PAD_BUTTON.RIGHT) && !shift, mixtureLean: down.has(PAD_BUTTON.LEFT) && !shift,
    speedbrake: down.has(PAD_BUTTON.L3) && !shift, reverse: down.has(PAD_BUTTON.R3) && !shift, shift,
    down,
  };
}

/** Pad button edge -> action (unshifted layer). RB / LB step the flaps. */
export const PAD_ACTIONS: Partial<Record<number, Action>> = {
  [PAD_BUTTON.Y]: 'camera', [PAD_BUTTON.START]: 'pause', [PAD_BUTTON.X]: 'help', [PAD_BUTTON.B]: 'gearToggle',
};
/** With Back held: autopilot / FCU layer. */
export const PAD_SHIFT_ACTIONS: Partial<Record<number, Action>> = {
  [PAD_BUTTON.A]: 'apToggle', [PAD_BUTTON.B]: 'athrToggle', [PAD_BUTTON.X]: 'fdToggle', [PAD_BUTTON.Y]: 'ndRange',
  [PAD_BUTTON.UP]: 'altInc', [PAD_BUTTON.DOWN]: 'altDec', [PAD_BUTTON.LEFT]: 'hdgDec', [PAD_BUTTON.RIGHT]: 'hdgInc',
  [PAD_BUTTON.RB]: 'spdInc', [PAD_BUTTON.LB]: 'spdDec', [PAD_BUTTON.START]: 'locToggle', [PAD_BUTTON.L3]: 'autobrake', [PAD_BUTTON.R3]: 'spoilerArm',
};

/**
 * Rising-edge decoding of the pad buttons. Back is a shift key: tapped on its own it resets the flight (on release),
 * held it switches the face buttons / D-pad to the autopilot layer.
 */
export function padEdges(down: ReadonlySet<number>, prev: ReadonlySet<number>, shiftUsed: boolean): { actions: Action[]; flap: -1 | 0 | 1; shiftUsed: boolean } {
  const actions: Action[] = [];
  let flap: -1 | 0 | 1 = 0;
  const shift = down.has(PAD_BUTTON.BACK);
  for (const b of down) {
    if (prev.has(b) || b === PAD_BUTTON.BACK) continue;
    if (shift) {
      const a = PAD_SHIFT_ACTIONS[b];
      if (a) { actions.push(a); shiftUsed = true; }
    } else {
      const a = PAD_ACTIONS[b];
      if (a) actions.push(a);
      else if (b === PAD_BUTTON.RB) flap = 1;
      else if (b === PAD_BUTTON.LB) flap = -1;
    }
  }
  if (prev.has(PAD_BUTTON.BACK) && !down.has(PAD_BUTTON.BACK)) {
    if (!shiftUsed) actions.push('reset');
    shiftUsed = false;
  }
  return { actions, flap, shiftUsed };
}
