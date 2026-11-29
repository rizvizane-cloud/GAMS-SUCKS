/**
 * Lifting surfaces (wing, stabiliser, fin) and their hinged control surfaces, lofted from NACA 4-digit sections with taper,
 * twist (washout), sweep and dihedral. A `Surface` maps (span station, chord fraction, thickness) into the aircraft frame;
 * `segment()` lofts any spanwise x chordwise window so a wing can be cut into fixed parts and hinged parts that fit flush.
 */
import { BufferGeometry, Float32BufferAttribute, Group, Material, Mesh, Quaternion, Vector3 } from 'three';
import { P3, airfoilLoop, gridGeometry, lerp, mergeGeometries } from './geom';

export interface SectionFrame {
  /** Leading-edge point (aircraft frame). */
  le: Vector3;
  /** Unit vector LE -> TE. */
  chordDir: Vector3;
  /** Unit vector toward the "upper" surface. */
  upDir: Vector3;
  chord: number;
  /** Thickness ratio and camber parameters at this station. */
  t: number; m: number; p: number;
}

export class Surface {
  constructor(public frameAt: (s: number) => SectionFrame, public s0: number, public s1: number) {}

  /** Point at span parameter s (0..1 between s0 and s1), chord fraction xc and signed thickness fraction yc. */
  pt(s: number, xc: number, yc: number): Vector3 {
    const f = this.frameAt(s);
    return f.le.clone().addScaledVector(f.chordDir, xc * f.chord).addScaledVector(f.upDir, yc * f.chord);
  }

  /** Mean-camber-line point (for hinge lines). */
  hinge(s: number, xc: number): Vector3 {
    const f = this.frameAt(s);
    // use camber line height
    const { yc } = camberAt(xc, f.m, f.p);
    return f.le.clone().addScaledVector(f.chordDir, xc * f.chord).addScaledVector(f.upDir, yc * f.chord);
  }

  /**
   * Loft the window (sA..sB along span, cA..cB along chord). Geometry is expressed relative to `origin`.
   * Adds flat caps at both span ends (`capEnds`) and at the cut chord edges (front/aft faces).
   */
  segment(sA: number, sB: number, cA: number, cB: number, origin: Vector3, opts: { nSpan?: number; nChord?: number; capA?: boolean; capB?: boolean } = {}): BufferGeometry {
    const nSpan = opts.nSpan ?? Math.max(1, Math.ceil(Math.abs(sB - sA) * 10));
    const nChord = opts.nChord ?? 22;
    const loopAt = (s: number) => {
      const f = this.frameAt(s);
      const pts = airfoilLoop(nChord, f.m, f.p, f.t, cA, cB);
      return pts.map((q) => f.le.clone().addScaledVector(f.chordDir, q.x * f.chord).addScaledVector(f.upDir, q.y * f.chord).sub(origin));
    };
    const loops: Vector3[][] = [];
    for (let i = 0; i <= nSpan; i++) loops.push(loopAt(lerp(sA, sB, i / nSpan)));
    const nPts = loops[0].length;
    const surf = gridGeometry(nPts - 1, nSpan, (u, v) => {
      const i = Math.round(v * nSpan), j = Math.round(u * (nPts - 1));
      const p = loops[i][j];
      return [p.x, p.y, p.z];
    });
    const parts: BufferGeometry[] = [surf];
    const centroid = new Vector3();
    for (const l of loops) for (const p of l) centroid.add(p);
    centroid.multiplyScalar(1 / (loops.length * nPts));
    orientOutward(surf, centroid);

    // flat faces closing the chordwise cut (front face for cA>0, aft face for cB<1)
    const face = (idxA: number, idxB: number, flipSign: number) => {
      const g = gridGeometry(1, nSpan, (u, v) => {
        const i = Math.round(v * nSpan);
        const p = u < 0.5 ? loops[i][idxA] : loops[i][idxB];
        return [p.x, p.y, p.z];
      });
      return g;
    };
    if (cB < 0.999) {
      const g = face(0, nPts - 1, 1);
      const f0 = this.frameAt(lerp(sA, sB, 0.5));
      orientFace(g, f0.chordDir.clone());
      parts.push(flatten(g));
    }
    if (cA > 0.001) {
      const g = face(nPts - 1, 0, 1);
      const f0 = this.frameAt(lerp(sA, sB, 0.5));
      orientFace(g, f0.chordDir.clone().negate());
      parts.push(flatten(g));
    }
    // span-end caps (planar fans)
    const cap = (i: number, outward: Vector3) => {
      const l = loops[i];
      const c = l.reduce((a, p) => a.add(p), new Vector3()).multiplyScalar(1 / l.length);
      const g = gridGeometry(nPts - 1, 1, (u, v) => {
        const p = l[Math.round(u * (nPts - 1))];
        return [lerp(p.x, c.x, v), lerp(p.y, c.y, v), lerp(p.z, c.z, v)];
      });
      orientFace(g, outward);
      return flatten(g);
    };
    const spanDir = (i0: number, i1: number) => {
      const a = loops[i0][Math.floor(nPts / 2)], b = loops[i1][Math.floor(nPts / 2)];
      return b.clone().sub(a).normalize();
    };
    if (opts.capA) parts.push(cap(0, spanDir(1, 0)));
    if (opts.capB) parts.push(cap(nSpan, spanDir(nSpan - 1, nSpan)));
    return parts.length === 1 ? surf : mergeGeometries(parts);
  }
}

