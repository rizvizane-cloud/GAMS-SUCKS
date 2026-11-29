/**
 * Procedural piston-engine + airflow sound, 100% synthesised with the Web Audio API
 * (oscillators with custom periodic waves + filtered noise). No samples.
 *
 *  - Firing frequency  = rpm/60 * 2   (4-cylinder 4-stroke: two firings per crank revolution)
 *  - Blade-pass tone   = rpm/60 * 2   (two-blade fixed-pitch prop), slightly detuned so it beats against the exhaust
 *  - Wind noise scales with IAS, tyre rumble with ground speed, stall horn ~420 Hz gated, touchdown thump, windmilling prop.
 */
import type { AircraftState, FlightData } from '../contract';
import { AircraftId, AircraftInfo, aircraftInfo } from '../aircraft/catalog';
import { clamp } from './dynamics';
import { stallWarning } from './warnings';
import { AirlinerVoices, buildAirlinerVoices } from './audioAirliner';
import { NO_ALERTS, computeAlerts } from './glass/logic';

export { fanBladePassHz, coreWhineHz, propBladePassHz, fanBladeCount } from './audioAirliner';
/** Where the listener is: affects filtering (cockpit / cabin are muffled) and whether cockpit alerts are audible. */
export type ListenerMode = 'cockpit' | 'cabin' | 'outside';

export interface EngineAudioOptions {
  /** Supply an existing (e.g. Offline) context instead of creating an AudioContext on start(). */
  context?: BaseAudioContext;
  /** Number of propeller blades (default 2). */
  blades?: number;
  /** Cylinders on a 4-stroke engine (default 4 => 2 firings per revolution). */
  cylinders?: number;
  /** Initial aircraft (default: the piston trainer). */
  aircraft?: AircraftId;
  /** Initial listener position (default 'cockpit'). */
  listener?: ListenerMode;
}

export interface EngineAudio {
  /** Create/resume the audio context. Call from a user gesture (click / key). Safe to call repeatedly. */
  start(): void;
  update(s: AircraftState, d: FlightData): void;
  setMuted(m: boolean): void;
  readonly muted: boolean;
  /** Pause/resume all sound (e.g. when the menu pauses the sim). */
  setPaused(p: boolean): void;
  readonly started: boolean;
  /** Firing frequency (Hz) for a given rpm; exposed for tests. */
  firingHz(rpm: number): number;
  /** Select the engine voice: piston (Sparrow), turbofan (Corvid, Albatross) or turboprop (Kestrel). */
  setAircraft(id: AircraftId): void;
  readonly aircraft: AircraftId;
  /** Cockpit / cabin sounds are low-passed; outside is open. Cockpit alerts are heard in the cockpit (and faintly in the cabin). */
  setListener(l: ListenerMode): void;
  readonly listener: ListenerMode;
  dispose(): void;
}

/** Pure: exhaust-pulse frequency of a 4-stroke piston engine. */
export function firingFrequency(rpm: number, cylinders = 4): number {
  return (rpm / 60) * (cylinders / 2);
}
/** Pure: blade-pass frequency. */
export function bladePassFrequency(rpm: number, blades = 2): number {
  return (rpm / 60) * blades;
}

function noiseBuffer(ctx: BaseAudioContext, seconds: number, kind: 'white' | 'pink' | 'brown', seed: number): AudioBuffer {
  const n = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let a = seed >>> 0;
  const rnd = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  if (kind === 'white') for (let i = 0; i < n; i++) d[i] = rnd() * 2 - 1;
  else if (kind === 'pink') {
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < n; i++) {
      const w = rnd() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
      d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926;
    }
  } else {
    let last = 0;
    for (let i = 0; i < n; i++) { last = (last + 0.02 * (rnd() * 2 - 1)) / 1.02; d[i] = last * 3.5; }
  }
  // make the loop seamless: crossfade the tail into the head
  const xf = Math.min(2048, n >> 2);
  for (let i = 0; i < xf; i++) { const t = i / xf; d[i] = d[i] * t + d[n - xf + i] * (1 - t); }
  return buf;
}

