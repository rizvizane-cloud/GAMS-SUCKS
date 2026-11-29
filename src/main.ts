/**
 * Open Skies — integrator. Wires physics (sim), terrain (world), rendering, input and UI together.
 * Fixed-step physics at 120 Hz, variable-rate rendering. Everything procedural; no external assets.
 *
 * URL params (handy for testing): ?t=<hour 0-24>  ?q=low|medium|high|ultra  ?cam=cockpit|chase|orbit|tower
 *                                 ?auto=1 (skip title screen)  ?alt=<metres AGL> ?spd=<m/s> (airborne start)
 */
import * as THREE from 'three';
import type { AircraftState, ControlInputs, FlightData, SpawnConfig, Wind } from './contract';
import { DEFAULT_CONTROLS } from './contract';
import { createFlightModel, createWindModel, trimFlight } from './sim';
import { createTerrainProvider, createWorld } from './world';
import { createRenderer, createSky, buildAircraft, createCameraRig } from './render';
import type { CameraMode } from './render';
import { createInput } from './input';
import type { Action } from './input';
import { createInstrumentPanel, createHud, createEngineAudio, createMenuOverlay } from './ui';

const STEP = 1 / 120;
const MAX_FRAME = 0.1;

const params = new URLSearchParams(location.search);
const num = (k: string, d: number) => { const v = parseFloat(params.get(k) ?? ''); return Number.isFinite(v) ? v : d; };

const canvas = document.getElementById('view') as HTMLCanvasElement;
const hudRoot = document.getElementById('hud') as HTMLElement;
hudRoot.style.pointerEvents = 'none';

// ---- subsystems ----
const terrain = createTerrainProvider();
const r = createRenderer(canvas);
const q = params.get('q');
if (q === 'low' || q === 'medium' || q === 'high' || q === 'ultra') r.setQuality(q);
const sky = createSky(r.scene);
const world = createWorld(r.scene, terrain);
const plane = buildAircraft();
r.scene.add(plane.group);
const rig = createCameraRig();
const camMode = params.get('cam');
if (camMode) rig.setMode(camMode as CameraMode);

const model = createFlightModel();
const windModel = createWindModel({ x: 1, y: 0, z: 3 }, 0.6, 7); // light breeze from the north: headwind for runway 36
world.setWind(1, 3);

const input = createInput();
const audio = createEngineAudio();
const hud = createHud(hudRoot);
// Cockpit instrument panel is drawn to a canvas and mapped onto the 3D panel mount.
const panel = createInstrumentPanel(null);
const panelTex = new THREE.CanvasTexture(panel.canvas);
panelTex.colorSpace = THREE.SRGBColorSpace;
panelTex.anisotropy = 8;
panel.onRedraw = () => { panelTex.needsUpdate = true; };
plane.setPanelTexture(panelTex);

// ---- game state ----
type Phase = 'title' | 'flying' | 'paused' | 'crashed';
let phase: Phase = 'title';
let hours = num('t', 9.5);
let controls: ControlInputs = { ...DEFAULT_CONTROLS };
let wind: Wind = { x: 0, y: 0, z: 0 };
let overlayPanel: ReturnType<typeof createInstrumentPanel> | null = null;
let fps = 60;
let flightTime = 0;

function spawn(): void {
  const alt = num('alt', 0);
  const spd = num('spd', alt > 0 ? 45 : 0);
  const cfg: SpawnConfig = { x: 0, z: 700, headingRad: 0, altitudeAGL: alt, airspeed: spd, engineRunning: true };
  model.reset(cfg, terrain);
  controls = { ...DEFAULT_CONTROLS, mixture: 1 };
  if (alt > 0) {
    // Airborne start: feed the trim solution into the controls so the aircraft holds level flight.
    const trim = trimFlight(spd, terrain.heightAt(0, 700) + alt, {});
    controls = { ...controls, throttle: trim.throttle, elevatorTrim: trim.elevatorTrim ?? 0 } as ControlInputs;
  }
  input.reset({ throttle: controls.throttle, mixture: 1, elevatorTrim: controls.elevatorTrim });
  flightTime = 0;
}

const menu = createMenuOverlay(document.body, {
  onStart() { startFlight(); },
  onResume() { setPhase('flying'); },
  onRestart() { spawn(); setPhase('flying'); },
  onChange(screen) { input.setEnabled(screen === null && phase === 'flying'); },
});

function setPhase(p: Phase): void {
  phase = p;
  input.setEnabled(p === 'flying');
  audio.setPaused(p !== 'flying');
  if (p === 'flying') menu.hide();
}

