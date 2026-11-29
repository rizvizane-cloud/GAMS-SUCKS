import type { ControlInputs } from '../contract';
import { DEFAULT_CONTROLS } from '../contract';
import {
  Action, DEFAULT_KEYMAP, DEFAULT_TUNING, KeyMap, Tuning, PAD_ACTIONS, PAD_BUTTON,
  allMappedKeys, anyPressed, buildActionLookup, clamp, keyDirection, lowPass, readGamepad, shapeAxis,
  stepFlapDetent, stepKeyAxis, stepLever, approach, PadReading,
} from './mapping';

export type { Action, KeyMap, Tuning } from './mapping';
export { DEFAULT_KEYMAP, DEFAULT_TUNING, CONTROL_HELP } from './mapping';

export interface InputOptions {
  keymap?: KeyMap;
  tuning?: Partial<Tuning>;
  /** Element receiving mouse-yoke movement (default window). */
  target?: Window | HTMLElement;
}

export interface Input {
  /** Returns a fresh ControlInputs; dt in seconds (clamped to 0.1). */
  poll(dt: number): ControlInputs;
  /** Subscribe to discrete actions. Returns an unsubscribe function. */
  onAction(cb: (a: Action) => void): () => void;
  dispose(): void;
  /** Reset levers (throttle idle, flaps up, trim neutral...) e.g. after a reset. */
  reset(over?: Partial<ControlInputs>): void;
  /** Ignore all keyboard / pad input while false (e.g. menu open). Outputs decay to neutral. */
  setEnabled(on: boolean): void;
  setMouseYoke(on: boolean): void;
  readonly mouseYoke: boolean;
  readonly gamepadConnected: boolean;
}

const isTyping = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable;
};

