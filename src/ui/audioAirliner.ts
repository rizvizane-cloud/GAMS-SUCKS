/**
 * Airliner sound voices for createEngineAudio: turbofan (fan blade-pass whine tied to N1, core whine tied to N2,
 * broadband roar + rumble, reverse-thrust roar), turboprop (prop blade-pass tone, turbine whine), plus gear motor / thump,
 * flap motor, spoiler airflow, touchdown rumble and synthesised warning tones (stall cricket + shaker, overspeed clacker,
 * gear horn, GPWS-style sweeps, autopilot-disconnect warble, caution chime). 100% Web Audio synthesis - no samples.
 */
import type { AircraftState, FlightData } from '../contract';
import type { AircraftInfo } from '../aircraft/catalog';
import { clamp } from './dynamics';
import { Alerts, engineViews } from './glass/logic';

/* ------------------------------------------------------------------ pure frequency maps (unit-tested) */
const FAN_TIP_MS = 440;   // fan tip speed at 100 % N1
const PROP_TIP_MS = 215;  // propeller tip speed at 100 % rpm

/** Number of fan blades implied by the fan diameter (bigger fans have fewer, wider blades). */
export function fanBladeCount(fanDiameterM: number): number {
  return Math.round(clamp(26 - fanDiameterM * 2.5, 16, 24));
}
/** Fan shaft speed (Hz) at 100 % N1. */
export function fanRatedHz(fanDiameterM: number): number {
  return FAN_TIP_MS / (Math.PI * fanDiameterM);
}
/** Fan blade-pass frequency (Hz) at a given N1 %. */
export function fanBladePassHz(n1Pct: number, fanDiameterM: number, blades = fanBladeCount(fanDiameterM)): number {
  return Math.max(0, n1Pct / 100) * fanRatedHz(fanDiameterM) * blades;
}
/** Core (N2) compressor whine: a high tone that rises with N2. */
export function coreWhineHz(n2Pct: number): number {
  return 2200 + (clamp(n2Pct, 0, 115) / 100) * 2600;
}
/** Propeller shaft speed (Hz) at 100 % rpm. */
export function propRatedHz(propDiameterM: number): number {
  return PROP_TIP_MS / (Math.PI * propDiameterM);
}
/** Prop blade-pass frequency (Hz) for a given prop-speed %. */
export function propBladePassHz(npPct: number, propDiameterM: number, blades: number): number {
  return Math.max(0, npPct / 100) * propRatedHz(propDiameterM) * blades;
}

/* ------------------------------------------------------------------ voices */
export interface AirlinerDeps {
  c: BaseAudioContext;
  /** environment bus (engines, wind, mechanical); filtered by the listener position */
  out: AudioNode;
  /** cockpit alerts */
  alarm: AudioNode;
  noise: { pink: AudioBuffer; brown: AudioBuffer; white: AudioBuffer };
  set(p: AudioParam, v: number, tau?: number): void;
  sources: AudioScheduledSourceNode[];
}

export interface AirlinerVoices {
  update(s: AircraftState, d: FlightData, alerts: Alerts, first: boolean): void;
  /** Touchdown + rumble burst scaled by sink rate (airliner weight). */
  touchdown(intensity: number): void;
  dispose(): void;
}

type Wave = PeriodicWave;
function harmonicWave(c: BaseAudioContext, amps: number[]): Wave {
  const re = new Float32Array(amps.length + 1), im = new Float32Array(amps.length + 1);
  amps.forEach((a, i) => { im[i + 1] = a; });
  return c.createPeriodicWave(re, im);
}

