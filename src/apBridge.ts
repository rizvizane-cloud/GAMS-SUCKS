/**
 * Seam between main.ts and the autopilot. main.ts only talks to `ApLike`; `createApBridge` returns the real autopilot
 * (src/autopilot). `createNullAutopilot` is kept as an inert fallback for tests.
 */
import type { AircraftId } from './aircraft/catalog';
import type { AircraftState, AutopilotState, ControlInputs, FlightData } from './contract';
import { createAutopilot } from './autopilot';

export type ApAction =
  | 'apToggle' | 'athrToggle' | 'fdToggle' | 'hdgInc' | 'hdgDec' | 'altInc' | 'altDec' | 'spdInc' | 'spdDec'
  | 'vsInc' | 'vsDec' | 'locToggle' | 'apprToggle';

export const AP_ACTIONS: ReadonlySet<string> = new Set<ApAction>([
  'apToggle', 'athrToggle', 'fdToggle', 'hdgInc', 'hdgDec', 'altInc', 'altDec', 'spdInc', 'spdDec',
  'vsInc', 'vsDec', 'locToggle', 'apprToggle',
]);

export interface RunwayRef { id: string; x: number; z: number; headingRad: number; lengthM: number; widthM: number; elevationM: number }

export interface ApLike {
  readonly state: AutopilotState;
  action(a: ApAction): void;
  setTargets(t: Partial<Pick<AutopilotState, 'targetSpeedKt' | 'targetMach' | 'targetHeadingDeg' | 'targetAltitudeFt' | 'targetVsFpm'>>): void;
  engageTakeoff(): void;
  update(dt: number, d: FlightData, s: AircraftState, pilot: ControlInputs, ctx: { runways: RunwayRef[] }): ControlInputs;
  reset(): void;
  setAircraft(id: AircraftId): void;
}

export function offState(): AutopilotState {
  return {
    ap: false, fd: false, athr: false, lateral: 'OFF', vertical: 'OFF', speedMode: 'OFF',
    targetSpeedKt: 0, targetMach: 0, targetHeadingDeg: 0, targetAltitudeFt: 0, targetVsFpm: 0, fdRoll: 0, fdPitch: 0,
  };
}

/** Stand-in used until the autopilot module is wired in: never engages, returns the pilot's controls untouched. */
export function createNullAutopilot(): ApLike {
  const state = offState();
  return {
    state, action() {}, setTargets() {}, engageTakeoff() {},
    update(_dt, _d, _s, pilot) { return pilot; },
    reset() {}, setAircraft() {},
  };
}

export function createApBridge(id: AircraftId): ApLike {
  return createAutopilot(id);
}
