/**
 * Exterior lighting: navigation (red / green / white), double-flash strobes, red beacons, landing / taxi / runway-turnoff spots
 * with visible additive cones, logo + wing-illumination lenses. Lens meshes are merged per colour; all flares are ONE
 * instanced billboard draw; cones are ONE merged mesh with a per-vertex intensity attribute.
 */
import {
  BufferAttribute, BufferGeometry, CylinderGeometry, Group, InstancedBufferAttribute, InstancedMesh, Light, Matrix4, Mesh, PlaneGeometry, PointLight,
  Quaternion, SpotLight, Vector3, Float32BufferAttribute, Color, InstancedBufferGeometry, ShaderMaterial,
} from 'three';
import { createConeMaterial, createGlowMaterial, createLensMaterial } from './materials';
import { beaconOn, strobeOn, type LightLogic } from './kin';
import { cylBetween, mergeG, std } from './util';
import type { Spec } from './spec';
import type { WingRig } from './wing';
import type { Hull } from './fuselage';
import type { LegRig } from './gear';

interface Flare { pos: Vector3; color: Color; size: number; group: 'navL' | 'navR' | 'navT' | 'strobe' | 'beacon' | 'landing' | 'taxi' | 'turnoff' | 'logo' | 'wing' }
interface ConeDef { apex: Vector3; dir: Vector3; len: number; halfDeg: number; color: Color; group: 'landing' | 'taxi' | 'turnoff' | 'logo'; parent?: 'nose' }

export interface LightRig {
  group: Group;
  lights: { nav: Light[]; strobe: Light[]; beacon: Light[]; landing: Light[] };
  update(l: LightLogic, t: number, night: number, gear: number, steerAngle: number): void;
  dispose(): void;
}

