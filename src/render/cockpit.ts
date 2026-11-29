/**
 * Cabin interior of the Sparrow GS-1: instrument panel + coaming, glareshield, seats, pedestal with throttle/mixture/trim,
 * yokes, rudder pedals, rear-view mirror, cabin details. Built in the aircraft frame (nose -Z, right +X, up +Y).
 *
 * INSTRUMENT PANEL MOUNT
 *   `panelMount` is a Mesh (PlaneGeometry) with a pre-wired self-lit material. Its size is PANEL_WIDTH_M x PANEL_HEIGHT_M
 *   (0.90 x 0.409 m, aspect PANEL_ASPECT = 2.2). Draw the gauges into a canvas of that aspect (e.g. 1980x900) and assign it:
 *       const tex = new THREE.CanvasTexture(canvas); tex.colorSpace = THREE.SRGBColorSpace;
 *       (model.panelMount.material as THREE.MeshBasicMaterial).map = tex; material.color.set(0xffffff); material.needsUpdate = true;
 *   or call model.setPanelTexture(tex). UV (0,0) = bottom-left as with any THREE.PlaneGeometry (canvas textures are flipY=true).
 *   The material is exposure-compensated so the gauges keep the same on-screen brightness by day and night.
 */
import {
  BoxGeometry, CylinderGeometry, Group, Material, Mesh, MeshBasicMaterial, Object3D, PlaneGeometry, TorusGeometry, SphereGeometry,
} from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries as mg } from './geom';

export const PANEL_WIDTH_M = 0.90;
export const PANEL_HEIGHT_M = 0.409;
/** width / height of the instrument canvas region. */
export const PANEL_ASPECT = PANEL_WIDTH_M / PANEL_HEIGHT_M;

/** Pilot's eye point in aircraft frame (left seat). */
export const EYE_POINT = { x: -0.34, y: 0.53, z: -0.02 };

export interface CockpitRig {
  group: Group;
  anchor: Object3D;
  panelMount: Mesh;
  yokes: { column: Group; wheel: Group }[];
  throttle: Object3D;
  mixture: Object3D;
  trimWheel: Object3D;
  flapLever: Object3D;
  pedals: Object3D[];
}