/** Harmonic-rich "exhaust pulse" waveform: strong low harmonics, gently rolling off. */
function exhaustWave(ctx: BaseAudioContext): PeriodicWave {
  const N = 28;
  const re = new Float32Array(N), im = new Float32Array(N);
  for (let k = 1; k < N; k++) {
    const amp = (1 / Math.pow(k, 1.05)) * (k === 2 ? 1.5 : k === 3 ? 1.2 : 1) * (k > 14 ? 0.5 : 1);
    im[k] = amp * Math.sin(k * 0.7 + 0.3 * k * k * 0.01);
    re[k] = amp * Math.cos(k * 0.7) * 0.6;
  }
  return ctx.createPeriodicWave(re, im, { disableNormalization: false });
}
/** Prop "chop": more mid harmonics. */
function propWave(ctx: BaseAudioContext): PeriodicWave {
  const N = 20;
  const re = new Float32Array(N), im = new Float32Array(N);
  for (let k = 1; k < N; k++) { im[k] = (1 / k) * (0.6 + 0.4 * Math.sin(k * 1.3)); re[k] = 0; }
  return ctx.createPeriodicWave(re, im);
}
function hornWave(ctx: BaseAudioContext): PeriodicWave {
  const N = 12;
  const re = new Float32Array(N), im = new Float32Array(N);
  for (let k = 1; k < N; k += 2) im[k] = 1 / k; // square-ish
  for (let k = 2; k < N; k += 2) im[k] = 0.12 / k;
  return ctx.createPeriodicWave(re, im);
}
function softClipCurve(amount: number): Float32Array<ArrayBuffer> {
  const n = 1024;
  const c = new Float32Array(n) as Float32Array<ArrayBuffer>;
  for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = Math.tanh(x * amount) / Math.tanh(amount); }
  return c;
}

