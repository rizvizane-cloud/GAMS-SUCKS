/**
 * Engines: high-bypass turbofan nacelles (inlet lip, spiral spinner, real fan blades, exit guide vanes, core cowl + plug,
 * translating-sleeve thrust reverser with visible cascades, pylon) and turboprop nacelles (intake scoop, exhaust stacks,
 * six-blade scimitar propeller + spinner). Fan / prop blur discs blend in by speed.
 */
import {
  BufferAttribute, BufferGeometry, ExtrudeGeometry, Group, Material, Matrix4, Mesh, Shape, Vector3,
} from 'three';
import { airfoilLoop } from '../../geom';
import { createDiscMaterial } from './materials';
import type { Spec } from './spec';
import { D2R, KIND, boxG, clamp, cylBetween, discZ, grid, lerp, mergeG, paint, pwl, revolveZ, smooth, std, type V3 } from './util';

export interface EngineMats { paint: Material; liner: Material; hot: Material; metal: Material; dark: Material; plastic: Material }

export interface EngineRig {
  index: number;
  group: Group;                 // placed at the engine centre
  spin: Group;                  // rotating fan / prop assembly
  blades: Mesh; spinner: Mesh; disc: Mesh;
  sleeve: Mesh | null; sleeveRest: Vector3;
  discMat: ReturnType<typeof createDiscMaterial>;
  kind: 'turbofan' | 'turboprop';
  angle: number;
}
export interface EngineSet {
  statics: Mesh[];            // merged both engines
  engines: EngineRig[];
  nacelleTopY: (t: number) => number;
}

function indexed(g: BufferGeometry): BufferGeometry {
  if (g.index) return g;
  const n = g.getAttribute('position').count;
  const idx = new Uint32Array(n); for (let i = 0; i < n; i++) idx[i] = i;
  g.setIndex(new BufferAttribute(idx, 1));
  if (!g.getAttribute('uv')) g.setAttribute('uv', new BufferAttribute(new Float32Array(n * 2), 2));
  return g;
}

function bladeGeometry(r0: number, r1: number, cRoot: number, cTip: number, staggerRoot: number, staggerTip: number, sweep: number, thick: number, nSpan = 9, nChord = 7, bow = 0, chordFn?: (t: number) => number): BufferGeometry {
  const loop = airfoilLoop(nChord, 0.035, 0.4, thick);
  const n = loop.length;
  return grid(n - 1, nSpan, (i, j) => {
    const t = j / nSpan;
    const r = lerp(r0, r1, t);
    const c = chordFn ? chordFn(t) : lerp(cRoot, cTip, Math.pow(t, 0.9)) * (1 - 0.35 * t * t * t);
    const phi = lerp(staggerRoot, staggerTip, Math.pow(t, 0.85));
    const q = loop[i];
    const xa = (q.x - 0.45) * c, ya = q.y * c;
    const sp = sweep * t * t;
    const sn = Math.sin(phi), cs = Math.cos(phi);
    const tang = xa * sn + ya * cs;
    const axial = xa * cs - ya * sn + sp + bow * t * t;
    return [tang, r, axial] as V3;
  });
}

function rotCopy(g: BufferGeometry, ang: number): BufferGeometry {
  const c = g.clone();
  c.applyMatrix4(new Matrix4().makeRotationZ(ang));
  return c;
}

