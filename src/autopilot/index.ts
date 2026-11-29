/**
 * src/autopilot — autopilot (AP), autothrottle (A/THR) and flight director (FD) for the airliners.
 *
 * Architecture (all original, textbook-style cascaded loops):
 *   guidance   : lateral  HDG / TRK / LOC (track-based linear cross-track law) / ROLLOUT (rudder centreline)
 *                vertical ALT (constant-deceleration capture + linear hold) / VS / CLB / DES (speed on pitch,
 *                fixed thrust) / GS (3 deg path to an aim point 300 m past the threshold) / FLARE / TOGA
 *                -> a commanded bank angle phiC and a commanded flight-path angle gamC (or a pitch attitude).
 *   inner loops: fly-by-wire jets (NORMAL law: stick = load-factor / roll-rate demand): gamC -> delta-nz demand,
 *                phiC -> roll-rate demand. Direct-law Kestrel (stick = surface): gamC -> pitch attitude -> PID
 *                elevator with auto-trim offload onto elevatorTrim; phiC -> PD aileron. Gains are scheduled
 *                with dynamic pressure (and the sim's own q-scaled authority) and true airspeed.
 *   A/THR      : PI + acceleration damping on IAS (or Mach above the crossover altitude), THR modes
 *                (TOGA / CLB / IDLE) for the open modes, RETARD in the flare.
 * The FD bars (fdRoll / fdPitch, absolute commanded bank / pitch) are computed whenever AP or FD is on.
 * Deterministic, allocation-light (one ControlInputs copy per call when the AP or A/THR is engaged).
 */
import type { AircraftId, AircraftInfo } from '../aircraft/catalog';
import { AIRCRAFT_CATALOG } from '../aircraft/catalog';
import type { AircraftState, AutopilotState, ControlInputs, FlightData } from '../contract';
import { airlinerData, performanceNumbers, type AirlinerData, type PerformanceNumbers } from '../sim';
import { clConfig, flapSchedules } from '../sim/airliner/aero';
import {
  approachGeo, glidePathHeight, GS_ANGLE_RAD, GS_DOT_RAD, LOC_DOT_RAD, runwayUnder, selectApproach, wrapPi,
  type Approach, type ApproachGeo, type RunwayRef,
} from './runway';

export type { RunwayRef } from './runway';
export type AutopilotAction = 'apToggle' | 'athrToggle' | 'fdToggle' | 'hdgInc' | 'hdgDec' | 'altInc' | 'altDec' | 'spdInc' | 'spdDec'
  | 'vsInc' | 'vsDec' | 'locToggle' | 'apprToggle';
export interface AutopilotContext { runways: RunwayRef[] }
export type AutopilotTargets = Partial<Pick<AutopilotState, 'targetSpeedKt' | 'targetMach' | 'targetHeadingDeg' | 'targetAltitudeFt' | 'targetVsFpm'>>;

export interface Autopilot {
  readonly state: AutopilotState;
  action(a: AutopilotAction): void;
  setTargets(t: AutopilotTargets): void;
  engageTakeoff(): void;
  update(dt: number, d: FlightData, s: AircraftState, pilot: ControlInputs, ctx: AutopilotContext): ControlInputs;
  reset(): void;
  setAircraft(id: AircraftId): void;
}

/** Extra, read-only information beyond the shared contract (armed modes, approach deviations, warnings). */
export interface AutopilotInfo {
  supported: boolean;
  locArmed: boolean; gsArmed: boolean;
  /** APPR armed / active without landing flaps + gear down */
  configWarning: boolean;
  /** last disconnect cause ('' = none) */
  disconnect: '' | 'pilot' | 'button' | 'ground';
  /** selected approach (landing direction) id, or '' */
  approachId: string;
  locDots: number; gsDots: number;
  /** approach speed (kt) computed from the estimated mass, VREF + wind additive */
  vappKt: number; vrKt: number; v2Kt: number;
  massKgEstimate: number;
  /** elevator-trim the AP is commanding (direct-law aircraft); the input layer may back-drive its trim to this */
  trimOutput: number;
  /** throttle the A/THR is commanding; the input layer may back-drive its lever to this */
  throttleOutput: number;
}

const KT = 0.514444;
const FT = 0.3048;
const FPM = 0.00508;
const G = 9.80665;
const G_KT = G / KT; // 1 g in kt/s
const DEG = Math.PI / 180;
const NM = 1852;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const towards = (v: number, tgt: number, maxStep: number): number => v + clamp(tgt - v, -maxStep, maxStep);
const wrapDeg = (a: number): number => { const r = a % 360; return r < 0 ? r + 360 : r; };

type Lateral = AutopilotState['lateral'];
type Vertical = AutopilotState['vertical'];
type TogaPhase = 'none' | 'roll' | 'rotate' | 'climb';

function offState(): AutopilotState {
  return {
    ap: false, fd: false, athr: false, lateral: 'OFF', vertical: 'OFF', speedMode: 'OFF',
    targetSpeedKt: 250, targetMach: 0.78, targetHeadingDeg: 0, targetAltitudeFt: 10_000, targetVsFpm: 0,
    speedManaged: false, fdRoll: 0, fdPitch: 0,
  };
}

/** Per-aircraft tuning (derived from the sim's data where possible). */
interface Tune {
  fbw: boolean;
  /** max AP bank (rad) */
  bankMax: number;
  /** CLB thrust lever */
  clbLever: number;
  /** A/THR gains (lever per kt, per kt*s, per kt/s) */
  kpT: number; kiT: number; kdT: number;
  /** flare: start time-to-go (s), touchdown sink target (m/s), retard height (m) */
  flareTau: number; tdSink: number; retardM: number; flareGain: number; decrabM: number;
  /** pitch attitude used for rotation (airborne target), rad */
  rotPitch: number;
  /** direct law: dynamic-pressure scale at which the pitch/roll PID gains were tuned (Pa) */
  qTune: number;
}

