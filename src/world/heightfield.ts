/**
 * Procedural heightfield + land-cover model. Pure & deterministic: the SAME functions drive
 * physics (TerrainProvider), mesh generation (worker or main thread) and vegetation placement.
 * No DOM / three.js imports here: this module is also loaded inside the terrain Web Worker.
 */
import type { SurfaceType, TerrainProvider, Vec3 } from '../contract';
import { Noise2, clamp, smoothstep, mix, hash01 } from './noise';
import { PLATEAU_ELEVATION, pavementSDF, onRunwayStrip } from './airportLayout';

export const SEA_LEVEL = 0;
/** Plateau (flat, airfield) radius in metres; fully flat inside, smooth blend outside. */
export const FLAT_RADIUS = 2500;
export const BLEND_WIDTH = 4800;

/** Output of Heightfield.landcover() */
export interface Landcover {
  grass: number; dirt: number; rock: number; snow: number; // sum = 1
  forest: number; // 0..1 canopy density
  farm: number; // 0..1 field patchwork
  river: number; // 0..1 river-bed influence
  conifer: number; // 0..1 probability that a tree is a conifer
}
export function newLandcover(): Landcover {
  return { grass: 1, dirt: 0, rock: 0, snow: 0, forest: 0, farm: 0, river: 0, conifer: 0.5 };
}

export class Heightfield {
  readonly seed: number;
  private nW: Noise2; // warp
  private nC: Noise2; // continents
  private nH: Noise2; // hills
  private nM: Noise2; // mountain mask
  private nR: Noise2; // ridged
  private nV: Noise2; // rivers
  private nD: Noise2; // detail
  private nP: Noise2; // patches / landcover
  private nF: Noise2; // forest / farm
  // seed-dependent offsets so different seeds give different worlds (seed 1337 is the default look)
  private ox: number;
  private oz: number;

  constructor(seed = 1337) {
    this.seed = seed;
    this.nW = new Noise2(seed + 11);
    this.nC = new Noise2(seed + 23);
    this.nH = new Noise2(seed + 37);
    this.nM = new Noise2(seed + 41);
    this.nR = new Noise2(seed + 53);
    this.nV = new Noise2(seed + 67);
    this.nD = new Noise2(seed + 71);
    this.nP = new Noise2(seed + 83);
    this.nF = new Noise2(seed + 97);
    this.ox = (hash01(seed, 1, 7) - 0.5) * 40000 * (seed === 1337 ? 0 : 1);
    this.oz = (hash01(seed, 2, 7) - 0.5) * 40000 * (seed === 1337 ? 0 : 1);
  }

  /** Warped radius used for the plateau blend; <= FLAT_RADIUS means perfectly flat. */
  private warpedRadius(x: number, z: number): number {
    const r = Math.sqrt(x * x + z * z);
    if (r <= FLAT_RADIUS) return r;
    const n = this.nW.gradient(x / 5200 + 3.1, z / 5200 - 1.7);
    return r - 700 * (0.5 + 0.5 * n);
  }

  heightAt(x: number, z: number): number {
    const rE = this.warpedRadius(x, z);
    if (rE <= FLAT_RADIUS) return PLATEAU_ELEVATION;
    const w = smoothstep(FLAT_RADIUS, FLAT_RADIUS + BLEND_WIDTH, rE);
    const hs = this.heightRaw(x, z, rE);
    return PLATEAU_ELEVATION + w * (hs - PLATEAU_ELEVATION);
  }

