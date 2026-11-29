/**
 * Open Skies — integrator. Wires physics (sim), terrain (world), rendering, input, UI and autopilot together.
 * Fixed-step physics at 120 Hz, variable-rate rendering. Everything procedural; no external assets.
 *
 * URL params (handy for testing):
 *   ?ac=sparrow-gs1|corvid-n200|albatross-w300|kestrel-t70   ?start=runway|cruise|approach   ?auto=1 (skip menus)
 *   ?t=<hour 0-24>  ?q=low|medium|high|ultra  ?cam=<view id | cockpit|chase|orbit|tower>
 *   ?weather=clear|scattered|overcast|rain|storm|fog
 *   (legacy) ?alt=<m AGL> ?spd=<m/s> override the airborne start of the chosen aircraft.
 */
import * as THREE from 'three';
import type { AircraftState, ControlInputs, FlightData, FlightModel, SpawnConfig, Wind } from './contract';
import { DEFAULT_CONTROLS } from './contract';
import { AIRCRAFT_CATALOG, AIRCRAFT_IDS, DEFAULT_AIRCRAFT, isAirliner } from './aircraft/catalog';
import type { AircraftId, ScreenName } from './aircraft/catalog';
import { createFlightModel, createWindModel, isaAtmosphere, trimFlight } from './sim';
import { createTerrainProvider, createWorld, AIRPORTS } from './world';
import { createRenderer, createSky, buildAircraft, createCameraRig } from './render';
import type { AircraftModel } from './render';
import { createInput } from './input';
import type { Action } from './input';
import {
  createInstrumentPanel, createHud, createEngineAudio, createMenuOverlay, createGlassDisplays, createGlassOverlay,
} from './ui';
import type { StartMode, StartSelection } from './ui';
import { AP_ACTIONS, createApBridge } from './apBridge';
import type { ApAction, ApLike, RunwayRef } from './apBridge';

const STEP = 1 / 120;
const MAX_FRAME = 0.1;
const KT = 1.943844;
const FT = 0.3048;
const NM = 1852;

const params = new URLSearchParams(location.search);
const num = (k: string, d: number) => { const v = parseFloat(params.get(k) ?? ''); return Number.isFinite(v) ? v : d; };
const isAircraftId = (s: string | null): s is AircraftId => !!s && (AIRCRAFT_IDS as string[]).includes(s);

const canvas = document.getElementById('view') as HTMLCanvasElement;
const hudRoot = document.getElementById('hud') as HTMLElement;
hudRoot.style.pointerEvents = 'none';

// ---- aircraft-independent subsystems ----
const terrain = createTerrainProvider();
const r = createRenderer(canvas);
const q = params.get('q');
if (q === 'low' || q === 'medium' || q === 'high' || q === 'ultra') r.setQuality(q);
const sky = createSky(r.scene);
const world = createWorld(r.scene, terrain);
const rig = createCameraRig();

const windModel = createWindModel({ x: 1, y: 0, z: 3 }, 0.6, 7); // light breeze from the north: headwind for runway 36
world.setWind(1, 3);

const weather = params.get('weather');
if (weather) {
  const preset = weather as 'clear' | 'scattered' | 'overcast' | 'rain' | 'storm' | 'fog';
  sky.setWeather({ preset });
  world.setWeather(preset === 'rain' ? 0.7 : preset === 'storm' ? 0.9 : 0);
}

const input = createInput();
const audio = createEngineAudio();
const hud = createHud(hudRoot);
const home = AIRPORTS[0];
const runways: RunwayRef[] = AIRPORTS.map((a) => ({
  id: a.id, x: a.x, z: a.z, headingRad: a.headingRad, lengthM: a.lengthM, widthM: a.widthM, elevationM: a.elevationM,
}));

// ---- aircraft-dependent state (rebuilt by loadAircraft) ----
type Sim = FlightModel & {
  startEngine?(i?: number): unknown; crashReason?: string; massKg?: number;
};
let aircraftId: AircraftId = DEFAULT_AIRCRAFT;
let model: Sim = createFlightModel(aircraftId) as unknown as Sim;
let plane: AircraftModel | null = null;
let ap: ApLike = createApBridge(aircraftId);
let analogPanel: ReturnType<typeof createInstrumentPanel> | null = null;
let glass: ReturnType<typeof createGlassDisplays> | null = null;
let overlay: ReturnType<typeof createGlassOverlay> | null = null;
let analogOverlay: ReturnType<typeof createInstrumentPanel> | null = null;
let screenTextures: THREE.CanvasTexture[] = [];