export function createInput(options: InputOptions = {}): Input {
  const keymap = options.keymap ?? DEFAULT_KEYMAP;
  const tune: Tuning = { ...DEFAULT_TUNING, ...options.tuning };
  const lookup = buildActionLookup(keymap);
  const mapped = allMappedKeys(keymap);
  const pressed = new Set<string>();
  const listeners = new Set<(a: Action) => void>();
  const hasWindow = typeof window !== 'undefined';
  const target: Window | HTMLElement | null = options.target ?? (hasWindow ? window : null);

  // smoothed state
  const s = { ...DEFAULT_CONTROLS };
  const kbState = { elevator: 0, aileron: 0, rudder: 0 };
  const padSm = { ail: 0, ele: 0, rud: 0 };
  const mouseSm = { x: 0, y: 0 };
  const mouseRaw = { x: 0, y: 0 };
  let mouseYoke = false;
  let enabled = true;
  let padConnected = false;
  let padPrev = new Set<number>();
  let padBase: Pick<PadReading, 'throttleRate'> = { throttleRate: 0 };

  const emit = (a: Action) => { for (const cb of listeners) cb(a); };

  const flaps = (dir: 1 | -1) => { s.flaps = stepFlapDetent(s.flaps, dir, tune.flapDetents); };

  const onKeyDown = (e: Event) => {
    const ev = e as KeyboardEvent;
    if (isTyping(ev.target)) return;
    const code = ev.code;
    if (!mapped.has(code)) return;
    const mods = ev.ctrlKey || ev.metaKey || ev.altKey;
    const act = lookup.get(code);
    // Let the browser keep Ctrl/Cmd/Alt shortcuts (reload, devtools...) for action keys.
    if (act && mods) return;
    if (ev.altKey || ev.metaKey) return;
    ev.preventDefault();
    if (!enabled) { if (act && !ev.repeat) emit(act); return; }
    const first = !pressed.has(code);
    pressed.add(code);
    if (act) {
      if (!ev.repeat || act === 'baroUp' || act === 'baroDown') {
        if (act === 'mouse') mouseYoke = !mouseYoke;
        emit(act);
      }
      return;
    }
    if (first && !ev.repeat) {
      if (keymap.flapsDown.includes(code)) flaps(1);
      else if (keymap.flapsUp.includes(code)) flaps(-1);
      else if (code in keymap.throttleSet) s.throttle = keymap.throttleSet[code];
    }
  };
  const onKeyUp = (e: Event) => {
    const ev = e as KeyboardEvent;
    pressed.delete(ev.code);
    // Browsers may swallow keyup for the other key when Meta is released; also clear Shift/Ctrl sticky states.
    if (ev.code === 'MetaLeft' || ev.code === 'MetaRight') pressed.clear();
  };
  const onBlur = () => pressed.clear();
  const onMouseMove = (e: Event) => {
    const ev = e as MouseEvent;
    const w = hasWindow ? window.innerWidth || 1 : 1;
    const h = hasWindow ? window.innerHeight || 1 : 1;
    mouseRaw.x = clamp((ev.clientX / w - 0.5) * 2, -1, 1);
    mouseRaw.y = clamp((ev.clientY / h - 0.5) * 2, -1, 1);
  };
  const onGamepadConn = () => { padConnected = readPad() !== null; };

  const readPad = (): Gamepad | null => {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return null;
    let pads: (Gamepad | null)[] = [];
    try { pads = Array.from(navigator.getGamepads()); } catch { return null; }
    let any: Gamepad | null = null;
    for (const p of pads) {
      if (!p || !p.connected) continue;
      if (p.mapping === 'standard') return p;
      any = any ?? p;
    }
    return any;
  };

  if (hasWindow) {
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    window.addEventListener('gamepadconnected', onGamepadConn);
    window.addEventListener('gamepaddisconnected', onGamepadConn);
    document.addEventListener('visibilitychange', onBlur);
  }
  target?.addEventListener('mousemove', onMouseMove);

  function poll(dtIn: number): ControlInputs {
    const dt = clamp(Number.isFinite(dtIn) ? dtIn : 0, 0, 0.1);
    const held = enabled ? pressed : new Set<string>();

    // ---- keyboard surfaces
    const kb = {
      elevator: stepKeyAxis(kbState.elevator, keyDirection(held, keymap.axes.elevator.neg, keymap.axes.elevator.pos), dt, tune.keyAttack.elevator, tune.keyCentre.elevator, tune.reversalBoost),
      aileron: stepKeyAxis(kbState.aileron, keyDirection(held, keymap.axes.aileron.neg, keymap.axes.aileron.pos), dt, tune.keyAttack.aileron, tune.keyCentre.aileron, tune.reversalBoost),
      rudder: stepKeyAxis(kbState.rudder, keyDirection(held, keymap.axes.rudder.neg, keymap.axes.rudder.pos), dt, tune.keyAttack.rudder, tune.keyCentre.rudder, tune.reversalBoost),
    };
    kbState.elevator = kb.elevator; kbState.aileron = kb.aileron; kbState.rudder = kb.rudder;

    // ---- gamepad
    let pad: PadReading | null = null;
    const gp = enabled ? readPad() : null;
    if (gp) {
      padConnected = true;
      pad = readGamepad(gp, tune);
      for (const b of pad.down) {
        if (padPrev.has(b)) continue;
        const act = PAD_ACTIONS[b];
        if (act) emit(act);
        else if (b === PAD_BUTTON.RB) flaps(1);
        else if (b === PAD_BUTTON.LB) flaps(-1);
      }
      padPrev = pad.down;
    } else {
      padPrev = new Set();
    }
    padBase = pad ?? { throttleRate: 0 };
    padSm.ail = lowPass(padSm.ail, pad ? pad.aileron : 0, dt, tune.padSmoothTau);
    padSm.ele = lowPass(padSm.ele, pad ? pad.elevator : 0, dt, tune.padSmoothTau);
    padSm.rud = lowPass(padSm.rud, pad ? pad.rudder : 0, dt, tune.padSmoothTau);

    // ---- mouse yoke
    const mx = mouseYoke && enabled ? shapeAxis(mouseRaw.x, tune.mouseDeadzone, tune.mouseExpo) : 0;
    const my = mouseYoke && enabled ? shapeAxis(mouseRaw.y, tune.mouseDeadzone, tune.mouseExpo) : 0;
    mouseSm.x = lowPass(mouseSm.x, mx, dt, tune.mouseSmoothTau);
    mouseSm.y = lowPass(mouseSm.y, my, dt, tune.mouseSmoothTau);

    // ---- levers (keyboard hold + pad analogue throttle)
    s.throttle = stepLever(s.throttle, anyPressed(held, keymap.throttleUp), anyPressed(held, keymap.throttleDown), tune.throttleRate, dt, 0, 1);
    if (padBase.throttleRate !== 0) s.throttle = clamp(s.throttle + padBase.throttleRate * tune.padThrottleRate * dt, 0, 1);
    s.mixture = stepLever(s.mixture, anyPressed(held, keymap.mixtureRich) || !!pad?.mixtureRich, anyPressed(held, keymap.mixtureLean) || !!pad?.mixtureLean, tune.mixtureRate, dt, 0, 1);
    s.elevatorTrim = stepLever(s.elevatorTrim, anyPressed(held, keymap.trimUp) || !!pad?.trimUp, anyPressed(held, keymap.trimDown) || !!pad?.trimDown, tune.trimRate, dt, -1, 1);
    const wantBrake = anyPressed(held, keymap.brakes) || !!pad?.brakes;
    s.brakes = approach(s.brakes, wantBrake ? 1 : 0, (wantBrake ? tune.brakeAttack : tune.brakeRelease) * dt);

    s.elevator = clamp(kb.elevator + padSm.ele + mouseSm.y, -1, 1);
    s.aileron = clamp(kb.aileron + padSm.ail + mouseSm.x, -1, 1);
    s.rudder = clamp(kb.rudder + padSm.rud, -1, 1);
    return { ...s };
  }
  return {
    poll,
    onAction(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
    dispose() {
      if (hasWindow) {
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('keyup', onKeyUp);
        window.removeEventListener('blur', onBlur);
        window.removeEventListener('gamepadconnected', onGamepadConn);
        window.removeEventListener('gamepaddisconnected', onGamepadConn);
        document.removeEventListener('visibilitychange', onBlur);
      }
      target?.removeEventListener('mousemove', onMouseMove);
      listeners.clear();
      pressed.clear();
    },
    reset(over) {
      Object.assign(s, DEFAULT_CONTROLS, over);
      kbState.elevator = kbState.aileron = kbState.rudder = 0;
      padSm.ail = padSm.ele = padSm.rud = 0;
      mouseSm.x = mouseSm.y = 0;
      pressed.clear();
    },
    setEnabled(on) { enabled = on; if (!on) pressed.clear(); },
    setMouseYoke(on) { mouseYoke = on; },
    get mouseYoke() { return mouseYoke; },
    get gamepadConnected() { return padConnected; },
  };
}
