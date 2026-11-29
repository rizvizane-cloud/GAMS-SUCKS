/** Low-poly procedural geometry for conifers, broadleaf trees, shrubs and rocks (unit scale, base at y=0). */
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { hash01 } from './noise';

type RGB = [number, number, number];

function colorize(g: THREE.BufferGeometry, fn: (x: number, y: number, z: number, nx: number, ny: number, nz: number) => RGB): THREE.BufferGeometry {
  const pos = g.getAttribute('position');
  const nor = g.getAttribute('normal');
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const c = fn(pos.getX(i), pos.getY(i), pos.getZ(i), nor.getX(i), nor.getY(i), nor.getZ(i));
    col[i * 3] = c[0]; col[i * 3 + 1] = c[1]; col[i * 3 + 2] = c[2];
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

function clean(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const out = g.index ? g.toNonIndexed() : g;
  for (const k of Object.keys(out.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'color') out.deleteAttribute(k);
  return out;
}

function smoothSphere(r: number, detail: number): THREE.BufferGeometry {
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(r, detail);
  g = clean(g);
  g.deleteAttribute('normal');
  g = mergeVertices(g, 1e-4);
  return g;
}

function trunk(r0: number, r1: number, h: number, col: RGB): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r1, r0, h, 6, 1, true);
  g.translate(0, h / 2, 0);
  return colorize(g, (_x, y) => [col[0] * (0.7 + 0.3 * (1 - y / h)), col[1] * (0.7 + 0.3 * (1 - y / h)), col[2]]);
}

export function buildConifer(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [trunk(0.03, 0.018, 0.3, [0.07, 0.045, 0.03])];
  const tiers = 7;
  for (let i = 0; i < tiers; i++) {
    const t = i / (tiers - 1);
    const r = 0.25 * (1 - t * 0.8) + 0.03;
    const h = 0.3 - t * 0.1;
    const y0 = 0.08 + t * 0.62;
    const g = new THREE.ConeGeometry(r, h, 9, 1, true);
    g.translate(0, y0 + h / 2, 0);
    const p = g.getAttribute('position');
    for (let v = 0; v < p.count; v++) {
      const x = p.getX(v), y = p.getY(v), z = p.getZ(v);
      if (y < y0 + h * 0.4) {
        const j = 0.82 + 0.34 * hash01(Math.round(x * 997) + i * 31, Math.round(z * 991), 3);
        p.setXYZ(v, x * j, y - 0.03 * hash01(Math.round(x * 311), Math.round(z * 313), 9), z * j);
      }
    }
    g.computeVertexNormals();
    const n = g.getAttribute('normal');
    for (let v = 0; v < n.count; v++) {
      const nx = n.getX(v) * 0.7, ny = n.getY(v) * 0.7 + 0.55, nz = n.getZ(v) * 0.7;
      const l = Math.hypot(nx, ny, nz) || 1;
      n.setXYZ(v, nx / l, ny / l, nz / l);
    }
    colorize(g, (_x, y, _z) => {
      const k = (y - y0) / h;
      const shade = 0.5 + 0.5 * k + 0.1 * t;
      return [0.02 * shade, 0.055 * shade, 0.028 * shade];
    });
    parts.push(g);
  }
  return mergeGeometries(parts.map(clean))!;
}

/** Scots-pine like: bare reddish trunk and a flat-topped, umbrella crown of a few lumpy discs. */
export function buildPine(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [trunk(0.04, 0.022, 0.62, [0.18, 0.09, 0.05])];
  const crowns: [number, number, number, number, number][] = [[0, 0.7, 0, 0.27, 0.11], [0.12, 0.6, 0.07, 0.19, 0.09], [-0.1, 0.82, -0.05, 0.19, 0.09], [0.02, 0.92, 0.03, 0.13, 0.08]];
  crowns.forEach(([cx, cy, cz, r, hh], bi) => {
    const g = new THREE.CylinderGeometry(r * 0.75, r, hh, 8, 1, false);
    g.translate(cx, cy, cz);
    const p = g.getAttribute('position');
    for (let v = 0; v < p.count; v++) {
      const x = p.getX(v), y = p.getY(v), z = p.getZ(v);
      const k = 0.85 + 0.3 * hash01(Math.round(x * 811) + bi * 5, Math.round(z * 823), 11);
      p.setXYZ(v, cx + (x - cx) * k, y + 0.03 * hash01(Math.round(x * 301), Math.round(z * 307), bi), cz + (z - cz) * k);
    }
    g.computeVertexNormals();
    const n = g.getAttribute('normal');
    for (let v = 0; v < n.count; v++) {
      const nx = n.getX(v) * 0.6, ny = n.getY(v) * 0.6 + 0.5, nz = n.getZ(v) * 0.6;
      const l = Math.hypot(nx, ny, nz) || 1;
      n.setXYZ(v, nx / l, ny / l, nz / l);
    }
    colorize(g, (_x, y) => {
      const s = 0.55 + 0.6 * Math.min(1, Math.max(0, (y - (cy - hh / 2)) / hh));
      return [0.03 * s, 0.07 * s, 0.03 * s];
    });
    parts.push(g);
  });
  return mergeGeometries(parts.map(clean))!;
}

