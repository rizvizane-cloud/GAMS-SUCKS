/**
 * AIRCRAFT MODELS. `buildAircraft(id?)` returns an AircraftModel for any catalog aircraft:
 *   - 'sparrow-gs1' (default): the original light trainer below, built from parametric geometry (behaviour unchanged).
 *   - airliners (corvid-n200, albatross-w300, kestrel-t70): composes the exterior model (src/render/airliners/exterior.ts) and the
 *     interior model (src/render/airliners/interior.ts) under one group; `setControls` animates both, `views` lists the camera
 *     anchors for `rig.setAircraftViews(model.views)`, `setInteriorView(inside)` toggles hull/interior visibility.
 *
 * "Sparrow GS-1": an original generic high-wing, single-engine, four-seat trainer (11 m span, ~8.3 m long) built entirely
 * from parametric geometry. Body frame: nose -Z, right +X, up +Y, origin at the CG.
 *
 * Animated through `setControls(controls, state)`: elevator, rudder, differential ailerons, flaps, trim tab, propeller
 * (+ motion-blur disc by RPM), wheel spin, oleo compression, nose-wheel steering, blinking lights, and the cockpit's
 * yokes / throttle / mixture / trim wheel / pedals.
 */
import {
  Color, Group, Mesh, MeshBasicMaterial, Object3D, PointLight, Quaternion, Sprite, SpriteMaterial, SpotLight, Texture, Vector3, MeshStandardMaterial, BufferGeometry, Material,
} from 'three';
import type { AircraftState, ControlInputs } from '../contract';
import {
  createDarkMetal, createFabric, createGlass, createGlowSpriteMaterial, createInteriorTrim, createLensMaterial, createMetal,
  createPaintMaterial, createPanelMaterial, createPlastic, createRubber, GLASS_ORDER,
} from './materials';
import { buildFuselage, buildSpinner } from './fuselage';
import { Surface, SectionFrame, makeHinged, HingedPart } from './surfaces';
import { buildPropeller, PropRig } from './prop';
import { buildGear, GearRig, MAIN_GEAR, NOSE_GEAR, GEAR_BOTTOM_Y } from './gear';
import { buildCockpit, CockpitRig, PANEL_ASPECT, EYE_POINT } from './cockpit';
import { ellipsoidGeometry, lerp, mergeGeometries, tubeGeometry, P3, clamp, smooth } from './geom';
import { renderState } from './state';
import { AIRCRAFT_CATALOG, DEFAULT_AIRCRAFT, isAirliner, type AircraftId, type ScreenName } from '../aircraft/catalog';
import type { ExteriorModel, InteriorModel, ViewAnchor } from './airliners/types';
import { buildAirlinerExterior } from './airliners/exterior';
import { buildAirlinerInterior } from './airliners/interior';

export { PANEL_ASPECT };

export interface AircraftModel {
  /** Catalog id of this model. */
  id: AircraftId;
  /** Airliners only: the exterior / interior sub-models (also children of `group`). */
  exterior?: ExteriorModel;
  interior?: InteriorModel;
  /** Camera anchors (interior first, then exterior). Empty for the Sparrow (it uses the legacy 'cockpit' camera mode). */
  views: ViewAnchor[];
  /** Glass-cockpit display meshes (airliners); empty for the analog Sparrow. */
  screens: Partial<Record<ScreenName, Mesh>>;
  setScreenTexture(name: ScreenName, tex: Texture): void;
  /** Tell the model whether the camera is inside it: hides the hull/windscreen glass (airliner exterior) and shows/hides the interior. */
  setInteriorView(inside: boolean): void;
  group: Group;
  /** Pilot's eye point (left seat). Parent = aircraft group. Camera should be placed at its world position. */
  cockpitAnchor: Object3D;
  setControls(c: ControlInputs, s: AircraftState): void;
  /** Mesh where the instrument canvas texture is mapped (see cockpit.ts for the size/aspect contract). */
  panelMount: Mesh;
  setPanelTexture(tex: Texture): void;
  /** Interior group (seats, panel, yokes...). */
  cockpit: Group;
  /** Light switches. */
  lights: { nav: boolean; strobe: boolean; beacon: boolean; landing: boolean };
  /** Metres from the CG down to the lowest wheel point with the struts extended. */
  gearBottomY: number;
  dispose(): void;
}

