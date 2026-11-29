/**
 * Two-blade fixed-pitch propeller (1.9 m) lofted from twisted Clark-Y-like sections, plus the motion-blur disc.
 * Prop axis = aircraft -Z. Rotation: clockwise seen from the pilot (right-hand rotation about -Z).
 */
import { BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Group, Material, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import { Surface, SectionFrame } from './surfaces';
import { annulusGeometry, lerp, mergeGeometries, gridGeometry } from './geom';
import { createPropDiscMaterial } from './materials';

export const PROP_RADIUS = 0.95;
export const PROP_PIVOT = new Vector3(0, -0.14, -2.52);

export interface PropRig {
  group: Group;           // rotates (set rotation.z)
  blades: Group;          // visible at low rpm
  /** Add to the aircraft group (already positioned at PROP_PIVOT); does not rotate with the blades. */
  disc: Mesh;
  discMat: ReturnType<typeof createPropDiscMaterial>;
}

function bladeSurface(): Surface {
  const R0 = 0.11;
  return new Surface((s): SectionFrame => {
    const r = lerp(R0, PROP_RADIUS, s);
    const chord = 0.085 + 0.075 * Math.sin(Math.min(1, (r - 0.06) / 0.5) * Math.PI * 0.5) * (1 - 0.55 * Math.pow(s, 2.2));
    const beta = Math.atan2(1.55, 2 * Math.PI * Math.max(r, 0.12)); // fixed pitch ~1.55 m
    const c = Math.cos(beta), sn = Math.sin(beta);
    const chordDir = new Vector3(-c, 0, sn);
    const upDir = new Vector3(-sn, 0, -c);
    const t = lerp(0.17, 0.055, Math.pow(s, 0.7));
    const le = new Vector3(0, r, 0).addScaledVector(chordDir, -0.32 * chord);
    return { le, chordDir, upDir, chord, t, m: 0.04, p: 0.4 };
  }, 0, 1);
}

export function buildPropeller(blade: Material, hubMat: Material): PropRig {
  const group = new Group();
  group.name = 'propeller';
  group.position.copy(PROP_PIVOT);

  const surf = bladeSurface();
  const geo = surf.segment(0, 1, 0, 1, new Vector3(), { nSpan: 14, nChord: 16, capB: true });
  // colour: matte black blade with yellow tip band (vertex colours)
  const pos = geo.getAttribute('position');
  const col = new Float32BufferAttribute(pos.count * 3, 3);
  const c = new Color();
  for (let i = 0; i < pos.count; i++) {
    const r = pos.getY(i);
    const tip = r > PROP_RADIUS * 0.84 && r < PROP_RADIUS * 1.01 ? 1 : 0;
    const stripe = r > PROP_RADIUS * 0.78 && r < PROP_RADIUS * 0.82 ? 1 : 0;
    if (tip) c.setRGB(0.55, 0.38, 0.03, 'srgb-linear');
    else if (stripe) c.setRGB(0.5, 0.03, 0.01, 'srgb-linear');
    else c.setRGB(0.025, 0.025, 0.028, 'srgb-linear');
    col.setXYZ(i, c.r, c.g, c.b);
  }
  geo.setAttribute('color', col);
  const bladeMat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.2 });
  void blade;
  const blades = new Group();
  blades.name = 'blades';
  for (let k = 0; k < 2; k++) {
    const m = new Mesh(geo, bladeMat);
    m.rotation.z = k * Math.PI;
    m.castShadow = true;
    blades.add(m);
  }
  // hub: short barrel + flange
  const hub = new Mesh(gridGeometry(24, 2, (u, v) => {
    const a = u * Math.PI * 2;
    return [Math.cos(a) * 0.115, Math.sin(a) * 0.115, 0.05 - 0.13 * v];
  }, { wrapU: true, flip: true }), hubMat);
  hub.name = 'hub'; hub.castShadow = true;
  group.add(blades, hub);

  // motion-blur disc (not rotating with the blades; phase uniform animates the streaks)
  const discMat = createPropDiscMaterial();
  const disc = new Mesh(annulusGeometry(0.0, PROP_RADIUS * 1.02, 64, 2), discMat);
  disc.name = 'prop-disc';
  disc.renderOrder = 20;
  disc.frustumCulled = false;
  disc.position.copy(PROP_PIVOT);
  return { group, blades, disc, discMat };
}

export { DoubleSide, BufferGeometry, mergeGeometries };