function startFlight(): void {
  spawn();
  audio.start(); // needs a user gesture; the Start button / any key press provides it
  setPhase('flying');
}

input.onAction((a: Action) => {
  switch (a) {
    case 'pause':
      if (phase === 'flying') { setPhase('paused'); menu.show('pause'); }
      else if (phase === 'paused') { setPhase('flying'); menu.hide(); }
      break;
    case 'reset': if (phase !== 'title') { spawn(); setPhase('flying'); } break;
    case 'camera': rig.cycle(); break;
    case 'help': menu.toggleHelp(); break;
    case 'mute': audio.setMuted(!audio.muted); break;
    case 'hud': hud.toggle(); break;
    case 'panel':
      if (!overlayPanel) overlayPanel = createInstrumentPanel(hudRoot);
      else overlayPanel.setVisible(!overlayPanel.visible);
      break;
    case 'baroUp': panel.adjustBaro(+1); overlayPanel?.adjustBaro(+1); break;
    case 'baroDown': panel.adjustBaro(-1); overlayPanel?.adjustBaro(-1); break;
    default: break;
  }
});

// Engine restart (no starter input in the contract): X key.
window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyX' && phase === 'flying' && !model.state.engineRunning && controls.mixture > 0.2) model.startEngine(controls.mixture);
});

// Mouse look (hold right button / middle button) and zoom.
let looking = false;
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.style.pointerEvents = 'auto';
canvas.addEventListener('pointerdown', (e) => { if (e.button !== 0) { looking = true; canvas.setPointerCapture(e.pointerId); } });
canvas.addEventListener('pointerup', () => { looking = false; });
canvas.addEventListener('pointermove', (e) => { if (looking) rig.look(e.movementX, e.movementY); });
canvas.addEventListener('wheel', (e) => { rig.zoom(Math.sign(e.deltaY)); e.preventDefault(); }, { passive: false });
window.addEventListener('resize', () => r.resize());
r.resize();

// ---- initial pose so the title screen has a live backdrop ----
model.reset({ x: 0, z: 700, headingRad: 0, altitudeAGL: 0, airspeed: 0, engineRunning: true }, terrain);
if (params.get('auto') === '1') startFlight(); else menu.show('title');

// ---- main loop ----
let last = performance.now();
let acc = 0;
let hudAcc = 0;

function syncVisuals(s: AircraftState, dt: number): void {
  plane.group.position.set(s.position.x, s.position.y, s.position.z);
  plane.group.quaternion.set(s.quaternion.x, s.quaternion.y, s.quaternion.z, s.quaternion.w);
  plane.group.updateMatrixWorld(true);
  plane.setControls(controls, s);
  rig.update(plane.group, s, dt);
  sky.shadowFocus = rig.focus;
  sky.shadowRadius = rig.shadowRadius;
}

let data: FlightData = model.flightData(terrain);

function frame(now: number): void {
  const dt = Math.min(MAX_FRAME, (now - last) / 1000);
  last = now;
  fps += (1 / Math.max(dt, 1e-4) - fps) * 0.05;

  const s = model.state;
  if (phase === 'flying') {
    controls = input.poll(dt);
    acc += dt;
    while (acc >= STEP) {
      wind = windModel.sample(STEP, data.tas, data.altitudeAGL);
      model.step(STEP, controls, terrain, wind);
      acc -= STEP;
    }
    flightTime += dt;
    data = model.flightData(terrain);
    if (s.crashed) {
      setPhase('crashed');
      menu.show('crash', {
        title: 'Crashed',
        detail: model.crashReason || 'The aircraft was destroyed.',
        stats: [['Flight time', `${flightTime.toFixed(0)} s`], ['Speed', `${(data.ias * 1.944).toFixed(0)} kt`]],
      });
    }
  } else {
    acc = 0;
  }

  syncVisuals(s, dt);
  hours += dt / 3600 * (phase === 'flying' ? 1 : 0); // real-time clock; pass ?t= to pick the hour
  sky.update(hours, rig.camera, dt);
  world.update(rig.camera, dt, sky.sunDirection);

  panel.update(data, s, dt);
  overlayPanel?.update(data, s, dt);
  hudAcc += dt;
  if (hudAcc > 0.05) { hudAcc = 0; hud.setControls(controls); hud.update(data, s, fps); }
  audio.update(s, data);

  r.render(rig.camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// Test/debug hook for headless verification.
(window as unknown as Record<string, unknown>).__openSkies = {
  model, terrain, rig, sky, world, renderer: r, get data() { return data; }, get phase() { return phase; },
  startFlight, spawn, setControls(c: Partial<ControlInputs>) { Object.assign(controls, c); },
};
