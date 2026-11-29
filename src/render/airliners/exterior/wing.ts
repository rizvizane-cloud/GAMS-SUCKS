/**
 * Wings, control surfaces and empennage. The wing is lofted from planform stations (taper, sweep, dihedral, twist, thickness)
 * with NACA-style sections; slats, Fowler flaps, ailerons, spoilers, elevators, rudder and the trimmable stabiliser are separate
 * pivoted pieces whose rest geometry fits flush with the fixed wing.
 */
import { BufferGeometry, Group, Material, Mesh, Quaternion, Vector3 } from 'three';
import { nacaCamber, nacaThickness } from '../../geom';
import { Surface, orientOutward, type SectionFrame } from '../../surfaces';
import { flapKinematics, slatKinematics } from './kin';
import { airlinerSpec, interpStation, type Spec, type WingStation } from './spec';
import { D2R, KIND, clamp, cylBetween, grid, lerp, mergeG, paint, revolveZ, setKindWhere, smooth, std, type V3 } from './util';

export interface Piece {
  pivot: Group; mesh: Mesh; rest: Vector3; axis: Vector3; cd: Vector3; down: Vector3; chord: number; side: number; tag: string; spanMid: number;
}

export interface WingMats { paint: Material; paintDouble: Material; metal: Material; dark: Material; plastic: Material }

export interface WingRig {
  statics: Mesh;
  slats: Piece[]; flaps: Piece[]; ailerons: Piece[]; spoilers: Piece[];
  stab: Group; elevators: Piece[]; stabMesh: Mesh;
  fin: Mesh; rudder: Piece;
  groups: Group;
  /** body-frame anchors for lights etc. */
  anchors: {
    tipLeft: Vector3; tipRight: Vector3; strobeLeft: Vector3; strobeRight: Vector3; tailNav: Vector3; finTop: Vector3; finLE: Vector3;
    rootLandingL: Vector3; rootLandingR: Vector3; wingSurface: (x: number, xc: number, upper: boolean) => Vector3; stabRoot: Vector3;
    wingTopMid: Vector3; finMidLE: Vector3;
  };
  wingFrame: (w: number, side: number) => SectionFrame;
  wingSurf: Surface; wMain: number; wMax: number;
  stabSurf: (side: number) => Surface;
}