function tuneFor(D: AirlinerData): Tune {
  const fbw = D.flightLaw === 'normal';
  const turboprop = D.engine.kind === 'turboprop';
  const heavy = D.mass.mtow > 150_000;
  return {
    fbw,
    bankMax: (fbw ? 22.5 : 22) * DEG,
    clbLever: turboprop ? 0.92 : 0.87,
    kpT: turboprop ? 0.03 : 0.04, kiT: turboprop ? 0.006 : 0.008, kdT: turboprop ? 0.12 : 0.05,
    // flare: bigger aircraft (slower pitch response) start earlier and aim for a slightly firmer arrival
    flareTau: turboprop ? 3.2 : heavy ? 4.4 : 3.4, tdSink: turboprop ? 0.9 : heavy ? 1.2 : 0.85,
    flareGain: heavy ? 1 / 1.6 : 1 / 1.0,
    retardM: (turboprop ? 15 : heavy ? 25 : 20) * FT, decrabM: (turboprop ? 12 : 25) * FT,
    rotPitch: Math.min(15 * DEG, (D.tailStrikeDeg + 4) * DEG),
    qTune: 2500,
  };
}

class AutopilotImpl implements Autopilot {
  readonly state: AutopilotState = offState();
  readonly info: AutopilotInfo = {
    supported: false, locArmed: false, gsArmed: false, configWarning: false, disconnect: '', approachId: '',
    locDots: 0, gsDots: 0, vappKt: 0, vrKt: 0, v2Kt: 0, massKgEstimate: 0, trimOutput: 0, throttleOutput: 0,
  };
  private id: AircraftId;
  private cat: AircraftInfo;
  private D: AirlinerData | null = null;
  private T: Tune | null = null;
  // ---- mode bookkeeping
  private inited = false;
  private holdAltM = 0;
  private altCapVs = 2.5;
  private toga: TogaPhase = 'none';
  private pendingToga = false;
  private machRef = false;
  private appr: Approach | null = null;
  private groundLine: Approach | null = null;
  private readonly geo: ApproachGeo = { xtk: 0, toThr: 0, toAim: 0, locAngle: 0 };
  private readonly geo2: ApproachGeo = { xtk: 0, toThr: 0, toAim: 0, locAngle: 0 };
  private readonly cache = new Map<RunwayRef, [Approach, Approach]>();
  private altChanged = false;
  private vsChanged = false;
  private hdgChanged = false;
  private flareTau = 3;
  private tdT = 0;
  private derotTheta = 0;
  private flareRudder = 0;
  // ---- filters / measurements
  private prevIas = NaN;
  private accF = 0;
  private alphaF = NaN;
  private airT = 0; private gndT = 0;
  private onGround = true;
  private knownOnGround = false;
  private massKg = 0; private massT = 1e9;
  private perf: PerformanceNumbers | null = null;
  // ---- loop states
  private gamCF = 0; private gamCPrev = NaN; private gamCDot = 0;
  private vsCmd = 0; private vsCmdDot = 0;
  private phiC = 0;
  private Igam = 0; private Ith = 0; private Ie = 0; private Ia = 0;
  private apTrim = 0;
  private lastElev = 0; private lastPitchMode: 'nz' | 'att' | '' = '';
  private thetaAttCmd = 0; private attOverride = false;
  private Ithr = 0; private thrOut = 0; private athrRef = 0;
  private eInt = 0;
  private overrideT = 0;
  private gsI = 0;
  private qCmd = 0;
  private phiRefM = 0; private phiRefOk = false; private phiCDot = 0;

  constructor(id: AircraftId) {
    this.id = id;
    this.cat = AIRCRAFT_CATALOG[id];
    this.setAircraft(id);
  }

  setAircraft(id: AircraftId): void {
    this.id = id;
    this.cat = AIRCRAFT_CATALOG[id];
    const ok = this.cat.category !== 'trainer' && this.cat.autopilot;
    this.D = ok ? airlinerData(id) : null;
    this.T = this.D ? tuneFor(this.D) : null;
    this.info.supported = !!this.D;
    this.reset();
  }

  reset(): void {
    const keep = { ...this.state };
    Object.assign(this.state, offState());
    if (this.inited) {
      // keep the FCU selections
      this.state.targetSpeedKt = keep.targetSpeedKt; this.state.targetMach = keep.targetMach;
      this.state.targetHeadingDeg = keep.targetHeadingDeg; this.state.targetAltitudeFt = keep.targetAltitudeFt;
      this.state.targetVsFpm = keep.targetVsFpm;
    }
    if (!this.inited) this.state.targetMach = this.cat.cruiseMach ?? 0.78;
    this.inited = false;
    this.toga = 'none'; this.pendingToga = false; this.machRef = false;
    this.appr = null; this.groundLine = null;
    this.info.locArmed = false; this.info.gsArmed = false; this.info.configWarning = false; this.info.disconnect = '';
    this.info.approachId = '';
    this.prevIas = NaN; this.accF = 0; this.alphaF = NaN; this.airT = 0; this.gndT = 0; this.knownOnGround = false;
    this.massT = 1e9; this.perf = null;
    this.massKg = this.D ? this.D.mass.oew + this.D.mass.defaultPayload + this.D.mass.defaultFuel : 0;
    this.resetLoops();
    this.altChanged = false; this.vsChanged = false; this.hdgChanged = false;
  }

  private resetLoops(): void {
    this.gamCPrev = NaN; this.gamCDot = 0; this.Igam = 0; this.Ith = 0; this.Ie = 0; this.Ia = 0;
    this.lastPitchMode = ''; this.attOverride = false; this.eInt = 0; this.overrideT = 0; this.gsI = 0;
  }

  // ------------------------------------------------------------------------------------------
  // FCU