/** Slender columnar tree (poplar / birch): pale trunk, tall narrow crown of stacked lumps. */
export function buildSlender(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [trunk(0.035, 0.022, 0.4, [0.55, 0.52, 0.46])];
  const blobs: [number, number, number, number][] = [[0, 0.38, 0, 0.19], [0.03, 0.55, 0.02, 0.2], [-0.02, 0.72, -0.02, 0.17], [0, 0.88, 0, 0.11]];
  blobs.forEach(([cx, cy, cz, r], bi) => {
    const g = smoothSphere(r, 1);
    const p = g.getAttribute('position');
    for (let v = 0; v < p.count; v++) {
      const x = p.getX(v), y = p.getY(v), z = p.getZ(v);
      const k = 1 + 0.25 * (hash01(Math.round(x * 913) + bi * 17, Math.round(y * 919) + Math.round(z * 929), 7) - 0.5);
      p.setXYZ(v, cx + x * k, cy + y * k * 1.45, cz + z * k);
    }
    g.computeVertexNormals();
    const n = g.getAttribute('normal');
    for (let v = 0; v < n.count; v++) {
      const nx = n.getX(v) * 0.5, ny = n.getY(v) * 0.5 + 0.3, nz = n.getZ(v) * 0.5;
      const l = Math.hypot(nx, ny, nz) || 1;
      n.setXYZ(v, nx / l, ny / l, nz / l);
    }
    colorize(g, (x, y, z) => {
      const hv = hash01(Math.round(x * 421) + bi, Math.round(z * 433), Math.round(y * 447));
      const s = 0.55 + 0.6 * Math.min(1, Math.max(0, (y - 0.25) / 0.7));
      return [(0.05 + 0.04 * hv) * s, (0.1 + 0.05 * hv) * s, (0.02 + 0.015 * hv) * s];
    });
    parts.push(g);
  });
  return mergeGeometries(parts.map(clean))!;
}

export function buildBroadleaf(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [trunk(0.045, 0.025, 0.55, [0.085, 0.06, 0.04])];
  const blobs: [number, number, number, number][] = [
    [0, 0.66, 0, 0.3], [0.2, 0.5, 0.08, 0.21], [-0.17, 0.74, -0.07, 0.22], [-0.06, 0.5, 0.17, 0.19],
  ];
  blobs.forEach(([cx, cy, cz, r], bi) => {
    const g = smoothSphere(r, bi < 2 ? 1 : 0);
    const p = g.getAttribute('position');
    for (let v = 0; v < p.count; v++) {
      const x = p.getX(v), y = p.getY(v), z = p.getZ(v);
      const k = 1 + 0.22 * (hash01(Math.round(x * 1013) + bi * 17, Math.round(y * 1019) + Math.round(z * 1021), 5) - 0.5);
      p.setXYZ(v, cx + x * k * 1.05, cy + y * k * 0.88, cz + z * k * 1.05);
    }
    g.computeVertexNormals();
    // soften: normals point away from the crown centre
    const n = g.getAttribute('normal');
    for (let v = 0; v < n.count; v++) {
      const dx = p.getX(v) - 0, dy = p.getY(v) - 0.62, dz = p.getZ(v) - 0;
      const l = Math.hypot(dx, dy, dz) || 1;
      const nx = n.getX(v) * 0.4 + (dx / l) * 0.6, ny = n.getY(v) * 0.4 + (dy / l) * 0.6 + 0.15, nz = n.getZ(v) * 0.4 + (dz / l) * 0.6;
      const m = Math.hypot(nx, ny, nz) || 1;
      n.setXYZ(v, nx / m, ny / m, nz / m);
    }
    colorize(g, (x, y, z) => {
      const k = Math.max(0, Math.min(1, (y - 0.3) / 0.75));
      const hv = hash01(Math.round(x * 523) + bi, Math.round(z * 541), Math.round(y * 557));
      const s = 0.5 + 0.6 * k;
      return [(0.04 + 0.035 * hv) * s, (0.09 + 0.045 * hv) * s, (0.02 + 0.015 * hv) * s];
    });
    parts.push(g);
  });
  return mergeGeometries(parts.map(clean))!;
}

export function buildShrub(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const blobs: [number, number, number, number][] = [[0, 0.32, 0, 0.5], [0.35, 0.22, 0.1, 0.32], [-0.3, 0.24, -0.15, 0.34]];
  blobs.forEach(([cx, cy, cz, r], bi) => {
    const g = smoothSphere(r, bi === 0 ? 1 : 0);
    const p = g.getAttribute('position');
    for (let v = 0; v < p.count; v++) {
      const x = p.getX(v), y = p.getY(v), z = p.getZ(v);
      const k = 1 + 0.3 * (hash01(Math.round(x * 811) + bi * 3, Math.round(y * 823), Math.round(z * 829)) - 0.5);
      p.setXYZ(v, cx + x * k, Math.max(0.02, cy + y * k * 0.75), cz + z * k);
    }
    g.computeVertexNormals();
    colorize(g, (x, y, z) => {
      const hv = hash01(Math.round(x * 401), Math.round(z * 409), bi);
      const s = 0.55 + 0.7 * Math.min(1, y / 0.7);
      return [(0.045 + 0.035 * hv) * s, (0.075 + 0.035 * hv) * s, (0.02) * s];
    });
    parts.push(g);
  });
  return mergeGeometries(parts.map(clean))!;
}

export function buildRock(): THREE.BufferGeometry {
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(0.5, 1);
  g = clean(g);
  const p = g.getAttribute('position');
  for (let v = 0; v < p.count; v++) {
    const x = p.getX(v), y = p.getY(v), z = p.getZ(v);
    const l = Math.hypot(x, y, z);
    const k = 0.78 + 0.45 * hash01(Math.round(x * 701 / l), Math.round(y * 709 / l), Math.round(z * 719 / l));
    p.setXYZ(v, x * k, Math.max(-0.05, y * k * 0.62), z * k);
  }
  g.computeVertexNormals(); // non-indexed => faceted rock
  colorize(g, (x, y, z) => {
    const hv = hash01(Math.round(x * 301), Math.round(y * 307), Math.round(z * 311));
    const s = 0.6 + 0.5 * hv;
    return [0.2 * s, 0.185 * s, 0.17 * s];
  });
  return g;
}