// ---------------------------------------------------------------------------------------------------------------------
// wing planform / spine
// ---------------------------------------------------------------------------------------------------------------------
class WingGeo {
  spine: { w: number; X: number; Y: number; beta: number }[] = [];
  wMain: number; wMax: number;
  constructor(public spec: Spec) {
    const W = spec.wing;
    const st = W.stations;
    this.wMain = st[st.length - 1].x;
    const tanD = Math.tan(W.dihedralDeg * D2R);
    const yTip = W.yRoot + tanD * this.wMain;
    this.spine.push({ w: 0, X: 0, Y: W.yRoot, beta: 0 });
    const stepMain = 0.25;
    const nMain = Math.ceil(this.wMain / stepMain);
    for (let i = 1; i <= nMain; i++) { const w = (this.wMain * i) / nMain; this.spine.push({ w, X: w, Y: W.yRoot + tanD * w, beta: 0 }); }
    let wMax = this.wMain;
    if (W.winglet) {
      const wl = W.winglet;
      let X = this.wMain, Y = yTip, w = this.wMain;
      const ds = 0.04, bendLen = wl.bendRadius * wl.maxBendDeg * D2R;
      let h = 0;
      while (h < wl.height && w < this.wMain + 6) {
        const t = clamp((w - this.wMain) / bendLen, 0, 1);
        const beta = wl.maxBendDeg * D2R * (t * t * (3 - 2 * t));
        X += Math.cos(beta) * ds; Y += Math.sin(beta) * ds; h += Math.sin(beta) * ds; w += ds;
        if (Math.round((w - this.wMain) / ds) % 5 === 0) this.spine.push({ w, X, Y, beta });
      }
      wMax = w;
      this.spine.push({ w, X, Y, beta: wl.maxBendDeg * D2R });
    }
    this.wMax = wMax;
  }
  at(w: number) {
    const sp = this.spine;
    if (w <= 0) return sp[0];
    if (w >= sp[sp.length - 1].w) return sp[sp.length - 1];
    let lo = 0, hi = sp.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (sp[mid].w <= w) lo = mid; else hi = mid; }
    const a = sp[lo], b = sp[hi], t = (w - a.w) / (b.w - a.w);
    return { w, X: lerp(a.X, b.X, t), Y: lerp(a.Y, b.Y, t), beta: lerp(a.beta, b.beta, t) };
  }
  frame(w: number, side: number): SectionFrame {
    const spec = this.spec, W = spec.wing, cg = spec.cg;
    const p = this.at(w);
    let sLE: number, chord: number, tc: number, twist: number;
    if (w <= this.wMain) {
      const s = interpStation(W.stations, w);
      sLE = s.sLE; chord = s.chord; tc = s.tc; twist = s.twist * D2R;
    } else {
      const wl = W.winglet!;
      const tipSt = W.stations[W.stations.length - 1];
      const t = (w - this.wMain) / Math.max(1e-3, this.wMax - this.wMain);
      sLE = tipSt.sLE + (w - this.wMain) * Math.tan(wl.sweepDeg * D2R);
      chord = lerp(tipSt.chord, wl.tipChord, Math.pow(t, 0.9));
      tc = lerp(tipSt.tc, wl.tc, t);
      twist = lerp(tipSt.twist * D2R, 0, Math.min(1, t * 2));
    }
    // wing-root fillet: flare the section (longer chord, thicker) where it meets the fuselage
    {
      const R = spec.info.fuselageDiameterM / 2, dy = W.yRoot - spec.fus.yc;
      const xj = Math.sqrt(Math.max(0.09, R * R - dy * dy));
      const k = 1 - smooth(xj - 0.3, xj + 1.4, w);
      if (k > 0) { sLE -= 0.06 * chord * k; chord *= 1 + 0.13 * k; tc *= 1 + 0.28 * k; }
    }
    // elliptical tip rounding
    const wEnd = this.wMax, r = W.tipRound > 0 ? W.tipRound : (w > this.wMain ? 0.25 : 0);
    let g = 1;
    if (r > 0 && w > wEnd - r) { const d = (wEnd - w) / r; g = Math.max(0.14, Math.sqrt(Math.max(0, 1 - (1 - d) * (1 - d)))); }
    const c0 = chord;
    chord = c0 * g;
    sLE += c0 * 0.25 * (1 - g);                       // keep the quarter-chord line
    tc = tc * (0.45 + 0.55 * g) * (c0 / chord);       // absolute thickness shrinks a little, ratio compensates
    const cosT = Math.cos(twist), sinT = Math.sin(twist);
    const chordDir = new Vector3(0, -sinT, cosT);
    // section up vector rotated with the spine bend (winglet): up = side*(-dy, dx) in the (x, y) plane
    const bx = Math.cos(p.beta), by = Math.sin(p.beta);
    const up2 = new Vector3(side * -by, bx, 0);
    const upDir = new Vector3().copy(up2).multiplyScalar(cosT).addScaledVector(new Vector3(0, 0, 1), sinT * bx).normalize();
    const le = new Vector3(side * p.X, p.Y, sLE - cg);
    return { le, chordDir, upDir, chord, t: Math.min(tc, 0.2), m: W.camber, p: W.camberPos };
  }
}

// ---------------------------------------------------------------------------------------------------------------------
function ensureN(g: BufferGeometry): BufferGeometry { if (!g.getAttribute('normal')) g.computeVertexNormals(); return g; }

/** Chord-aligned flat faces (cut faces) become dark cavity colour. */
function markCavities(g: BufferGeometry, cA: number, cB: number) {
  if (cA <= 0.001 && cB >= 0.999) return;
  setKindWhere(g, KIND.CAVITY, (nx, ny, nz) => Math.abs(nz) > 0.9);
}