  action(a: AutopilotAction): void {
    if (!this.D) return;
    const st = this.state;
    switch (a) {
      case 'apToggle':
        if (st.ap) { st.ap = false; this.info.disconnect = 'button'; }
        else if (!this.knownOnGround || this.toga !== 'none' || this.pendingToga) { st.ap = true; this.info.disconnect = ''; this.engageGuidance(); }
        break;
      case 'fdToggle':
        st.fd = !st.fd;
        if (st.fd) this.engageGuidance();
        break;
      case 'athrToggle':
        if (st.athr) st.athr = false;
        else { st.athr = true; this.athrEngage = true; }
        break;
      case 'hdgInc': this.setTargets({ targetHeadingDeg: wrapDeg(Math.round(st.targetHeadingDeg) + 1) }); break;
      case 'hdgDec': this.setTargets({ targetHeadingDeg: wrapDeg(Math.round(st.targetHeadingDeg) - 1) }); break;
      case 'altInc': this.setTargets({ targetAltitudeFt: Math.min(45_000, st.targetAltitudeFt + this.altStep(st.targetAltitudeFt, 1)) }); break;
      case 'altDec': this.setTargets({ targetAltitudeFt: Math.max(0, st.targetAltitudeFt - this.altStep(st.targetAltitudeFt, -1)) }); break;
      case 'spdInc':
        if (this.machRef) this.setTargets({ targetMach: Math.round((st.targetMach + 0.01) * 100) / 100 });
        else this.setTargets({ targetSpeedKt: Math.round(st.targetSpeedKt) + 1 });
        break;
      case 'spdDec':
        if (this.machRef) this.setTargets({ targetMach: Math.round((st.targetMach - 0.01) * 100) / 100 });
        else this.setTargets({ targetSpeedKt: Math.round(st.targetSpeedKt) - 1 });
        break;
      case 'vsInc': this.setTargets({ targetVsFpm: (st.vertical === 'VS' ? st.targetVsFpm : this.curVsFpmRounded) + 100 }); break;
      case 'vsDec': this.setTargets({ targetVsFpm: (st.vertical === 'VS' ? st.targetVsFpm : this.curVsFpmRounded) - 100 }); break;
      case 'locToggle':
        if (st.lateral === 'LOC') { this.leaveApproach(); }
        else { this.info.locArmed = !this.info.locArmed; if (!this.info.locArmed) this.info.gsArmed = false; }
        break;
      case 'apprToggle':
        if (st.vertical === 'GS' || st.vertical === 'FLARE' || st.lateral === 'ROLLOUT' || (st.lateral === 'LOC' && this.info.gsArmed)) this.leaveApproach();
        else if (this.info.gsArmed) { this.info.gsArmed = false; this.info.locArmed = false; }
        else { this.info.gsArmed = true; if (st.lateral !== 'LOC') this.info.locArmed = true; }
        break;
    }
  }

  /** FCU altitude knob detent: 100 ft below 10,000 ft, 1,000 ft at and above. */
  private altStep(cur: number, dir: number): number {
    const lvl = cur + (dir > 0 ? 0 : -1);
    return lvl >= 10_000 ? 1000 : 100;
  }

  private curVsFpmRounded = 0;
  private athrEngage = false;

  setTargets(t: AutopilotTargets): void {
    if (!this.D) return;
    const st = this.state;
    if (t.targetSpeedKt !== undefined && isFinite(t.targetSpeedKt)) { st.targetSpeedKt = clamp(t.targetSpeedKt, 80, 400); st.speedManaged = false; }
    if (t.targetMach !== undefined && isFinite(t.targetMach)) st.targetMach = clamp(t.targetMach, 0.3, this.cat.mmo ?? 0.6);
    if (t.targetHeadingDeg !== undefined && isFinite(t.targetHeadingDeg)) {
      const h = wrapDeg(t.targetHeadingDeg);
      if (h !== st.targetHeadingDeg) this.hdgChanged = true;
      st.targetHeadingDeg = h;
    }
    if (t.targetAltitudeFt !== undefined && isFinite(t.targetAltitudeFt)) {
      const a = clamp(Math.round(t.targetAltitudeFt), 0, 45_000);
      if (a !== st.targetAltitudeFt) this.altChanged = true;
      st.targetAltitudeFt = a;
    }
    if (t.targetVsFpm !== undefined && isFinite(t.targetVsFpm)) {
      const v = clamp(Math.round(t.targetVsFpm / 100) * 100, -6000, 6000);
      if (v !== st.targetVsFpm || st.vertical !== 'VS') this.vsChanged = true;
      st.targetVsFpm = v;
    }
  }

  engageTakeoff(): void {
    if (!this.D) return;
    this.pendingToga = true;
  }

  // ------------------------------------------------------------------------------------------

  private guidanceOn(): boolean { return this.state.ap || this.state.fd; }

  /** Engage sensible default modes when the AP or FD comes on with nothing active. */
  private engageGuidance(): void {
    const st = this.state;
    if (st.lateral === 'OFF') { st.lateral = 'HDG'; this.wantSyncHdg = true; }
    if (st.vertical === 'OFF') this.wantSyncVert = true;
    this.resetLoops();
  }
  private wantSyncHdg = false;
  private wantSyncVert = false;

  private leaveApproach(): void {
    const st = this.state;
    this.info.locArmed = false; this.info.gsArmed = false;
    if (st.lateral === 'LOC' || st.lateral === 'ROLLOUT') { st.lateral = 'HDG'; this.wantSyncHdg = true; }
    if (st.vertical === 'GS' || st.vertical === 'FLARE') { st.vertical = 'VS'; st.targetVsFpm = 0; this.wantSyncVert = true; }
    st.speedManaged = false;
  }

  // ------------------------------------------------------------------------------------------