  /** Terrain height without the plateau blend ("what the land would be"). */
  private heightRaw(x0: number, z0: number, rE: number): number {
    const x = x0 + this.ox;
    const z = z0 + this.oz;
    const nW = this.nW;
    // domain warp for macro features
    const wx = x + 2800 * nW.fbm(x / 14000 + 7.7, z / 14000 + 2.2, 2);
    const wz = z + 2800 * nW.fbm(x / 14000 - 4.1, z / 14000 + 9.3, 2);

    // continentalness: <0 sea, >0 land. Coast to the west and south, mountains to the north.
    const C =
      0.95 + x0 / 21000 - smoothstep(20000, 40000, z0) * 1.6 + 0.5 * this.nC.fbm(wx / 24000, wz / 24000, 3);
    const cf = smoothstep(0.0, 0.5, C);

    // rolling hills (derivative-damped fBm gives smooth slopes with crisp valleys)
    const hillMask = smoothstep(-0.3, 0.5, this.nM.fbm(wx / 13000 + 3, wz / 13000 - 8, 2));
    const hillAmp = 55 + 110 * hillMask;
    const hn = this.nH.fbmEroded(wx / 3300, wz / 3300, 6, 1.4);
    let h = 125 + hillAmp * hn * 1.25 + 18 * smoothstep(0.1, 1.4, C);

    // mountains: ridged multifractal, north / far away from the airfield, inland only
    const nth = smoothstep(-4000, -30000, z0);
    const radial = smoothstep(9000, 45000, rE);
    const mraw = 0.6 * this.nM.fbm(wx / 19000 + 5, wz / 19000 + 1, 3) + 0.5 * radial + 0.55 * nth - 0.2;
    const mm = smoothstep(0.02, 0.5, mraw) * smoothstep(0.3, 0.75, C) * smoothstep(9500, 17000, rE);
    let rg = 0;
    if (mm > 0.0005) {
      rg = this.nR.ridged(wx / 8600, wz / 8600, 7, 2.03, 0.5, 2.0);
      const peaks = Math.pow(clamp(rg * 1.15, 0, 1.2), 1.35);
      h += mm * (240 + 1980 * peaks + 140 * peaks * this.nD.fbmEroded(wx / 700, wz / 700, 4, 1.0));
    }
    // coast: land fades to sea level; sea floor deepens offshore
    h = h * cf + 150 * Math.min(C, 0);
    if (C < 0.0) h -= 6 * smoothstep(0, -0.08, C);

    // rivers: broad gentle valleys; their bed drops to sea level near the coast so water appears there
    if (rE > 3000) {
      const rn = this.nV.fbm(wx / 12500 + 1.3, wz / 12500 - 2.4, 3);
      const riv = Math.abs(rn);
      const rv = 1 - smoothstep(0.006, 0.17, riv);
      if (rv > 0 && h > -2) {
        const bed = mix(-3.5, h - 38, smoothstep(0.03, 0.42, C));
        const rw = smoothstep(3200, 8000, rE) * (1 - smoothstep(550, 1250, h));
        const k = rv * rv * (3 - 2 * rv) * rw;
        if (h > bed) h = mix(h, bed, k);
      }
    }

    // lakes: sea-level depressions
    h = this.lake(x0, z0, h, 10800, -2900, 4200);
    h = this.lake(x0, z0, h, -6400, -10800, 2700);
    h = this.lake(x0, z0, h, 4200, 15500, 2300);

    // small scale detail (adds roughness at 2-40 m wavelengths; stronger on mountains)
    const detAmp = 2.2 + 22 * mm * Math.min(1, rg * 1.6);
    const det = this.nD.fbm(x / 95, z / 95, 3) * detAmp + this.nD.gradient(x / 14 + 3.3, z / 14 - 5.1) * 0.55;
    h += det * smoothstep(0.5, 9, h);
    return h;
  }

  private lake(x: number, z: number, h: number, cx: number, cz: number, R: number): number {
    const dx = x - cx;
    const dz = z - cz;
    if (dx > R * 1.4 || dx < -R * 1.4 || dz > R * 1.4 || dz < -R * 1.4) return h;
    const d = Math.sqrt(dx * dx + dz * dz) + 520 * this.nW.gradient(x / 1500 + cx * 0.01, z / 1500 + cz * 0.01);
    const k = 1 - smoothstep(0.42 * R, R, d);
    if (k <= 0) return h;
    return mix(h, -24, k);
  }