const D2R = Math.PI / 180;

// ---------------------------------------------------------------------------------------------------------------------
// geometry spec
// ---------------------------------------------------------------------------------------------------------------------
const WING = { X0: 0.45, X1: 5.5, rootChord: 1.70, tipChord: 1.05, zLE: -0.80, sweep: Math.tan(2 * D2R), dihedral: Math.tan(1.5 * D2R), yC: 1.08, twistRoot: 1.2 * D2R, twistTip: -1.8 * D2R };
const HINGE = 0.72;
const FLAP = { x0: 0.82, x1: 3.10 };
const AILERON = { x0: 3.24, x1: 5.38 };

function wingFrames(side: number): (s: number) => SectionFrame {
  return (s) => {
    const x = WING.X0 + s * (WING.X1 - WING.X0);
    const k = x / WING.X1;
    const chord = lerp(WING.rootChord, WING.tipChord, k);
    const tw = lerp(WING.twistRoot, WING.twistTip, k);
    const chordDir = new Vector3(0, -Math.sin(tw), Math.cos(tw));
    const upDir = new Vector3(0, Math.cos(tw), Math.sin(tw));
    const q = new Vector3(side * x, WING.yC + WING.dihedral * x, WING.zLE + WING.sweep * x + 0.25 * chord);
    return { le: q.clone().addScaledVector(chordDir, -0.25 * chord), chordDir, upDir, chord, t: lerp(0.125, 0.092, k), m: 0.02, p: 0.4 };
  };
}
const sOfWingX = (x: number) => (x - WING.X0) / (WING.X1 - WING.X0);

const HTAIL = { X0: 0.10, X1: 1.85, root: 1.05, tip: 0.76, zLE: 4.30, sweep: Math.tan(9 * D2R), y: -0.05, hinge: 0.58 };
function hTailFrames(side: number): (s: number) => SectionFrame {
  return (s) => {
    const x = HTAIL.X0 + s * (HTAIL.X1 - HTAIL.X0);
    const k = x / HTAIL.X1;
    const chord = lerp(HTAIL.root, HTAIL.tip, k);
    return {
      le: new Vector3(side * x, HTAIL.y + 0.02 * x, HTAIL.zLE + HTAIL.sweep * x),
      chordDir: new Vector3(0, 0, 1), upDir: new Vector3(0, 1, 0), chord, t: lerp(0.105, 0.08, k), m: 0, p: 0.4,
    };
  };
}
const FIN = { y0: 0.08, h: 1.32, root: 1.50, tip: 0.80, zLE: 3.72, sweep: Math.tan(31 * D2R), hinge: 0.64 };
function finFrames(): (s: number) => SectionFrame {
  return (s) => {
    const y = FIN.y0 + s * FIN.h;
    return {
      le: new Vector3(0, y, FIN.zLE + FIN.sweep * (y - FIN.y0)),
      chordDir: new Vector3(0, 0, 1), upDir: new Vector3(1, 0, 0), chord: lerp(FIN.root, FIN.tip, s), t: lerp(0.115, 0.085, s), m: 0, p: 0.4,
    };
  };
}

// ---------------------------------------------------------------------------------------------------------------------

interface LightRig { lens: MeshStandardMaterial; glow: Sprite; baseColor: Color }