  update(dt: number, d: FlightData, s: AircraftState, pilot: ControlInputs, ctx: AutopilotContext): ControlInputs {
    const st = this.state, D = this.D, T = this.T;
    if (!D || !T) { st.ap = false; st.athr = false; st.fd = false; return pilot; }
    if (!(dt > 0)) dt = 1e-3;
    dt = Math.min(dt, 0.1);
    const runways = ctx?.runways ?? [];
    // ---------------- measurements ----------------
    const ias = d.ias / KT;
    const tas = Math.max(d.tas, 20);
    const vs = d.verticalSpeed;
    const gam = Math.asin(clamp(vs / tas, -1, 1));
    const altM = d.altitudeMSL;
    const hdg = d.heading, trk = d.groundSpeed > 15 ? (d.groundTrack ?? hdg) : hdg;
    const phi = d.roll, theta = d.pitch;
    const q = s.angularVelocity.x, pR = -s.angularVelocity.z, rR = -s.angularVelocity.y;
    const ra = d.radioAltitudeM ?? d.altitudeAGL;
    this.curVsFpmRounded = Math.round(vs / FPM / 100) * 100;
    this.curGam = gam; this.curVs = vs;
    if (!this.inited) {
      this.inited = true;
      if (!this.hdgChanged) st.targetHeadingDeg = wrapDeg(Math.round(hdg / DEG));
      if (!this.altChanged) st.targetAltitudeFt = Math.round(altM / FT / 100) * 100;
      if (st.targetSpeedKt === 250 && ias > 60) st.targetSpeedKt = Math.round(ias);
      this.altChanged = false; this.hdgChanged = false;
      this.thrOut = pilot.throttle; this.apTrim = pilot.elevatorTrim;
      this.holdAltM = altM; this.phiC = phi; this.vsCmd = vs;
      if (!s.onGround) this.airT = 10;
    }
    if (this.prevIas === this.prevIas) this.accF += ((ias - this.prevIas) / dt - this.accF) * Math.min(1, dt / 1.0);
    this.prevIas = ias;
    this.alphaF = this.alphaF === this.alphaF ? this.alphaF + (d.aoa - this.alphaF) * Math.min(1, dt / 2.5) : d.aoa;
    this.onGround = s.onGround;
    this.knownOnGround = s.onGround && this.gndT > 0.5;
    if (s.onGround) { this.gndT += dt; this.airT = 0; } else { this.airT += dt; this.gndT = 0; }
    this.massT += dt;
    if (this.massT > 1) { this.massT = 0; this.estimateMass(d, s, D); }

    // ---------------- disconnects ----------------
    if (st.ap && s.onGround && this.gndT > 1 && this.toga === 'none' && !this.pendingToga && st.lateral !== 'ROLLOUT') { st.ap = false; this.info.disconnect = 'ground'; }
    if (st.ap) {
      if (Math.abs(pilot.elevator) > 0.35 || Math.abs(pilot.aileron) > 0.35) this.overrideT += dt; else this.overrideT = 0;
      if (this.overrideT > 0.3) { st.ap = false; this.info.disconnect = 'pilot'; this.overrideT = 0; }
    } else this.overrideT = 0;
    if (st.athr) {
      if (this.athrEngage) { this.athrEngage = false; this.Ithr = pilot.throttle; this.thrOut = pilot.throttle; this.athrRef = pilot.throttle; }
      if (Math.abs(pilot.throttle - this.thrOut) < 0.05) this.athrRef = pilot.throttle; // lever back-driven by the input layer
      if (Math.abs(pilot.throttle - this.athrRef) > 0.1 && Math.abs(pilot.throttle - this.thrOut) > 0.1) st.athr = false;
    }
    if (!st.athr) { this.thrOut = pilot.throttle; this.Ithr = pilot.throttle; }
    if (!st.ap) { this.apTrim = pilot.elevatorTrim; this.lastElev = pilot.elevator; }

    // ---------------- TOGA request ----------------
    if (this.pendingToga) {
      this.pendingToga = false;
      this.toga = s.onGround ? 'roll' : 'climb';
      st.fd = true; st.athr = true; this.athrEngage = false; this.athrRef = pilot.throttle; this.Ithr = pilot.throttle;
      if (s.onGround) st.ap = true;
      st.vertical = 'TOGA';
      st.lateral = 'HDG';
      this.info.locArmed = false; this.info.gsArmed = false; this.appr = null; st.speedManaged = false;
      this.groundLine = s.onGround ? runwayUnder(runways, s.position.x, s.position.z, hdg, this.cache, this.geo2) : null;
      if (s.onGround && !this.groundLine) this.groundLine = lineThrough(s.position.x, s.position.z, hdg);
      st.targetHeadingDeg = wrapDeg(Math.round((this.groundLine ? this.groundLine.course : hdg) / DEG));
      if (this.perf) st.targetSpeedKt = Math.round(this.info.v2Kt + 10);
      this.resetLoops();
      this.altChanged = false; this.vsChanged = false;
    }

    const guid = this.guidanceOn();
    if (!guid) {
      st.lateral = 'OFF'; st.vertical = 'OFF'; this.toga = 'none';
      this.info.locArmed = false; this.info.gsArmed = false; st.fdRoll = 0; st.fdPitch = 0;
      this.altChanged = false; this.vsChanged = false; this.hdgChanged = false;
    }

    // ---------------- mode logic ----------------
    const tgtAltM = st.targetAltitudeFt * FT;
    if (guid) {
      if (this.wantSyncHdg) {
        this.wantSyncHdg = false;
        if (!this.hdgChanged) st.targetHeadingDeg = wrapDeg(Math.round(hdg / DEG));
        this.hdgChanged = false;
      }
      if (this.wantSyncVert) {
        this.wantSyncVert = false;
        if (st.vertical === 'OFF' || st.vertical === 'VS') {
          if (Math.abs(vs) < 300 * FPM) { st.vertical = 'ALT'; this.holdAltM = Math.abs(tgtAltM - altM) < 250 * FT ? tgtAltM : altM; this.altCapVs = 2.5; }
          else { st.vertical = 'VS'; st.targetVsFpm = this.curVsFpmRounded; this.vsCmd = vs; }
        }
      }
      if (this.hdgChanged) {
        this.hdgChanged = false;
        if (st.lateral !== 'LOC' && st.lateral !== 'ROLLOUT' && this.toga !== 'roll' && this.toga !== 'rotate') st.lateral = st.lateral === 'TRK' ? 'TRK' : 'HDG';
      }
      if (this.altChanged) { this.altChanged = false; this.onAltTarget(altM, tgtAltM); }
      if (this.vsChanged) {
        this.vsChanged = false;
        if (!this.lockedVertical()) { st.vertical = 'VS'; this.toga = 'none'; this.vsCmd = vs; this.vsCmdDot = 0; }
      }
      // ---- approach arming / captures
      if (this.info.locArmed && st.lateral !== 'LOC') {
        this.appr = selectApproach(runways, s.position.x, s.position.z, trk, this.cache, this.geo);
        if (this.appr) {
          approachGeo(this.appr, s.position.x, s.position.z, this.geo);
          const off = wrapPi(trk - this.appr.course);
          const Ke = this.locGain(d.groundSpeed);
          const converging = this.geo.xtk * off < 0;
          if (this.geo.toThr < 13 * NM && Math.abs(off) < 50 * DEG
            && (Math.abs(this.geo.xtk) < 40 || (converging && Math.abs(Ke * this.geo.xtk) < Math.abs(off) - 0.5 * DEG))) {
            st.lateral = 'LOC'; this.info.locArmed = false; this.eInt = 0;
            if (this.toga !== 'none') this.toga = 'none';
          }
        }
      }
      if (this.appr && (st.lateral === 'LOC' || st.lateral === 'ROLLOUT')) approachGeo(this.appr, s.position.x, s.position.z, this.geo);
      this.info.approachId = this.appr ? this.appr.id : '';
      const landingCfg = (s.flapsDetent ?? 0) >= D.info.flapDetentsDeg.length - 1 && (s.gear ?? 1) > 0.98;
      this.info.configWarning = (this.info.gsArmed || st.vertical === 'GS' || st.vertical === 'FLARE') && !landingCfg && !s.onGround;
      if (this.appr && st.lateral === 'LOC') {
        const h = altM - this.appr.elevationM - this.cat.cgHeightAboveGroundM;
        const hT = glidePathHeight(this.geo.toAim);
        this.info.gsDots = (Math.atan2(h, Math.max(1, this.geo.toAim)) - GS_ANGLE_RAD) / GS_DOT_RAD;
        this.info.locDots = this.geo.locAngle / LOC_DOT_RAD;
        if (this.info.gsArmed && st.vertical !== 'GS' && st.vertical !== 'FLARE' && this.geo.toAim > 500) {
          const vGs = d.groundSpeed * Math.tan(GS_ANGLE_RAD);
          if (h > hT - (vGs * 3 + 5) && h < hT + 600) {
            st.vertical = 'GS'; this.info.gsArmed = false; this.toga = 'none'; this.gsI = 0;
          }
        }
      }
      if (st.vertical === 'GS' && this.appr) {
        // managed approach speed
        if (landingCfg && this.perf) { st.targetSpeedKt = Math.round(this.info.vappKt); st.speedManaged = true; this.machRef = false; }
        const flareH = clamp(-vs * T.flareTau, 6, 18);
        if (ra < flareH && ra < 60 * FT) {
          st.vertical = 'FLARE';
          this.flareTau = clamp(ra / Math.max(0.6, -vs - T.tdSink), 1.5, 6);
          this.flareRudder = 0;
        }
      }
      if (st.vertical === 'FLARE' && s.onGround && st.lateral !== 'ROLLOUT') {
        st.lateral = 'ROLLOUT'; this.tdT = 0; this.derotTheta = theta; this.eInt = 0;
      }
      // ---- TOGA phases
      if (this.toga === 'roll' && ias >= this.info.vrKt && this.info.vrKt > 0) { this.toga = 'rotate'; this.thetaAttCmd = theta; }
      if (this.toga === 'rotate' && this.airT > 2 && ra > 10) { this.toga = 'climb'; }
      if (this.toga === 'climb' && st.vertical === 'TOGA' && ra > 1500 * FT) {
        this.toga = 'none';
        if (tgtAltM - altM > 300 * FT) st.vertical = 'CLB';
        else { st.vertical = 'ALT'; this.holdAltM = tgtAltM; this.altCapVs = Math.max(2.5, Math.abs(vs)); }
      }
      if (st.vertical !== 'TOGA') this.toga = 'none';
      // ---- altitude capture from VS / CLB / DES / TOGA climb
      if ((st.vertical === 'VS' || st.vertical === 'CLB' || st.vertical === 'DES' || (st.vertical === 'TOGA' && this.toga === 'climb'))) {
        const e = tgtAltM - altM;
        const toward = e * vs > 0 && Math.abs(vs) > 0.3;
        const cmdToward = st.vertical === 'VS' ? e * st.targetVsFpm > 0 : st.vertical === 'CLB' || st.vertical === 'TOGA' ? e > 0 : e < 0;
        const band = (vs * vs) / (2 * 0.8) + Math.abs(vs) * 1.5 + 3;
        const passed = (st.vertical === 'CLB' || st.vertical === 'TOGA') ? e < 0 : st.vertical === 'DES' ? e > 0 : false;
        if ((toward && cmdToward && Math.abs(e) <= band) || passed) {
          st.vertical = 'ALT'; this.holdAltM = tgtAltM; this.altCapVs = Math.max(2.0, Math.abs(vs)); this.toga = 'none';
        }
      }
    }

    // ---------------- speed reference (IAS / Mach crossover) ----------------
    const hasMach = this.cat.mmo !== undefined;
    if (!hasMach) this.machRef = false;
    else if (ias > 60 && d.mach > 0.05) {
      // crossover: above it the selected IAS would exceed the selected Mach -> fly Mach (and back below it)
      const machOfIas = d.mach * (st.targetSpeedKt / ias);
      if (!this.machRef && machOfIas >= st.targetMach + 0.002) this.machRef = true;
      else if (this.machRef && machOfIas <= st.targetMach - 0.002) this.machRef = false;
    }
    if (st.speedManaged || st.vertical === 'GS' || st.vertical === 'FLARE') this.machRef = false;
    let spdTgtKt: number;
    if (this.toga !== 'none') spdTgtKt = this.info.v2Kt + 10;
    else if (this.machRef) spdTgtKt = ias + (st.targetMach - d.mach) * (ias / Math.max(0.1, d.mach)) * 1.1;
    else spdTgtKt = st.targetSpeedKt;
    const vls = d.vlsKt ?? 0, vmax = d.vmoKt ?? 999;
    if (this.toga === 'none') spdTgtKt = clamp(spdTgtKt, Math.min(vls + 3, vmax - 10), vmax - 4);
    const spdErr = spdTgtKt - ias; // kt

    // ---------------- vertical guidance -> gamC (flight path) ----------------
    let gamC = gam;
    let attitude: number | null = null; // pitch attitude override (rad)
    let nzLim = 0.15;
    let kGam = 0.6;
    const V = st.vertical;
    if (guid) {
      if (V === 'ALT') {
        const e = this.holdAltM - altM;
        const vc = Math.sign(e) * Math.min(Math.sqrt(2 * 0.8 * Math.abs(e)), Math.abs(e) / 6, this.altCapVs);
        this.vsCmd = vc;
        gamC = Math.asin(clamp(vc / tas, -0.3, 0.3));
        nzLim = 0.2;
      } else if (V === 'VS') {
        let tv = st.targetVsFpm * FPM;
        // speed protection: never trade below VLS or above VMAX
        if (tv > 0 && ias < vls + 2) tv = Math.max(0, tv - 1.0 * (vls + 2 - ias));
        if (tv < 0 && ias > vmax - 2) tv = Math.min(0, tv + 1.0 * (ias - vmax + 2));
        // critically damped second-order VS reference (smooth pitch-over, no overshoot), <= ~0.1 g
        this.vsCmdDot = clamp(this.vsCmdDot + (0.3 * (tv - this.vsCmd) - 1.1 * this.vsCmdDot) * dt, -1.0, 1.0);
        this.vsCmd += this.vsCmdDot * dt;
        gamC = Math.asin(clamp(this.vsCmd / tas, -0.3, 0.3));
      } else if (V === 'CLB' || V === 'DES' || (V === 'TOGA' && this.toga === 'climb')) {
        // speed on pitch: the flight path that gives the commanded acceleration
        const aCmd = clamp(0.12 * spdErr, -1.2, 1.2);
        let gc = gam + (this.accF - aCmd) / G_KT;
        if (V === 'CLB') gc = clamp(gc, 0.5 * DEG, 12 * DEG);
        else if (V === 'DES') gc = clamp(gc, -8 * DEG, -0.5 * DEG);
        else gc = clamp(gc, 2 * DEG, 14 * DEG);
        this.gamCF += (gc - this.gamCF) * Math.min(1, dt / 0.7);
        gamC = this.gamCF;
        this.vsCmd = tas * Math.sin(gamC);
      } else if (V === 'GS' && this.appr) {
        const h = altM - this.appr.elevationM - this.cat.cgHeightAboveGroundM;
        const hT = glidePathHeight(this.geo.toAim);
        const vAlong = s.velocity.x * this.appr.ux + s.velocity.z * this.appr.uz;
        const eh = hT - h;
        this.gsI = clamp(this.gsI + 0.02 * eh * dt, -1, 1);
        const vc = clamp(-vAlong * Math.tan(GS_ANGLE_RAD) + eh / 7 + this.gsI, -8, 2.5);
        this.vsCmd = vc;
        gamC = Math.asin(clamp(vc / tas, -0.3, 0.3));
        nzLim = 0.2;
      } else if (V === 'FLARE') {
        if (st.lateral === 'ROLLOUT') {
          // derotation after main-gear touchdown: hold the attitude for 1 s then lower the nose gently
          this.tdT += dt;
          if (this.tdT > 1.0) this.derotTheta = Math.max(-0.5 * DEG, this.derotTheta - 1.5 * DEG * dt);
          attitude = this.derotTheta;
        } else {
          const vc = -Math.max(0, ra) / this.flareTau - T.tdSink;
          this.vsCmd = vc;
          gamC = Math.asin(clamp(vc / tas, -0.3, 0.3));
          kGam = T.flareGain; nzLim = 0.3;
        }
      } else if (V === 'TOGA') {
        // ground roll and rotation: pitch attitude
        if (this.toga === 'roll') attitude = null;
        else {
          // tail-strike margin until clearly airborne (bogies can unload and touch again)
          const lim = s.onGround || this.airT < 1.5 || ra < 2.5 ? Math.min(T.rotPitch, (D.tailStrikeDeg - 3) * DEG) : T.rotPitch;
          // pitch-rate profile: ~2.5 deg/s, easing off towards the limit (no overshoot into the tail-strike margin)
          const rate = Math.max(0, Math.min(2.5 * DEG, 0.8 * (lim - this.thetaAttCmd)));
          this.thetaAttCmd = Math.min(lim, this.thetaAttCmd + rate * dt);
          this.qCmd = this.toga === 'rotate' ? rate : 0;
          attitude = this.thetaAttCmd;
        }
      }
    }
    // pitch attitude envelope for the guidance: -10 .. +18 deg (gamma limited with the current alpha)
    if (attitude === null) gamC = clamp(gamC, -10 * DEG - d.aoa, 18 * DEG - d.aoa);
    // commanded flight-path rate (feed-forward), filtered
    if (this.gamCPrev === this.gamCPrev) this.gamCDot += (clamp((gamC - this.gamCPrev) / dt, -0.1, 0.1) - this.gamCDot) * Math.min(1, dt / 0.5);
    this.gamCPrev = gamC;

    // ---------------- lateral guidance -> phiC ----------------
    let phiCraw = 0;
    const L: Lateral = st.lateral;
    let groundSteer = false;
    if (guid) {
      if (L === 'ROLLOUT' || ((this.toga === 'roll' || this.toga === 'rotate') && s.onGround)) groundSteer = true;
      else if (L === 'HDG' || L === 'TRK') {
        const ref = L === 'HDG' ? hdg : trk;
        const dpsi = wrapPi(st.targetHeadingDeg * DEG - ref);
        phiCraw = this.bankForTurn(dpsi, 6, tas);
      } else if (L === 'LOC' && this.appr) {
        const Ke = this.locGain(d.groundSpeed, this.geo.xtk);
        if (Math.abs(this.geo.xtk) < 150) this.eInt = clamp(this.eInt + this.geo.xtk * dt, -2000, 2000);
        const off = clamp(Ke * (this.geo.xtk + 0.012 * this.eInt), -30 * DEG, 30 * DEG);
        const chiC = this.appr.course - off;
        phiCraw = this.bankForTurn(wrapPi(chiC - trk), 4, tas);
        if (ra < 300 * FT) phiCraw = clamp(phiCraw, -10 * DEG, 10 * DEG);
      } else phiCraw = 0; // WINGS
    }
    const phiCPrev = this.phiC;
    // smooth bank-command shaping: first-order approach (0.6/s) with a 3 deg/s rate limit, so the roll
    // rate fades out progressively and the bank does not overshoot the commanded value
    this.phiC = towards(this.phiC, phiCraw, Math.min(3 * DEG, 0.6 * Math.abs(phiCraw - this.phiC) + 0.2 * DEG) * dt);
    this.phiCDot = (this.phiC - phiCPrev) / dt;
    if (!guid || groundSteer) this.phiC = guid ? 0 : phi;

    // ---------------- inner loops ----------------
    const thetaCmd = attitude ?? clamp(gamC + this.alphaF + this.Ith + 0.8 * (gamC - gam) + 1.0 * this.gamCDot, -10 * DEG, 18 * DEG);
    if (attitude === null && guid) {
      if (this.attOverride) { this.attOverride = false; this.Ith = clamp(this.thetaAttCmd - (gamC + this.alphaF), -8 * DEG, 8 * DEG); }
      this.Ith = clamp(this.Ith + 0.25 * (gamC - gam) * dt, -8 * DEG, 8 * DEG);
    } else if (attitude !== null) { this.attOverride = true; this.thetaAttCmd = attitude; }
    if (guid) {
      st.fdPitch = thetaCmd;
      st.fdRoll = groundSteer ? 0 : this.phiC;
    }

    let elev = pilot.elevator, ail = pilot.aileron, rud = pilot.rudder;
    if (st.ap && guid) {
      const qbar = 0.5 * d.airDensity * tas * tas;
      const auth = Math.sqrt(Math.min(1, D.ctl.qRef / Math.max(qbar, 50)));
      const useNz = T.fbw && !s.onGround && this.airT > 4 && attitude === null && this.toga !== 'roll';
      // ---- pitch
      if (this.toga === 'roll') {
        elev = 0; this.lastPitchMode = 'att'; this.Ie = 0;
      } else if (useNz) {
        const flaps = (s.flapsActual ?? 0) > 0.01 || (s.slatsActual ?? 0) > 0.05;
        const nzMax = flaps ? D.fbw.nzMaxFlap : D.fbw.nzMaxClean, nzMin = flaps ? D.fbw.nzMinFlap : D.fbw.nzMinClean;
        const P = (tas / G) * (kGam * (gamC - gam) + this.gamCDot);
        if (this.lastPitchMode !== 'nz') {
          const prevDnz = this.lastElev >= 0 ? this.lastElev * (nzMax - 1) : this.lastElev * (1 - nzMin);
          this.Igam = clamp(this.lastPitchMode === 'att' ? prevDnz - P : 0, -0.25, 0.25);
          this.lastPitchMode = 'nz';
        }
        const satHi = P + this.Igam >= nzLim && gamC > gam, satLo = P + this.Igam <= -nzLim && gamC < gam;
        if (!satHi && !satLo) this.Igam = clamp(this.Igam + (tas / G) * 0.06 * (gamC - gam) * dt, -0.15, 0.15);
        const dnz = clamp(P + this.Igam, -nzLim, nzLim);
        elev = dnz >= 0 ? dnz / (nzMax - 1) : dnz / (1 - nzMin);
      } else {
        // attitude PID (direct law, ground, and the fly-by-wire flight/ground blend)
        const sched = T.fbw ? 1 : clamp(T.qTune / Math.max(200, qbar * (s.onGround ? 1 : auth)), 0.25, 2.5);
        const eth = thetaCmd - theta;
        const turnFF = T.fbw ? 0 : sched * 0.9 * (1 / Math.max(0.5, Math.cos(phi)) - 1);
        const qc = attitude !== null ? this.qCmd : 0;
        const Pp = sched * (8 * eth + 4 * (qc - q));
        if (this.lastPitchMode !== 'att') { this.Ie = clamp(this.lastElev - Pp - turnFF, -0.8, 0.8); this.lastPitchMode = 'att'; }
        // no integration while the rotation is still ramping (it would only wind up on the lag)
        if (!(this.toga === 'rotate' && qc > 0)) this.Ie = clamp(this.Ie + sched * 1.5 * eth * dt, -0.8, 0.8);
        elev = Pp + this.Ie + turnFF;
        // auto-trim (direct law): offload the elevator integrator onto the trim
        if (!T.fbw && !s.onGround && this.airT > 1) {
          const C = D.ctl;
          const tRate = clamp(0.3 * this.Ie, -0.04, 0.04) * dt;
          const tNew = clamp(this.apTrim + tRate, -1, 1);
          const dIh = (tNew - this.apTrim) * (tNew >= 0 ? C.stabMax : -C.stabMin);
          const seGain = (this.Ie >= 0 ? C.elevUp : C.elevDown) * auth;
          this.Ie -= dIh / seGain;
          this.apTrim = tNew;
        }
      }
      elev = clamp(elev, -1, 1);
      this.lastElev = elev;
      // ---- roll / yaw
      if (groundSteer) {
        const line = L === 'ROLLOUT' ? this.appr : this.groundLine;
        ail = clamp(-1.5 * phi, -1, 1);
        rud = 0;
        if (line) {
          approachGeo(line, s.position.x, s.position.z, this.geo2);
          const e = this.geo2.xtk;
          const eDot = s.velocity.x * line.rx + s.velocity.z * line.rz;
          const he = wrapPi(hdg - line.course);
          this.eInt = clamp(this.eInt + e * dt, -200, 200);
          rud = clamp(-0.03 * e - 0.2 * eDot - 3.0 * he - 4 * rR - 0.004 * this.eInt, -1, 1);
        }
      } else {
        const useFbwRoll = T.fbw && this.airT > 4 && !s.onGround;
        if (useFbwRoll) {
          // NORMAL law: the stick demands roll rate and the law integrates it into a held bank reference
          // (frozen inside a +-3 % stick deadband, kept within 2 deg of the actual bank). Track a model of that
          // reference and steer it to phiC: phi then follows it with the law's own bank-hold dynamics.
          const F = D.fbw;
          if (!this.phiRefOk) { this.phiRefM = phi; this.phiRefOk = true; }
          this.phiRefM = clamp(this.phiRefM, phi - 2 * DEG, phi + 2 * DEG);
          const err = this.phiC - this.phiRefM;
          let sa = clamp((1.0 * err + this.phiCDot - 1.0 * (pR - this.phiCDot) + 0.5 * (this.phiC - phi)) / F.rollRateMax, -0.25, 0.25);
          if (Math.abs(sa) < 0.032 && Math.abs(err) > 0.08 * DEG) sa = Math.sign(err) * 0.032;
          else if (Math.abs(sa) < 0.032) sa = 0;
          ail = sa;
          if (Math.abs(sa) > 0.03) this.phiRefM += sa * F.rollRateMax * dt;
          this.Ia = 0;
        } else {
          this.phiRefOk = false;
          const sched = T.fbw ? 1 : clamp(T.qTune / Math.max(200, 0.5 * d.airDensity * tas * tas * auth), 0.3, 2.5);
          const e = this.phiC - phi;
          if (Math.abs(e) < 4 * DEG) this.Ia = clamp(this.Ia + sched * 0.5 * e * dt, -0.15, 0.15);
          ail = clamp(sched * (3.5 * e - 1.4 * pR) + this.Ia, -1, 1);
        }
        rud = pilot.rudder;
        // de-crab in the flare: align the nose with the runway using the rudder (sideslip)
        if (V === 'FLARE' && this.appr && ra < T.decrabM) {
          const he = wrapPi(hdg - this.appr.course);
          const want = clamp(-he / (T.fbw ? D.fbw.betaMax : 6 * DEG), -0.8, 0.8);
          this.flareRudder = towards(this.flareRudder, want, 1.0 * dt);
          rud = this.flareRudder;
        }
      }
    } else {
      this.lastElev = pilot.elevator;
      this.lastPitchMode = '';
    }

    // ---------------- autothrottle ----------------
    if (st.athr) {
      let tgt = this.thrOut, rate = 0.25;
      let mode: AutopilotState['speedMode'] = this.machRef ? 'MACH' : 'SPEED';
      const thrMode = guid && (V === 'TOGA' || V === 'CLB' || V === 'DES');
      if (thrMode) {
        mode = 'THR';
        tgt = V === 'TOGA' ? 1 : V === 'CLB' ? T.clbLever : 0;
        rate = V === 'TOGA' ? 0.5 : 0.12;
        this.Ithr = this.thrOut;
      } else if (guid && (V === 'FLARE')) {
        mode = 'THR';
        if (ra < T.retardM || st.lateral === 'ROLLOUT') { tgt = 0; rate = 0.35; }
        this.Ithr = this.thrOut;
      } else {
        const hi = 0.95;
        const raw = this.Ithr + T.kpT * spdErr - T.kdT * this.accF;
        const sat = (raw >= hi && spdErr > 0) || (raw <= 0 && spdErr < 0);
        if (!sat) this.Ithr = clamp(this.Ithr + T.kiT * spdErr * dt, -0.1, hi + 0.05);
        tgt = clamp(this.Ithr + T.kpT * spdErr - T.kdT * this.accF, 0, hi);
        rate = 0.25;
      }
      this.thrOut = clamp(towards(this.thrOut, tgt, rate * dt), 0, 1);
      st.speedMode = mode;
    } else st.speedMode = 'OFF';
    this.info.throttleOutput = this.thrOut;
    this.info.trimOutput = this.apTrim;

    if (!st.ap && !st.athr) return pilot;
    const out: ControlInputs = { ...pilot };
    if (st.ap) {
      out.elevator = elev; out.aileron = ail; out.rudder = rud;
      if (!T.fbw) out.elevatorTrim = this.apTrim;
    }
    if (st.athr) out.throttle = this.thrOut;
    return out;
  }