export function buildLights(spec: Spec, wing: WingRig, hull: Hull, noseLeg: LegRig | null): LightRig {
  const group = new Group(); group.name = 'exterior-lights';
  const A = wing.anchors;
  const R = hull.R;
  const L = hull.L;
  const flares: Flare[] = [];
  const white = new Color(1.0, 0.95, 0.85), red = new Color(1, 0.05, 0.02), green = new Color(0.05, 1, 0.2), cool = new Color(0.9, 0.95, 1);
  const lensGeo = (p: Vector3, r: number, sx = 1, sy = 1, sz = 1) => { const g = new CylinderGeometry(r, r * 1.1, r * 0.7, 10); g.rotateX(Math.PI / 2); g.scale(sx, sy, sz); g.translate(p.x, p.y, p.z); return std(g); };
  const lens: Record<string, BufferGeometry[]> = { navL: [], navR: [], navT: [], strobe: [], beacon: [], landing: [], logo: [] };
  const add = (g: Flare['group'], p: Vector3, color: Color, size: number, lensKey: string, r = 0.045) => {
    flares.push({ pos: p.clone(), color, size, group: g });
    lens[lensKey].push(lensGeo(p, r));
  };
  const wl = !!spec.wing.winglet;
  add('navL', A.tipLeft.clone().add(new Vector3(wl ? -0.04 : -0.02, 0, -0.05)), red, 0.7, 'navL', 0.05);
  add('navR', A.tipRight.clone().add(new Vector3(wl ? 0.04 : 0.02, 0, -0.05)), green, 0.7, 'navR', 0.05);
  add('navT', A.tailNav.clone().add(new Vector3(0, 0, 0.05)), white, 0.55, 'navT', 0.04);
  add('strobe', A.strobeLeft.clone().add(new Vector3(0, 0, 0.1)), cool, 1.5, 'strobe', 0.04);
  add('strobe', A.strobeRight.clone().add(new Vector3(0, 0, 0.1)), cool, 1.5, 'strobe', 0.04);
  add('strobe', A.tailNav.clone().add(new Vector3(0, -0.12, 0.12)), cool, 1.3, 'strobe', 0.035);
  const topS = L * 0.40, topP = hull.v3(topS, 0, 0.14);
  const botP = hull.v3(L * 0.56, Math.PI, 0.1);
  add('beacon', topP, red, 1.0, 'beacon', 0.1);
  add('beacon', botP, red, 1.0, 'beacon', 0.1);
  // landing lights (wing roots), runway turnoff (fairing sides), logo (stab roots), wing illumination (fuselage sides)
  const lanL = A.rootLandingL.clone().add(new Vector3(0, -0.02, -0.06)), lanR = A.rootLandingR.clone().add(new Vector3(0, -0.02, -0.06));
  add('landing', lanL, white, 1.8, 'landing', 0.12);
  add('landing', lanR, white, 1.8, 'landing', 0.12);
  const toL = hull.v3(spec.wing.stations[0].sLE - 0.6, 1.9, 0.05), toR = hull.v3(spec.wing.stations[0].sLE - 0.6, -1.9, 0.05);
  add('turnoff', toL.clone().setX(-toL.x), white, 1.0, 'landing', 0.07);
  add('turnoff', toR.clone().setX(-toR.x), white, 1.0, 'landing', 0.07);
  void toL; void toR;
  const winL = hull.v3(spec.wing.stations[0].sLE - 1.3, 1.45, 0.02), winR = hull.v3(spec.wing.stations[0].sLE - 1.3, -1.45, 0.02);
  add('wing', winL.clone().setX(-winL.x), white, 0.8, 'landing', 0.05);
  add('wing', winR.clone().setX(-winR.x), white, 0.8, 'landing', 0.05);
  // logo lights on the stab roots
  const stabRoot = A.stabRoot;
  add('logo', new Vector3(stabRoot.x + 0.1, stabRoot.y + 0.12, stabRoot.z + 0.2), cool, 0.7, 'logo', 0.05);
  add('logo', new Vector3(-stabRoot.x - 0.1, stabRoot.y + 0.12, stabRoot.z + 0.2), cool, 0.7, 'logo', 0.05);

  const lensMats: Record<string, ShaderMaterial | any> = {
    navL: createLensMaterial(0xff1a10), navR: createLensMaterial(0x10ff40), navT: createLensMaterial(0xfff4e0),
    strobe: createLensMaterial(0xf0f6ff), beacon: createLensMaterial(0xff2010), landing: createLensMaterial(0xfff0d8), logo: createLensMaterial(0xe8f0ff),
  };
  for (const k of Object.keys(lens)) {
    if (!lens[k].length) continue;
    const mesh = new Mesh(mergeG(lens[k]), lensMats[k]); mesh.name = `lens-${k}`; mesh.castShadow = false;
    group.add(mesh);
  }

  // nose-gear taxi light + lens (parented to the steering group so it follows the nose wheel)
  let taxiParent: Group | null = null;
  let taxiLens: Mesh | null = null;
  const taxiMat = createLensMaterial(0xfff0d8);
  const noseFlareIdx = flares.length;
  if (noseLeg) {
    taxiParent = noseLeg.steer ?? noseLeg.root;
    const lensM = new Mesh(lensGeo(new Vector3(0, -noseLeg.axleDist * 0.42, -0.12), 0.055), taxiMat);
    taxiParent.add(lensM); taxiLens = lensM;
    flares.push({ pos: new Vector3(), color: white, size: 1.1, group: 'taxi' });
  }

  // ---- flare instances
  const nF = flares.length;
  const geo = new InstancedBufferGeometry();
  const quad = new PlaneGeometry(1, 1);
  geo.index = quad.index; geo.setAttribute('position', quad.getAttribute('position'));
  const aPos = new Float32Array(nF * 3), aCol = new Float32Array(nF * 3), aSize = new Float32Array(nF), aI = new Float32Array(nF);
  flares.forEach((f, i) => { aPos.set([f.pos.x, f.pos.y, f.pos.z], i * 3); aCol.set([f.color.r, f.color.g, f.color.b], i * 3); aSize[i] = f.size; });
  geo.setAttribute('aPos', new InstancedBufferAttribute(aPos, 3));
  geo.setAttribute('aColor', new InstancedBufferAttribute(aCol, 3));
  geo.setAttribute('aSize', new InstancedBufferAttribute(aSize, 1));
  const aIAttr = new InstancedBufferAttribute(aI, 1); aIAttr.setUsage(35048);
  geo.setAttribute('aI', aIAttr);
  geo.instanceCount = nF;
  const glowMat = createGlowMaterial();
  const glow = new Mesh(geo, glowMat); glow.frustumCulled = false; glow.renderOrder = 22; glow.name = 'light-flares';
  glow.userData.noBounds = true;
  group.add(glow);

  // ---- cones
  const cones: ConeDef[] = [];
  const dirFwdDown = (yawDeg: number, pitchDeg: number) => {
    const y = (yawDeg * Math.PI) / 180, p = (pitchDeg * Math.PI) / 180;
    return new Vector3(Math.sin(y) * Math.cos(p), -Math.sin(p), -Math.cos(y) * Math.cos(p)).normalize();
  };
  cones.push({ apex: lanL, dir: dirFwdDown(-2.5, 6), len: 150, halfDeg: 6.5, color: white, group: 'landing' });
  cones.push({ apex: lanR, dir: dirFwdDown(2.5, 6), len: 150, halfDeg: 6.5, color: white, group: 'landing' });
  cones.push({ apex: toL.clone().setX(-toL.x), dir: dirFwdDown(-38, 10), len: 55, halfDeg: 12, color: white, group: 'turnoff' });
  cones.push({ apex: toR.clone().setX(-toR.x), dir: dirFwdDown(38, 10), len: 55, halfDeg: 12, color: white, group: 'turnoff' });
  const conePos: number[] = [], coneNor: number[] = [], coneAlong: number[] = [], coneCol: number[] = [], coneI: number[] = [], coneIdx: number[] = [];
  const coneRanges: Record<string, [number, number][]> = { landing: [], taxi: [], turnoff: [], logo: [] };
  const addCone = (c: ConeDef, into?: { pos: number[]; nor: number[]; along: number[]; col: number[]; I: number[]; idx: number[]; ranges: [number, number][] }) => {
    const tgt = into ?? { pos: conePos, nor: coneNor, along: coneAlong, col: coneCol, I: coneI, idx: coneIdx, ranges: coneRanges[c.group] };
    const g = new CylinderGeometry(0.0, Math.tan((c.halfDeg * Math.PI) / 180) * c.len, c.len, 18, 6, true);
    // apex at +Y -> flip so the apex is at the light and the opening points along dir
    g.translate(0, -c.len / 2, 0);                     // apex at origin, opening towards -Y
    const q = new Quaternion().setFromUnitVectors(new Vector3(0, -1, 0), c.dir);
    g.applyMatrix4(new Matrix4().compose(c.apex, q, new Vector3(1, 1, 1)));
    const p = g.getAttribute('position'), n = g.getAttribute('normal');
    const base = tgt.pos.length / 3;
    const start = tgt.I.length;
    for (let i = 0; i < p.count; i++) {
      tgt.pos.push(p.getX(i), p.getY(i), p.getZ(i)); tgt.nor.push(n.getX(i), n.getY(i), n.getZ(i));
      const al = new Vector3(p.getX(i), p.getY(i), p.getZ(i)).sub(c.apex).length() / c.len;
      tgt.along.push(Math.min(1, al)); tgt.col.push(c.color.r, c.color.g, c.color.b); tgt.I.push(0);
    }
    const ix = g.index!;
    for (let i = 0; i < ix.count; i++) tgt.idx.push(ix.getX(i) + base);
    tgt.ranges.push([start, tgt.I.length]);
  };
  cones.forEach((c) => addCone(c));
  // logo-light washes (very faint, towards the fin)
  const finMid = A.finMidLE;
  for (const sx of [-1, 1]) {
    const apex = new Vector3(sx * (stabRoot.x + 0.1), stabRoot.y + 0.12, stabRoot.z + 0.2);
    const target = new Vector3(0, finMid.y + (A.finTop.y - finMid.y) * 0.3, finMid.z + 1.0);
    addCone({ apex, dir: target.clone().sub(apex).normalize(), len: Math.min(14, target.distanceTo(apex) * 1.2), halfDeg: 14, color: cool, group: 'logo' });
  }
  const coneGeo = new BufferGeometry();
  coneGeo.setAttribute('position', new Float32BufferAttribute(conePos, 3));
  coneGeo.setAttribute('normal', new Float32BufferAttribute(coneNor, 3));
  coneGeo.setAttribute('aAlong', new Float32BufferAttribute(coneAlong, 1));
  coneGeo.setAttribute('aCol', new Float32BufferAttribute(coneCol, 3));
  const coneIAttr = new Float32BufferAttribute(coneI, 1); coneIAttr.setUsage(35048);
  coneGeo.setAttribute('aI', coneIAttr);
  coneGeo.setIndex(coneIdx);
  const coneMat = createConeMaterial();
  const coneMesh = new Mesh(coneGeo, coneMat); coneMesh.frustumCulled = false; coneMesh.renderOrder = 19; coneMesh.name = 'light-cones'; coneMesh.userData.noBounds = true;
  group.add(coneMesh);
  // taxi cone (parented to the steering group)
  let taxiCone: Mesh | null = null;
  let taxiConeI: BufferAttribute | null = null;
  if (taxiParent && noseLeg) {
    const tp = { pos: [] as number[], nor: [] as number[], along: [] as number[], col: [] as number[], I: [] as number[], idx: [] as number[], ranges: [] as [number, number][] };
    addCone({ apex: new Vector3(0, -noseLeg.axleDist * 0.42, -0.12), dir: dirFwdDown(0, 9), len: 70, halfDeg: 11, color: white, group: 'taxi' }, tp);
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(tp.pos, 3)); g.setAttribute('normal', new Float32BufferAttribute(tp.nor, 3));
    g.setAttribute('aAlong', new Float32BufferAttribute(tp.along, 1)); g.setAttribute('aCol', new Float32BufferAttribute(tp.col, 3));
    taxiConeI = new Float32BufferAttribute(tp.I, 1); taxiConeI.setUsage(35048);
    g.setAttribute('aI', taxiConeI); g.setIndex(tp.idx);
    taxiCone = new Mesh(g, coneMat); taxiCone.frustumCulled = false; taxiCone.renderOrder = 19; taxiCone.userData.noBounds = true; taxiCone.name = 'taxi-cone';
    taxiParent.add(taxiCone);
  }

  // ---- real lights (counted only when visible; toggled by night to keep the day-time shader count low)
  const mkPoint = (p: Vector3, color: number, dist: number) => { const l = new PointLight(color, 0, dist, 2); l.position.copy(p); l.visible = false; group.add(l); return l; };
  const nav = [mkPoint(A.tipLeft, 0xff2010, 16), mkPoint(A.tipRight, 0x20ff40, 16), mkPoint(A.tailNav, 0xfff0e0, 10)];
  const strobe = [mkPoint(A.strobeLeft, 0xffffff, 26), mkPoint(A.strobeRight, 0xffffff, 26)];
  const beacon = [mkPoint(topP.clone().add(new Vector3(0, 0.3, 0)), 0xff2010, 16)];
  const spot = (p: Vector3, tgt: Vector3, angle: number, dist: number) => {
    const s = new SpotLight(0xfff0d8, 0, dist, angle, 0.5, 2); s.position.copy(p); s.target.position.copy(tgt); s.castShadow = false; s.visible = false;
    group.add(s, s.target); return s;
  };
  const landing = [spot(lanL, lanL.clone().add(dirFwdDown(-2.5, 6).multiplyScalar(60)), 0.20, 220), spot(lanR, lanR.clone().add(dirFwdDown(2.5, 6).multiplyScalar(60)), 0.20, 220)];
  let taxiSpot: SpotLight | null = null;
  if (taxiParent && noseLeg) {
    taxiSpot = new SpotLight(0xfff0d8, 0, 120, 0.3, 0.6, 2);
    taxiSpot.position.set(0, -noseLeg.axleDist * 0.42, -0.12);
    taxiSpot.target.position.copy(taxiSpot.position).addScaledVector(dirFwdDown(0, 8), 40);
    taxiSpot.visible = false;
    taxiParent.add(taxiSpot, taxiSpot.target);
    landing.push(taxiSpot);
  }

  const setRange = (arr: [number, number][], I: number, attr: BufferAttribute) => {
    for (const [a, b] of arr) for (let i = a; i < b; i++) attr.setX(i, I);
    attr.needsUpdate = true;
  };
  const gi = (g: Flare['group']) => flares.map((f, i) => (f.group === g ? i : -1)).filter((i) => i >= 0);
  const idx = { navL: gi('navL'), navR: gi('navR'), navT: gi('navT'), strobe: gi('strobe'), beacon: gi('beacon'), landing: gi('landing'), taxi: gi('taxi'), turnoff: gi('turnoff'), logo: gi('logo'), wing: gi('wing') };
  void noseFlareIdx;
  const setFlare = (name: keyof typeof idx, v: number) => { for (const i of idx[name]) aIAttr.setX(i, v); };

  function update(l: LightLogic, t: number, night: number, gear: number, steerAngle: number) {
    const dayK = 0.22 + 0.78 * night;
    const navI = l.nav ? 1 : 0;
    const st = l.strobe ? strobeOn(t) : 0;
    const bc = l.beacon ? beaconOn(t) : 0;
    const ln = l.landing ? 1 : 0, tx = l.taxi ? 1 : 0, to = l.turnoff ? 1 : 0, lg = l.logo ? 1 : 0, wi = l.wing ? 1 : 0;
    lensMats.navL.emissiveIntensity = navI * 9; lensMats.navR.emissiveIntensity = navI * 9; lensMats.navT.emissiveIntensity = navI * 8;
    lensMats.strobe.emissiveIntensity = st * 30; lensMats.beacon.emissiveIntensity = bc * 22;
    lensMats.landing.emissiveIntensity = Math.max(ln, to, wi) * 12; lensMats.logo.emissiveIntensity = lg * 6;
    taxiMat.emissiveIntensity = tx * 12;
    setFlare('navL', navI * dayK * 0.9); setFlare('navR', navI * dayK * 0.9); setFlare('navT', navI * dayK * 0.7);
    setFlare('strobe', st * (0.5 + 0.9 * night)); setFlare('beacon', bc * dayK * 1.1);
    setFlare('landing', ln * dayK * 1.0); setFlare('taxi', tx * dayK * 0.8); setFlare('turnoff', to * dayK * 0.5);
    setFlare('logo', lg * dayK * 0.35); setFlare('wing', wi * dayK * 0.35);
    aIAttr.needsUpdate = true;
    const nf = Math.min(1, night * 3);
    // cones (visible mostly in the dark; a whisper by day)
    const cI = (v: number) => v * (0.06 + 0.94 * nf);
    setRange(coneRanges.landing, cI(ln), coneIAttr); setRange(coneRanges.turnoff, cI(to * 0.8), coneIAttr); setRange(coneRanges.logo, cI(lg * 0.25 * nf), coneIAttr);
    if (taxiConeI && taxiCone) setRange([[0, taxiConeI.count]], cI(tx), taxiConeI);
    // real lights
    const nightOn = night > 0.1;
    nav.forEach((p) => { p.visible = nightOn && !!navI; p.intensity = navI * 18; });
    strobe.forEach((p) => { p.visible = nightOn && !!l.strobe; p.intensity = st * 900; });
    beacon.forEach((p) => { p.visible = nightOn && !!l.beacon; p.intensity = bc * 260; });
    landing.forEach((p, i) => {
      const on = i < 2 ? ln : tx;
      p.visible = nightOn && !!on;
      p.intensity = on * (i < 2 ? 9000 : 4000) * Math.min(1, night * 2.5);
    });
    void gear; void steerAngle; void taxiLens;
  }
  return {
    group, lights: { nav, strobe, beacon, landing }, update,
    dispose() { geo.dispose(); coneGeo.dispose(); glowMat.dispose(); coneMat.dispose(); },
  };
}
void cylBetween; void InstancedMesh;