  // ---------------------------------------------------------------------------------------
  // Normals
  // ---------------------------------------------------------------------------------------
  normalAt(x: number, z: number, out: Vec3, eps = 1.25): Vec3 {
    const hl = this.heightAt(x - eps, z);
    const hr = this.heightAt(x + eps, z);
    const hu = this.heightAt(x, z - eps);
    const hd = this.heightAt(x, z + eps);
    const nx = hl - hr;
    const nz = hu - hd;
    const ny = 2 * eps;
    const il = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
    out.x = nx * il;
    out.y = ny * il;
    out.z = nz * il;
    return out;
  }

  /** Canopy density 0..1 (drives tree placement and the forest tint of the terrain shader). */
  forestAt(x: number, z: number, h: number, ny: number): number {
    if (h < 3 || ny < 0.74 || h > 1700) return 0;
    const r = Math.sqrt(x * x + z * z);
    if (r < 900) return 0;
    const fN = this.nF.fbm(x / 800 + 4.0, z / 800 - 7.0, 3);
    const fBig = this.nF.gradient(x / 4200 + 9.0, z / 4200 + 1.0);
    const fm = smoothstep(0.15, 0.5, fN + 0.35 * fBig);
    if (fm <= 0) return 0;
    const rockish = Math.max(1 - smoothstep(0.66, 0.86, ny), 0.75 * smoothstep(1250, 1950, h));
    const slopeOk = smoothstep(0.78, 0.9, ny);
    const altOk = 1 - smoothstep(1300, 1700, h);
    const dry = 1 - smoothstep(0.35, 0.7, rockish);
    
    const away = smoothstep(900, 2600, r) * smoothstep(0, 90, pavementSDF(x, z));
    const landOk = smoothstep(3.0, 9.0, h);
    return fm * slopeOk * altOk * dry * away * landOk * (0.55 + 0.45 * smoothstep(2500, 5000, r));
  }

  /** Cultivated field patchwork weight 0..1. */
  farmAt(x: number, z: number, h: number, ny: number, forest: number): number {
    if (ny < 0.93 || h < 5 || h > 650) return 0;
    const r = Math.sqrt(x * x + z * z);
    if (r < 700) return 0;
    const farmN = this.nF.fbm(x / 2600 - 6.0, z / 2600 + 2.0, 2);
    const f =
      smoothstep(-0.05, 0.25, farmN) *
      smoothstep(0.93, 0.985, ny) *
      (1 - smoothstep(350, 650, h)) *
      smoothstep(5.0, 25.0, h) *
      smoothstep(700, 1500, r) *
      (1 - smoothstep(0.25, 0.6, forest));
    return f * (1 - smoothstep(14000, 26000, r) * 0.5);
  }

  /** 0..1 probability that a tree at (x,z) is a conifer. */
  coniferAt(x: number, z: number, h: number): number {
    return clamp(smoothstep(380, 1000, h) + 0.45 * this.nP.gradient(x / 600 + 8, z / 600 - 2) + 0.1, 0, 1);
  }