export function buildCockpit(m: {
  plastic: Material; black: Material; fabric: Material; fabricDark: Material; metal: Material; chrome: Material;
  red: Material; panel: MeshBasicMaterial; carpet: Material; trim: Material; glass: Material; knob: Material;
}): CockpitRig {
  const group = new Group();
  group.name = 'cockpit';
  const add = (mesh: Mesh, receive = true, cast = true) => { mesh.castShadow = cast; mesh.receiveShadow = receive; group.add(mesh); return mesh; };

  // ---- eye point anchor
  const anchor = new Object3D();
  anchor.name = 'cockpitAnchor';
  anchor.position.set(EYE_POINT.x, EYE_POINT.y, EYE_POINT.z);
  group.add(anchor);

  // ---- floor / carpet and sills
  add(new Mesh(new BoxGeometry(1.2, 0.03, 2.6), m.carpet)).position.set(0, -0.645, 0.15);
  add(new Mesh(new BoxGeometry(1.2, 0.03, 0.7), m.carpet)).position.set(0, -0.64, -1.0);

  // ---- instrument panel (face tilted ~11 deg so it looks up at the pilot)
  const panelGroup = new Group();
  panelGroup.position.set(0, 0.22, -1.02);
  panelGroup.rotation.x = -0.19;
  group.add(panelGroup);
  const plate = new Mesh(new RoundedBoxGeometry(1.26, 0.46, 0.04, 3, 0.012), m.plastic);
  plate.castShadow = true; plate.receiveShadow = true;
  panelGroup.add(plate);
  const panelMount = new Mesh(new PlaneGeometry(PANEL_WIDTH_M, PANEL_HEIGHT_M), m.panel);
  panelMount.name = 'panelMount';
  panelMount.position.set(-0.10, 0.015, 0.0215);
  panelGroup.add(panelMount);
  // copilot-side blank-off panel details: switch row + breakers + radio stack frame to the right of the mount
  const sw = [];
  for (let i = 0; i < 9; i++) {
    const s = new BoxGeometry(0.016, 0.03, 0.02); s.translate(-0.55 + i * 0.045, -0.2, 0.03); sw.push(s);
    const b = new CylinderGeometry(0.008, 0.008, 0.025, 8); b.rotateX(Math.PI / 2); b.translate(0.33 + (i % 5) * 0.045, -0.2 + Math.floor(i / 5) * 0.045, 0.03); sw.push(b);
  }
  const swMesh = new Mesh(mg(sw.map((g) => { const n = g.toNonIndexed(); n.computeVertexNormals(); const idx = Array.from({ length: n.getAttribute('position').count }, (_, i) => i); n.setIndex(idx); return n; })), m.black);
  swMesh.castShadow = false; panelGroup.add(swMesh);
  // bezel around the mount
  const bezel = new Mesh(new RoundedBoxGeometry(PANEL_WIDTH_M + 0.03, PANEL_HEIGHT_M + 0.03, 0.012, 2, 0.004), m.black);
  bezel.position.set(-0.10, 0.015, 0.011);
  panelGroup.add(bezel);

  // ---- coaming / glareshield: dark padded top over the panel, sloped into the cowl line
  const glare = new Mesh(new RoundedBoxGeometry(1.30, 0.07, 0.40, 3, 0.03), m.black);
  glare.position.set(0, 0.445, -1.04);
  glare.rotation.x = 0.05;
  add(glare);
  // lower knee panel and side consoles
  add(new Mesh(new BoxGeometry(1.26, 0.40, 0.04), m.plastic)).position.set(0, -0.22, -0.97);
  for (const sx of [-1, 1]) add(new Mesh(new BoxGeometry(0.04, 0.5, 0.8), m.plastic)).position.set(sx * 0.54, -0.35, -0.62);

  // ---- centre pedestal with throttle / mixture / trim
  const ped = add(new Mesh(new RoundedBoxGeometry(0.22, 0.34, 0.86, 3, 0.03), m.plastic));
  ped.position.set(0, -0.47, -0.55);
  const slotMat = m.black;
  add(new Mesh(new BoxGeometry(0.15, 0.006, 0.25), slotMat), false, false).position.set(0, -0.298, -0.80);
  const throttle = new Group();
  throttle.position.set(0.035, -0.30, -0.70);
  const thShaft = new Mesh(new CylinderGeometry(0.008, 0.008, 0.07, 8), m.metal); thShaft.position.y = 0.035; throttle.add(thShaft);
  const thKnob = new Mesh(new SphereGeometry(0.024, 14, 10), m.black); thKnob.position.y = 0.085; thKnob.scale.set(1, 1.2, 1); throttle.add(thKnob);
  group.add(throttle);
  const mixture = new Group();
  mixture.position.set(-0.035, -0.30, -0.70);
  const mxShaft = new Mesh(new CylinderGeometry(0.007, 0.007, 0.06, 8), m.metal); mxShaft.position.y = 0.03; mixture.add(mxShaft);
  const mxKnob = new Mesh(new CylinderGeometry(0.02, 0.02, 0.03, 14), m.red); mxKnob.position.y = 0.075; mixture.add(mxKnob);
  group.add(mixture);
  const trimWheel = new Group();
  trimWheel.position.set(0.0, -0.40, -0.42);
  const tw = new Mesh(new CylinderGeometry(0.055, 0.055, 0.03, 20), m.black); tw.rotation.z = Math.PI / 2; trimWheel.add(tw);
  const twMark = new Mesh(new BoxGeometry(0.032, 0.012, 0.012), m.chrome); twMark.position.set(0, 0.052, 0); trimWheel.add(twMark);
  group.add(trimWheel);
  const flapLever = new Group();
  flapLever.position.set(0.0, -0.31, -0.30);
  const fl = new Mesh(new BoxGeometry(0.014, 0.08, 0.014), m.metal); fl.position.y = 0.04; flapLever.add(fl);
  const flk = new Mesh(new SphereGeometry(0.016, 10, 8), m.black); flk.position.y = 0.085; flapLever.add(flk);
  group.add(flapLever);

  // ---- yokes (pilot left, copilot right): column slides fore/aft with elevator, wheel rotates with ailerons
  const yokes: CockpitRig['yokes'] = [];
  for (const x of [-0.34, 0.34]) {
    const column = new Group();
    column.position.set(x, 0.06, -0.95);
    group.add(column);
    const shaft = new Mesh(new CylinderGeometry(0.02, 0.02, 0.36, 12), m.chrome);
    shaft.rotation.x = Math.PI / 2; shaft.position.z = 0.18; shaft.castShadow = true; column.add(shaft);
    const boot = new Mesh(new CylinderGeometry(0.035, 0.03, 0.08, 12), m.black); boot.rotation.x = Math.PI / 2; boot.position.z = 0.02; column.add(boot);
    const wheel = new Group();
    wheel.position.z = 0.37;
    const ring = new Mesh(new TorusGeometry(0.115, 0.014, 10, 32), m.black);
    ring.scale.set(1.25, 0.9, 1);
    ring.castShadow = true; wheel.add(ring);
    const hub = new Mesh(new CylinderGeometry(0.04, 0.045, 0.04, 14), m.plastic); hub.rotation.x = Math.PI / 2; wheel.add(hub);
    const spoke = new Mesh(new BoxGeometry(0.2, 0.026, 0.02), m.black); wheel.add(spoke);
    const horn = new Mesh(new BoxGeometry(0.02, 0.16, 0.02), m.black); horn.position.y = -0.07; wheel.add(horn);
    column.add(wheel);
    yokes.push({ column, wheel });
  }

  // ---- rudder pedals
  const pedals: Object3D[] = [];
  for (const x of [-0.46, -0.22, 0.22, 0.46]) {
    const p = new Group();
    p.position.set(x, -0.50, -1.0);
    const plate2 = new Mesh(new RoundedBoxGeometry(0.1, 0.12, 0.014, 2, 0.004), m.metal);
    plate2.rotation.x = -0.45; plate2.castShadow = true; p.add(plate2);
    const arm = new Mesh(new CylinderGeometry(0.008, 0.008, 0.3, 6), m.metal); arm.rotation.x = Math.PI / 2 - 0.3; arm.position.set(0, 0.05, -0.12); p.add(arm);
    group.add(p);
    pedals.push(p);
  }

  // ---- seats: front pair, rear bench
  const seat = (x: number, z: number, wide: number, tall: number) => {
    const g = new Group();
    g.position.set(x, 0, z);
    const base = new Mesh(new RoundedBoxGeometry(wide, 0.13, 0.50, 4, 0.045), m.fabric);
    base.position.set(0, -0.37, 0.0); base.castShadow = true; base.receiveShadow = true; g.add(base);
    const frame = new Mesh(new BoxGeometry(wide * 0.9, 0.22, 0.4), m.fabricDark);
    frame.position.set(0, -0.52, 0.0); g.add(frame);
    const back = new Mesh(new RoundedBoxGeometry(wide, tall, 0.12, 4, 0.05), m.fabric);
    back.position.set(0, -0.26 + tall / 2, 0.25); back.rotation.x = -0.18; back.castShadow = true; back.receiveShadow = true; g.add(back);
    const head = new Mesh(new RoundedBoxGeometry(wide * 0.62, 0.17, 0.09, 3, 0.04), m.fabric);
    head.position.set(0, -0.26 + tall + 0.08, 0.31); head.rotation.x = -0.18; head.castShadow = true; g.add(head);
    group.add(g);
  };
  seat(-0.34, -0.06, 0.46, 0.50);
  seat(0.34, -0.06, 0.46, 0.50);
  seat(0, 0.78, 1.18, 0.46);

  // ---- rear baggage shelf + cabin details
  add(new Mesh(new BoxGeometry(1.0, 0.04, 0.5), m.carpet)).position.set(0, -0.2, 1.55);
  // rear-view mirror on a stalk, windscreen top centre
  const mirrorG = new Group();
  mirrorG.position.set(0, 0.88, -0.66);
  const stalk = new Mesh(new CylinderGeometry(0.006, 0.006, 0.09, 6), m.metal); stalk.position.y = 0.045; mirrorG.add(stalk);
  const mirror = new Mesh(new RoundedBoxGeometry(0.17, 0.05, 0.016, 2, 0.006), m.black);
  mirror.position.set(0, -0.03, 0.02); mirrorG.add(mirror);
  const mirrorGlass = new Mesh(new PlaneGeometry(0.15, 0.036), m.chrome);
  mirrorGlass.position.set(0, -0.03, 0.0285); mirrorGlass.rotation.y = 0.0; mirrorG.add(mirrorGlass);
  mirrorG.rotation.x = -0.1;
  group.add(mirrorG);
  // overhead console / map light strip
  add(new Mesh(new RoundedBoxGeometry(0.28, 0.035, 0.5, 2, 0.01), m.black)).position.set(0, 0.93, 0.15);
  // door handles + armrests
  for (const sx of [-1, 1]) {
    add(new Mesh(new RoundedBoxGeometry(0.03, 0.03, 0.2, 2, 0.008), m.black)).position.set(sx * 0.63, 0.12, -0.05);
    add(new Mesh(new RoundedBoxGeometry(0.06, 0.05, 0.4, 2, 0.015), m.fabricDark)).position.set(sx * 0.62, 0.02, 0.0);
  }
  return { group, anchor, panelMount, yokes, throttle, mixture, trimWheel, flapLever, pedals };
}