export function createEngineAudio(options: EngineAudioOptions = {}): EngineAudio {
  const blades = options.blades ?? 2;
  const cylinders = options.cylinders ?? 4;
  let ctx: BaseAudioContext | null = options.context ?? null;
  let muted = false;
  let paused = false;
  let started = false;
  let firstUpdate = true;
  let master!: GainNode;
  const g: Record<string, GainNode> = {};
  const o: Record<string, OscillatorNode> = {};
  const f: Record<string, BiquadFilterNode> = {};
  let hornStart = -1;
  let prevOnGround: boolean | null = null;
  let prevVs = 0;
  let prevCrashed = false;
  let prevRunning: boolean | null = null;
  const sources: AudioScheduledSourceNode[] = [];

  const MASTER = 0.75;
  let aircraftId: AircraftId = options.aircraft ?? 'sparrow-gs1';
  let info: AircraftInfo = aircraftInfo(aircraftId);
  let listener: ListenerMode = options.listener ?? 'cockpit';
  let bus!: GainNode;          // environment bus (everything but alerts)
  let alarmBus!: GainNode;     // cockpit alerts
  let listenLP!: BiquadFilterNode;
  let listenShelf!: BiquadFilterNode;
  let voices: AirlinerVoices | null = null;
  let noiseBufs: { pink: AudioBuffer; brown: AudioBuffer; white: AudioBuffer } | null = null;

  /** Listener-dependent filtering (smoothed). */
  function applyListener(): void {
    if (!ctx || !listenLP) return;
    const piston = info.engineKind === 'piston';
    const nyq = ctx.sampleRate * 0.45;
    const cfg = {
      cockpit: { lp: piston ? 6500 : 3000, gain: piston ? 1 : 0.9, shelf: piston ? 0 : 4, alarm: 1 },
      cabin: { lp: piston ? 3000 : 1300, gain: 0.75, shelf: piston ? 0 : 6, alarm: 0.35 },
      outside: { lp: 18000, gain: 1, shelf: 0, alarm: 0 },
    }[listener];
    const t = ctx.currentTime;
    listenLP.frequency.setTargetAtTime(Math.min(cfg.lp, nyq), t, 0.05);
    listenShelf.gain.setTargetAtTime(cfg.shelf, t, 0.05);
    bus.gain.setTargetAtTime(cfg.gain, t, 0.05);
    alarmBus.gain.setTargetAtTime(cfg.alarm, t, 0.05);
  }

  function buildVoices(): void {
    voices?.dispose();
    voices = null;
    if (!ctx || !noiseBufs || info.engineKind === 'piston') return;
    voices = buildAirlinerVoices(info, { c: ctx, out: bus, alarm: alarmBus, noise: noiseBufs, set, sources });
  }

  function build(c: BaseAudioContext): void {
    master = c.createGain();
    master.gain.value = muted ? 0 : MASTER;
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -16; comp.knee.value = 18; comp.ratio.value = 4; comp.attack.value = 0.01; comp.release.value = 0.2;
    master.connect(comp);
    comp.connect(c.destination);
    // listener buses: environment -> low-pass -> low shelf -> master ; alerts -> master
    bus = c.createGain();
    listenLP = c.createBiquadFilter(); listenLP.type = 'lowpass'; listenLP.frequency.value = Math.min(18000, c.sampleRate * 0.45); listenLP.Q.value = 0.5;
    listenShelf = c.createBiquadFilter(); listenShelf.type = 'lowshelf'; listenShelf.frequency.value = 220; listenShelf.gain.value = 0;
    bus.connect(listenLP).connect(listenShelf).connect(master);
    alarmBus = c.createGain();
    alarmBus.connect(master);

    const osc = (type: OscillatorType | PeriodicWave, freq: number): OscillatorNode => {
      const n = c.createOscillator();
      if (typeof type === 'string') n.type = type as OscillatorType; else n.setPeriodicWave(type);
      n.frequency.value = freq;
      n.start(0);
      sources.push(n);
      return n;
    };
    const gain = (v: number): GainNode => { const n = c.createGain(); n.gain.value = v; return n; };
    const filt = (type: BiquadFilterType, freq: number, q = 0.7): BiquadFilterNode => {
      const n = c.createBiquadFilter(); n.type = type; n.frequency.value = freq; n.Q.value = q; return n;
    };
    const noise = (buf: AudioBuffer, offset: number): AudioBufferSourceNode => {
      const n = c.createBufferSource(); n.buffer = buf; n.loop = true; n.start(0, offset); sources.push(n); return n;
    };
    const pan = (p: number): AudioNode => {
      if ((c as AudioContext).createStereoPanner) { const s = c.createStereoPanner(); s.pan.value = p; return s; }
      return gain(1);
    };

    const pink = noiseBuffer(c, 3, 'pink', 11);
    const brown = noiseBuffer(c, 3, 'brown', 23);
    const white = noiseBuffer(c, 2, 'white', 37);
    noiseBufs = { pink, brown, white };

    /* ---------------- engine (exhaust) ---------------- */
    g.engine = gain(0); g.engine.connect(bus);
    const shaper = c.createWaveShaper(); shaper.curve = softClipCurve(1.8); shaper.oversample = '2x';
    f.engLP = filt('lowpass', 900, 0.8);
    g.fireSum = gain(0.5);
    o.fire = osc(exhaustWave(c), 40); g.fire = gain(0.9); o.fire.connect(g.fire).connect(g.fireSum);
    o.half = osc('triangle', 20); g.half = gain(0.55); o.half.connect(g.half).connect(g.fireSum); // crank-rate imbalance
    o.sub = osc('sine', 20); g.sub = gain(0.5); o.sub.connect(g.sub).connect(g.fireSum);
    g.fireSum.connect(shaper).connect(f.engLP).connect(g.engine);
    // organic wobble on pitch (cents): slow + faster LFO; more at idle
    o.lfo1 = osc('sine', 0.63); o.lfo2 = osc('sine', 1.7);
    g.lfoDepth = gain(8); o.lfo1.connect(g.lfoDepth);
    const lfo2g = gain(4); o.lfo2.connect(lfo2g);
    for (const n of [g.lfoDepth, lfo2g]) { n.connect(o.fire.detune); n.connect(o.half.detune); }
    // exhaust noise, amplitude-pulsed at the firing rate
    g.exhN = gain(0.45); g.exhNout = gain(0.0);
    const exSrc = noise(pink, 0.3);
    f.exhBP = filt('bandpass', 260, 0.9);
    exSrc.connect(f.exhBP).connect(g.exhN).connect(g.exhNout).connect(g.engine);
    o.pulse = osc('sine', 40); g.pulse = gain(0.42); o.pulse.connect(g.pulse).connect(g.exhN.gain);
    // valve-train / mechanical hash
    g.mech = gain(0);
    const mSrc = noise(white, 0.9);
    f.mechBP = filt('bandpass', 2600, 1.2);
    mSrc.connect(f.mechBP).connect(g.mech).connect(bus);

    /* ---------------- propeller ---------------- */
    g.prop = gain(0); g.prop.connect(bus);
    f.propLP = filt('lowpass', 900, 0.7);
    o.prop = osc(propWave(c), 40); g.propTone = gain(0.7);
    o.prop.connect(g.propTone).connect(f.propLP).connect(g.prop);
    o.propRasp = osc('sawtooth', 160); g.propRasp = gain(0);
    f.raspBP = filt('bandpass', 700, 1.4);
    o.propRasp.connect(f.raspBP).connect(g.propRasp).connect(g.prop);
    // blade chop: noise whoosh pulsed at blade-pass
    const pSrc = noise(pink, 1.1);
    f.chopBP = filt('bandpass', 420, 0.7);
    g.chop = gain(0.5); g.chopOut = gain(0.55);
    pSrc.connect(f.chopBP).connect(g.chop).connect(g.chopOut).connect(g.prop);
    o.chopLfo = osc('sine', 40); g.chopLfo = gain(0.5); o.chopLfo.connect(g.chopLfo).connect(g.chop.gain);

    /* ---------------- wind (stereo, decorrelated) ---------------- */
    g.wind = gain(0); g.wind.connect(bus);
    for (const [side, off] of [[-0.6, 0.2], [0.6, 1.7]] as [number, number][]) {
      const src = noise(pink, off);
      const bp = filt('bandpass', 500, 0.45); f[`windBP${side}`] = bp;
      const hp = filt('highpass', 120, 0.7);
      src.connect(hp).connect(bp).connect(pan(side)).connect(g.wind);
    }
    g.rumbleWind = gain(0);
    const rw = noise(brown, 0.5); f.rwLP = filt('lowpass', 160, 0.7);
    rw.connect(f.rwLP).connect(g.rumbleWind).connect(bus);

    /* ---------------- tyres ---------------- */
    g.tyre = gain(0); g.tyre.connect(bus);
    const tSrc = noise(brown, 0.8); f.tyreLP = filt('lowpass', 220, 0.8);
    g.tyreMod = gain(0.8);
    tSrc.connect(f.tyreLP).connect(g.tyreMod).connect(g.tyre);
    const tSrc2 = noise(pink, 1.2); f.tyreBP = filt('bandpass', 700, 0.8); g.tyreHiss = gain(0.12);
    tSrc2.connect(f.tyreBP).connect(g.tyreHiss).connect(g.tyre);
    o.joint = osc('sine', 3); g.joint = gain(0.25); o.joint.connect(g.joint).connect(g.tyreMod.gain); // runway-joint thumps

    /* ---------------- stall horn ---------------- */
    g.horn = gain(0); g.horn.connect(alarmBus);
    o.horn = osc(hornWave(c), 420); o.horn2 = osc('triangle', 640);
    g.horn2 = gain(0.35); f.hornBP = filt('bandpass', 900, 0.6);
    o.horn.connect(f.hornBP); o.horn2.connect(g.horn2).connect(f.hornBP); f.hornBP.connect(g.horn);

  }

  function now(): number { return ctx ? ctx.currentTime : 0; }
  const set = (p: AudioParam, v: number, tau = 0.05) => {
    if (firstUpdate) p.setValueAtTime(v, now()); else p.setTargetAtTime(v, now(), tau);
  };

  function oneShotThump(intensity: number): void {
    if (!ctx) return;
    const c = ctx, t = c.currentTime;
    const k = clamp(intensity, 0.15, 1);
    const out = c.createGain(); out.gain.value = 0.9 * k; out.connect(bus);
    const o1 = c.createOscillator(); o1.type = 'sine';
    o1.frequency.setValueAtTime(95, t); o1.frequency.exponentialRampToValueAtTime(36, t + 0.22);
    const e1 = c.createGain(); e1.gain.setValueAtTime(0, t); e1.gain.linearRampToValueAtTime(1, t + 0.008); e1.gain.exponentialRampToValueAtTime(0.001, t + 0.4);
    o1.connect(e1).connect(out); o1.start(t); o1.stop(t + 0.45);
    const n = c.createBufferSource(); n.buffer = noiseBuffer(c, 0.5, 'brown', 77);
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(420, t); lp.frequency.exponentialRampToValueAtTime(90, t + 0.3);
    const e2 = c.createGain(); e2.gain.setValueAtTime(1.6, t); e2.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    n.connect(lp).connect(e2).connect(out); n.start(t); n.stop(t + 0.4);
    // tyre chirp, scaled by sink rate
    const ch = c.createBufferSource(); ch.buffer = noiseBuffer(c, 0.4, 'white', 91);
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1700; bp.Q.value = 3.5;
    const e3 = c.createGain(); e3.gain.setValueAtTime(0, t); e3.gain.linearRampToValueAtTime(0.13 * k, t + 0.015); e3.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    ch.connect(bp).connect(e3).connect(out); ch.start(t); ch.stop(t + 0.35);
    setTimeout(() => { try { out.disconnect(); } catch { /* ignore */ } }, 800);
  }

  function oneShotCrash(): void {
    if (!ctx) return;
    const c = ctx, t = c.currentTime;
    const out = c.createGain(); out.gain.value = 1.0; out.connect(bus);
    const n = c.createBufferSource(); n.buffer = noiseBuffer(c, 2, 'white', 5);
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.8;
    lp.frequency.setValueAtTime(5000, t); lp.frequency.exponentialRampToValueAtTime(140, t + 1.5);
    const e = c.createGain(); e.gain.setValueAtTime(0, t); e.gain.linearRampToValueAtTime(1.3, t + 0.01); e.gain.exponentialRampToValueAtTime(0.001, t + 1.8);
    n.connect(lp).connect(e).connect(out); n.start(t); n.stop(t + 2);
    const o1 = c.createOscillator(); o1.type = 'sine';
    o1.frequency.setValueAtTime(70, t); o1.frequency.exponentialRampToValueAtTime(24, t + 0.6);
    const e1 = c.createGain(); e1.gain.setValueAtTime(1, t); e1.gain.exponentialRampToValueAtTime(0.001, t + 0.9);
    o1.connect(e1).connect(out); o1.start(t); o1.stop(t + 1);
    setTimeout(() => { try { out.disconnect(); } catch { /* ignore */ } }, 2500);
  }

  const api: EngineAudio = {
    get muted() { return muted; },
    get started() { return started; },
    firingHz: (rpm) => firingFrequency(rpm, cylinders),

    start() {
      if (started) { if (ctx && 'resume' in ctx && (ctx as AudioContext).state === 'suspended') void (ctx as AudioContext).resume(); return; }
      try {
        if (!ctx) {
          const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
          ctx = new AC({ latencyHint: 'interactive' });
        }
        build(ctx);
        applyListener();
        buildVoices();
        started = true;
        firstUpdate = true;
        if (!('startRendering' in ctx)) void (ctx as AudioContext).resume();
      } catch (e) {
        console.warn('Audio unavailable:', e);
      }
    },

    get aircraft() { return aircraftId; },
    get listener() { return listener; },
    setAircraft(id) {
      if (id === aircraftId && (voices || info.engineKind === 'piston')) return;
      aircraftId = id;
      info = aircraftInfo(id);
      firstUpdate = true;
      prevOnGround = null;
      if (started) { applyListener(); buildVoices(); }
    },
    setListener(l) { listener = l; if (started) applyListener(); },

    setMuted(m) {
      muted = m;
      if (started && ctx) master.gain.setTargetAtTime(m || paused ? 0 : MASTER, ctx.currentTime, 0.04);
    },
    setPaused(p) {
      paused = p;
      if (started && ctx) master.gain.setTargetAtTime(muted || p ? 0 : MASTER, ctx.currentTime, 0.05);
    },

    update(s, d) {
      if (!started || !ctx) return;
      const t = ctx.currentTime;
      const airliner = info.engineKind !== 'piston';
      const rpm = Math.max(0, d.rpm);
      const rpmF = clamp(rpm / 2700, 0, 1.2);
      const running = s.engineRunning && rpm > 250 && !s.crashed;
      const load = clamp((d.manifoldPressure / 101325 - 0.12) / 0.85, 0, 1);
      const ias = Math.max(0, d.ias);
      const vF = clamp(ias / (airliner ? 110 : 60), 0, 1.6);

      const fire = firingFrequency(rpm, cylinders);
      const bp = bladePassFrequency(rpm, blades);
      const fireOn = running ? 1 : 0;
      const idle = clamp(1 - rpm / 1200, 0, 1);

      if (airliner) {
        set(g.engine.gain, 0, 0.1); set(g.prop.gain, 0, 0.1); set(g.mech.gain, 0, 0.1);
      } else {
        // exhaust voice
        set(o.fire.frequency, Math.max(1, fire)); set(o.half.frequency, Math.max(1, fire / 2)); set(o.sub.frequency, Math.max(1, fire));
        set(o.pulse.frequency, Math.max(1, fire));
        set(g.engine.gain, fireOn * (0.34 + 0.5 * load) * (0.55 + 0.45 * rpmF), 0.12);
        set(f.engLP.frequency, 420 + 1900 * load * rpmF + 600 * rpmF, 0.1);
        set(f.exhBP.frequency, 180 + 220 * rpmF, 0.1);
        set(g.exhNout.gain, fireOn * (0.18 + 0.5 * load), 0.1);
        set(g.lfoDepth.gain, 5 + 28 * idle, 0.2);
        set(g.mech.gain, fireOn * (0.006 + 0.016 * rpmF), 0.1);
        // propeller voice (also the windmilling sound when the engine is out)
        const windmill = !running && rpm > 40 ? 1 : 0;
        set(o.prop.frequency, Math.max(1, bp * 1.004)); set(o.propRasp.frequency, Math.max(1, bp * 4)); set(o.chopLfo.frequency, Math.max(0.5, bp));
        const propLevel = clamp(Math.pow(rpmF, 1.6) * (0.35 + 0.5 * load) + windmill * 0.9 * clamp(rpm / 700, 0, 1) * (0.15 + 0.5 * vF), 0, 1.2);
        set(g.prop.gain, propLevel * 0.55, 0.12);
        set(f.propLP.frequency, 500 + 900 * rpmF + 600 * windmill, 0.1);
        set(g.propRasp.gain, Math.pow(rpmF, 4) * (0.15 + 0.35 * load) * (running ? 1 : 0.3), 0.1);
        set(f.raspBP.frequency, 500 + bp * 4, 0.1);
        set(f.chopBP.frequency, 300 + 400 * rpmF + 400 * vF, 0.1);
      }
      // wind
      const sl = clamp(Math.abs(d.sideslip) * 4, 0, 1);
      set(g.wind.gain, clamp(Math.pow(vF, 2) * (airliner ? 0.3 : 0.55) * (1 + 0.5 * sl), 0, 0.9), 0.15);
      set(f['windBP-0.6'].frequency, 350 + 1500 * vF, 0.2); set(f['windBP0.6'].frequency, 420 + 1700 * vF, 0.2);
      set(g.rumbleWind.gain, clamp(Math.pow(vF, 2) * 0.3, 0, 0.5), 0.15);
      // tyres
      const gs = d.groundSpeed;
      const rolling = s.onGround && !s.crashed ? clamp(gs / (airliner ? 48 : 22), 0, 1.2) : 0;
      set(g.tyre.gain, Math.pow(rolling, 1.4) * 0.62, 0.08);
      set(f.tyreLP.frequency, 120 + gs * (airliner ? 4.5 : 9), 0.1); set(f.tyreBP.frequency, 500 + gs * (airliner ? 11 : 22), 0.1);
      set(o.joint.frequency, clamp(gs / 18, 0.3, 14), 0.1);
      // stall horn: ~420 Hz, gated 0.28 s on / 0.16 s off
      const warn = !airliner && stallWarning(d, s);
      if (!warn) hornStart = -1; else if (hornStart < 0) hornStart = t;
      const hornOn = warn && (t - hornStart) % 0.46 < 0.3;
      set(g.horn.gain, hornOn ? 0.2 : 0, 0.006);

      // events
      if (!firstUpdate) {
        if (prevOnGround === false && s.onGround && !s.crashed) {
          const k = clamp(Math.abs(prevVs) / 3, 0.15, 1);
          oneShotThump(airliner ? k * 0.7 : k);
          if (airliner) voices?.touchdown(k);
        }
        if (!prevCrashed && s.crashed) oneShotCrash();
        if (prevRunning === false && s.engineRunning) { /* start-up is audible through the rpm ramp itself */ }
      }
      if (!s.onGround) prevVs = d.verticalSpeed;
      prevOnGround = s.onGround; prevCrashed = s.crashed; prevRunning = s.engineRunning;
      if (s.crashed) { set(g.engine.gain, 0, 0.2); set(g.prop.gain, 0, 0.3); set(g.horn.gain, 0, 0.02); }
      if (airliner && voices) voices.update(s, d, s.crashed ? NO_ALERTS : computeAlerts(d, s, info), firstUpdate);
      firstUpdate = false;
    },

    dispose() {
      voices?.dispose();
      voices = null;
      for (const s of sources) { try { s.stop(); } catch { /* already stopped */ } }
      sources.length = 0;
      if (ctx && 'close' in ctx && (ctx as AudioContext).state !== 'closed') void (ctx as AudioContext).close();
      started = false;
    },
  };
  return api;
}