function buildSparrow(): AircraftModel {
  const group = new Group();
  group.name = 'Sparrow GS-1';
  const disposables: { dispose(): void }[] = [];
  const track = <T extends { dispose(): void }>(o: T): T => { disposables.push(o); return o; };

  // ---- materials
  const paintStatic = track(createPaintMaterial());
  const trimMat = track(createInteriorTrim(0xffffff));
  const glass = track(createGlass());
  const rubber = track(createRubber());
  const darkMetal = track(createDarkMetal());
  const metal = track(createMetal(0xb7bbc0, 0.3));
  const chrome = track(createMetal(0xe8eaee, 0.08));
  const plasticDark = track(createPlastic(0x17181b, 0.6));
  const plastic = track(createPlastic(0x26282c, 0.7));
  const fabric = track(createFabric(0x6e5f50));
  const fabricDark = track(createFabric(0x2d2a28));
  const carpet = track(createFabric(0x303236));
  const red = track(createPlastic(0xa01010, 0.5));
  const panelMat = track(createPanelMaterial());
  const tyre = rubber;
  const rim = track(createMetal(0x9ea3a8, 0.4));
  const hubMetal = track(createMetal(0x8a8e93, 0.35));
  const paintFor = (offset: Vector3) => track(createPaintMaterial(offset.clone()));

  const exterior = new Group(); exterior.name = 'exterior';
  group.add(exterior);

  // ---- fuselage + spinner
  const fus = buildFuselage({ paint: paintStatic, trim: trimMat, glass, rubber, dark: darkMetal });
  exterior.add(fus.group);
  const spinner = buildSpinner(paintFor(new Vector3(0, -0.14, -2.43)));
  spinner.position.set(0, -0.14, -2.43);
  exterior.add(spinner);

  // ---- wings, with flaps and ailerons
  const hinged: Record<string, HingedPart> = {};
  const nav: Record<string, Vector3> = {};
  for (const side of [-1, 1]) {
    const tag = side < 0 ? 'L' : 'R';
    const surf = new Surface(wingFrames(side), 0, 1);
    const sF0 = sOfWingX(FLAP.x0), sF1 = sOfWingX(FLAP.x1), sA0 = sOfWingX(AILERON.x0), sA1 = sOfWingX(AILERON.x1);
    const origin = new Vector3();
    const fixed = mergeGeometries([
      surf.segment(0, sF0, 0, 1, origin, { capB: true, nSpan: 3 }),
      surf.segment(sF0, sF1, 0, HINGE, origin, { nSpan: 8 }),
      surf.segment(sF1, sA0, 0, 1, origin, { capA: true, capB: true, nSpan: 2 }),
      surf.segment(sA0, sA1, 0, HINGE, origin, { nSpan: 8 }),
      surf.segment(sA1, 1, 0, 1, origin, { capA: true, capB: true, nSpan: 2 }),
    ].map(ensureNormals));
    const wingMesh = new Mesh(fixed, paintStatic);
    wingMesh.name = `wing-${tag}`; wingMesh.castShadow = true; wingMesh.receiveShadow = true;
    exterior.add(wingMesh);

    const hingedSeg = (s0: number, s1: number, name: string) => {
      const Hin = surf.hinge(s0, HINGE), Hout = surf.hinge(s1, HINGE);
      const axis = Hout.clone().sub(Hin);
      if (axis.x < 0) axis.negate();
      const geo = surf.segment(s0, s1, HINGE, 1, Hin, { capA: true, capB: true, nSpan: 8 });
      const part = makeHinged(geo, paintFor(Hin), Hin, axis, `${name}-${tag}`);
      exterior.add(part.pivot);
      hinged[`${name}${tag}`] = part;
    };
    hingedSeg(sF0, sF1, 'flap');
    hingedSeg(sA0, sA1, 'aileron');
    nav[tag] = surf.pt(1, 0.18, 0).add(new Vector3(0, 0.0, 0));

    // strut
    const strutS = sOfWingX(3.0);
    const under = surf.pt(strutS, 0.30, -0.055);
    const sPath: P3[] = [[side * 0.60, -0.60, -0.06], [side * 3.0, under.y + 0.02, under.z]];
    const strut = new Mesh(tubeGeometry(sPath, [[0.085, 0.024], [0.07, 0.02]], 10, [0, 0, 1]), paintStatic);
    strut.castShadow = true; strut.receiveShadow = true; exterior.add(strut);
    const mid: P3 = [side * (0.6 + 2.4 * 0.62), lerp(-0.60, under.y, 0.62), lerp(-0.06, under.z, 0.62)];
    const jury = new Mesh(tubeGeometry([mid, [side * 2.0, surf.pt(sOfWingX(2.0), 0.35, -0.05).y + 0.02, surf.pt(sOfWingX(2.0), 0.35, 0).z]], [0.014, 0.014], 8, [0, 0, 1]), darkMetal);
    exterior.add(jury);
    // fuel cap on the upper surface
    const cap = new Mesh(ellipsoidGeometry(0.05, 0.01, 0.05, 12, 6), darkMetal);
    const cp = surf.pt(sOfWingX(2.6), 0.32, 0.075);
    cap.position.copy(cp); exterior.add(cap);
  }

  // ---- horizontal tail (stabiliser + elevators + trim tab)
  for (const side of [-1, 1]) {
    const tag = side < 0 ? 'L' : 'R';
    const surf = new Surface(hTailFrames(side), 0, 1);
    const fixed = surf.segment(0, 1, 0, HTAIL.hinge, new Vector3(), { capB: true, nSpan: 8 });
    const stab = new Mesh(fixed, paintStatic);
    stab.name = `stab-${tag}`; stab.castShadow = true; stab.receiveShadow = true;
    exterior.add(stab);
    const Hin = surf.hinge(0.0, HTAIL.hinge), Hout = surf.hinge(1, HTAIL.hinge);
    const axis = Hout.clone().sub(Hin); if (axis.x < 0) axis.negate();
    let geo: BufferGeometry;
    let tab: HingedPart | null = null;
    if (side > 0) {
      const t0 = 0.30, t1 = 0.62;
      geo = mergeGeometries([
        surf.segment(0, t0, HTAIL.hinge, 1, Hin, { capA: true, capB: true, nSpan: 3 }),
        surf.segment(t0, t1, HTAIL.hinge, 0.86, Hin, { nSpan: 4 }),
        surf.segment(t1, 1, HTAIL.hinge, 1, Hin, { capA: true, capB: true, nSpan: 6 }),
      ].map(ensureNormals));
      const th0 = surf.hinge(t0, 0.86), th1 = surf.hinge(t1, 0.86);
      const tAxis = th1.clone().sub(th0); if (tAxis.x < 0) tAxis.negate();
      const tgeo = surf.segment(t0, t1, 0.86, 1, th0, { capA: true, capB: true, nSpan: 4 });
      tab = makeHinged(tgeo, paintFor(th0), th0.clone().sub(Hin), tAxis, 'trimtab');
    } else {
      geo = surf.segment(0, 1, HTAIL.hinge, 1, Hin, { capA: true, capB: true, nSpan: 8 });
    }
    const part = makeHinged(geo, paintFor(Hin), Hin, axis, `elevator-${tag}`);
    if (tab) { part.pivot.add(tab.pivot); hinged.trimtab = tab; }
    exterior.add(part.pivot);
    hinged[`elevator${tag}`] = part;
  }

  // ---- vertical fin + rudder
  {
    const surf = new Surface(finFrames(), 0, 1);
    const sR0 = 0.07;
    const fixed = mergeGeometries([
      surf.segment(sR0, 1, 0, FIN.hinge, new Vector3(), { capB: true, nSpan: 8 }),
      surf.segment(0, sR0, 0, 1, new Vector3(), { capA: true, capB: true, nSpan: 2 }),
    ].map(ensureNormals));
    const finMesh = new Mesh(fixed, paintStatic);
    finMesh.name = 'fin'; finMesh.castShadow = true; finMesh.receiveShadow = true;
    exterior.add(finMesh);
    const Hin = surf.hinge(sR0, FIN.hinge), Hout = surf.hinge(1, FIN.hinge);
    const axis = Hout.clone().sub(Hin);
    const geo = surf.segment(sR0, 1, FIN.hinge, 1, Hin, { capA: true, capB: true, nSpan: 8 });
    const rudder = makeHinged(geo, paintFor(Hin), Hin, axis, 'rudder');
    exterior.add(rudder.pivot);
    hinged.rudder = rudder;
    nav.tail = new Vector3(0, 0.22, 5.34);
    nav.beacon = surf.pt(1, 0.55, 0).add(new Vector3(0, 0.03, 0));
  }

  // ---- small exterior details
  {
    const pitot = new Mesh(tubeGeometry([[-2.3, 1.02, -0.74], [-2.3, 1.02, -1.15]], [0.009, 0.009], 8, [1, 0, 0]), metal);
    exterior.add(pitot);
    const whip = new Mesh(tubeGeometry([[0.0, 0.97, 1.7], [0.04, 1.42, 1.92]], [0.005, 0.005], 6, [1, 0, 0]), darkMetal);
    exterior.add(whip);
    const exhaust = new Mesh(tubeGeometry([[0.26, -0.50, -2.05], [0.31, -0.64, -1.55], [0.31, -0.70, -1.0]], [0.032, 0.032, 0.028], 10, [1, 0, 0]), darkMetal);
    exterior.add(exhaust);
  }

  // ---- propeller
  const prop: PropRig = buildPropeller(metal, hubMetal);
  exterior.add(prop.group, prop.disc);

  // ---- landing gear
  const gear: GearRig = buildGear({ paint: paintFor(new Vector3(MAIN_GEAR.x, MAIN_GEAR.y + 0.13, MAIN_GEAR.z)), tyre, rim, steel: darkMetal, chrome, dark: plasticDark });
  // spat paint is evaluated in the spat's local coordinates => provide offsets per side by cloning
  gear.mains.forEach((mgr, i) => {
    const side = i === 0 ? -1 : 1;
    mgr.assembly.traverse((o) => {
      const mesh = o as Mesh;
      if (mesh.isMesh && (mesh.material as Material).type === 'MeshPhysicalMaterial') {
        mesh.material = paintFor(new Vector3(side * (MAIN_GEAR.x + 0.045), MAIN_GEAR.y + 0.13, MAIN_GEAR.z));
      }
    });
  });
  exterior.add(gear.group);

  // ---- lights
  const lightRigs: Record<string, LightRig> = {};
  const mkLight = (name: string, pos: Vector3, color: number, glowSize: number, lensR = 0.04) => {
    const lens = track(createLensMaterial(color));
    const m = new Mesh(track(ellipsoidGeometry(lensR, lensR * 0.8, lensR * 1.2, 10, 6)), lens);
    m.position.copy(pos); exterior.add(m);
    const gm = track(createGlowSpriteMaterial(color));
    const glow = new Sprite(gm);
    glow.position.copy(pos); glow.scale.setScalar(glowSize); glow.renderOrder = GLASS_ORDER + 1;
    exterior.add(glow);
    lightRigs[name] = { lens, glow, baseColor: new Color(color) };
  };
  mkLight('navL', nav.L.clone().add(new Vector3(-0.03, 0.0, -0.05)), 0xff1010, 0.30);
  mkLight('navR', nav.R.clone().add(new Vector3(0.03, 0.0, -0.05)), 0x10ff30, 0.30);
  mkLight('navT', nav.tail, 0xfff2d8, 0.22, 0.03);
  mkLight('strobeL', nav.L.clone().add(new Vector3(-0.02, 0.02, 0.22)), 0xffffff, 0.8, 0.03);
  mkLight('strobeR', nav.R.clone().add(new Vector3(0.02, 0.02, 0.22)), 0xffffff, 0.8, 0.03);
  mkLight('beacon', nav.beacon, 0xff2010, 0.55, 0.04);
  mkLight('landing', new Vector3(-1.9, 0.99, -0.83), 0xfff4e0, 0.45, 0.06);
  const landing = new SpotLight(0xfff0d8, 0, 0, 0.28, 0.6, 2);
  landing.position.set(-1.9, 0.95, -0.9);
  landing.target.position.set(-1.0, -4.0, -40);
  landing.castShadow = false;
  group.add(landing, landing.target);
  const lights = { nav: true, strobe: true, beacon: true, landing: true };

  // ---- cockpit
  const cockpit: CockpitRig = buildCockpit({
    plastic, black: plasticDark, fabric, fabricDark, metal, chrome, red, panel: panelMat, carpet, trim: trimMat, glass, knob: plasticDark,
  });
  group.add(cockpit.group);
  const cabinLight = new PointLight(0xffd9a8, 0, 2.2, 2);
  cabinLight.position.set(0, 0.8, 0.2);
  group.add(cabinLight);

  // ---- animation state ---------------------------------------------------------------------------------------------
  let lastTime = -1;
  let propAngle = 0.4;
  let wheelOmega = 0;
  let wheelAngle = 0;
  let noseAngle = 0;
  const comp = { main: 0, mainV: 0, nose: 0, noseV: 0 };
  let wasOnGround = true;
  const fwd = new Vector3(), vel = new Vector3(), quat = new Quaternion();
  const noseQ = new Quaternion();

  function setControls(c: ControlInputs, s: AircraftState) {
    const dt = lastTime < 0 ? 0 : clamp(s.time - lastTime, 0, 0.1);
    lastTime = s.time;
    const T = s.time;

    // control surfaces
    const e = c.elevator;
    const elevAngle = e > 0 ? -e * 0.436 : -e * 0.31;
    hinged.elevatorL.setAngle(elevAngle);
    hinged.elevatorR.setAngle(elevAngle);
    hinged.trimtab.setAngle(c.elevatorTrim * 0.28);
    const a = c.aileron;
    hinged.aileronR.setAngle(a > 0 ? -a * 0.35 : -a * 0.21);
    hinged.aileronL.setAngle(a > 0 ? a * 0.21 : a * 0.35);
    const fl = clamp(s.flapsActual, 0, 1) * 0.70;
    hinged.flapL.setAngle(fl);
    hinged.flapR.setAngle(fl);
    hinged.rudder.setAngle(c.rudder * 0.44);

    // propeller
    const rpm = Math.max(0, s.engineRPM);
    propAngle += (rpm * Math.PI * 2 / 60) * dt;
    prop.group.rotation.z = -propAngle;
    prop.blades.visible = rpm < 1100;
    const discA = smooth(160, 1100, rpm) * 0.66;
    prop.discMat.uniforms.uAlpha.value = discA;
    prop.discMat.uniforms.uPhase.value = propAngle * 0.35;
    prop.discMat.uniforms.uLight.value = 1.0 - 0.985 * renderState.night;
    prop.disc.visible = discA > 0.002;

    // wheels + oleos
    quat.set(s.quaternion.x, s.quaternion.y, s.quaternion.z, s.quaternion.w);
    fwd.set(0, 0, -1).applyQuaternion(quat);
    vel.set(s.velocity.x, s.velocity.y, s.velocity.z);
    const vFwd = vel.dot(fwd);
    if (s.onGround) wheelOmega = vFwd / MAIN_GEAR.wheelR;
    else wheelOmega *= Math.exp(-dt * 0.6);
    wheelAngle -= wheelOmega * dt;
    for (const mnr of gear.mains) mnr.wheel.rotation.x = wheelAngle;
    gear.nose.wheel.rotation.x = wheelAngle * (MAIN_GEAR.wheelR / NOSE_GEAR.wheelR);

    if (s.onGround && !wasOnGround) {
      const sink = Math.max(0, -vel.y);
      comp.mainV += sink * 0.35; comp.noseV += sink * 0.22;
    }
    wasOnGround = s.onGround;
    const sub = Math.max(1, Math.ceil(dt / 0.008));
    const h = dt / sub;
    for (let i = 0; i < sub; i++) {
      const tM = s.onGround ? 0.055 : 0, tN = s.onGround ? 0.045 : 0;
      comp.mainV += (-340 * (comp.main - tM) - 24 * comp.mainV) * h; comp.main += comp.mainV * h;
      comp.noseV += (-300 * (comp.nose - tN) - 22 * comp.noseV) * h; comp.nose += comp.noseV * h;
      comp.main = clamp(comp.main, -0.01, 0.14); comp.nose = clamp(comp.nose, -0.01, 0.12);
    }
    for (const mnr of gear.mains) mnr.assembly.position.y = MAIN_GEAR.y + comp.main;
    gear.nose.lower.position.copy(gear.nose.axis).multiplyScalar(-comp.nose);
    const steerTarget = s.onGround ? c.rudder * 0.45 : 0;
    noseAngle += (steerTarget - noseAngle) * Math.min(1, dt * 10);
    gear.nose.steer.quaternion.copy(noseQ.setFromAxisAngle(gear.nose.axis, noseAngle));

    // lights
    const night = renderState.night;
    const flash = (t: number) => { const p = t % 1.35; return (p < 0.06 || (p > 0.17 && p < 0.23)) ? 1 : 0; };
    const beaconOn = (t: number) => ((t % 1.05) < 0.32 ? 1 : 0);
    const setL = (name: string, on: number, strength: number) => {
      const r = lightRigs[name];
      r.lens.emissiveIntensity = on * strength;
      (r.glow.material as SpriteMaterial).opacity = on * (0.22 + 0.78 * night);
    };
    const navOn = lights.nav ? 1 : 0;
    setL('navL', navOn, 12); setL('navR', navOn, 12); setL('navT', navOn, 12);
    const st = lights.strobe ? flash(T) : 0;
    setL('strobeL', st, 30); setL('strobeR', st, 30);
    setL('beacon', lights.beacon ? beaconOn(T) : 0, 30);
    const landOn = lights.landing ? 1 : 0;
    setL('landing', landOn, 14);
    landing.intensity = landOn * smooth(0.02, 0.25, night) * 2600;
    cabinLight.intensity = night * 0.12;

    // cockpit controls
    for (const y of cockpit.yokes) {
      y.column.position.z = -0.95 + c.elevator * 0.075;
      y.wheel.rotation.z = -c.aileron * 0.95;
    }
    cockpit.throttle.position.z = -0.62 - c.throttle * 0.17;
    cockpit.mixture.position.z = -0.62 - c.mixture * 0.17;
    cockpit.trimWheel.rotation.x = c.elevatorTrim * 1.6;
    cockpit.flapLever.rotation.x = c.flaps * 0.8 - 0.2;
    cockpit.pedals[0].position.z = -1.0 + c.rudder * 0.035;
    cockpit.pedals[1].position.z = -1.0 - c.rudder * 0.035;
    cockpit.pedals[2].position.z = -1.0 + c.rudder * 0.035;
    cockpit.pedals[3].position.z = -1.0 - c.rudder * 0.035;
  }

  group.userData.gearBottomY = GEAR_BOTTOM_Y;
  group.traverse((o) => { const m = o as Mesh; if (m.isMesh) { m.frustumCulled = true; } });

  return {
    id: 'sparrow-gs1',
    views: [],
    screens: {},
    setScreenTexture() { /* analog panel: use setPanelTexture */ },
    setInteriorView() { /* the Sparrow's cabin is always drawn (single hull) */ },
    group,
    cockpitAnchor: cockpit.anchor,
    setControls,
    panelMount: cockpit.panelMount,
    setPanelTexture(tex: Texture) {
      const m = cockpit.panelMount.material as MeshBasicMaterial;
      m.map = tex; m.color.set(0xffffff); m.needsUpdate = true;
    },
    cockpit: cockpit.group,
    lights,
    gearBottomY: GEAR_BOTTOM_Y,
    dispose() {
      group.traverse((o) => { const m = o as Mesh; if (m.isMesh) m.geometry?.dispose(); });
      disposables.forEach((d) => d.dispose());
    },
  };
}

