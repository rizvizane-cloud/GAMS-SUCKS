/**
 * Terrain-awareness relief map for the navigation display. Heights are sampled from the TerrainProvider on a coarse,
 * world-aligned grid (cached per range setting, time-budgeted per frame), then painted into a small heading-up
 * ImageData coloured by clearance below the aircraft (red / amber / green) with soft hill-shading.
 */
import type { TerrainProvider } from '../../contract';
import { NM, TerrainClass, terrainClass, terrainInhibitFt } from './logic';

export const MAP_N = 112; // cells across the 2*range square
const M_TO_FT = 3.280839895;

const COLORS: Record<Exclude<TerrainClass, 0>, [number, number, number, number]> = {
  1: [70, 170, 90, 120],
  2: [48, 205, 92, 175],
  3: [255, 214, 40, 205],
  4: [255, 62, 50, 220],
};

export class TerrainMap {
  readonly image: ImageData | null;
  readonly canvas: HTMLCanvasElement | null;
  private cache = new Map<number, Map<number, number>>();
  private heights = new Float32Array(MAP_N * MAP_N);
  private known = new Uint8Array(MAP_N * MAP_N);
  /** number of unresolved cells after the last build (the caller keeps redrawing while > 0) */
  pending = 0;
  samplesLastBuild = 0;

  constructor(private terrain: TerrainProvider | undefined, private budgetMs = 4) {
    if (typeof document !== 'undefined') {
      this.canvas = document.createElement('canvas');
      this.canvas.width = this.canvas.height = MAP_N;
      this.image = this.canvas.getContext('2d')!.createImageData(MAP_N, MAP_N);
    } else { this.canvas = null; this.image = null; }
  }

  private level(rangeNm: number): Map<number, number> {
    let m = this.cache.get(rangeNm);
    if (!m) { m = new Map(); this.cache.set(rangeNm, m); }
    if (m.size > 60000) m.clear();
    return m;
  }

  private point(lv: Map<number, number>, cell: number, ix: number, iz: number, deadline: number): number | undefined {
    const key = (ix + 32768) * 65536 + (iz + 32768);
    let h = lv.get(key);
    if (h !== undefined) return h;
    if (this.samplesLastBuild % 32 === 0 && performance.now() > deadline) return undefined;
    this.samplesLastBuild++;
    h = this.terrain!.heightAt(ix * cell, iz * cell);
    lv.set(key, h);
    return h;
  }

  /** Bilinear height from the cached coarse grid; undefined when the per-frame time budget ran out. */
  private sample(lv: Map<number, number>, cell: number, x: number, z: number, deadline: number): number | undefined {
    const fx = x / cell, fz = z / cell;
    const ix = Math.floor(fx), iz = Math.floor(fz);
    const tx = fx - ix, tz = fz - iz;
    const h00 = this.point(lv, cell, ix, iz, deadline), h10 = this.point(lv, cell, ix + 1, iz, deadline);
    const h01 = this.point(lv, cell, ix, iz + 1, deadline), h11 = this.point(lv, cell, ix + 1, iz + 1, deadline);
    if (h00 === undefined || h10 === undefined || h01 === undefined || h11 === undefined) return undefined;
    return (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
  }

  /**
   * Rebuild the heading-up clearance image. Aircraft at (ax, az) world (x east, z south), heading in radians,
   * altitude in metres MSL, aglFt for the near-ground inhibit. rowsMax limits work for ARC mode (rows beyond are skipped).
   */
  build(ax: number, az: number, headingRad: number, altM: number, aglFt: number, rangeNm: number, rowsMax = MAP_N, landing = false): void {
    if (!this.terrain || !this.image) return;
    const rangeM = rangeNm * NM;
    const cell = Math.max(rangeM / 40, 50);
    const lv = this.level(rangeNm);
    const deadline = performance.now() + this.budgetMs;
    this.samplesLastBuild = 0;
    const sh = Math.sin(headingRad), ch = Math.cos(headingRad);
    const inhibit = landing ? Math.max(1300, terrainInhibitFt(aglFt)) : terrainInhibitFt(aglFt);
    const data = this.image.data;
    let pending = 0;
    const H = this.heights, K = this.known;
    for (let j = 0; j < MAP_N; j++) {
      const v = (1 - ((j + 0.5) / MAP_N) * 2) * rangeM;
      for (let i = 0; i < MAP_N; i++) {
        const k = j * MAP_N + i;
        if (j > rowsMax) { K[k] = 0; continue; }
        const u = (((i + 0.5) / MAP_N) * 2 - 1) * rangeM;
        if (u * u + v * v > rangeM * rangeM * 1.08) { K[k] = 0; continue; }
        const dx = v * sh + u * ch, dn = v * ch - u * sh;
        const h = this.sample(lv, cell, ax + dx, az - dn, deadline);
        if (h === undefined) { K[k] = 0; pending++; continue; }
        H[k] = h; K[k] = 1;
      }
    }
    // paint
    const step = ((2 * rangeM) / MAP_N);
    for (let j = 0; j < MAP_N; j++) {
      for (let i = 0; i < MAP_N; i++) {
        const k = j * MAP_N + i, p = k * 4;
        if (!K[k]) { data[p + 3] = 0; continue; }
        const clearFt = (altM - H[k]) * M_TO_FT + inhibit;
        const cls = terrainClass(clearFt);
        if (cls === 0) { data[p + 3] = 0; continue; }
        const c = COLORS[cls as 1 | 2 | 3 | 4];
        // hill shade (light from upper-left of the screen)
        const hl = K[k - 1] && i > 0 ? H[k - 1] : H[k];
        const hu = j > 0 && K[k - MAP_N] ? H[k - MAP_N] : H[k];
        const hr = i < MAP_N - 1 && K[k + 1] ? H[k + 1] : H[k];
        const hd = j < MAP_N - 1 && K[k + MAP_N] ? H[k + MAP_N] : H[k];
        const slope = ((hl - hr) + (hu - hd)) / (2 * step); // + when lit side faces up-left
        const shade = Math.max(0.62, Math.min(1.25, 1 + slope * 3.2));
        // stipple: sparse classes alternate cells like a dot pattern
        const dot = cls <= 2 && ((i + j) & 1) === 1 ? 0.62 : 1;
        data[p] = Math.min(255, c[0] * shade); data[p + 1] = Math.min(255, c[1] * shade); data[p + 2] = Math.min(255, c[2] * shade);
        data[p + 3] = c[3] * dot;
      }
    }
    this.pending = pending;
    this.canvas!.getContext('2d')!.putImageData(this.image, 0, 0);
  }
}