export function buildWings(spec: Spec, m: WingMats): WingRig {
  const W = spec.wing;
  const geo = new WingGeo(spec);
  const wMain = geo.wMain, wMax = geo.wMax;
  const surfs: Record<number, Surface> = {};
  for (const side of [-1, 1]) surfs[side] = new Surface((s) => geo.frame(s * wMax, side), 0, 1);
  const sOf = (w: number) => clamp(w / wMax, 0, 1);
  const stationBreaks = [...W.stations.slice(1, -1).map((s) => s.x)];

  // spanwise sample splitting at planform kinks
  const seg = (side: number, wA: number, wB: number, cA: number, cB: number, origin: Vector3, o: { capA?: boolean; capB?: boolean; step?: number } = {}) => {
    const cuts = [wA, ...stationBreaks.filter((b) => b > wA + 1e-3 && b < wB - 1e-3), wB];
    const parts: BufferGeometry[] = [];
    for (let i = 0; i < cuts.length - 1; i++) {
      const a = cuts[i], b = cuts[i + 1];
      const step = o.step ?? (a >= wMain ? 0.3 : 0.9);
      const nSpan = Math.max(1, Math.ceil((b - a) / step));
      parts.push(ensureN(surfs[side].segment(sOf(a), sOf(b), cA, cB, origin, {
        nSpan, nChord: 18, capA: o.capA && i === 0, capB: o.capB && i === cuts.length - 2,
      })));
    }
    const g = parts.length === 1 ? parts[0] : mergeG(parts);
    return g;
  };

  // ---- partition of the fixed wing --------------------------------------------------------------------------------
  const bounds: number[] = [0, wMain];
  const addB = (a: number, b: number) => { bounds.push(a, b); };
  W.slats.forEach(([a, b]) => addB(a, b));
  W.flaps.forEach(([a, b]) => addB(a, b));
  W.ailerons.forEach(([a, b]) => addB(a, b));
  const edges = Array.from(new Set(bounds.map((v) => +v.toFixed(4)))).sort((a, b) => a - b);
  const inRange = (list: [number, number][], x: number) => list.find(([a, b]) => x > a && x < b);
  const slatBack = W.slatC - 0.012;

  const staticParts: BufferGeometry[] = [];
  const org = new Vector3();
  for (const side of [-1, 1]) {
    for (let i = 0; i < edges.length - 1; i++) {
      const a = edges[i], b = edges[i + 1], mid = (a + b) / 2;
      const hasSlat = !!inRange(W.slats, mid), hasFlap = !!inRange(W.flaps, mid), hasAil = !!inRange(W.ailerons, mid);
      const cA = hasSlat ? slatBack : 0;
      const cB = hasFlap ? W.flapC : hasAil ? W.aileronC : 1;
      const g = seg(side, a, b, cA, cB, org, { capB: b >= wMain - 1e-3, capA: a <= 1e-3 });
      markCavities(paint(g, KIND.WING), cA, cB);
      staticParts.push(g);
    }
    // winglet / sharklet (TIP kind)
    if (W.winglet) {
      const g = seg(side, wMain, wMax, 0, 1, org, { capB: true, step: 0.25 });
      staticParts.push(paint(g, KIND.TIP));
    }
  }
  // flap-track fairings + fences + static dischargers
  const surfR = surfs[1];
  const frameR = (w: number) => geo.frame(w, 1);
  for (const side of [-1, 1]) {
    for (const x of W.trackX) {
      const f = geo.frame(x, side);
      const len = f.chord * 0.62, r = Math.min(0.2, f.chord * 0.045 + 0.04);
      const prof: [number, number][] = [];
      for (let i = 0; i <= 12; i++) { const t = i / 12; prof.push([t * len, r * Math.sin(Math.PI * Math.pow(t, 0.62)) + 0.004]); }
      const g = revolveZ(prof, 12, { ys: 0.85 });
      const base = f.le.clone().addScaledVector(f.chordDir, f.chord * 0.50).addScaledVector(f.upDir, -f.chord * f.t * 0.42 - r * 0.35);
      g.translate(base.x, base.y, base.z);
      staticParts.push(paint(g, KIND.NEUTRAL));
    }
    for (const x of W.fenceX) {
      const f = geo.frame(x, side);
      const pts = [f.le.clone().addScaledVector(f.chordDir, f.chord * 0.02).addScaledVector(f.upDir, -f.chord * f.t * 0.2), f.le.clone().addScaledVector(f.chordDir, f.chord * 0.6).addScaledVector(f.upDir, f.chord * f.t * 0.7)];
      const fence = std(new (class extends BufferGeometry {})());
      void fence; void pts;
    }
  }
  void surfR; void frameR;
  const statics = new Mesh(mergeG(staticParts), m.paint);
  statics.name = 'wings'; statics.castShadow = true; statics.receiveShadow = true;

  // ---- hinged pieces ----------------------------------------------------------------------------------------------
  const group = new Group(); group.name = 'wing-parts';
  const mkPiece = (surf: Surface, side: number, wA: number, wB: number, hingeC: number, g: BufferGeometry, tag: string, mat: Material, parent: Group, hingeOrigin?: { a: Vector3; b: Vector3 }, frameOf?: (w: number) => SectionFrame): Piece => {
    const fa = frameOf ? frameOf(wA) : geo.frame(wA, side), fb = frameOf ? frameOf(wB) : geo.frame(wB, side);
    const hp = (f: SectionFrame) => f.le.clone().addScaledVector(f.chordDir, hingeC * f.chord).addScaledVector(f.upDir, nacaCamber(hingeC, f.m, f.p).yc * f.chord);
    const Hin = hingeOrigin ? hingeOrigin.a : hp(fa), Hout = hingeOrigin ? hingeOrigin.b : hp(fb);
    const axis = Hout.clone().sub(Hin);
    if (side !== 0 && axis.x < 0) axis.negate();
    if (axis.lengthSq() < 1e-9) axis.set(1, 0, 0);
    axis.normalize();
    const pivot = new Group(); pivot.name = tag; pivot.position.copy(Hin);
    const mesh = new Mesh(g, mat); mesh.name = tag + '-mesh'; mesh.castShadow = true; mesh.receiveShadow = true;
    pivot.add(mesh); parent.add(pivot);
    const fm = frameOf ? frameOf((wA + wB) / 2) : geo.frame((wA + wB) / 2, side);
    return { pivot, mesh, rest: Hin.clone(), axis, cd: fm.chordDir.clone(), down: fm.upDir.clone().negate(), chord: fm.chord, side, tag, spanMid: (wA + wB) / 2 };
  };
  void surfR;
  const slats: Piece[] = [], flaps: Piece[] = [], ailerons: Piece[] = [], spoilers: Piece[] = [];
  for (const side of [-1, 1]) {
    const sn = side < 0 ? 'L' : 'R';
    const surf = surfs[side];
    const hingeOf = (w: number, c: number) => { const f = geo.frame(w, side); return f.le.clone().addScaledVector(f.chordDir, c * f.chord).addScaledVector(f.upDir, nacaCamber(c, f.m, f.p).yc * f.chord); };
    W.slats.forEach(([a, b], i) => {
      const hc = 0.06;
      const Hin = hingeOf(a, hc);
      const g = seg(side, a, b, 0, W.slatC, Hin, { capA: true, capB: true, step: 0.8 });
      paint(g, KIND.WING, Hin); markCavities(g, 0, W.slatC);
      slats.push(mkPiece(surf, side, a, b, hc, g, `slat-${sn}${i}`, m.paint, group));
    });
    W.flaps.forEach(([a, b], i) => {
      const Hin = hingeOf(a, W.flapC);
      const g = seg(side, a, b, W.flapC, 1, Hin, { capA: true, capB: true, step: 0.8 });
      paint(g, KIND.WING, Hin); markCavities(g, W.flapC, 1);
      flaps.push(mkPiece(surf, side, a, b, W.flapC, g, `flap-${sn}${i}`, m.paint, group));
    });
    W.ailerons.forEach(([a, b], i) => {
      const Hin = hingeOf(a, W.aileronC);
      const g = seg(side, a, b, W.aileronC, 1, Hin, { capA: true, capB: true, step: 0.7 });
      paint(g, KIND.WING, Hin); markCavities(g, W.aileronC, 1);
      ailerons.push(mkPiece(surf, side, a, b, W.aileronC, g, `aileron-${sn}${i}`, m.paint, group));
    });
    W.spoilers.forEach(([a, b], i) => {
      const hc = W.spoilerC0;
      const Hin = (() => { const f = geo.frame(a, side); const y = nacaCamber(hc, f.m, f.p).yc + nacaThickness(hc, f.t); return f.le.clone().addScaledVector(f.chordDir, hc * f.chord).addScaledVector(f.upDir, y * f.chord); })();
      // thin closed slab (top skin 2 cm proud of the wing, bottom buried) so raised panels show thickness and never z-fight
      const nS = 2, nC = 6;
      const TOP = 0.02, BOT = -0.035;
      const P = (ci: number, sj: number, off: number): V3 => {
        const w = lerp(a, b, sj / nS);
        const f = geo.frame(w, side);
        const xc = lerp(W.spoilerC0, W.spoilerC1, ci / nC);
        const y = nacaCamber(xc, f.m, f.p).yc + nacaThickness(xc, f.t) + off / f.chord;
        const p = f.le.clone().addScaledVector(f.chordDir, xc * f.chord).addScaledVector(f.upDir, y * f.chord).sub(Hin);
        return [p.x, p.y, p.z];
      };
      const cen = new Vector3(); { const q = P(nC / 2, nS / 2, (TOP + BOT) / 2); cen.set(q[0], q[1], q[2]); }
      const faces: BufferGeometry[] = [
        grid(nC, nS, (ci, sj) => P(ci, sj, TOP)),
        grid(nC, nS, (ci, sj) => P(ci, sj, BOT)),
        grid(1, nS, (i, sj) => P(0, sj, i === 0 ? TOP : BOT)),
        grid(1, nS, (i, sj) => P(nC, sj, i === 0 ? TOP : BOT)),
        grid(nC, 1, (ci, j) => P(ci, 0, j === 0 ? TOP : BOT)),
        grid(nC, 1, (ci, j) => P(ci, nS, j === 0 ? TOP : BOT)),
      ];
      for (const f of faces) orientOutward(f, cen);
      const g = mergeG(faces.map(std));
      paint(g, KIND.DOOR, Hin);
      const hIn = Hin.clone();
      const hOut = (() => { const f = geo.frame(b, side); const y = nacaCamber(hc, f.m, f.p).yc + nacaThickness(hc, f.t); return f.le.clone().addScaledVector(f.chordDir, hc * f.chord).addScaledVector(f.upDir, y * f.chord); })();
      spoilers.push(mkPiece(surf, side, a, b, hc, g, `spoiler-${sn}${i}`, m.paintDouble, group, { a: hIn, b: hOut }));
    });
  }

  // ---- empennage ---------------------------------------------------------------------------------------------------
  const T = spec.tail;
  const stab = new Group(); stab.name = 'stabiliser';
  const stabFrame = (w: number, side: number): SectionFrame => {
    const st = interpStation(T.stab.stations, w);
    const tanD = Math.tan(T.stab.dihedralDeg * D2R);
    const g = (() => { const wEnd = T.stab.stations[T.stab.stations.length - 1].x, r = 0.3; if (w > wEnd - r) { const d = (wEnd - w) / r; return Math.max(0.15, Math.sqrt(Math.max(0, 1 - (1 - d) * (1 - d)))); } return 1; })();
    const c = st.chord * g;
    return {
      le: new Vector3(side * w, T.stab.y + tanD * w, st.sLE + st.chord * 0.25 * (1 - g) - spec.cg),
      chordDir: new Vector3(0, 0, 1), upDir: new Vector3(0, 1, 0), chord: c, t: st.tc, m: 0, p: 0.4,
    };
  };
  const stabMaxX = T.stab.stations[T.stab.stations.length - 1].x;
  const stabSurfs: Record<number, Surface> = {};
  for (const side of [-1, 1]) stabSurfs[side] = new Surface((s) => stabFrame(s * stabMaxX, side), 0, 1);
  const pivotPt = (() => { const f = stabFrame(0, 1); return f.le.clone().addScaledVector(f.chordDir, T.stab.pivotC * f.chord); })();
  stab.position.copy(pivotPt);
  const stabParts: BufferGeometry[] = [];
  const elevators: Piece[] = [];
  const sSeg = (side: number, a: number, b: number, cA: number, cB: number, origin: Vector3, capA: boolean, capB: boolean, step = 0.9) =>
    ensureN(stabSurfs[side].segment(a / stabMaxX, b / stabMaxX, cA, cB, origin, { nSpan: Math.max(2, Math.ceil((b - a) / step)), nChord: 18, capA, capB }));
  for (const side of [-1, 1]) {
    const g = sSeg(side, 0, stabMaxX, 0, T.stab.elevC, pivotPt, false, true);
    stabParts.push(paint(g, KIND.STAB, pivotPt));
    const hp = (w: number) => { const f = stabFrame(w, side); return f.le.clone().addScaledVector(f.chordDir, T.stab.elevC * f.chord); };
    const x0 = 0.2;
    const Hin = hp(x0), Hout = hp(stabMaxX - 0.05);
    const eg = sSeg(side, x0, stabMaxX - 0.05, T.stab.elevC, 1, Hin, true, true);
    paint(eg, KIND.STAB, Hin);
    const piece: Piece = (() => {
      const axis = Hout.clone().sub(Hin); if (axis.x < 0) axis.negate(); axis.normalize();
      const pivot = new Group(); pivot.name = `elevator-${side < 0 ? 'L' : 'R'}`; pivot.position.copy(Hin.clone().sub(pivotPt));
      const mesh = new Mesh(eg, m.paint); mesh.castShadow = true; mesh.receiveShadow = true; pivot.add(mesh);
      stab.add(pivot);
      return { pivot, mesh, rest: pivot.position.clone(), axis, cd: new Vector3(0, 0, 1), down: new Vector3(0, -1, 0), chord: 1, side, tag: pivot.name, spanMid: 0 };
    })();
    elevators.push(piece);
  }
  const stabMesh = new Mesh(mergeG(stabParts), m.paint);
  stabMesh.name = 'stab'; stabMesh.castShadow = true; stabMesh.receiveShadow = true;
  stab.add(stabMesh);

  // fin + rudder
  const fn = T.fin;
  const finFrame = (y: number): SectionFrame => {
    const t = (y - fn.y0) / (fn.y1 - fn.y0);
    let sLE = lerp(fn.sLE0, fn.sLE1, t), chord = lerp(fn.c0, fn.c1, t);
    const dors = fn.dorsal * Math.pow(1 - smooth(0, 0.22, t), 1.6);
    sLE -= dors; chord += dors;
    const wEnd = fn.y1, r = 0.25;
    let g = 1;
    if (y > wEnd - r) { const d = (wEnd - y) / r; g = Math.max(0.18, Math.sqrt(Math.max(0, 1 - (1 - d) * (1 - d)))); }
    return { le: new Vector3(0, y, sLE - spec.cg), chordDir: new Vector3(0, 0, 1), upDir: new Vector3(1, 0, 0), chord: chord * g, t: lerp(fn.tc0, fn.tc1, t), m: 0, p: 0.4 };
  };
  const finSurf = new Surface((s) => finFrame(lerp(fn.y0, fn.y1, s)), 0, 1);
  const yR0 = fn.y0 + (fn.y1 - fn.y0) * 0.1;
  const fs = (y0: number, y1: number, cA: number, cB: number, origin: Vector3, capA: boolean, capB: boolean) =>
    ensureN(finSurf.segment((y0 - fn.y0) / (fn.y1 - fn.y0), (y1 - fn.y0) / (fn.y1 - fn.y0), cA, cB, origin, { nSpan: Math.max(3, Math.ceil((y1 - y0) / 0.7)), nChord: 18, capA, capB }));
  const finGeo = mergeG([fs(yR0, fn.y1, 0, fn.rudderC, new Vector3(), false, true), fs(fn.y0, yR0, 0, 1, new Vector3(), true, true)].map((g) => { return g; }));
  paint(finGeo, KIND.FIN);
  markCavities(finGeo, 0, fn.rudderC);
  const fin = new Mesh(finGeo, m.paint); fin.name = 'fin'; fin.castShadow = true; fin.receiveShadow = true;
  const hf = (y: number) => { const f = finFrame(y); return f.le.clone().addScaledVector(f.chordDir, fn.rudderC * f.chord); };
  const RHin = hf(yR0), RHout = hf(fn.y1 - 0.03);
  const rg = fs(yR0, fn.y1 - 0.03, fn.rudderC, 1, RHin, true, true);
  paint(rg, KIND.RUDDER, RHin);
  const rudderPivot = new Group(); rudderPivot.name = 'rudder'; rudderPivot.position.copy(RHin);
  const rudderMesh = new Mesh(rg, m.paint); rudderMesh.castShadow = true; rudderMesh.receiveShadow = true; rudderPivot.add(rudderMesh);
  const rAxis = RHout.clone().sub(RHin).normalize();
  const rudder: Piece = { pivot: rudderPivot, mesh: rudderMesh, rest: RHin.clone(), axis: rAxis, cd: new Vector3(0, 0, 1), down: new Vector3(1, 0, 0), chord: 1, side: 0, tag: 'rudder', spanMid: 0 };

  // ---- anchors -------------------------------------------------------------------------------------------------------
  const tipF = (side: number) => geo.frame(wMax - 0.02, side);
  const tipL = tipF(-1), tipR = tipF(1);
  const wlTop = (f: SectionFrame, c: number) => f.le.clone().addScaledVector(f.chordDir, c * f.chord);
  const finTopF = finFrame(fn.y1 - 0.01);
  const wingSurface = (x: number, xc: number, upper: boolean) => {
    const side = x < 0 ? -1 : 1;
    const f = geo.frame(Math.abs(x), side);
    const y = (upper ? 1 : -1) * nacaThickness(xc, f.t) + nacaCamber(xc, f.m, f.p).yc;
    return f.le.clone().addScaledVector(f.chordDir, xc * f.chord).addScaledVector(f.upDir, y * f.chord);
  };
  const anchors = {
    tipLeft: wlTop(tipL, 0.35).add(new Vector3(side0(W.winglet) * -1, 0, 0)), tipRight: wlTop(tipR, 0.35),
    strobeLeft: wlTop(tipL, 0.98), strobeRight: wlTop(tipR, 0.98),
    tailNav: new Vector3(0, fn.y1 - 0.15, finTopF.le.z + finTopF.chord * 0.97),
    finTop: new Vector3(0, fn.y1, finTopF.le.z + finTopF.chord * 0.5), finLE: new Vector3(0, fn.y1 - 0.2, finTopF.le.z),
    rootLandingL: wingSurface(-(wMain * 0.17), 0.02, false), rootLandingR: wingSurface(wMain * 0.17, 0.02, false),
    wingSurface, stabRoot: stabFrame(1.4, 1).le.clone(),
    wingTopMid: wingSurface(wMain * 0.4, 0.4, true),
    finMidLE: finFrame(lerp(fn.y0, fn.y1, 0.5)).le.clone(),
  };
  void cylBetween; void revolveZ; void Quaternion; void airlinerSpec; void lerp;

  return {
    statics, slats, flaps, ailerons, spoilers, stab, elevators, stabMesh, fin, rudder, groups: group,
    anchors, wingFrame: (w, side) => geo.frame(w, side), wingSurf: surfs[1], wMain, wMax, stabSurf: (side) => stabSurfs[side],
  };
}
function side0(w: unknown): number { void w; return 0; }

export type { WingStation };

// ---------------------------------------------------------------------------------------------------------------------
// animation
// ---------------------------------------------------------------------------------------------------------------------
const _q = new Quaternion();
const _v = new Vector3();
/** Place a pivoted piece: rest position + translation along its track + rotation about its hinge axis. */
export function posePiece(p: Piece, angle: number, along = 0, down = 0) {
  _v.copy(p.rest).addScaledVector(p.cd, along).addScaledVector(p.down, down);
  p.pivot.position.copy(_v);
  p.pivot.quaternion.copy(_q.setFromAxisAngle(p.axis, angle));
}

export function poseFlap(p: Piece, deg: number, maxDeg: number) {
  const k = flapKinematics(deg, p.chord, maxDeg);
  posePiece(p, k.rot, k.aft, k.down);
}
export function poseSlat(p: Piece, deploy: number) {
  const k = slatKinematics(deploy, p.chord);
  posePiece(p, -k.rot, -k.fwd, k.down);
}