function ensureNormals(g: BufferGeometry): BufferGeometry {
  if (!g.getAttribute('normal')) g.computeVertexNormals();
  return g;
}

export { EYE_POINT };


// ---------------------------------------------------------------------------------------------------------------------
// Airliners: exterior + interior composition
// ---------------------------------------------------------------------------------------------------------------------
function buildAirliner(id: AircraftId): AircraftModel {
  const info = AIRCRAFT_CATALOG[id];
  const group = new Group();
  group.name = info.name;
  let exterior: ExteriorModel;
  try { exterior = buildAirlinerExterior(id); } catch (err) {
    // never let a broken exterior take the whole aircraft (and the cockpit view) down
    console.error('[aircraft] exterior model failed to build, using an empty exterior', err);
    exterior = { group: new Group(), update() {}, views: [], setInteriorView() {}, lights: { nav: [], strobe: [], beacon: [], landing: [] }, dispose() {} };
  }
  const interior = buildAirlinerInterior(id);
  group.add(exterior.group, interior.group);

  // legacy cockpit anchor (the camera rig looks it up by name): captain's eye
  const cockpitAnchor = new Object3D();
  cockpitAnchor.name = 'cockpitAnchor';
  cockpitAnchor.position.set(info.eyePoint.x, info.eyePoint.y, info.eyePoint.z);
  group.add(cockpitAnchor);

  const views: ViewAnchor[] = [...interior.views, ...exterior.views];
  const lights = { nav: true, strobe: true, beacon: true, landing: true };
  const dummyPanel = new Mesh(); dummyPanel.name = 'panelMount'; dummyPanel.visible = false;

  let lastTime = -1;
  let inside = false;
  const gearBottomY = -Math.min(...info.gear.map((g) => g.contact.y), -info.cgHeightAboveGroundM);

  const setInteriorView = (v: boolean) => {
    inside = v;
    exterior.setInteriorView(v);
    interior.group.visible = v;
  };
  setInteriorView(false);

  function setControls(c: ControlInputs, s: AircraftState) {
    const dt = lastTime < 0 ? 0 : clamp(s.time - lastTime, 0, 0.1);
    lastTime = s.time;
    exterior.update(c, s, dt);
    if (inside) interior.update(c, s, dt);
    const L = exterior.lights;
    for (const l of L.nav) l.visible = lights.nav;
    for (const l of L.strobe) l.visible = lights.strobe;
    for (const l of L.beacon) l.visible = lights.beacon;
    for (const l of L.landing) l.visible = lights.landing;
  }

  return {
    id, exterior, interior, views,
    screens: interior.screens,
    setScreenTexture: (name, tex) => interior.setScreenTexture(name, tex),
    setInteriorView,
    group, cockpitAnchor, setControls,
    panelMount: dummyPanel,
    setPanelTexture() { /* airliners: displays are set per screen with setScreenTexture */ },
    cockpit: interior.group,
    lights,
    gearBottomY,
    dispose() { exterior.dispose(); interior.dispose(); },
  };
}

export function buildAircraft(id: AircraftId = DEFAULT_AIRCRAFT): AircraftModel {
  return isAirliner(id) ? buildAirliner(id) : buildSparrow();
}