export function buildAirlinerVoices(info: AircraftInfo, deps: AirlinerDeps): AirlinerVoices {
  const { c, out, alarm, noise, set, sources } = deps;
  const nodes: AudioNode[] = [];
  const gain = (v: number): GainNode => { const n = c.createGain(); n.gain.value = v; nodes.push(n); return n; };
  const filt = (type: BiquadFilterType, f: number, q = 0.7): BiquadFilterNode => { const n = c.createBiquadFilter(); n.type = type; n.frequency.value = f; n.Q.value = q; nodes.push(n); return n; };
  const osc = (type: OscillatorType | Wave, f: number): OscillatorNode => {
    const n = c.createOscillator();
    if (typeof type === 'string') n.type = type as OscillatorType; else n.setPeriodicWave(type);
    n.frequency.value = f; n.start(0); sources.push(n); nodes.push(n); return n;
  };
  const src = (buf: AudioBuffer, off: number): AudioBufferSourceNode => { const n = c.createBufferSource(); n.buffer = buf; n.loop = true; n.start(0, off); sources.push(n); nodes.push(n); return n; };
  const pan = (p: number): AudioNode => {
    if ((c as AudioContext).createStereoPanner) { const s = c.createStereoPanner(); s.pan.value = p; nodes.push(s); return s; }
    return gain(1);
  };

  const turbofan = info.engineKind === 'turbofan';
  const nEng = info.engines;
  const fanD = info.fanDiameterM ?? 2;
  const blades = fanBladeCount(fanD);
  const propD = info.propDiameterM ?? 3.5;
  const propBlades = info.propBlades ?? 4;

  /* ---------------- per-engine voices ---------------- */
  interface Eng {
    fan?: OscillatorNode; fanG?: GainNode; core?: OscillatorNode; coreG?: GainNode;
    prop?: OscillatorNode; propG?: GainNode; turb?: OscillatorNode; turbG?: GainNode;
    rumbleLP: BiquadFilterNode; rumbleG: GainNode; roarBP: BiquadFilterNode; roarG: GainNode; hissG: GainNode;
    revG: GainNode; revBP: BiquadFilterNode; chopG?: GainNode; chopLfo?: OscillatorNode; out: GainNode;
  }
  const engs: Eng[] = [];
  const fanWave = harmonicWave(c, [1, 0.45, 0.28, 0.12]);
  const propWave = harmonicWave(c, [1, 0.8, 0.55, 0.4, 0.28, 0.2, 0.14, 0.1, 0.07]);
  for (let i = 0; i < nEng; i++) {
    const side = nEng === 1 ? 0 : (i / (nEng - 1)) * 2 - 1;
    const e = {} as Eng;
    e.out = gain(0.5);
    e.out.connect(pan(side * 0.55)).connect(out);
    if (turbofan) {
      e.fan = osc(fanWave, 400); e.fanG = gain(0);
      const fanLP = filt('lowpass', 4200, 0.6);
      e.fan.connect(e.fanG).connect(fanLP).connect(e.out);
      e.core = osc('sawtooth', 3000); e.coreG = gain(0);
      const coreBP = filt('bandpass', 3300, 4);
      e.core.connect(coreBP).connect(e.coreG).connect(e.out);
    } else {
      e.prop = osc(propWave, 100); e.propG = gain(0);
      const pLP = filt('lowpass', 1500, 0.7);
      e.prop.connect(e.propG).connect(pLP).connect(e.out);
      e.turb = osc('sawtooth', 1800); e.turbG = gain(0);
      const tBP = filt('bandpass', 1900, 5);
      e.turb.connect(tBP).connect(e.turbG).connect(e.out);
      // blade chop: low-passed noise pulsed at blade-pass
      const ch = src(noise.pink, 0.3 + i * 0.8); const chBP = filt('bandpass', 380, 0.8);
      e.chopG = gain(0.5); const chOut = gain(0.35);
      ch.connect(chBP).connect(e.chopG).connect(chOut).connect(e.out);
      e.chopLfo = osc('sine', 60); const cl = gain(0.5); e.chopLfo.connect(cl).connect(e.chopG.gain);
    }
    // low rumble (brown noise) + broadband roar (pink noise) + hiss
    const rb = src(noise.brown, 0.4 + i * 0.9); e.rumbleLP = filt('lowpass', 140, 0.7); e.rumbleG = gain(0);
    rb.connect(e.rumbleLP).connect(e.rumbleG).connect(e.out);
    const rp = src(noise.pink, 0.2 + i * 1.1); e.roarBP = filt('bandpass', 700, 0.6); e.roarG = gain(0);
    rp.connect(e.roarBP).connect(e.roarG).connect(e.out);
    const hs = src(noise.white, 0.5 + i * 0.6); const hHP = filt('highpass', 3200, 0.7); e.hissG = gain(0);
    hs.connect(hHP).connect(e.hissG).connect(e.out);
    // reverse-thrust roar
    const rr = src(noise.pink, 1.3 + i * 0.7); e.revBP = filt('bandpass', 900, 0.5); e.revG = gain(0);
    rr.connect(e.revBP).connect(e.revG).connect(e.out);
    engs.push(e);
  }

  /* ---------------- gear / flaps / spoilers ---------------- */
  const gearG = gain(0); gearG.connect(out);
  const gearOsc = osc('sawtooth', 70); const gearLP = filt('lowpass', 420, 0.8);
  gearOsc.connect(gearLP).connect(gearG);
  const gearN = src(noise.pink, 0.9); const gearBP = filt('bandpass', 650, 1.3); const gearNG = gain(0.5);
  gearN.connect(gearBP).connect(gearNG).connect(gearG);
  const flapG = gain(0); flapG.connect(out);
  const flapOsc = osc('square', 150); const flapLP = filt('lowpass', 520, 0.9);
  flapOsc.connect(flapLP).connect(flapG);
  const flapOsc2 = osc('sawtooth', 301); const flapG2 = gain(0.35); flapOsc2.connect(flapLP);
  void flapG2;
  const spN = src(noise.pink, 1.7); const spBP = filt('bandpass', 700, 0.5); const spG = gain(0);
  spN.connect(spBP).connect(spG).connect(out);

  /* ---------------- alarms (routed to the cockpit alert bus) ---------------- */
  // stall: cricket (two tones, 15 Hz chop) + shaker rumble
  const crG = gain(0); crG.connect(alarm);
  const crGate = gain(0.5); crGate.connect(crG);
  const crLfo = osc('square', 15); const crLfoG = gain(0.5); crLfo.connect(crLfoG).connect(crGate.gain);
  const cr1 = osc('sine', 1480), cr2 = osc('sine', 1960); const crMix = gain(0.5);
  cr1.connect(crMix); cr2.connect(crMix); crMix.connect(crGate);
  const shG = gain(0); shG.connect(alarm);
  const shN = src(noise.brown, 0.2); const shLP = filt('lowpass', 90, 0.9); const shAm = gain(0.5);
  shN.connect(shLP).connect(shAm).connect(shG);
  const shLfo = osc('square', 24); const shLfoG = gain(0.5); shLfo.connect(shLfoG).connect(shAm.gain);
  // overspeed: low "clacker"
  const osG = gain(0); osG.connect(alarm);
  const osGate = gain(0.5); osGate.connect(osG);
  const osLfo = osc('square', 5.5); const osLfoG = gain(0.5); osLfo.connect(osLfoG).connect(osGate.gain);
  const osTone = osc('sawtooth', 430); const osLP = filt('lowpass', 1400, 0.8); osTone.connect(osLP).connect(osGate);
  // gear / configuration horn: two-tone pulsed 2.2 Hz
  const gwG = gain(0); gwG.connect(alarm);
  const gwGate = gain(0.5); gwGate.connect(gwG);
  const gwLfo = osc('square', 2.2); const gwLfoG = gain(0.5); gwLfo.connect(gwLfoG).connect(gwGate.gain);
  const gw1 = osc('sine', 740), gw2 = osc('sine', 988); const gwMix = gain(0.4); gw1.connect(gwMix); gw2.connect(gwMix); gwMix.connect(gwGate);
  // GPWS: rising "whoop" sweeps (sink rate / terrain) and faster, louder "pull up" siren
  const gpG = gain(0); gpG.connect(alarm);
  const gpOsc = osc('sine', 700); const gpLP = filt('lowpass', 2600, 0.7); gpOsc.connect(gpLP).connect(gpG);
  const gpLfo = osc('sawtooth', 1.1); const gpDepth = gain(380); gpLfo.connect(gpDepth).connect(gpOsc.frequency);
  const gpOsc2 = osc('square', 700); const gpG2 = gain(0.25); gpOsc2.connect(gpG2).connect(gpLP);
  gpDepth.connect(gpOsc2.frequency);

  /* ---------------- state ---------------- */
  let prevGear = -1, prevFlaps = -1, prevAp = false, prevTime = -1, prevSb = 0;
  let prevAlerts: Alerts | null = null;
  let gearMoving = 0;

  function oneShotClunk(strength: number): void {
    const t = c.currentTime;
    const o = c.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(110, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.18);
    const e = c.createGain(); e.gain.setValueAtTime(0, t); e.gain.linearRampToValueAtTime(0.7 * strength, t + 0.006); e.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    o.connect(e).connect(out); o.start(t); o.stop(t + 0.4);
    const n = c.createBufferSource(); n.buffer = noise.brown;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 380;
    const e2 = c.createGain(); e2.gain.setValueAtTime(0.9 * strength, t); e2.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    n.connect(lp).connect(e2).connect(out); n.start(t, 0.3); n.stop(t + 0.3);
  }
  function chime(): void {
    const t = c.currentTime;
    for (const [f, a, dly] of [[1046.5, 0.5, 0], [2093, 0.18, 0], [1046.5, 0.42, 0.45]] as [number, number, number][]) {
      const o = c.createOscillator(); o.type = 'sine'; o.frequency.value = f;
      const e = c.createGain(); e.gain.setValueAtTime(0, t + dly); e.gain.linearRampToValueAtTime(a * 0.5, t + dly + 0.01); e.gain.exponentialRampToValueAtTime(0.001, t + dly + 0.9);
      o.connect(e).connect(alarm); o.start(t + dly); o.stop(t + dly + 1);
    }
  }
  function warble(): void {
    const t = c.currentTime;
    const o = c.createOscillator(); o.type = 'square';
    const e = c.createGain(); e.gain.value = 0.0;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2200;
    for (let k = 0; k < 14; k++) o.frequency.setValueAtTime(k % 2 ? 1250 : 830, t + k * 0.11);
    e.gain.setValueAtTime(0, t); e.gain.linearRampToValueAtTime(0.16, t + 0.02); e.gain.setValueAtTime(0.16, t + 1.5); e.gain.linearRampToValueAtTime(0, t + 1.62);
    o.connect(lp).connect(e).connect(alarm); o.start(t); o.stop(t + 1.7);
  }

  return {
    update(s, d, a, first) {
      const info2 = info;
      const views = engineViews(d, s, info2);
      const rev = clamp(s.reverser ?? 0, 0, 1);
      const ias = Math.max(0, d.ias);
      views.forEach((v, i) => {
        const e = engs[i];
        if (!e) return;
        const n1 = clamp(v.n1, 0, 112), f = n1 / 100;
        const detune = 1 + 0.0035 * (i - (nEng - 1) / 2) * 2;
        const alive = !s.crashed ? 1 : 0;
        if (turbofan) {
          const bp = Math.max(20, fanBladePassHz(n1, fanD, blades)) * detune;
          set(e.fan!.frequency, bp);
          set(e.fanG!.gain, alive * 0.16 * Math.pow(f, 2.6) * (0.55 + 0.45 * Math.min(1, f * 1.2)), 0.12);
          set(e.core!.frequency, coreWhineHz(v.n2) * detune, 0.1);
          set(e.coreG!.gain, alive * 0.075 * Math.pow(clamp(v.n2 / 100, 0, 1.1), 2.2), 0.12);
        } else {
          const bp = Math.max(8, propBladePassHz(n1, propD, propBlades)) * (1 + 0.006 * (i - (nEng - 1) / 2) * 2);
          set(e.prop!.frequency, bp, 0.06);
          const tq = clamp(v.torque / 100, 0, 1.2);
          set(e.propG!.gain, alive * (0.05 + 0.3 * tq) * clamp(n1 / 60, 0, 1.2), 0.1);
          set(e.turb!.frequency, 1500 + 1500 * clamp(v.n2 / 100, 0, 1.1), 0.1);
          set(e.turbG!.gain, alive * 0.045 * Math.pow(clamp(v.n2 / 100, 0, 1.1), 2), 0.12);
          set(e.chopLfo!.frequency, Math.max(4, bp), 0.06);
          set(e.chopG!.gain, 0.5, 0.2);
        }
        set(e.rumbleLP.frequency, 70 + 150 * f, 0.15);
        set(e.rumbleG.gain, alive * 0.34 * Math.pow(f, 1.4), 0.15);
        set(e.roarBP.frequency, 380 + 1300 * f, 0.15);
        set(e.roarG.gain, alive * (turbofan ? 0.42 : 0.16) * Math.pow(f, turbofan ? 2.6 : 2), 0.15);
        set(e.hissG.gain, alive * (turbofan ? 0.07 : 0.02) * Math.pow(f, 4), 0.15);
        set(e.revG.gain, alive * rev * 1.0 * Math.pow(f, 1.6), 0.1);
        set(e.revBP.frequency, 600 + 700 * f, 0.15);
        set(e.out.gain, 0.5, 0.2);
      });

      // gear motor + clunk
      const gear = s.gear ?? d.gearPos ?? 1;
      const dt = prevTime >= 0 ? clamp(s.time - prevTime, 0.001, 0.25) : 0.016;
      prevTime = s.time;
      if (prevGear >= 0 && !first) {
        const rate = Math.abs(gear - prevGear) / dt;
        gearMoving = rate > 0.015 ? 1 : 0;
        if ((gear >= 0.999 && prevGear < 0.999) || (gear <= 0.001 && prevGear > 0.001)) oneShotClunk(gear > 0.5 ? 1 : 0.7);
      }
      prevGear = gear;
      set(gearG.gain, gearMoving * 0.22, 0.08);
      set(gearOsc.frequency, 58 + 38 * Math.min(1, gear * 1.0), 0.15);
      set(gearBP.frequency, 520 + 500 * (gear % 1), 0.2);

      // flap motor
      const flaps = s.flapsActual;
      const frate = prevFlaps >= 0 ? Math.abs(flaps - prevFlaps) / dt : 0;
      prevFlaps = flaps;
      set(flapG.gain, frate > 0.008 && !first ? 0.07 : 0, 0.1);
      set(flapOsc.frequency, 140 + 160 * flaps, 0.2);

      // spoiler / speedbrake airflow
      const sb = s.speedbrake ?? d.speedbrake ?? 0;
      set(spG.gain, clamp(sb, 0, 1) * clamp(ias / 90, 0, 1.4) * 0.35, 0.2);
      set(spBP.frequency, 450 + 700 * clamp(ias / 120, 0, 1.2), 0.2);
      if (!first && prevSb < 0.05 && sb >= 0.05) oneShotClunk(0.25);
      prevSb = sb;

      // alerts
      set(crG.gain, a.stall ? 0.18 : 0, 0.01);
      set(shG.gain, a.stall ? 0.55 : 0, 0.05);
      set(osG.gain, a.overspeed ? 0.2 : 0, 0.01);
      const gearHorn = a.gearWarning || a.gpws === 'TOO LOW GEAR' || a.takeoffConfig;
      set(gwG.gain, gearHorn && !a.stall ? 0.15 : 0, 0.01);
      const whoop = a.gpws === 'SINK RATE' || a.gpws === 'TERRAIN';
      const siren = a.gpws === 'PULL UP';
      set(gpG.gain, (whoop || siren) && !a.stall ? (siren ? 0.2 : 0.16) : 0, 0.02);
      set(gpLfo.frequency, siren ? 2.4 : 1.1, 0.02);
      set(gpDepth.gain, siren ? 650 : 380, 0.02);
      set(gpOsc.frequency, siren ? 900 : 700, 0.02);

      // events
      if (!first) {
        if (prevAp && !s.autopilot?.ap && !s.crashed) warble();
        if (prevAlerts && ((a.flapOverspeed && !prevAlerts.flapOverspeed) || (a.gearOverspeed && !prevAlerts.gearOverspeed))) chime();
      }
      prevAp = !!s.autopilot?.ap;
      prevAlerts = a;
    },
    touchdown(k) {
      const t = c.currentTime;
      const kk = clamp(k, 0.2, 1);
      // tyre chirp + spin-up puff, then a low rumble burst
      const ch = c.createBufferSource(); ch.buffer = noise.white;
      const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.setValueAtTime(1500, t); bp.frequency.linearRampToValueAtTime(2300, t + 0.4); bp.Q.value = 3;
      const e = c.createGain(); e.gain.setValueAtTime(0, t); e.gain.linearRampToValueAtTime(0.16 * kk, t + 0.02); e.gain.exponentialRampToValueAtTime(0.001, t + 0.55);
      ch.connect(bp).connect(e).connect(out); ch.start(t, 0.1); ch.stop(t + 0.6);
      const rm = c.createBufferSource(); rm.buffer = noise.brown;
      const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(260, t); lp.frequency.exponentialRampToValueAtTime(70, t + 1.4);
      const e2 = c.createGain(); e2.gain.setValueAtTime(0, t); e2.gain.linearRampToValueAtTime(1.2 * kk, t + 0.03); e2.gain.exponentialRampToValueAtTime(0.001, t + 1.5);
      rm.connect(lp).connect(e2).connect(out); rm.start(t, 0.7); rm.stop(t + 1.6);
    },
    dispose() {
      for (const n of nodes) {
        try { (n as AudioScheduledSourceNode).stop?.(); } catch { /* already stopped */ }
        try { n.disconnect(); } catch { /* ignore */ }
      }
      nodes.length = 0;
    },
  };
}
