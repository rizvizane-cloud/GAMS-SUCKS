/**
 * Camera rig: cockpit (head motion + look-around), chase (spring-damped), orbit, tower; smooth transitions between modes.
 *
 * The rig reads the aircraft pose from `aircraft.matrixWorld` (scene/render space), so it keeps working unchanged under a
 * floating origin (see origin.ts); only its internal smoothed state needs `translate()` when the origin is rebased.
 */
import { MathUtils, Matrix4, Object3D, PerspectiveCamera, Quaternion, Vector3, Euler } from 'three';
import type { AircraftState } from '../contract';
import type { ViewAnchor } from './airliners/types';

/** 'view' = one of the aircraft's ViewAnchors (airliner interior / exterior cameras), selected with `setView(id)`. */
export type CameraMode = 'cockpit' | 'chase' | 'orbit' | 'tower' | 'view';
/** Legacy cycle for aircraft without view anchors (the Sparrow). */
export const CAMERA_MODES: CameraMode[] = ['cockpit', 'chase', 'orbit', 'tower'];
const D2R = Math.PI / 180;

/** Preferred cycle order of interior views; unknown interior ids follow in the order given. */
export const INTERIOR_VIEW_ORDER = ['captain', 'first-officer', 'jumpseat', 'cabin-aisle', 'cabin-left-window', 'cabin-right-window'];
/** Logical cycle order for an aircraft with view anchors: interior views, then exterior views, then the free cameras. */
export function viewCycleOrder(views: ViewAnchor[]): string[] {
  const rank = (id: string) => { const i = INTERIOR_VIEW_ORDER.indexOf(id); return i < 0 ? 999 : i; };
  const interior = views.filter((v) => v.kind === 'interior').map((v, i) => ({ id: v.id, i })).sort((a, b) => rank(a.id) - rank(b.id) || a.i - b.i).map((x) => x.id);
  const exterior = views.filter((v) => v.kind === 'exterior').map((v) => v.id);
  return [...interior, ...exterior, 'chase', 'orbit', 'tower'];
}
/** Head-look limits (radians) for a view anchor: yaw +-limit, pitch -min(35 deg, limit) .. +limit. */
export function viewLookLimits(v: ViewAnchor | null): { yaw: number; pitchMin: number; pitchMax: number } {
  if (!v || !v.allowLook) return { yaw: 0, pitchMin: 0, pitchMax: 0 };
  const yaw = (v.lookLimitDeg?.yaw ?? 120) * D2R, up = (v.lookLimitDeg?.pitch ?? 50) * D2R;
  return { yaw, pitchMax: up, pitchMin: -Math.min(35 * D2R, up) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Pure helpers (unit-tested)
// ---------------------------------------------------------------------------------------------------------------------

/** Critically damped spring step (Game Programming Gems 4). Returns [newValue, newVelocity]. */
export function smoothDamp(current: number, target: number, velocity: number, smoothTime: number, dt: number): [number, number] {
  const omega = 2 / Math.max(1e-4, smoothTime);
  const x = omega * dt;
  const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = current - target;
  const temp = (velocity + omega * change) * dt;
  const newVel = (velocity - omega * temp) * exp;
  const out = target + (change + temp) * exp;
  return [out, newVel];
}

export class DampedVec3 {
  readonly value = new Vector3();
  readonly vel = new Vector3();
  constructor(v?: Vector3) { if (v) this.value.copy(v); }
  step(target: Vector3, smoothTime: number, dt: number) {
    let r: [number, number];
    r = smoothDamp(this.value.x, target.x, this.vel.x, smoothTime, dt); this.value.x = r[0]; this.vel.x = r[1];
    r = smoothDamp(this.value.y, target.y, this.vel.y, smoothTime, dt); this.value.y = r[0]; this.vel.y = r[1];
    r = smoothDamp(this.value.z, target.z, this.vel.z, smoothTime, dt); this.value.z = r[0]; this.vel.z = r[1];
    return this.value;
  }
  snap(v: Vector3) { this.value.copy(v); this.vel.set(0, 0, 0); }
}

/** Clamp look angles (radians). */
export function clampLook(yaw: number, pitch: number, maxYaw = 2.7, minPitch = -1.0, maxPitch = 1.35): [number, number] {
  return [MathUtils.clamp(yaw, -maxYaw, maxYaw), MathUtils.clamp(pitch, minPitch, maxPitch)];
}

/**
 * Specific force (what an accelerometer / the pilot's body feels) in the BODY frame, in m/s^2, from the world-frame
 * acceleration and the body->world quaternion. At rest on the ground it returns (0, +9.81, 0).
 */
export function specificForceBody(accelWorld: Vector3, q: Quaternion, out = new Vector3()): Vector3 {
  out.set(accelWorld.x, accelWorld.y + 9.80665, accelWorld.z);
  return out.applyQuaternion(_qi.copy(q).invert());
}
const _qi = new Quaternion();

/**
 * Head displacement in the cabin frame (metres) from the specific force in body axes: the head lags opposite to the
 * applied acceleration (neck compression under +g, sideways lag in turns). Gentle and clamped.
 */
export function headOffsetFromForce(fBody: Vector3, out = new Vector3()): Vector3 {
  const rx = fBody.x, ry = fBody.y - 9.80665, rz = fBody.z;
  out.set(
    MathUtils.clamp(-0.0030 * rx, -0.05, 0.05),
    MathUtils.clamp(-0.0020 * ry, -0.05, 0.03),
    MathUtils.clamp(-0.0025 * rz, -0.05, 0.05),
  );
  return out;
}

/** Desired chase-camera position and look target for given aircraft pose (pure; used by the rig and by tests). */
export function chaseTargets(pos: Vector3, q: Quaternion, dist: number, height: number, outPos = new Vector3(), outLook = new Vector3()) {
  const f = new Vector3(0, 0, -1).applyQuaternion(q);
  const fh = new Vector3(f.x, f.y * 0.45, f.z);
  if (fh.lengthSq() < 1e-6) fh.set(0, 0, -1); // pointing straight up/down
  fh.normalize();
  outPos.copy(pos).addScaledVector(fh, -dist);
  outPos.y += height + dist * 0.10;
  outLook.copy(pos).addScaledVector(f, Math.min(10, dist * 0.45));
  return { pos: outPos, look: outLook };
}

/** Field of view (degrees, vertical) that keeps an object of `size` metres at `dist` metres roughly `fraction` of the frame height. */
export function fovForSubject(size: number, dist: number, fraction = 0.22, minDeg = 3, maxDeg = 50): number {
  const ang = 2 * Math.atan((size / fraction) / (2 * Math.max(dist, 1)));
  return MathUtils.clamp(ang * 180 / Math.PI, minDeg, maxDeg);
}

// ---------------------------------------------------------------------------------------------------------------------
// Rig
// ---------------------------------------------------------------------------------------------------------------------

export interface CameraRig {
  camera: PerspectiveCamera;
  update(aircraft: Object3D, s: AircraftState, dt: number): void;
  setMode(m: CameraMode): void;
  mode: CameraMode;
  /** Pointer / look delta (pixels or arbitrary units, scaled by `lookSensitivity`). Cockpit: head look; orbit: orbit; others ignore. */
  look(dx: number, dy: number): void;
  /** Continuous look input from keys / hat switch, each axis -1..1 (applied per second by `update`). */
  setLookInput(x: number, y: number): void;
  /** Re-centre the cockpit head look. */
  recenter(): void;
  /** Wheel-style zoom: >0 zooms out (chase/orbit distance up, cockpit/tower FOV up). */
  zoom(delta: number): void;
  /** Cycle to the next mode and return it. */
  cycle(): CameraMode;
  /** World/scene position of the tower camera (default: beside the runway, computed on the first update). */
  setTowerPosition(p: Vector3): void;
  /** Shift internal smoothed state by `v` after a floating-origin rebase. */
  translate(v: Vector3): void;
  /** Aircraft position in scene space: pass to `sky.shadowFocus` so shadows stay sharp around the plane. */
  readonly focus: Vector3;
  /** Suggested shadow half-extent for the current mode (metres), pass to `sky.shadowRadius`. */
  shadowRadius: number;
  /** Rad per input unit for look(). */
  lookSensitivity: number;
  /** Engine-/turbulence shake multiplier for the cockpit view (0 = off, default 1). */
  headMotion: number;
  /** FOV (degrees, vertical) per mode (user preference). */
  fov: Record<CameraMode, number>;
  // ---- aircraft view anchors (airliners): interior + exterior cameras supplied by the aircraft model ----
  /** Install the aircraft's view anchors (replaces the previous set). With anchors present the camera cycle becomes views + chase/orbit/tower. */
  setAircraftViews(views: ViewAnchor[]): void;
  readonly views: ViewAnchor[];
  /** Select a view anchor by id (blended), or a free mode by name ('chase' | 'orbit' | 'tower'). Returns false if unknown. */
  setView(id: string): boolean;
  /** Advance to the next entry of the cycle (views, then chase/orbit/tower) and return its id. */
  cycleView(): string;
  /** The active view anchor, or null in the legacy cockpit / chase / orbit / tower modes. */
  readonly currentView: ViewAnchor | null;
  /** Id of the active entry: a view id, or the mode name. */
  readonly currentId: string;
  /** True when the camera is inside the aircraft: an 'interior' view or the legacy cockpit mode. Drives `setInteriorView`. */
  readonly insideAircraft: boolean;
  /** Ids in cycle order. */
  readonly cycleIds: string[];
}

const TMP = {
  p: new Vector3(), q: new Quaternion(), s: new Vector3(), v: new Vector3(), v2: new Vector3(), e: new Euler(0, 0, 0, 'YXZ'),
  qa: new Quaternion(), qb: new Quaternion(), f: new Vector3(), a: new Vector3(), fb: new Vector3(), off: new Vector3(),
  hv: new Vector3(), ap: new Vector3(), aq: new Quaternion(),
};

export function createCameraRig(): CameraRig {
  const camera = new PerspectiveCamera(65, 16 / 9, 0.1, 400000);
  camera.name = 'main-camera';

  let mode: CameraMode = 'cockpit';
  let transition = 1;       // 0 -> 1 blend factor from the previous pose
  const TRANS_TIME = 0.9;
  const fromPos = new Vector3(), fromQuat = new Quaternion();
  let fromFov = 65;
  // Transitions blend in AIRCRAFT-relative space (the aircraft moves tens of m/s; a world-fixed start pose would be left behind),
  // except when leaving the world-fixed tower camera.
  let fromRel = false;
  const acMatrix = new Matrix4(), acInv = new Matrix4(), acQuat = new Quaternion(), acQuatInv = new Quaternion();
  let haveAc = false;
  const fromWorldPos = new Vector3(), fromWorldQuat = new Quaternion();
  // aircraft view anchors
  let views: ViewAnchor[] = [];
  let cycleIds: string[] = [...CAMERA_MODES];
  let viewId: string | null = null;

  // pose target of the active mode (computed each frame)
  const rawPos = new Vector3(), rawQuat = new Quaternion();
  let rawFov = 65;

  const focus = new Vector3();
  const fov: Record<CameraMode, number> = { cockpit: 66, chase: 58, orbit: 52, tower: 30, view: 70 };
  let lookYaw = 0, lookPitch = 0, lookInX = 0, lookInY = 0;
  let orbitYaw = 2.5, orbitPitch = 0.22;
  let chaseDist = 17, orbitDist = 16, towerZoom = 1, cockpitZoom = 1;
  const camSmooth = new DampedVec3();
  const lookSmooth = new DampedVec3();
  let initialised = false;
  let towerPos: Vector3 | null = null;
  let towerAuto = true;
  let groundRefY = -Infinity;

  // cockpit head dynamics
  const prevVel = new Vector3(); let havePrev = false;
  const aFilt = new Vector3();
  const head = new Vector3(), headVel = new Vector3();
  let time = 0;
  const bodyQ = new Quaternion();

  /** Head dynamics in the aircraft frame (specific-force lag + vibration + turbulence jitter), sub-stepped spring (stability fix). */
  function stepHead(q: Quaternion, s: AircraftState, dt: number) {
    bodyQ.copy(q);
    specificForceBody(aFilt, bodyQ, TMP.fb);
    headOffsetFromForce(TMP.fb, TMP.off).multiplyScalar(rig.headMotion);
    // engine vibration + turbulence jitter
    const hf = TMP.a.distanceTo(aFilt);
    const jit = rig.headMotion * Math.min(0.006, hf * 0.0006);
    const vib = rig.headMotion * (s.engineRunning ? 0.0007 * (0.4 + Math.min(1, s.engineRPM / 2400)) : 0) * (s.onGround ? 1.6 : 1);
    TMP.off.x += Math.sin(time * 71.3) * vib + Math.sin(time * 9.7 + 1.3) * jit;
    TMP.off.y += Math.sin(time * 83.1 + 2.0) * vib + Math.sin(time * 12.9) * jit;
    TMP.off.z += Math.sin(time * 61.7 + 0.4) * vib * 0.5;
    // critically damped lag (omega ~ 14 rad/s)
    // Explicit integration of this stiff spring is only stable for small steps (2*z*w*dt < 2), so sub-step it:
    // a long frame (tab switch, slow GPU) must never make the camera diverge.
    const w = 14, z = 0.75;
    const n = Math.max(1, Math.ceil(dt / 0.004)), h = dt / n;
    for (let i = 0; i < n; i++) {
      for (const ax of ['x', 'y', 'z'] as const) {
        const acc = w * w * (TMP.off[ax] - head[ax]) - 2 * z * w * headVel[ax];
        headVel[ax] += acc * h; head[ax] += headVel[ax] * h;
      }
    }
    // Self-heal if anything ever produced a non-finite or absurd offset.
    if (!(Math.abs(head.x) < 1 && Math.abs(head.y) < 1 && Math.abs(head.z) < 1)) { head.set(0, 0, 0); headVel.set(0, 0, 0); }
    TMP.v.copy(head).applyQuaternion(q);
  }

  /** Remember the current camera pose so the next mode/view can blend from it (aircraft-relative unless coming from the tower). */
  function beginTransition() {
    fromFov = camera.fov;
    fromRel = haveAc && mode !== 'tower';
    if (fromRel) {
      fromPos.copy(camera.position).applyMatrix4(acInv);
      fromQuat.copy(acQuatInv).multiply(camera.quaternion);
    } else { fromPos.copy(camera.position); fromQuat.copy(camera.quaternion); }
    transition = 0;
  }
  function applyLook(dYaw: number, dPitch: number) {
    const lim = viewLookLimits(rig.currentView);
    lookYaw = MathUtils.clamp(lookYaw + dYaw, -lim.yaw, lim.yaw);
    lookPitch = MathUtils.clamp(lookPitch + dPitch, lim.pitchMin, lim.pitchMax);
  }

  const rig: CameraRig = {
    camera,
    get mode() { return mode; },
    set mode(m: CameraMode) { rig.setMode(m); },
    focus,
    shadowRadius: 60,
    lookSensitivity: 0.0032,
    headMotion: 1,
    fov,

    setMode(m) {
      if (m === 'cockpit' && views.length) { // legacy 'cockpit' = the first interior view (captain) on airliners
        const first = cycleIds.find((id) => views.some((v) => v.id === id && v.kind === 'interior'));
        if (first) { rig.setView(first); return; }
      }
      if (m === 'view') { if (!viewId && views.length) { rig.setView(cycleIds[0]); } return; }
      if (m === mode && (m !== 'cockpit' || viewId === null)) return;
      beginTransition();
      mode = m; viewId = null;
      initialised = false; // snap smoothers to the new mode's start pose, the cross-fade hides the cut
    },
    cycle() { rig.cycleView(); return mode; },
    get views() { return views; },
    get currentView() { return mode === 'view' && viewId ? views.find((v) => v.id === viewId) ?? null : null; },
    get currentId() { return mode === 'view' && viewId ? viewId : mode; },
    get insideAircraft() { return mode === 'cockpit' || (mode === 'view' && (rig.currentView?.kind === 'interior')); },
    get cycleIds() { return cycleIds; },
    setAircraftViews(list) {
      views = list.slice();
      cycleIds = views.length ? viewCycleOrder(views) : [...CAMERA_MODES];
      if (views.length === 0) { if (mode === 'view') { mode = 'cockpit'; viewId = null; initialised = false; } return; }
      if (mode === 'view' && viewId && !views.some((v) => v.id === viewId)) viewId = null;
      if ((mode === 'view' && !viewId) || mode === 'cockpit') {
        const first = cycleIds.find((id) => views.some((v) => v.id === id));
        if (first) { mode = 'view'; viewId = first; lookYaw = 0; lookPitch = 0; initialised = false; transition = 1; }
      }
    },
    setView(id) {
      const v = views.find((x) => x.id === id);
      if (!v) {
        if (id === 'chase' || id === 'orbit' || id === 'tower' || (id === 'cockpit' && !views.length)) { rig.setMode(id as CameraMode); return true; }
        return false;
      }
      if (mode === 'view' && viewId === id) return true;
      beginTransition();
      mode = 'view'; viewId = id; lookYaw = 0; lookPitch = 0; initialised = false;
      return true;
    },
    cycleView() {
      const cur = mode === 'view' && viewId ? viewId : mode === 'cockpit' && views.length ? cycleIds[0] : mode;
      const i = cycleIds.indexOf(cur);
      const next = cycleIds[(i + 1) % cycleIds.length];
      if (views.some((v) => v.id === next)) rig.setView(next); else rig.setMode(next as CameraMode);
      return next;
    },
    look(dx, dy) {
      if (mode === 'cockpit') [lookYaw, lookPitch] = clampLook(lookYaw - dx * rig.lookSensitivity, lookPitch - dy * rig.lookSensitivity);
      else if (mode === 'view') applyLook(-dx * rig.lookSensitivity, -dy * rig.lookSensitivity);
      else if (mode === 'orbit') { orbitYaw -= dx * rig.lookSensitivity; orbitPitch = MathUtils.clamp(orbitPitch + dy * rig.lookSensitivity, -0.2, 1.45); }
      else if (mode === 'chase') { orbitYaw = 0; }
    },
    setLookInput(x, y) { lookInX = MathUtils.clamp(x, -1, 1); lookInY = MathUtils.clamp(y, -1, 1); },
    recenter() { lookYaw = 0; lookPitch = 0; },
    zoom(d) {
      const k = Math.exp(d * 0.12);
      if (mode === 'chase') chaseDist = MathUtils.clamp(chaseDist * k, 7, 90);
      else if (mode === 'orbit') orbitDist = MathUtils.clamp(orbitDist * k, 5.5, 160);
      else if (mode === 'tower') towerZoom = MathUtils.clamp(towerZoom / k, 0.25, 6);
      else cockpitZoom = MathUtils.clamp(cockpitZoom * k, 0.5, 1.4);
    },
    setTowerPosition(p) { towerPos = p.clone(); towerAuto = false; },
    translate(v) {
      camera.position.add(v); camSmooth.value.add(v); lookSmooth.value.add(v); if (!fromRel) fromPos.add(v);
      if (towerPos) towerPos.add(v);
      prevVel.set(0, 0, 0);
    },

    update(aircraft, s, dt) {
      dt = MathUtils.clamp(dt, 0, 0.1);
      time += dt;
      aircraft.updateWorldMatrix(true, false);
      aircraft.matrixWorld.decompose(TMP.p, TMP.q, TMP.s);
      const pos = TMP.p, q = TMP.q;
      acMatrix.copy(aircraft.matrixWorld); acInv.copy(acMatrix).invert(); acQuat.copy(q); acQuatInv.copy(q).invert(); haveAc = true;
      focus.copy(pos);
      if (groundRefY === -Infinity || (s.onGround && pos.y < groundRefY + 5)) groundRefY = Math.min(groundRefY === -Infinity ? pos.y : groundRefY, pos.y);

      // keyboard look
      if (lookInX !== 0 || lookInY !== 0) {
        if (mode === 'cockpit') [lookYaw, lookPitch] = clampLook(lookYaw - lookInX * 1.8 * dt, lookPitch + lookInY * 1.4 * dt);
        else if (mode === 'view') applyLook(-lookInX * 1.8 * dt, lookInY * 1.4 * dt);
        else if (mode === 'orbit') { orbitYaw -= lookInX * 1.4 * dt; orbitPitch = MathUtils.clamp(orbitPitch + lookInY * 1.0 * dt, -0.2, 1.45); }
      }

      // ---- body acceleration estimate (for head motion)
      TMP.v.set(s.velocity.x, s.velocity.y, s.velocity.z);
      if (havePrev && dt > 1e-5) {
        TMP.a.copy(TMP.v).sub(prevVel).multiplyScalar(1 / dt);
        const k = 1 - Math.exp(-dt / 0.10);
        aFilt.lerp(TMP.a, k);
      }
      prevVel.copy(TMP.v); havePrev = true;

      switch (mode) {
        case 'cockpit': {
          const anchor = aircraft.getObjectByName('cockpitAnchor');
          if (anchor) { anchor.updateWorldMatrix(true, false); TMP.v2.setFromMatrixPosition(anchor.matrixWorld); }
          else TMP.v2.set(-0.34, 0.53, -0.02).applyMatrix4(aircraft.matrixWorld);
          stepHead(q, s, dt);
          TMP.v.copy(head).applyQuaternion(q);
          rawPos.copy(TMP.v2).add(TMP.v);
          // orientation: aircraft * look
          TMP.e.set(lookPitch, lookYaw, 0);
          TMP.qa.setFromEuler(TMP.e);
          // g-load pitches the head very slightly
          rawQuat.copy(q).multiply(TMP.qa);
          rawFov = fov.cockpit * cockpitZoom;
          rig.shadowRadius = 40;
          break;
        }
        case 'view': {
          const v = rig.currentView;
          if (!v) { rawPos.copy(camera.position); rawQuat.copy(camera.quaternion); rawFov = camera.fov; break; }
          v.object.updateWorldMatrix(true, false);
          v.object.matrixWorld.decompose(TMP.ap, TMP.aq, TMP.s);
          if (v.kind === 'interior') {
            stepHead(q, s, dt);   // the head rides on the seat: acceleration lag + engine vibration in the aircraft frame
            rawPos.copy(TMP.ap).add(TMP.v);
            rig.shadowRadius = 40;
          } else {
            rawPos.copy(TMP.ap);
            rig.shadowRadius = 60;
          }
          if (v.allowLook) {
            const lim = viewLookLimits(v);
            lookYaw = MathUtils.clamp(lookYaw, -lim.yaw, lim.yaw); lookPitch = MathUtils.clamp(lookPitch, lim.pitchMin, lim.pitchMax);
          } else { lookYaw = 0; lookPitch = 0; }
          TMP.e.set(lookPitch, lookYaw, 0);
          rawQuat.copy(TMP.aq).multiply(TMP.qa.setFromEuler(TMP.e));
          rawFov = v.fov * cockpitZoom;
          break;
        }
        case 'chase': {
          chaseTargets(pos, q, chaseDist, 2.8 + chaseDist * 0.05, TMP.v, TMP.v2);
          // orbit offset (look() in chase just re-centres)
          if (!initialised) { camSmooth.snap(TMP.v); lookSmooth.snap(TMP.v2); initialised = true; }
          camSmooth.step(TMP.v, 0.28, dt);
          lookSmooth.step(TMP.v2, 0.16, dt);
          rawPos.copy(camSmooth.value);
          lookAtQuat(rawPos, lookSmooth.value, rawQuat);
          const speed = Math.hypot(s.velocity.x, s.velocity.y, s.velocity.z);
          rawFov = fov.chase + MathUtils.clamp(speed - 30, 0, 60) * 0.06;
          rig.shadowRadius = 50;
          break;
        }
        case 'orbit': {
          const heading = Math.atan2(-(2 * (q.x * q.z - q.w * q.y)), 1 - 2 * (q.y * q.y + q.x * q.x)); // yaw of body -Z
          const yawAbs = heading + orbitYaw;
          const cp = Math.cos(orbitPitch);
          TMP.v.set(Math.sin(yawAbs) * cp, Math.sin(orbitPitch), Math.cos(yawAbs) * cp).multiplyScalar(orbitDist).add(pos);
          TMP.v2.copy(pos);
          if (!initialised) { camSmooth.snap(TMP.v); lookSmooth.snap(TMP.v2); initialised = true; }
          camSmooth.step(TMP.v, 0.12, dt);
          lookSmooth.step(TMP.v2, 0.06, dt);
          rawPos.copy(camSmooth.value);
          lookAtQuat(rawPos, lookSmooth.value, rawQuat);
          rawFov = fov.orbit;
          rig.shadowRadius = 45;
          break;
        }
        case 'tower': {
          if (!towerPos || towerAuto) {
            if (!towerPos) towerPos = new Vector3(55, 0, 140);
            // auto tower: beside the runway, ~14 m above the ground reference height
            towerPos.y = groundRefY + 14;
          }
          TMP.v2.copy(pos);
          if (!initialised) { camSmooth.snap(towerPos); lookSmooth.snap(TMP.v2); initialised = true; }
          camSmooth.snap(towerPos);
          lookSmooth.step(TMP.v2, 0.14, dt);
          rawPos.copy(towerPos);
          lookAtQuat(rawPos, lookSmooth.value, rawQuat);
          const dist = rawPos.distanceTo(pos);
          rawFov = fovForSubject(11, dist, 0.3, 2.5, 55) * towerZoom * (fov.tower / 30);
          rawFov = MathUtils.clamp(rawFov, 2.5, 60);
          rig.shadowRadius = MathUtils.clamp(dist * 0.35, 40, 160);
          break;
        }
      }

      // inside a (long) airliner the shadow map follows the camera, not the CG
      if (mode === 'view' && rig.currentView?.kind === 'interior') focus.copy(rawPos);

      // ---- transition blend
      if (transition < 1) {
        transition = Math.min(1, transition + dt / TRANS_TIME);
        const e = transition * transition * (3 - 2 * transition);
        if (fromRel) { // start pose is stored in the aircraft frame: carry it along with the aircraft
          fromWorldPos.copy(fromPos).applyMatrix4(acMatrix);
          fromWorldQuat.copy(acQuat).multiply(fromQuat);
        } else { fromWorldPos.copy(fromPos); fromWorldQuat.copy(fromQuat); }
        camera.position.lerpVectors(fromWorldPos, rawPos, e);
        camera.quaternion.slerpQuaternions(fromWorldQuat, rawQuat, e);
        camera.fov = MathUtils.lerp(fromFov, rawFov, e);
      } else {
        camera.position.copy(rawPos);
        camera.quaternion.copy(rawQuat);
        // smooth FOV changes (zoom, speed) so they never snap
        camera.fov += (rawFov - camera.fov) * (1 - Math.exp(-dt * 8));
        if (Math.abs(rawFov - camera.fov) < 1e-3) camera.fov = rawFov;
      }
      camera.near = mode === 'cockpit' ? 0.08 : mode === 'view' ? (rig.currentView?.kind === 'interior' ? 0.05 : 0.3) : mode === 'tower' ? 1.0 : 0.3;
      camera.far = 400000;
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld(true);
    },
  };
  return rig;
}

const _lm = new Matrix4();
const _up = new Vector3(0, 1, 0);
/** Orientation of a camera at `from` looking at `to` with world +Y up (no roll). */
export function lookAtQuat(from: Vector3, to: Vector3, out: Quaternion): Quaternion {
  _lm.lookAt(from, to, _up);
  return out.setFromRotationMatrix(_lm);
}