  // ------------------------------------------------------------------------------------------

  /** Vertical re-evaluation after the FCU altitude changed. */
  private onAltTarget(altM: number, tgtM: number): void {
    const st = this.state;
    if (this.lockedVertical()) return;
    if (st.vertical === 'TOGA') return; // TOGA climb captures the new target itself
    const dFt = (tgtM - altM) / FT;
    if (Math.abs(dFt) < 60) { st.vertical = 'ALT'; this.holdAltM = tgtM; this.altCapVs = 2.5; return; }
    if (Math.abs(dFt) >= 1200) {
      const v: Vertical = dFt > 0 ? 'CLB' : 'DES';
      if (st.vertical !== v) { st.vertical = v; this.gamCF = this.curGam; }
      return;
    }
    const sgn = Math.sign(dFt);
    if (st.vertical === 'VS' && st.targetVsFpm * sgn > 0) return;
    st.vertical = 'VS'; st.targetVsFpm = sgn * 1000; this.vsCmd = this.curVs;
  }
  private curGam = 0;
  private curVs = 0;

  private lockedVertical(): boolean {
    const v = this.state.vertical;
    return v === 'GS' || v === 'FLARE' || this.toga === 'roll' || this.toga === 'rotate';
  }

  /** Commanded bank for a heading/track change: turn rate = error / tau, bank-limited. */
  private bankForTurn(dpsi: number, tau: number, tas: number): number {
    const bmax = this.T!.bankMax;
    const wMax = (G * Math.tan(bmax)) / tas;
    const w = clamp(dpsi / tau, -wMax, wMax);
    return clamp(Math.atan((tas * w) / G), -bmax, bmax);
  }