// ---- game state ----
type Phase = 'title' | 'flying' | 'paused' | 'crashed';
let phase: Phase = 'title';
let hours = num('t', 9.5);
let controls: ControlInputs = { ...DEFAULT_CONTROLS };
let wind: Wind = { x: 0, y: 0, z: 0 };
let fps = 60;
let flightTime = 0;
let parkingBrake = false;
let lastSel: StartSelection = { aircraft: DEFAULT_AIRCRAFT, startMode: 'runway' };
let insideNow = false;
let listenerNow = '';
let apWas = { ap: false, athr: false };
let apLastControls: ControlInputs = { ...DEFAULT_CONTROLS };

// ---- small on-screen message ----
const toastEl = document.createElement('div');
toastEl.style.cssText = 'position:fixed;left:50%;top:14%;transform:translateX(-50%);max-width:min(90vw,640px);padding:10px 16px;border-radius:10px;background:rgba(10,16,28,.78);color:#e8eef7;font:14px/1.4 system-ui,sans-serif;text-align:center;pointer-events:none;opacity:0;transition:opacity .4s;z-index:20;backdrop-filter:blur(4px)';
document.body.appendChild(toastEl);
let toastTimer = 0;
function toast(msg: string, ms = 5000): void {
  toastEl.textContent = msg; toastEl.style.opacity = '1';
  window.clearTimeout(toastTimer); toastTimer = window.setTimeout(() => { toastEl.style.opacity = '0'; }, ms);
}

function disposeAircraftUi(): void {
  overlay?.dispose(); overlay = null;
  glass?.dispose(); glass = null;
  analogOverlay?.dispose?.(); analogOverlay = null;
  analogPanel?.dispose?.(); analogPanel = null;
  for (const t of screenTextures) t.dispose();
  screenTextures = [];
}

/** (Re)build everything that depends on which aircraft is flown. */
function loadAircraft(id: AircraftId): void {
  if (plane) { r.scene.remove(plane.group); (plane as unknown as { dispose?: () => void }).dispose?.(); plane = null; }
  disposeAircraftUi();
  aircraftId = id;
  model = createFlightModel(id) as unknown as Sim;
  ap = createApBridge(id);
  ap.setAircraft(id);
  input.setAircraft(id);
  hud.setAircraft(id);
  audio.setAircraft(id);

  plane = buildAircraft(id);
  r.scene.add(plane.group);
  rig.setAircraftViews(plane.views ?? []);

  if (isAirliner(id)) {
    // Glass cockpit: canvases drawn by the UI, mapped onto the 3D screens built by the interior.
    glass = createGlassDisplays(id, { terrain, airports: AIRPORTS });
    for (const [name, canvasEl] of Object.entries(glass.canvases) as [ScreenName, HTMLCanvasElement][]) {
      const tex = new THREE.CanvasTexture(canvasEl);
      tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
      screenTextures.push(tex);
      plane.setScreenTexture?.(name, tex);
    }
    glass.onRedraw = (name: ScreenName) => {
      const i = Object.keys(glass!.canvases).indexOf(name);
      if (i >= 0 && screenTextures[i]) screenTextures[i].needsUpdate = true;
    };
  } else {
    // Light trainer: analog six-pack drawn to a canvas and mapped onto the panel mount.
    analogPanel = createInstrumentPanel(null);
    const tex = new THREE.CanvasTexture(analogPanel.canvas);
    tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
    screenTextures.push(tex);
    analogPanel.onRedraw = () => { tex.needsUpdate = true; };
    plane.setPanelTexture(tex);
  }
  insideNow = false; listenerNow = '';
}