export function buildEngines(spec: Spec, m: EngineMats, wingSurface: (x: number, xc: number, upper: boolean) => Vector3, wingFrameChord: (x: number) => number): EngineSet {
  const N = spec.nac;
  const engines: EngineRig[] = [];
  const staticPaint: BufferGeometry[] = [], staticLiner: BufferGeometry[] = [], staticHot: BufferGeometry[] = [], staticMetal: BufferGeometry[] = [], staticDark: BufferGeometry[] = [];
  let topFn: (t: number) => number = () => 0;

  spec.info.enginePos.forEach((pos, ei) => {
    const P = new Vector3(pos.x, pos.y, pos.z);
    const side = Math.sign(pos.x) || 1;
    const group = new Group(); group.name = `engine-${ei}`; group.position.copy(P);
    const mv = (g: BufferGeometry) => g.translate(P.x, P.y, P.z);

    if (N.kind === 'turbofan') {
      const Ln = N.length, z0 = N.lipZ, rI = N.rInlet, rM = N.rMax;
      const zOf = (t: number) => z0 + Ln * t;
      const ro = (t: number) => pwl([[0, rI + 0.06], [0.03, rI + 0.11], [0.10, rM * 0.975], [0.20, rM], [0.52, rM * 0.99], [0.68, rM * 0.93], [0.78, rM * 0.84], [0.84, rM * 0.80]], t);
      topFn = (t) => ro(t);
      const tSplit = 0.54, tEnd = 0.84, tFace = 0.19;
      const lipR = (ro(0.03) - rI) * 0.5;
      // lip arc (front-most half circle) centred at (zOf(0.03)... ) -> uses explicit geometry
      const zLipC = zOf(0) + lipR;
      const rLipC = rI + lipR;
      const arcOuter: [number, number][] = [], arcInner: [number, number][] = [];
      for (let i = 0; i <= 8; i++) { const a = (i / 8) * (Math.PI / 2); arcOuter.push([zLipC - Math.sin(a) * lipR, rLipC + Math.cos(a) * lipR]); }
      for (let i = 0; i <= 8; i++) { const a = (i / 8) * (Math.PI / 2); arcInner.push([zLipC - Math.cos(a) * lipR, rLipC - Math.sin(a) * lipR]); }
      // outer fixed cowl: from the lip crest aft to the split
      const outerProf: [number, number][] = [];
      outerProf.push(...arcOuter.slice(2).reverse().reverse().map((p) => p));
      // arcOuter runs from the crest (top) toward the front; start at front, go over the crest, then aft
      const outerProfFinal: [number, number][] = [arcOuter[arcOuter.length - 1], ...arcOuter.slice(0, -1).reverse()];
      for (let i = 1; i <= 24; i++) { const t = 0.03 + ((tSplit - 0.03) * i) / 24; outerProfFinal.push([zOf(t), ro(t)]); }
      const outerG = revolveZ(outerProfFinal, 48);
      outerG.userData = {};
      // uv.y = axial fraction for the livery lip ring
      const uvA = outerG.getAttribute('uv');
      const zMin = zOf(0), zMax = zOf(tSplit);
      const posA = outerG.getAttribute('position');
      for (let i = 0; i < uvA.count; i++) uvA.setY(i, (posA.getZ(i) - zMin) / (zOf(0.84) - zMin));
      paint(outerG, KIND.NACELLE);
      void zMax;
      // inner duct (dark): from the lip inner arc aft to the split
      const innerProf: [number, number][] = [arcInner[arcInner.length - 1], ...arcInner.slice(0, -1).reverse()].reverse();
      const ductProf: [number, number][] = [...arcInner.slice().reverse()];
      void innerProf;
      for (let i = 1; i <= 10; i++) { const t = 0.03 + ((tSplit - 0.03) * i) / 10; ductProf.push([zOf(t), rI * (t < tFace ? lerp(1.0, 1.015, smooth(0.03, tFace, t)) : 1.015)]); }
      const ductG = revolveZ(ductProf, 48, { flip: true });
      // fan cowl + reverser sleeve (outer + inner skins), translates aft with reverser deployment
      const sleeveOuterProf: [number, number][] = [];
      for (let i = 0; i <= 10; i++) { const t = tSplit + ((tEnd - tSplit) * i) / 10; sleeveOuterProf.push([zOf(t), ro(t)]); }
      const sleeveOuter = revolveZ(sleeveOuterProf, 48);
      {
        const u = sleeveOuter.getAttribute('uv'), p = sleeveOuter.getAttribute('position');
        for (let i = 0; i < u.count; i++) u.setY(i, (p.getZ(i) - zMin) / (zOf(0.84) - zMin));
      }
      const sleeveInnerProf: [number, number][] = [];
      for (let i = 0; i <= 10; i++) { const t = tSplit + ((tEnd - tSplit) * i) / 10; sleeveInnerProf.push([zOf(t), rI * 1.03 + (rM * 0.80 - rI * 1.03) * 0 + (ro(t) - rM) * 0.2]); }
      const sleeveInner = revolveZ(sleeveInnerProf, 48, { flip: true });
      // trailing edge ring closing the sleeve
      const ring = revolveZ([[zOf(tEnd), ro(tEnd)], [zOf(tEnd), ro(tEnd) - 0.05]], 48, { flip: true });
      // cascade (reverser vanes) between the split and the sleeve travel: dark ring that becomes visible when the sleeve moves aft
      const cas = revolveZ([[zOf(tSplit) - 0.02, ro(tSplit) * 0.975], [zOf(tEnd) + 0.02, ro(tEnd) * 0.96]], 48);
      const casVanes: BufferGeometry[] = [];
      for (let i = 0; i < 36; i++) {
        const a = (i / 36) * Math.PI * 2;
        const rr = (ro(0.7) * 0.955);
        const v = boxG(0.012, 0.055, (zOf(tEnd) - zOf(tSplit)) * 0.95, 0, 0, 0);
        v.translate(0, rr, (zOf(tEnd) + zOf(tSplit)) / 2);
        casVanes.push(v.applyMatrix4(new Matrix4().makeRotationZ(a)));
      }
      // fixed inner cowl behind the fan case (keeps the nacelle closed when the sleeve is back)
      // core cowl + nozzle + plug
      const coreProf: [number, number][] = [];
      for (let i = 0; i <= 14; i++) {
        const t = 0.30 + (1.0 - 0.30) * (i / 14);
        coreProf.push([zOf(t), pwl([[0.30, rM * 0.50], [0.55, rM * 0.46], [0.80, rM * 0.40], [0.95, N.coreR * 1.05], [1.0, N.coreR]], t)]);
      }
      const zN = zOf(1.0);
      coreProf.push([zN + N.coreLen * 0.55, N.coreR * 0.93]);
      coreProf.push([zN + N.coreLen * 0.55, N.coreR * 0.80]);
      const coreG = revolveZ(coreProf, 40);
      const plugProf: [number, number][] = [];
      for (let i = 0; i <= 8; i++) { const t = i / 8; plugProf.push([zN + N.coreLen * 0.35 + t * (N.coreLen * 1.1), N.coreR * 0.78 * Math.pow(1 - t, 0.7)]); }
      const plugG = revolveZ(plugProf, 24);
      // nozzle ring (bypass exit) between fan cowl and core
      const bypass = revolveZ([[zOf(tEnd) - 0.02, ro(tEnd) - 0.06], [zOf(tEnd) + 0.03, N.coreR * 1.12]], 40, { flip: true });
      // fan case inner wall behind the blades to hide the empty nacelle
      const faceBack = discZ(0, rI * 1.02, zOf(tFace + 0.045), 36, true);
      // exit guide vanes (dark thin radial fins)
      const egv: BufferGeometry[] = [];
      const hubR = rI * 0.34;
      for (let i = 0; i < 28; i++) {
        const a = (i / 28) * Math.PI * 2;
        const v = boxG(0.018, rI * 0.64, 0.10, 0, hubR + rI * 0.32, 0);
        v.translate(0, 0, zOf(tFace + 0.07));
        v.applyMatrix4(new Matrix4().makeRotationZ(a));
        egv.push(v);
      }
      // hub cone behind the spinner (inside the fan case)
      const hubProf: [number, number][] = [[zOf(tFace), hubR], [zOf(tFace + 0.07), hubR * 1.04], [zOf(0.3), rM * 0.5]];
      const hubG = revolveZ(hubProf, 36);

      for (const g of [outerG]) staticPaint.push(mv(g.clone()));
      void side;
      staticLiner.push(mv(ductG), mv(faceBack), mv(bypass), mv(sleeveInner.clone()));
      staticHot.push(mv(coreG), mv(plugG));
      staticMetal.push(...egv.map((g) => mv(g.clone())), mv(hubG));
      staticDark.push(...casVanes.map((g) => mv(g)), mv(cas));
      void ring;

      // pylon
      if (N.pylon) {
        const xa = pos.x;
        const wingAt = (xc: number) => wingSurface(xa, xc, false).sub(P);
        const pts: [number, number][] = [];
        const zF = zOf(0.34);
        pts.push([zF, ro(0.34) * 0.97]);
        const fwd = wingAt(0.0);
        pts.push([fwd.z - 0.12, fwd.y + 0.04 - 0.2], [fwd.z - 0.02, fwd.y + 0.12]);
        for (const xc of [0.1, 0.25, 0.4, 0.55, 0.7, 0.85]) { const q = wingAt(xc); pts.push([q.z, q.y + 0.12]); }
        const aft = wingAt(0.98);
        const zA = Math.min(zOf(0.80), aft.z + 0.3);
        pts.push([zA + 0.1, aft.y - 0.06]);
        pts.push([zA, ro(0.80) * 0.96]);
        const sh = new Shape();
        sh.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) sh.lineTo(pts[i][0], pts[i][1]);
        sh.closePath();
        const ex = new ExtrudeGeometry(sh, { depth: 0.22, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.05, bevelSegments: 2, steps: 1 });
        ex.translate(0, 0, -0.11);
        ex.rotateY(-Math.PI / 2);
        indexed(ex);
        mv(ex);
        staticPaint.push(paint(ex, KIND.NEUTRAL));
      }

      // ---- rotating fan assembly
      const spin = new Group(); spin.name = 'fan';
      group.add(spin);
      const nB = N.blades;
      const blade0 = bladeGeometry(hubR * 0.98, rI * 0.985, rI * 0.30, rI * 0.22, 0.55, 1.18, rI * 0.20, 0.055, 8, 6, 0);
      const blades: BufferGeometry[] = [];
      for (let i = 0; i < nB; i++) blades.push(rotCopy(blade0, (i / nB) * Math.PI * 2));
      const bg = mergeG(blades.map(std));
      bg.translate(0, 0, zOf(tFace));
      const bladesMesh = new Mesh(bg, m.metal); bladesMesh.name = 'fan-blades'; bladesMesh.castShadow = true;
      spin.add(bladesMesh);
      // spinner (cone with spiral paint)
      const spinLen = rI * 0.62;
      const spProf: [number, number][] = [];
      for (let i = 0; i <= 14; i++) { const t = i / 14; spProf.push([zOf(tFace) - spinLen * (1 - t), hubR * Math.pow(Math.sin((t * Math.PI) / 2), 0.9)]); }
      const sg = revolveZ(spProf, 40);
      paint(sg, KIND.SPINNER);
      const spinnerMesh = new Mesh(sg, m.paint); spinnerMesh.name = 'spinner';
      spin.add(spinnerMesh);
      // blur disc
      const discMat = createDiscMaterial('fan');
      const disc = new Mesh(discZ(0, rI * 0.99, zOf(tFace) + 0.02, 48), discMat);
      disc.name = 'fan-disc'; disc.renderOrder = 21; disc.visible = false;
      group.add(disc);

      // translating sleeve mesh (outer + inner skin), pivots with the engine group
      const sMesh = new Mesh(mergeG([paint(sleeveOuter, KIND.NACELLE), paint(sleeveInner.clone(), KIND.CAVITY), paint(ring, KIND.CAVITY)].map(std)), m.paint);
      sMesh.name = 'reverser-sleeve'; sMesh.castShadow = true;
      group.add(sMesh);
      engines.push({ index: ei, group, spin, blades: bladesMesh, spinner: spinnerMesh, disc, sleeve: sMesh, sleeveRest: new Vector3(), discMat, kind: 'turbofan', angle: ei * 0.7 });
    } else {
      // ---------------- turboprop ----------------
      const Ln = N.length, z0 = N.lipZ, rM = N.rMax;
      const zOf = (t: number) => z0 + Ln * t;
      const ro = (t: number) => pwl([[0, 0.30], [0.05, 0.40], [0.16, 0.54], [0.28, rM], [0.55, rM], [0.72, rM * 0.86], [0.88, rM * 0.52], [1.0, 0.16]], t);
      topFn = ro;
      const prof: [number, number][] = [];
      for (let i = 0; i <= 40; i++) { const t = i / 40; prof.push([zOf(t), ro(t)]); }
      const g = revolveZ(prof, 44, { xs: 0.92, ys: 1.0, cy: 0 });
      {
        const u = g.getAttribute('uv'), p = g.getAttribute('position');
        for (let i = 0; i < u.count; i++) u.setY(i, (p.getZ(i) - zOf(0)) / Ln * 0.5);
      }
      staticPaint.push(mv(paint(g, KIND.NACELLE)));
      // intake scoop below the spinner
      const scoopProf: [number, number][] = [];
      for (let i = 0; i <= 8; i++) { const t = i / 8; scoopProf.push([zOf(0.0) - 0.05 + t * 1.15, 0.27 + 0.08 * t]); }
      const sc = revolveZ(scoopProf, 28, { xs: 1.35, ys: 0.62, cy: -0.31 });
      staticPaint.push(mv(paint(sc, KIND.NACELLE)));
      const mouth = revolveZ([[zOf(0.0) - 0.05, 0.255], [zOf(0.0) + 0.45, 0.22]], 28, { xs: 1.3, ys: 0.58, cy: -0.31, flip: true });
      staticLiner.push(mv(mouth));
      const faceDisc = discZ(0, 0.3, zOf(0.0) + 0.02, 20, true);
      staticLiner.push(mv(faceDisc));
      // exhaust stacks (3 per side)
      for (const sx of [-1, 1]) {
        for (let k = 0; k < 3; k++) {
          const zk = zOf(0.40 + k * 0.045);
          const a = new Vector3(sx * 0.50, 0.17 - k * 0.02, zk), b = new Vector3(sx * 0.66, 0.19 - k * 0.02, zk + 0.35);
          staticHot.push(mv(cylBetween(a, b, 0.045, 0.034, 10)));
        }
      }
      // oil cooler scoop on top + small inlet lip rings
      // rotating prop assembly
      const spin = new Group(); spin.name = 'prop';
      group.add(spin);
      const R = (spec.info.propDiameterM ?? 3.9) / 2;
      const hubR = 0.30;
      const nB = N.blades;
      const zProp = zOf(0.0) - 0.30;
      const pb = bladeGeometry(hubR * 0.9, R, 0.30, 0.22, 1.20, 0.55, R * 0.10, 0.085, 12, 6, 0.02 * R, (t) => 0.30 + 0.24 * Math.sin(Math.PI * Math.min(1, t * 1.2)) * (1 - 0.25 * t));
      // blade root shank
      const blades: BufferGeometry[] = [];
      for (let i = 0; i < nB; i++) {
        const ang = (i / nB) * Math.PI * 2;
        const b = pb.clone();
        const shank = cylBetween(new Vector3(0, hubR * 0.55, 0), new Vector3(0, hubR * 1.05, 0), 0.06, 0.055, 10);
        const merged = mergeG([std(b), std(shank)]);
        merged.applyMatrix4(new Matrix4().makeRotationZ(ang));
        blades.push(merged);
      }
      const bg = mergeG(blades);
      bg.translate(0, 0, zProp);
      const bladesMesh = new Mesh(bg, m.dark); bladesMesh.name = 'prop-blades'; bladesMesh.castShadow = true;
      spin.add(bladesMesh);
      const spProf: [number, number][] = [];
      for (let i = 0; i <= 14; i++) { const t = i / 14; spProf.push([zProp - 0.55 * (1 - t) + 0.12, hubR * 1.05 * Math.pow(Math.sin((t * Math.PI) / 2), 0.85)]); }
      spProf.push([zProp + 0.26, hubR * 1.0], [zOf(0.0) + 0.02, 0.36]);
      const sg = revolveZ(spProf, 36);
      paint(sg, KIND.SPINNER);
      const spinnerMesh = new Mesh(sg, m.paint); spinnerMesh.name = 'spinner';
      spin.add(spinnerMesh);
      const discMat = createDiscMaterial('prop');
      const disc = new Mesh(discZ(0, R, zProp + 0.05, 56), discMat);
      disc.name = 'prop-disc'; disc.renderOrder = 21; disc.visible = false;
      group.add(disc);
      engines.push({ index: ei, group, spin, blades: bladesMesh, spinner: spinnerMesh, disc, sleeve: null, sleeveRest: new Vector3(), discMat, kind: 'turboprop', angle: ei * 0.9 });
      void wingFrameChord;
    }
  });

  const statics: Mesh[] = [];
  const mk = (parts: BufferGeometry[], mat: Material, name: string, cast = true) => {
    if (!parts.length) return;
    const mesh = new Mesh(mergeG(parts.map(std)), mat); mesh.name = name; mesh.castShadow = cast; mesh.receiveShadow = true;
    statics.push(mesh);
  };
  mk(staticPaint, m.paint, 'nacelles');
  mk(staticLiner, m.liner, 'nacelle-liners', false);
  mk(staticHot, m.hot, 'engine-core');
  mk(staticMetal, m.metal, 'engine-internals', false);
  mk(staticDark, m.dark, 'reverser-cascades', false);
  void clamp; void D2R;
  return { statics, engines, nacelleTopY: topFn };
}