  /** Localizer cross-track gain (rad of track per metre): ~18 s cross-track time constant far out, ~9 s on the beam. */
  private locGain(gs: number, xtk = 1e9): number { return 1 / (Math.max(gs, 50) * (9 + 9 * Math.min(1, Math.abs(xtk) / 300))); }

  /** Mass from the sim's 1-g stall speed for the actual configuration; then VR / V2 / VAPP. */
  private estimateMass(d: FlightData, s: AircraftState, D: AirlinerData): void {
    const det = D.info.flapDetentsDeg, n = det.length;
    const lev = clamp(s.flapsActual ?? 0, 0, 1) * (n - 1);
    const i = Math.min(n - 2, Math.floor(lev)), f = lev - i;
    const flapDeg = det[i] + f * (det[i + 1] - det[i]);
    const fs = flapSchedules(flapDeg / Math.max(1e-6, det[n - 1]));
    const cfg = { fL: fs.fL, fD: fs.fD, slat: s.slatsActual ?? 0, gear: s.gear ?? 1, spoiler: s.speedbrake ?? 0, rollSp: 0, de: 0, ih: 0, da: 0, dr: 0, geLift: 1, geInd: 1 };
    const { CLmax } = clConfig(D.aero, cfg, Math.min(0.3, d.mach));
    const vs = (d.vsKt ?? 0) * KT;
    if (vs > 10) {
      const m = (vs * vs * 1.225 * D.aero.S * CLmax) / (2 * G);
      this.massKg = clamp(m, D.mass.oew * 0.9, D.mass.mtow * 1.1);
    }
    this.perf = performanceNumbers(this.id, this.massKg);
    const P = this.perf;
    const wsp = d.windSpeedKt ?? 0;
    const course = this.appr ? this.appr.course : d.heading;
    const hw = wsp * Math.cos(((d.windFromDeg ?? 0) * DEG) - course);
    this.info.vappKt = P.vref + 5 + clamp(0.5 * hw, 0, 15);
    this.info.vrKt = Math.max(P.vr, 1.08 * (d.vsKt ?? 0));
    this.info.v2Kt = Math.max(P.v2, 1.15 * (d.vsKt ?? 0));
    this.info.massKgEstimate = this.massKg;
  }
}

/** A pseudo-runway through a point along a heading (take-off without a known runway). */
function lineThrough(x: number, z: number, heading: number): Approach {
  const ux = Math.sin(heading), uz = -Math.cos(heading);
  return { id: 'line', course: heading, ux, uz, rx: Math.cos(heading), rz: Math.sin(heading), thrX: x, thrZ: z, lengthM: 4000, widthM: 45, elevationM: 0 };
}

export function createAutopilot(id: AircraftId): Autopilot & { readonly info: AutopilotInfo } {
  return new AutopilotImpl(id);
}