/** Place the (already loaded) aircraft according to the start mode. */
function spawn(mode: StartMode): void {
  const info = AIRCRAFT_CATALOG[aircraftId];
  const air = isAirliner(aircraftId);
  const fwd = { x: Math.sin(home.headingRad), z: -Math.cos(home.headingRad) }; // world direction of landing roll
  const thr = { x: home.x - fwd.x * home.lengthM / 2, z: home.z - fwd.z * home.lengthM / 2 }; // landing threshold
  const nDet = info.flapDetentsDeg.length;
  const takeoffDet = air ? Math.max(0, info.flapDetentsDeg.findIndex((d) => d >= 5)) : 0;
  const landDet = nDet <= 3 ? nDet - 1 : nDet - 2;

  let cfg: SpawnConfig;
  let flapsDetent = takeoffDet;
  let gearDown = true;
  let trimTas = 0; let trimAlt = 0;

  if (mode === 'runway' && params.get('alt') === null) {
    cfg = { x: thr.x + fwd.x * 60, z: thr.z + fwd.z * 60, headingRad: home.headingRad, altitudeAGL: 0, airspeed: 0, engineRunning: true };
  } else if (mode === 'approach') {
    const dist = 4 * NM; const aim = 300;
    const x = thr.x - fwd.x * dist; const z = thr.z - fwd.z * dist;
    const altMSL = home.elevationM + (dist + aim) * Math.tan(3 * Math.PI / 180);
    const tas = (info.vref + (air ? 10 : 5)) / KT;
    cfg = { x, z, headingRad: home.headingRad, altitudeAGL: Math.max(120, altMSL - terrain.heightAt(x, z)), airspeed: tas, engineRunning: true };
    flapsDetent = landDet; gearDown = true; trimTas = tas; trimAlt = altMSL;
  } else {
    // cruise (or legacy ?alt/?spd override)
    const altOverride = params.get('alt') !== null;
    const altMSL = altOverride ? terrain.heightAt(home.x, home.z) + num('alt', 400) : air ? info.cruiseAltFt * FT : 2800;
    const a = isaAtmosphere(altMSL).a;
    const tas = altOverride && params.get('spd') !== null ? num('spd', 45) : air ? (info.cruiseMach ?? 0.45) * a : 50;
    cfg = { x: home.x, z: home.z, headingRad: home.headingRad, altitudeAGL: Math.max(50, altMSL - terrain.heightAt(home.x, home.z)), airspeed: tas, engineRunning: true };
    flapsDetent = 0; gearDown = altOverride && !air; trimTas = tas; trimAlt = altMSL;
  }

  (model as unknown as { reset(c: SpawnConfig, t: typeof terrain, o?: object): void }).reset(cfg, terrain, { flapsDetent, gearDown });
  controls = { ...DEFAULT_CONTROLS, mixture: 1, flaps: nDet > 1 ? flapsDetent / (nDet - 1) : 0, gear: gearDown ? 1 : 0 };

  if (cfg.airspeed > 0) {
    // Airborne start: feed the trim solution into the controls so the aircraft holds its flight condition.
    const opts = air ? { aircraft: aircraftId, massKg: model.massKg, flapsDetent, gearDown } : {};
    try {
      const trim = (trimFlight as unknown as (v: number, a: number, o: object) => { throttle: number; elevatorTrim: number })(trimTas, trimAlt, opts);
      controls = { ...controls, throttle: trim.throttle, elevatorTrim: trim.elevatorTrim };
    } catch { /* keep neutral controls */ }
  }
  input.reset({ throttle: controls.throttle, mixture: 1, elevatorTrim: controls.elevatorTrim, flaps: controls.flaps, gear: controls.gear });
  ap.reset();
  parkingBrake = air && mode === 'runway' && cfg.airspeed === 0;
  flightTime = 0;
  data = model.flightData(terrain);

  if (air && cfg.airspeed > 0 && info.autopilot) {
    // Airborne airliner starts come with the autopilot flying the current condition.
    ap.setTargets({
      targetSpeedKt: Math.round(data.ias * KT), targetMach: +(data.mach || 0).toFixed(2),
      targetHeadingDeg: Math.round(((cfg.headingRad * 180) / Math.PI + 360) % 360),
      targetAltitudeFt: Math.round(data.altitudeMSL / FT / 100) * 100, targetVsFpm: 0,
    });
    if (mode === 'cruise') { if (!ap.state.ap) ap.action('apToggle'); if (!ap.state.athr) ap.action('athrToggle'); }
  }
  if (parkingBrake) toast(`${info.name}: parking brake set. Advance the throttle (Shift) to release it and take off. Press H for controls.`, 7000);
  else if (mode === 'approach') toast(`${info.name}: 4 nm final, gear down. ${info.autopilot ? 'Press O / L for A/THR and autopilot. ' : ''}Press H for controls.`, 7000);
  else toast(`${info.name}: ready. Press C to change view, H for controls.`, 6000);

  // Default camera for the aircraft.
  const camParam = params.get('cam');
  if (camParam) { if (!rig.setView(camParam)) rig.setMode(camParam as never); }
  else if (air) rig.setView('captain'); else rig.setMode('cockpit');
}