function camberAt(x: number, m: number, p: number): { yc: number } {
  if (m === 0) return { yc: 0 };
  return x < p ? { yc: (m / (p * p)) * (2 * p * x - x * x) } : { yc: (m / ((1 - p) ** 2)) * (1 - 2 * p + 2 * p * x - x * x) };
}

/** Flip index winding if the mean (normal . (position - centre)) is negative. */
export function orientOutward(g: BufferGeometry, centre: Vector3) {
  const pos = g.getAttribute('position'), nor = g.getAttribute('normal');
  let sum = 0;
  for (let i = 0; i < pos.count; i++) {
    sum += nor.getX(i) * (pos.getX(i) - centre.x) + nor.getY(i) * (pos.getY(i) - centre.y) + nor.getZ(i) * (pos.getZ(i) - centre.z);
  }
  if (sum < 0) flipWinding(g);
}
export function orientFace(g: BufferGeometry, dir: Vector3) {
  const nor = g.getAttribute('normal');
  let s = 0;
  for (let i = 0; i < nor.count; i++) s += nor.getX(i) * dir.x + nor.getY(i) * dir.y + nor.getZ(i) * dir.z;
  if (s < 0) flipWinding(g);
}
function flipWinding(g: BufferGeometry) {
  const idx = g.index!;
  for (let i = 0; i < idx.count; i += 3) {
    const b = idx.getX(i + 1), c = idx.getX(i + 2);
    idx.setX(i + 1, c); idx.setX(i + 2, b);
  }
  idx.needsUpdate = true;
  g.computeVertexNormals();
}
/** Un-index so every triangle has its own vertices (hard-edged flat shading), then recompute normals. */
function flatten(g: BufferGeometry): BufferGeometry {
  const f = g.toNonIndexed();
  f.computeVertexNormals();
  const n = f.getAttribute('position').count;
  const idx = new Uint32Array(n);
  for (let i = 0; i < n; i++) idx[i] = i;
  f.setIndex(Array.from(idx));
  return f;
}

// ---------------------------------------------------------------------------------------------------------------------
// Hinged part helper
// ---------------------------------------------------------------------------------------------------------------------

export interface HingedPart {
  pivot: Group;
  mesh: Mesh;
  axis: Vector3;
  /** Set deflection (radians, positive = trailing edge down / right for rudder, per the part's `axis`). */
  setAngle(a: number): void;
}

export function makeHinged(geo: BufferGeometry, mat: Material, pivotPos: Vector3, axis: Vector3, name: string): HingedPart {
  const pivot = new Group();
  pivot.name = name;
  pivot.position.copy(pivotPos);
  const mesh = new Mesh(geo, mat);
  mesh.castShadow = true; mesh.receiveShadow = true;
  mesh.name = `${name}-mesh`;
  pivot.add(mesh);
  const ax = axis.clone().normalize();
  const q = new Quaternion();
  return { pivot, mesh, axis: ax, setAngle(a: number) { pivot.quaternion.copy(q.setFromAxisAngle(ax, a)); } };
}

export type { P3 };