  // ---------------------------------------------------------------------------------------
  // Land cover: material weights, forest density, fields. Shared by shader attributes,
  // surfaceAt() and vegetation placement.
  // ---------------------------------------------------------------------------------------
  landcover(x: number, z: number, h: number, ny: number, out: Landcover): Landcover {
    const nP = this.nP;
    const pn = nP.fbm(x / 260 + 1.7, z / 260 - 4.2, 3); // patchiness
    const nb = nP.gradient(x / 37 + 11.1, z / 37 - 3.7);
    const big = nP.gradient(x / 1300 - 2.2, z / 1300 + 5.5);

    const hn = h + 55 * pn;
    // snow: altitude with noisy line, only on gentle slopes (steep faces shed snow)
    const snowLine = 1620 + 260 * big;
    let snow = smoothstep(snowLine - 110, snowLine + 140, hn + 40 * nb) * smoothstep(0.5, 0.78, ny + 0.12 * pn);
    // rock: steep slopes + high alpine zone
    const rockSlope = 1 - smoothstep(0.72, 0.9, ny + 0.07 * pn);
    const rockAlt = 0.75 * smoothstep(1250, 1950, hn);
    let rock = Math.max(rockSlope, rockAlt);
    // dirt: patches, mid slopes, beaches, dry river beds
    const wetBand = 1 - smoothstep(0.8, 3.5 + 2 * nb, h); // beach / sand just above the shore
    let dirt = smoothstep(0.35, 0.75, 0.6 * pn + 0.4 * nb) * 0.55 * (1 - smoothstep(900, 1400, h));
    dirt += (1 - smoothstep(0.82, 0.94, ny)) * 0.45 + wetBand;

    // river-bed influence (same warped river field as heightRaw)
    let river = 0;
    const r0 = Math.sqrt(x * x + z * z);
    if (h < 400 && r0 > 3000) {
      const xx = x + this.ox;
      const zz = z + this.oz;
      const wx = xx + 2800 * this.nW.fbm(xx / 14000 + 7.7, zz / 14000 + 2.2, 2);
      const wz = zz + 2800 * this.nW.fbm(xx / 14000 - 4.1, zz / 14000 + 9.3, 2);
      const riv = Math.abs(this.nV.fbm(wx / 12500 + 1.3, wz / 12500 - 2.4, 3));
      river = 1 - smoothstep(0.006, 0.05, riv);
      river *= smoothstep(3200, 7500, r0);
      dirt += river * 0.55;
    }

    // forest & farmland
    const forest = this.forestAt(x, z, h, ny);
    const farm = this.farmAt(x, z, h, ny, forest);

    if (snow > 0) {
      rock *= 1 - 0.55 * snow;
    }
    dirt = clamp(dirt, 0, 1) * (1 - snow) * (1 - rock * 0.8);
    const grass0 = Math.max(0, 1 - rock - dirt - snow) * (1 - 0.0 * farm);
    const sum = grass0 + dirt + rock + snow + 1e-6;
    out.grass = grass0 / sum;
    out.dirt = dirt / sum;
    out.rock = rock / sum;
    out.snow = snow / sum;
    out.forest = forest;
    out.farm = farm;
    out.river = river;
    out.conifer = this.coniferAt(x, z, h);
    return out;
  }
}

const TMP_N: Vec3 = { x: 0, y: 1, z: 0 };
const TMP_L: Landcover = newLandcover();

export interface TerrainProviderEx extends TerrainProvider {
  readonly seed: number;
  readonly waterLevel: number;
  readonly heightfield: Heightfield;
}

export function createTerrainProvider(seed = 1337): TerrainProviderEx {
  const hf = new Heightfield(seed);
  return {
    seed,
    waterLevel: SEA_LEVEL,
    heightfield: hf,
    heightAt: (x, z) => hf.heightAt(x, z),
    normalAt: (x, z) => hf.normalAt(x, z, { x: 0, y: 1, z: 0 }),
    surfaceAt: (x, z): SurfaceType => {
      if (onRunwayStrip(x, z)) return 'runway';
      if (pavementSDF(x, z) < 0) return 'runway';
      const h = hf.heightAt(x, z);
      if (h <= SEA_LEVEL) return 'water';
      const n = hf.normalAt(x, z, TMP_N);
      const l = hf.landcover(x, z, h, n.y, TMP_L);
      let best: SurfaceType = 'grass';
      let bv = l.grass;
      if (l.dirt > bv) { bv = l.dirt; best = 'dirt'; }
      if (l.rock > bv) { bv = l.rock; best = 'rock'; }
      if (l.snow > bv) { bv = l.snow; best = 'snow'; }
      return best;
    },
  };
}