function startFlight(sel: StartSelection): void {
  lastSel = sel;
  if (!plane || sel.aircraft !== aircraftId) loadAircraft(sel.aircraft);
  spawn(sel.startMode);
  audio.start(); // needs a user gesture; the menu button / any key press provides it
  setPhase('flying');
}

const menu = createMenuOverlay(document.body, {
  onStart(sel) { startFlight(sel); },
  onResume() { setPhase('flying'); },
  onRestart() { startFlight(lastSel); },
  onChange(screen) { input.setEnabled(screen === null && phase === 'flying'); },
});

function setPhase(p: Phase): void {
  phase = p;
  input.setEnabled(p === 'flying');
  audio.setPaused(p !== 'flying');
  if (p === 'flying') menu.hide();
}

input.onAction((a: Action) => {
  if (AP_ACTIONS.has(a)) { ap.action(a as ApAction); return; }
  switch (a) {
    case 'pause':
      if (phase === 'flying') { setPhase('paused'); menu.show('pause'); }
      else if (phase === 'paused') { setPhase('flying'); menu.hide(); }
      break;
    case 'reset': if (phase !== 'title') startFlight(lastSel); break;
    case 'camera': if (plane && plane.views.length) rig.cycleView(); else rig.cycle(); break;
    case 'help': menu.toggleHelp(); break;
    case 'mute': audio.setMuted(!audio.muted); break;
    case 'hud': hud.toggle(); break;
    case 'panel':
      if (glass) {
        if (!overlay) overlay = createGlassOverlay(hudRoot, aircraftId, { displays: glass, onAction: (x: Action) => { if (AP_ACTIONS.has(x)) ap.action(x as ApAction); } });
        else overlay.toggle();
      } else {
        if (!analogOverlay) analogOverlay = createInstrumentPanel(hudRoot);
        else analogOverlay.setVisible(!analogOverlay.visible);
      }
      break;
    case 'baroUp': analogPanel?.adjustBaro(+1); analogOverlay?.adjustBaro(+1); glass?.adjustBaro(+1); break;
    case 'baroDown': analogPanel?.adjustBaro(-1); analogOverlay?.adjustBaro(-1); glass?.adjustBaro(-1); break;
    default: break;
  }
});

// Engine restart (no starter input in the contract): X key.
window.addEventListener('keydown', (e) => {
  if (e.code === 'Enter' && phase === 'flying' && isAirliner(aircraftId) && model.state.onGround && AIRCRAFT_CATALOG[aircraftId].autopilot) {
    parkingBrake = false; ap.engageTakeoff(); toast('TOGA: autopilot takeoff. Gear up after positive climb (G).', 5000); return;
  }
  if (e.code === 'KeyX' && phase === 'flying' && !model.state.engineRunning && controls.mixture > 0.2) model.startEngine?.();
});

// Mouse look (hold right / middle button) and zoom.
let looking = false;
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.style.pointerEvents = 'auto';
canvas.addEventListener('pointerdown', (e) => { if (e.button !== 0) { looking = true; canvas.setPointerCapture(e.pointerId); } });
canvas.addEventListener('pointerup', () => { looking = false; });
canvas.addEventListener('pointermove', (e) => { if (looking) rig.look(e.movementX, e.movementY); });
canvas.addEventListener('wheel', (e) => { rig.zoom(Math.sign(e.deltaY)); e.preventDefault(); }, { passive: false });
window.addEventListener('resize', () => r.resize());
r.resize();

// ---- boot: a live backdrop for the title screen, or straight into a flight with ?auto=1 ----
let data: FlightData;
const bootId = isAircraftId(params.get('ac')) ? (params.get('ac') as AircraftId) : DEFAULT_AIRCRAFT;
const bootMode = ((): StartMode => { const s = params.get('start'); return s === 'cruise' || s === 'approach' ? s : 'runway'; })();
loadAircraft(bootId);
data = model.flightData(terrain);
spawn('runway'); // title backdrop: parked on the runway
toastEl.style.opacity = '0';
if (params.get('auto') === '1') startFlight({ aircraft: bootId, startMode: bootMode });
else { menu.setSelection({ aircraft: bootId, startMode: bootMode }); menu.show('title'); }

