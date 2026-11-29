/**
 * Deterministic settlement (village / town / city / metropolis) placement on the heightfield.
 * Sites are chosen from a jittered grid + a few anchors; each candidate is probed on the un-flattened height function and
 * accepted only if it is flat enough, above the shore, away from rivers, mountains and airports. Accepted sites are
 * flattened by the heightfield (a smooth plateau at the site's mean height) so streets and buildings sit on level ground.
 */
import { hash01, smoothstep } from './noise';
import { AIRPORT_SPECS } from './airportLayout';

export interface Settlement {
  id: number;
  x: number;
  z: number;
  /** nominal radius of the built-up area (m) */
  r: number;
  /** 0 village, 1 town, 2 city, 3 metropolis */
  kind: 0 | 1 | 2 | 3;
  /** flat ground elevation MSL */
  h: number;
  seed: number;
}

export const KIND_RADIUS = [330, 760, 1750, 2900] as const;
const KIND_TOL = [30, 46, 80, 100] as const;
/** the flat area extends to FLAT_K * r, blends out until BLEND_K * r */
export const SITE_FLAT_K = 0.62;
export const SITE_BLEND_K = 1.3;

export interface SiteProbe {
  hBase: (x: number, z: number) => number;
  /** |river noise| at the point (small = on a river valley) */
  riverNoise: (x: number, z: number) => number;
}

const RING8 = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [Math.cos((i / 8) * Math.PI * 2 + 0.3), Math.sin((i / 8) * Math.PI * 2 + 0.3)]);

function evaluate(p: SiteProbe, x: number, z: number, r: number, kind: number): { ok: boolean; h: number; score: number } {
  let mn = 1e9, mx = -1e9, sum = 0, n = 0;
  const sample = (px: number, pz: number) => {
    const h = p.hBase(px, pz);
    if (h < mn) mn = h;
    if (h > mx) mx = h;
    sum += h;
    n++;
    return h;
  };
  sample(x, z);
  for (const f of [0.4, 0.8, 1.05]) for (const d of RING8) sample(x + d[0] * r * f, z + d[1] * r * f);
  const range = mx - mn;
  if (mn < 6 || mx > 700) return { ok: false, h: 0, score: 1e9 };
  // rivers
  for (const f of [0, 0.6, 1.2]) for (const d of RING8) {
    if (p.riverNoise(x + d[0] * r * f, z + d[1] * r * f) < 0.012) return { ok: false, h: 0, score: 1e9 };
    if (f === 0) break;
  }
  return { ok: range <= KIND_TOL[kind], h: sum / n, score: range };
}

export function buildSettlements(seed: number, probe: SiteProbe): Settlement[] {
  const out: Settlement[] = [];
  const airportClear = (x: number, z: number, r: number) => {
    for (const a of AIRPORT_SPECS) {
      if (Math.hypot(x - a.x, z - a.z) < a.plateauR + a.blendW + r * SITE_BLEND_K + 700) return false;
    }
    return true;
  };
  const tryAdd = (cx: number, cz: number, kind: 0 | 1 | 2 | 3, search: number, steps: number, rj: number) => {
    const r = KIND_RADIUS[kind] * (0.9 + 0.2 * hash01(Math.round(cx), Math.round(cz), seed + 5));
    let best: { x: number; z: number; h: number; score: number } | null = null;
    for (let j = -steps; j <= steps; j++) {
      for (let i = -steps; i <= steps; i++) {
        const x = cx + (i * search) / Math.max(1, steps) + (i === 0 && j === 0 ? 0 : (hash01(i, j, seed + 3) - 0.5) * rj);
        const z = cz + (j * search) / Math.max(1, steps) + (i === 0 && j === 0 ? 0 : (hash01(i, j, seed + 4) - 0.5) * rj);
        if (!airportClear(x, z, r)) continue;
        let clash = false;
        for (const o of out) {
          const d = Math.hypot(x - o.x, z - o.z);
          if (d < (r + o.r) * 1.35 + 500) { clash = true; break; }
        }
        if (clash) continue;
        const e = evaluate(probe, x, z, r, kind);
        if (!e.ok) continue;
        const bias = Math.hypot(x - cx, z - cz) * 0.004;
        if (!best || e.score + bias < best.score) best = { x, z, h: e.h, score: e.score + bias };
      }
    }
    if (best) out.push({ id: out.length, x: best.x, z: best.z, r, kind, h: Math.round(best.h * 4) / 4, seed: Math.floor(hash01(Math.round(best.x), Math.round(best.z), seed + 9) * 1e6) });
  };

  // anchors: a metropolis within sight of the home field, a second big city, then the grid
  tryAdd(14500, -6500, 3, 5200, 4, 1800);
  tryAdd(-9000, -15500, 2, 5000, 4, 1800);
  tryAdd(11000, 21000, 2, 5000, 4, 1800);
  // big cities on a 26 km jittered grid
  for (let j = -4; j <= 3; j++) for (let i = -4; i <= 3; i++) {
    const h = hash01(i, j, seed + 101);
    if (h > 0.5) continue;
    const cx = (i + 0.5) * 26000 + (hash01(i, j, seed + 102) - 0.5) * 12000;
    const cz = (j + 0.5) * 26000 + (hash01(i, j, seed + 103) - 0.5) * 12000;
    tryAdd(cx, cz, hash01(i, j, seed + 104) < 0.3 ? 3 : 2, 3500, 2, 1500);
  }
  // towns on a 9 km grid
  for (let j = -9; j <= 8; j++) for (let i = -9; i <= 8; i++) {
    if (hash01(i, j, seed + 201) > 0.34) continue;
    const cx = (i + 0.5) * 9000 + (hash01(i, j, seed + 202) - 0.5) * 5000;
    const cz = (j + 0.5) * 9000 + (hash01(i, j, seed + 203) - 0.5) * 5000;
    tryAdd(cx, cz, 1, 1800, 2, 900);
  }
  // villages on a 4.5 km grid
  for (let j = -17; j <= 16; j++) for (let i = -17; i <= 16; i++) {
    if (hash01(i, j, seed + 301) > 0.2) continue;
    const cx = (i + 0.5) * 4500 + (hash01(i, j, seed + 302) - 0.5) * 2500;
    const cz = (j + 0.5) * 4500 + (hash01(i, j, seed + 303) - 0.5) * 2500;
    tryAdd(cx, cz, 0, 900, 1, 500);
  }
  return out;
}

/** Density profile 0..1 for a site at normalised, noise-warped distance d (1 = nominal radius). */
export function urbanProfile(d: number): number {
  return 1 - smoothstep(0.62, 1.0, d);
}