// ---- main loop ----
let last = performance.now();
let acc = 0;
let hudAcc = 0;

function frame(now: number): void {
  const dt = Math.min(MAX_FRAME, (now - last) / 1000);
  last = now;
  fps += (1 / Math.max(dt, 1e-4) - fps) * 0.05;

  const s = model.state;
  if (phase === 'flying') {
    controls = input.poll(dt);
    if (parkingBrake) { controls.brakes = 1; if (controls.throttle > 0.3) { parkingBrake = false; toast('Parking brake released.', 2500); } }
    s.autopilot = ap.state;
    const pilotControls = controls;
    controls = ap.update(dt, data, s, pilotControls, { runways });
    // When the autopilot / autothrottle switch off, leave the throttle lever and trim where they were being driven.
    if ((apWas.ap && !ap.state.ap) || (apWas.athr && !ap.state.athr)) {
      const c = apLastControls;
      input.reset({ throttle: c.throttle, mixture: c.mixture, elevatorTrim: c.elevatorTrim, flaps: c.flaps, gear: c.gear,
        speedbrake: c.speedbrake, speedbrakeArmed: c.speedbrakeArmed, autobrake: c.autobrake, engineCut: c.engineCut });
      controls = { ...pilotControls, throttle: c.throttle, elevatorTrim: c.elevatorTrim };
    }
    apWas = { ap: ap.state.ap, athr: ap.state.athr };
    apLastControls = controls;
    acc += dt;
    while (acc >= STEP) {
      wind = windModel.sample(STEP, data.tas, data.altitudeAGL);
      model.step(STEP, controls, terrain, wind);
      acc -= STEP;
    }
    flightTime += dt;
    data = model.flightData(terrain);
    s.autopilot = ap.state;
    if (s.crashed) {
      setPhase('crashed');
      menu.show('crash', {
        title: 'Crashed',
        detail: model.crashReason || 'The aircraft was destroyed.',
        stats: [['Aircraft', AIRCRAFT_CATALOG[aircraftId].name], ['Flight time', `${flightTime.toFixed(0)} s`], ['Speed', `${(data.ias * KT).toFixed(0)} kt`]],
      });
    }
  } else {
    acc = 0;
  }

  if (plane) {
    plane.group.position.set(s.position.x, s.position.y, s.position.z);
    plane.group.quaternion.set(s.quaternion.x, s.quaternion.y, s.quaternion.z, s.quaternion.w);
    plane.group.updateMatrixWorld(true);
    plane.setControls(controls, s);
    rig.update(plane.group, s, dt);

    // Interior/exterior switch and audio perspective follow the camera.
    const inside = rig.insideAircraft;
    if (inside !== insideNow) { insideNow = inside; plane.setInteriorView?.(inside); r.setInsideAircraft(inside); }
    const id = rig.currentId;
    const listener = !inside ? 'outside' : id.startsWith('cabin') ? 'cabin' : 'cockpit';
    if (listener !== listenerNow) { listenerNow = listener; audio.setListener(listener as 'cockpit' | 'cabin' | 'outside'); }
  }
  sky.shadowFocus = rig.focus;
  sky.shadowRadius = rig.shadowRadius;
  hours += dt / 3600 * (phase === 'flying' ? 1 : 0); // real-time clock; pass ?t= to pick the hour
  sky.update(hours, rig.camera, dt);
  world.update(rig.camera, dt, sky.sunDirection);

  if (glass) glass.update(data, s, dt);
  else analogPanel?.update(data, s, dt);
  analogOverlay?.update(data, s, dt);
  hudAcc += dt;
  if (hudAcc > 0.05) { hudAcc = 0; hud.setControls(controls); hud.update(data, s, fps); }
  audio.update(s, data);

  r.render(rig.camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// Test/debug hook for headless verification.
(window as unknown as Record<string, unknown>).__openSkies = {
  get model() { return model; }, terrain, rig, sky, world, renderer: r, get plane() { return plane; }, get ap() { return ap; },
  get data() { return data; }, get phase() { return phase; }, get aircraftId() { return aircraftId; },
  loadAircraft, startFlight, setControls(c: Partial<ControlInputs>) { Object.assign(controls, c); },
};
