import { describe, it, expect } from 'vitest';
import { createTerrainProvider, RUNWAY, AIRPORTS } from '../src/world';
import { Heightfield } from '../src/world/heightfield';
import { Noise2, pcgHash21 } from '../src/world/noise';
import { buildChunkIndices, generateChunk, CHUNK_N, VERTS_TOTAL } from '../src/world/terrainGen';
import { generateVegCell, CellType } from '../src/world/vegGen';
import { generateCityCell, CityCellType, CITY_REC, CELL_NEAR_X, CELL_NEAR_Z, powerLineEdges } from '../src/world/cityGen';
import { pavementSDF, AIRPORT_SPECS, toLocal, toWorld, localPavementSDF } from '../src/world/airportLayout';
import { BLOCK_X, BLOCK_Z, STREET_HALF, ARTERIAL_HALF, ARTERIAL_EVERY, roadAt, roadClass, ROAD_HALF } from '../src/world/roads';
import { SITE_FLAT_K } from '../src/world/settlements';

const terrain = createTerrainProvider(1337);

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a * 1664525 + 1013904223) >>> 0;
    return a / 4294967296;
  };
}

describe('noise', () => {
  it('is deterministic per seed and differs between seeds', () => {
    const a = new Noise2(5), b = new Noise2(5), c = new Noise2(6);
    expect(a.gradient(12.3, 4.5)).toBe(b.gradient(12.3, 4.5));
    expect(a.gradient(12.3, 4.5)).not.toBe(c.gradient(12.3, 4.5));
  });
  it('gradient noise stays in a sane range and derivative matches finite differences', () => {
    const n = new Noise2(3);
    const r = rng(1);
    for (let i = 0; i < 500; i++) {
      const x = r() * 100, y = r() * 100;
      const v = n.gradient(x, y);
      expect(Math.abs(v)).toBeLessThan(1.2);
      const dx = n.dx, dy = n.dy;
      const e = 1e-5;
      const fx = (n.gradient(x + e, y) - n.gradient(x - e, y)) / (2 * e);
      const fy = (n.gradient(x, y + e) - n.gradient(x, y - e)) / (2 * e);
      expect(dx).toBeCloseTo(fx, 3);
      expect(dy).toBeCloseTo(fy, 3);
    }
  });
});

describe('heightfield determinism', () => {
  it('same seed, same heights; different seed, different world', () => {
    const t1 = createTerrainProvider(1337), t2 = createTerrainProvider(1337), t3 = createTerrainProvider(42);
    const r = rng(7);
    let diff = 0;
    for (let i = 0; i < 2000; i++) {
      const x = (r() - 0.5) * 120000, z = (r() - 0.5) * 120000;
      expect(t1.heightAt(x, z)).toBe(t2.heightAt(x, z));
      if (t1.heightAt(x, z) !== t3.heightAt(x, z)) diff++;
    }
    expect(diff).toBeGreaterThan(1000);
  });
  it('is pure: repeated calls in different order give identical values', () => {
    const pts: [number, number][] = [[100, 200], [-5000, 9000], [33000, -41000], [0, 0]];
    const first = pts.map(([x, z]) => terrain.heightAt(x, z));
    const again = pts.slice().reverse().map(([x, z]) => terrain.heightAt(x, z)).reverse();
    expect(again).toEqual(first);
  });
});

describe('RUNWAY + AIRPORTS contract', () => {
  it('RUNWAY is the 3600 x 45 m airliner runway at the origin', () => {
    expect(RUNWAY.lengthM).toBe(3600);
    expect(RUNWAY.widthM).toBe(45);
    expect(RUNWAY.heading).toBe(0);
    expect(RUNWAY.centerX).toBe(0);
    expect(RUNWAY.centerZ).toBe(0);
    expect(RUNWAY.elevationM).toBe(120);
  });
  it('AIRPORTS lists the home field plus a second airport 25-35 km away', () => {
    expect(AIRPORTS.length).toBeGreaterThanOrEqual(2);
    const home = AIRPORTS[0], second = AIRPORTS[1];
    expect(home.id).toBe('OSKH');
    expect(second.id).toBe('OSKB');
    expect(new Set(AIRPORTS.map((a) => a.id)).size).toBe(AIRPORTS.length);
    expect(home.x).toBe(0); expect(home.z).toBe(0);
    expect(home.lengthM).toBe(3600); expect(home.widthM).toBe(45); expect(home.elevationM).toBe(120);
    const d = Math.hypot(second.x - home.x, second.z - home.z);
    expect(d).toBeGreaterThan(25000); expect(d).toBeLessThan(35000);
    expect(second.lengthM).toBeGreaterThanOrEqual(2500); expect(second.widthM).toBe(45);
    for (const a of AIRPORTS) {
      expect(typeof a.name).toBe('string'); expect(a.name.length).toBeGreaterThan(3);
      expect(Number.isFinite(a.headingRad)).toBe(true);
      expect(a.elevationM).toBeGreaterThan(5);
    }
  });
  it('local <-> world transforms are inverse of each other and match the heading', () => {
    for (const a of AIRPORTS) {
      const l = { x: 0, z: 0 }, w = { x: 0, z: 0 };
      toWorld(a, 13, 250, w); toLocal(a, w.x, w.z, l);
      expect(l.x).toBeCloseTo(13, 6); expect(l.z).toBeCloseTo(250, 6);
      // moving along local -z goes towards the runway heading (clockwise from north)
      const p0 = toWorld(a, 0, 0, { x: 0, z: 0 }), p1 = toWorld(a, 0, -1000, { x: 0, z: 0 });
      const hdg = Math.atan2(p1.x - p0.x, -(p1.z - p0.z));
      expect(Math.cos(hdg - a.headingRad)).toBeCloseTo(1, 6);
    }
  });
});

describe('airfield plateaus', () => {
  it('home plateau is exactly flat at runway elevation within 4.5 km', () => {
    const r = rng(11);
    for (let i = 0; i < 4000; i++) {
      const a = r() * Math.PI * 2, d = Math.sqrt(r()) * 4500;
      expect(terrain.heightAt(Math.cos(a) * d, Math.sin(a) * d)).toBe(RUNWAY.elevationM);
    }
  });
  it('second airport has its own flat plateau carved into the heightfield', () => {
    const s = AIRPORTS[1];
    const sp = AIRPORT_SPECS[1];
    const r = rng(12);
    for (let i = 0; i < 3000; i++) {
      const a = r() * Math.PI * 2, d = Math.sqrt(r()) * sp.plateauR;
      expect(terrain.heightAt(s.x + Math.cos(a) * d, s.z + Math.sin(a) * d)).toBe(s.elevationM);
    }
    // ...and the natural land beyond the blend ring is not flat (so the plateau was carved, not accidental)
    let mn = 1e9, mx = -1e9;
    for (let a = 0; a < Math.PI * 2; a += 0.3) {
      const h = terrain.heightAt(s.x + Math.cos(a) * 7500, s.z + Math.sin(a) * 7500);
      mn = Math.min(mn, h); mx = Math.max(mx, h);
    }
    expect(mx - mn).toBeGreaterThan(1);
  });
  it('normals on the plateau point straight up', () => {
    const n = terrain.normalAt(10, -300);
    expect(n.y).toBeCloseTo(1, 6);
    const s = AIRPORTS[1];
    const n2 = terrain.normalAt(s.x + 100, s.z - 400);
    expect(n2.y).toBeCloseTo(1, 6);
  });
  it('blends smoothly outwards (no step at either plateau edge)', () => {
    for (const [cx, cz, r0, r1] of [[0, 0, 4400, 11500], [AIRPORTS[1].x, AIRPORTS[1].z, 2200, 6000]] as const) {
      for (let a = 0; a < Math.PI * 2; a += 0.4) {
        let prev = terrain.heightAt(cx + Math.cos(a) * r0, cz + Math.sin(a) * r0);
        for (let d = r0; d < r1; d += 5) {
          const h = terrain.heightAt(cx + Math.cos(a) * d, cz + Math.sin(a) * d);
          expect(Math.abs(h - prev)).toBeLessThan(5 * 1.0); // < 1:1 slope over 5 m steps even in hills
          prev = h;
        }
      }
    }
  });
  it('the home blend completes by ~11 km', () => {
    // far from the plateau the terrain is the natural (non-flat) land again
    let varied = 0;
    for (let a = 0; a < Math.PI * 2; a += 0.35) if (Math.abs(terrain.heightAt(Math.cos(a) * 12500, Math.sin(a) * 12500) - 120) > 3) varied++;
    expect(varied).toBeGreaterThan(5);
  });
});

describe('normals', () => {
  it('are unit length and point up', () => {
    const r = rng(3);
    for (let i = 0; i < 3000; i++) {
      const x = (r() - 0.5) * 100000, z = (r() - 0.5) * 100000;
      const n = terrain.normalAt(x, z);
      expect(Math.hypot(n.x, n.y, n.z)).toBeCloseTo(1, 9);
      expect(n.y).toBeGreaterThan(0.05);
    }
  });
  it('agree with a finite-difference slope of heightAt', () => {
    const r = rng(9);
    for (let i = 0; i < 300; i++) {
      const x = (r() - 0.5) * 30000, z = (r() - 0.5) * 30000;
      const n = terrain.normalAt(x, z);
      const e = 3;
      const sx = (terrain.heightAt(x + e, z) - terrain.heightAt(x - e, z)) / (2 * e);
      const sz = (terrain.heightAt(x, z + e) - terrain.heightAt(x, z - e)) / (2 * e);
      // n ~ (-sx, 1, -sz)/|.|  => n.x/n.y ~ -sx
      expect(Math.abs(-n.x / n.y - sx)).toBeLessThan(0.15 + 0.2 * Math.abs(sx));
      expect(Math.abs(-n.z / n.y - sz)).toBeLessThan(0.15 + 0.2 * Math.abs(sz));
    }
  });
});

describe('continuity', () => {
  it('height changes by a bounded amount between neighbouring samples', () => {
    const r = rng(5);
    let maxSlope = 0;
    for (let i = 0; i < 4000; i++) {
      const x = (r() - 0.5) * 120000, z = (r() - 0.5) * 120000;
      const dx = 1.0;
      const s = Math.abs(terrain.heightAt(x + dx, z) - terrain.heightAt(x, z)) / dx;
      maxSlope = Math.max(maxSlope, s);
    }
    expect(maxSlope).toBeLessThan(3); // < ~72 degrees
  });
});

describe('surfaceAt', () => {
  it('the whole 3600 x 45 strip is runway', () => {
    for (let z = -1799; z <= 1799; z += 37) {
      expect(terrain.surfaceAt(0, z)).toBe('runway');
      expect(terrain.surfaceAt(22.4, z)).toBe('runway');
      expect(terrain.surfaceAt(-22.4, z)).toBe('runway');
    }
  });
  it('just outside the strip is not runway; taxiway, exits and apron are paved', () => {
    expect(terrain.surfaceAt(40, 100)).toBe('grass');
    expect(terrain.surfaceAt(-40, 1000)).toBe('grass');
    expect(terrain.surfaceAt(190, 0)).toBe('runway'); // parallel taxiway
    expect(terrain.surfaceAt(610, 70)).toBe('runway'); // apron
    expect(terrain.surfaceAt(100, 1000)).toBe('runway'); // connector
    expect(pavementSDF(0, 0)).toBeLessThan(0);
    expect(pavementSDF(3000, 3000)).toBeGreaterThan(100);
  });
  it('the second airport runway (rotated) is runway and its surroundings are not', () => {
    const a = AIRPORTS[1];
    const w = { x: 0, z: 0 };
    for (let k = -1390; k <= 1390; k += 70) {
      toWorld(a, 0, k, w);
      expect(terrain.surfaceAt(w.x, w.z)).toBe('runway');
      toWorld(a, 22, k, w);
      expect(terrain.surfaceAt(w.x, w.z)).toBe('runway');
      toWorld(a, 30, k, w);
      // beside the strip: runway only where an exit / taxiway really is there
      expect(terrain.surfaceAt(w.x, w.z) === 'runway').toBe(localPavementSDF(AIRPORT_SPECS[1], 30, k) < 0);
    }
    toWorld(a, 0, 1500, w);
    expect(terrain.surfaceAt(w.x, w.z)).not.toBe('runway');
    // second airport pavement SDF agrees between local and world evaluations
    toWorld(a, 150, 300, w);
    expect(pavementSDF(w.x, w.z)).toBeCloseTo(localPavementSDF(AIRPORT_SPECS[1], 150, 300), 4);
  });
  it('returns plausible surface types across the world and covers water, rock and snow', () => {
    const seen = new Set<string>();
    const r = rng(21);
    for (let i = 0; i < 40000; i++) {
      seen.add(terrain.surfaceAt((r() - 0.5) * 120000, (r() - 0.5) * 120000));
    }
    for (const s of ['grass', 'water', 'rock', 'snow', 'dirt']) expect(seen.has(s)).toBe(true);
  });
  it('water only where terrain is at or below sea level, or in a carved river channel', () => {
    const hf = terrain.heightfield;
    const r = rng(33);
    for (let i = 0; i < 3000; i++) {
      const x = (r() - 0.5) * 100000, z = (r() - 0.5) * 100000;
      if (terrain.surfaceAt(x, z) === 'water') {
        const h = terrain.heightAt(x, z);
        expect(h <= 0 || hf.lastRiver > 0.55).toBe(true);
      }
    }
  });
});

describe('rivers', () => {
  it('exist as carved channels with open water that never sit on mountains', () => {
    const hf = new Heightfield(1337);
    const r = rng(404);
    let found = 0;
    for (let i = 0; i < 120000 && found < 5; i++) {
      const x = (r() - 0.5) * 70000, z = (r() - 0.5) * 70000;
      const h = hf.heightAt(x, z);
      if (hf.lastRiver > 0.6 && h > 3) {
        found++;
        expect(h).toBeLessThan(650);
        expect(terrain.surfaceAt(x, z)).toBe('water');
      }
    }
    expect(found).toBeGreaterThanOrEqual(1);
  });
});

describe('height range sanity', () => {
  it('spans sea floor to ~2500 m peaks over the whole region', () => {
    let mn = Infinity, mx = -Infinity;
    const r = rng(2);
    for (let i = 0; i < 60000; i++) {
      const h = terrain.heightAt((r() - 0.5) * 140000, (r() - 0.5) * 140000);
      mn = Math.min(mn, h);
      mx = Math.max(mx, h);
    }
    expect(mn).toBeLessThan(-20);
    expect(mn).toBeGreaterThan(-1500);
    expect(mx).toBeGreaterThan(1500);
    expect(mx).toBeLessThan(3200);
  });
});

describe('performance', () => {
  it('100k heightAt calls are fast enough for physics + mesh generation', () => {
    const r = rng(77);
    const xs = new Float64Array(100000), zs = new Float64Array(100000);
    for (let i = 0; i < 100000; i++) { xs[i] = (r() - 0.5) * 100000; zs[i] = (r() - 0.5) * 100000; }
    let acc = 0;
    const t0 = performance.now();
    for (let i = 0; i < 100000; i++) acc += terrain.heightAt(xs[i], zs[i]);
    const ms = performance.now() - t0;
    expect(Number.isFinite(acc)).toBe(true);
    expect(ms).toBeLessThan(1500);
    // eslint-disable-next-line no-console
    console.log(`100k heightAt: ${ms.toFixed(0)} ms (${((ms * 1000) / 100000).toFixed(2)} us/call)`);
  });
});

describe('chunk generation', () => {
  const hf = new Heightfield(1337);
  it('produces watertight, consistent chunk data and matches heightAt', () => {
    const size = 512, x0 = 3000, z0 = -9000;
    const c = generateChunk(hf, { size, x0, z0 });
    expect(c.position.length).toBe(VERTS_TOTAL * 3);
    const step = size / CHUNK_N;
    for (const [i, j] of [[0, 0], [5, 9], [CHUNK_N, CHUNK_N], [12, CHUNK_N]]) {
      const v = j * (CHUNK_N + 1) + i;
      expect(c.position[v * 3 + 1]).toBeCloseTo(hf.heightAt(x0 + i * step, z0 + j * step), 3);
    }
    // normals unit length
    for (let v = 0; v < VERTS_TOTAL; v++) {
      expect(Math.hypot(c.normal[v * 3], c.normal[v * 3 + 1], c.normal[v * 3 + 2])).toBeCloseTo(1, 4);
    }
    // material weights sum to 1
    for (let v = 0; v < (CHUNK_N + 1) ** 2; v++) {
      expect(c.mat[v * 4] + c.mat[v * 4 + 1] + c.mat[v * 4 + 2] + c.mat[v * 4 + 3]).toBeCloseTo(1, 4);
    }
    const idx = buildChunkIndices();
    expect(Math.max(...idx)).toBe(VERTS_TOTAL - 1);
  });
  it('shared edges of neighbouring chunks line up exactly (crack free at equal LOD)', () => {
    const size = 256;
    const a = generateChunk(hf, { size, x0: 0, z0: 4000 });
    const b = generateChunk(hf, { size, x0: size, z0: 4000 });
    for (let j = 0; j <= CHUNK_N; j++) {
      const va = j * (CHUNK_N + 1) + CHUNK_N, vb = j * (CHUNK_N + 1);
      expect(a.position[va * 3 + 1]).toBe(b.position[vb * 3 + 1]);
      expect(a.env[va * 4]).toBeCloseTo(b.env[vb * 4], 6); // morph deltas agree on the shared edge
    }
  });
  it('geomorph target equals the parent LOD surface at even vertices and interpolates odd ones', () => {
    const size = 1024;
    const fine = generateChunk(hf, { size: size / 2, x0: 0, z0: 8000 });
    const coarse = generateChunk(hf, { size, x0: 0, z0: 8000 });
    // fine child covering the first quadrant (x 0..512, z 8000..8512): fine vertex (2i,2j) == coarse vertex (i,j)
    for (const [i, j] of [[3, 4], [8, 8], [0, 15]]) {
      const vf = 2 * j * (CHUNK_N + 1) + 2 * i;
      const vc = j * (CHUNK_N + 1) + i;
      // positions are chunk-local in x/z but height is absolute
      expect(fine.position[vf * 3 + 1] + fine.env[vf * 4]).toBeCloseTo(coarse.position[vc * 3 + 1], 4);
    }
  });
});

describe('vegetation placement', () => {
  const hf = new Heightfield(1337);
  it('is deterministic and respects rules (no trees underwater / on the airfield)', () => {
    let total = 0;
    for (let ci = -30; ci < 30; ci += 3) {
      for (let cj = -30; cj < 30; cj += 3) {
        const a = generateVegCell(hf, CellType.Trees, ci, cj);
        const b = generateVegCell(hf, CellType.Trees, ci, cj);
        expect(Array.from(a)).toEqual(Array.from(b));
        for (let o = 0; o < a.length; o += 8) {
          const x = a[o], y = a[o + 1], z = a[o + 2];
          expect(y).toBeGreaterThan(2);
          expect(Math.hypot(x, z)).toBeGreaterThan(700);
          expect(pavementSDF(x, z)).toBeGreaterThan(50);
          total++;
        }
      }
    }
    expect(total).toBeGreaterThan(50);
  });
});

describe('settlements (cities / towns)', () => {
  const hf = new Heightfield(1337);
  it('are deterministic, include a metropolis and several towns, and avoid airports', () => {
    const a = hf.sites, b = new Heightfield(1337).sites;
    expect(a.length).toBe(b.length);
    expect(a.map((q) => [q.x, q.z, q.kind])).toEqual(b.map((q) => [q.x, q.z, q.kind]));
    expect(a.some((q) => q.kind >= 3)).toBe(true);
    expect(a.filter((q) => q.kind >= 1).length).toBeGreaterThanOrEqual(5);
    for (const q of a) {
      for (const ap of AIRPORT_SPECS) expect(Math.hypot(q.x - ap.x, q.z - ap.z)).toBeGreaterThan(ap.plateauR + ap.blendW);
    }
  });
  it('are flat and above the shore inside their core, and do not overlap', () => {
    const sites = hf.sites;
    for (const q of sites) {
      expect(q.h).toBeGreaterThan(5);
      for (let a = 0; a < Math.PI * 2; a += 0.7) {
        for (const f of [0.1, 0.3, SITE_FLAT_K * 0.98]) {
          expect(hf.heightAt(q.x + Math.cos(a) * q.r * f, q.z + Math.sin(a) * q.r * f)).toBeCloseTo(q.h, 5);
        }
      }
    }
    for (let i = 0; i < sites.length; i++) for (let j = i + 1; j < sites.length; j++) {
      expect(Math.hypot(sites[i].x - sites[j].x, sites[i].z - sites[j].z)).toBeGreaterThan((sites[i].r + sites[j].r) * 1.2);
    }
  });
  it('urban density is 0..1, high in the core and zero far away', () => {
    const q = hf.sites.find((s) => s.kind >= 3)!;
    expect(hf.urbanAt(q.x, q.z)).toBeGreaterThan(0.95);
    expect(hf.urbanAt(q.x + q.r * 2.5, q.z)).toBe(0);
    const r = rng(5);
    for (let i = 0; i < 500; i++) {
      const u = hf.urbanAt(q.x + (r() - 0.5) * q.r * 3, q.z + (r() - 0.5) * q.r * 3);
      expect(u).toBeGreaterThanOrEqual(0); expect(u).toBeLessThanOrEqual(1);
    }
  });
});

describe('building placement rules', () => {
  const hf = new Heightfield(1337);
  const metro = hf.sites.find((s) => s.kind >= 3)!;
  const ci0 = Math.floor(metro.x / CELL_NEAR_X), cj0 = Math.floor(metro.z / CELL_NEAR_Z);
  const streetHalf = (k: number) => (((k % ARTERIAL_EVERY) + ARTERIAL_EVERY) % ARTERIAL_EVERY === 0 ? ARTERIAL_HALF : STREET_HALF);
  it('is deterministic', () => {
    const a = generateCityCell(hf, CityCellType.Near, ci0, cj0);
    const b = generateCityCell(hf, CityCellType.Near, ci0, cj0);
    expect(a.length).toBeGreaterThan(CITY_REC * 50);
    expect(Array.from(a)).toEqual(Array.from(b));
  });
  it('keeps buildings off the streets, out of the water and off the runways; towers rise in the core', () => {
    let total = 0, tall = 0, maxH = 0;
    for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
      const d = generateCityCell(hf, CityCellType.Near, ci0 + di, cj0 + dj);
      for (let o = 0; o < d.length; o += CITY_REC) {
        const x = d[o], y = d[o + 1], z = d[o + 2], w = d[o + 4], h = d[o + 5], dd = d[o + 6], mat = d[o + 9];
        expect(Number.isFinite(x + y + z + w + h + dd)).toBe(true);
        expect(h).toBeGreaterThan(0); expect(w).toBeGreaterThan(0); expect(dd).toBeGreaterThan(0);
        if (mat === 5 && d[o + 7] === 0 && d[o + 10] === 0) continue; // bridges / piers / silos
        total++;
        expect(y + h).toBeGreaterThan(3); // roofs above the shoreline
        expect(pavementSDF(x, z)).toBeGreaterThan(30);
        if (hf.urbanAt(x, z) > 0.3 && d[o + 3] === 0) {
          // footprint clear of the street grid (both axes)
          const kx = Math.round(x / BLOCK_X), kz = Math.round(z / BLOCK_Z);
          expect(Math.abs(x - kx * BLOCK_X) - w / 2).toBeGreaterThan(streetHalf(kx) - 0.01);
          expect(Math.abs(z - kz * BLOCK_Z) - dd / 2).toBeGreaterThan(streetHalf(kz) - 0.01);
        }
        if (h > 60) tall++;
        maxH = Math.max(maxH, h);
      }
    }
    expect(total).toBeGreaterThan(500);
    expect(tall).toBeGreaterThan(3);
    expect(maxH).toBeGreaterThan(100);
  });
  it('far cells contain only tall buildings', () => {
    let n = 0;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const d = generateCityCell(hf, CityCellType.Far, Math.floor(metro.x / (CELL_NEAR_X * 3)) + di, Math.floor(metro.z / (CELL_NEAR_Z * 3)) + dj);
      for (let o = 0; o < d.length; o += CITY_REC) { expect(d[o + 5]).toBeGreaterThan(30); n++; }
    }
    expect(n).toBeGreaterThan(10);
  });
  it('no trees on streets or runways and none in the city core; trees line country roads', () => {
    const q = metro;
    let urbanTrees = 0;
    for (let ci = Math.floor(q.x / 128) - 6; ci <= Math.floor(q.x / 128) + 6; ci++) for (let cj = Math.floor(q.z / 128) - 6; cj <= Math.floor(q.z / 128) + 6; cj++) {
      const a = generateVegCell(hf, CellType.Trees, ci, cj);
      for (let o = 0; o < a.length; o += 8) {
        const x = a[o], z = a[o + 2];
        expect(pavementSDF(x, z)).toBeGreaterThan(30);
        urbanTrees++;
        const kx = Math.round(x / BLOCK_X), kz = Math.round(z / BLOCK_Z);
        if (hf.urbanAt(x, z) > 0.3) {
          // street trees stand beside, not on, the roadway
          const onX = Math.abs(x - kx * BLOCK_X) < streetHalf(kx) + 0.5, onZ = Math.abs(z - kz * BLOCK_Z) < streetHalf(kz) + 0.5;
          if (onX && onZ) continue;
          expect(Math.min(Math.abs(x - kx * BLOCK_X) - streetHalf(kx), Math.abs(z - kz * BLOCK_Z) - streetHalf(kz))).toBeGreaterThan(0.5);
        }
      }
    }
    expect(urbanTrees).toBeGreaterThan(20);
  });
});

describe('bridges', () => {
  it('span rivers where rural roads cross them, above the water, and are not absurdly long', () => {
    const hf = new Heightfield(1337);
    let found = 0;
    for (let cj = -38; cj <= -33 && found < 2; cj++) for (let ci = 7; ci <= 13 && found < 2; ci++) {
      const d = generateCityCell(hf, CityCellType.Near, ci, cj);
      for (let o = 0; o < d.length; o += CITY_REC) {
        if (d[o + 9] !== 5 || d[o + 5] > 2 || d[o + 11] !== 0) continue;
        found++;
        expect(d[o + 4]).toBeLessThan(220);
        const cx = d[o], cz = d[o + 2];
        expect(d[o + 1]).toBeGreaterThan(hf.heightAt(cx, cz)); // deck above the river bed
      }
    }
    expect(found).toBeGreaterThanOrEqual(1);
  });
});

describe('power lines', () => {
  const hf = new Heightfield(1337);
  it('join the settlements deterministically and carry instanced pylons clear of the airports', () => {
    const e = powerLineEdges(hf);
    expect(e.length).toBeGreaterThanOrEqual(3);
    expect(powerLineEdges(new Heightfield(1337)).length).toBe(e.length);
    for (const [a, b] of e) expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeLessThan(32000);
    let pylonRecords = 0;
    for (const [a, b] of e.slice(0, 4)) {
      const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2;
      const d = generateCityCell(hf, CityCellType.Near, Math.floor(mx / CELL_NEAR_X), Math.floor(mz / CELL_NEAR_Z));
      for (let o = 0; o < d.length; o += CITY_REC) {
        if (d[o + 9] !== 6) continue;
        pylonRecords++;
        for (const ap of AIRPORT_SPECS) expect(Math.hypot(d[o] - ap.x, d[o + 2] - ap.z)).toBeGreaterThan(ap.plateauR);
      }
    }
    expect(pylonRecords).toBeGreaterThan(20);
  });
});

describe('airport props', () => {
  it('builds lights, parked jets and cars for both airports and disposes', async () => {
    const { createAirports } = await import('../src/world/airport');
    const { createWorldUniforms } = await import('../src/world/uniforms');
    const THREE = await import('three');
    const u = createWorldUniforms();
    const ap = createAirports(u);
    const st = ap.stats();
    expect(st.lights).toBeGreaterThan(2500); // runway edge / centre / TDZ / ALS / PAPI / taxiway lights for 2 airports
    expect(st.instances).toBeGreaterThan(200); // parked jets + car park
    expect(ap.group.children.length).toBe(AIRPORTS.length);
    // each airport group sits at its airport, rotated by -heading
    AIRPORTS.forEach((a, i) => {
      const g = ap.group.children[i] as InstanceType<typeof THREE.Group>;
      expect(g.position.x).toBeCloseTo(a.x, 6); expect(g.position.z).toBeCloseTo(a.z, 6); expect(g.position.y).toBeCloseTo(a.elevationM, 6);
      expect(g.rotation.y).toBeCloseTo(-a.headingRad, 6);
    });
    ap.update(new THREE.PerspectiveCamera(60, 1.7, 1, 1e5), 0.016);
    ap.dispose();
  });
});

describe('rural road lattice', () => {
  it('road classes are stable hash-derived values and widths are ordered', () => {
    for (let n = -20; n < 20; n++) expect([0, 1, 2]).toContain(roadClass(n, 0));
    expect(ROAD_HALF[0]).toBeLessThan(ROAD_HALF[1]); expect(ROAD_HALF[1]).toBeLessThan(ROAD_HALF[2]);
    const hit = { dist: 0, half: 0, cls: 0, axis: 0 };
    let near = 0;
    const r = rng(8);
    for (let i = 0; i < 2000; i++) { roadAt((r() - 0.5) * 90000, (r() - 0.5) * 90000, hit); if (hit.dist < hit.half) near++; expect(hit.dist).toBeGreaterThanOrEqual(0); }
    expect(near).toBeGreaterThan(5); // roads cover a small but non-zero fraction of the land
    expect(near).toBeLessThan(300);
    expect(pcgHash21(3, 4)).toBe(pcgHash21(3, 4));
  });
});

describe('terrain chunk extras', () => {
  const hf = new Heightfield(1337);
  it('carries urban / river / moisture, flow and horizon tables for the shader', () => {
    const q = hf.sites.find((s) => s.kind >= 3)!;
    const c = generateChunk(hf, { size: 512, x0: q.x - 256, z0: q.z - 256 });
    expect(c.ext.length).toBe(VERTS_TOTAL * 4);
    expect(c.hor.length).toBe(VERTS_TOTAL * 8);
    expect(c.flow.length).toBe(VERTS_TOTAL * 4);
    const v = (CHUNK_N / 2) * (CHUNK_N + 1) + CHUNK_N / 2;
    expect(c.ext[v * 4]).toBeGreaterThan(240); // city centre: urban ~ 1
    expect(c.ext[v * 4 + 3]).toBeGreaterThan(200); // core
    // horizon tables: the airport plateau chunk has low horizons; mountains have high ones
    const flat = generateChunk(hf, { size: 512, x0: -256, z0: -256 });
    let mflat = 0; for (let i = 0; i < flat.hor.length; i++) mflat = Math.max(mflat, flat.hor[i]);
    expect(mflat).toBeLessThan(200);
    let mmax = 0;
    for (let k = 0; k < 40; k++) {
      const m = generateChunk(hf, { size: 512, x0: 9000 + k * 700, z0: -24000 });
      for (let i = 0; i < m.hor.length; i++) mmax = Math.max(mmax, m.hor[i]);
    }
    expect(mmax).toBeGreaterThan(40);
  });
  it('horizon values agree on shared edges of equal-LOD neighbours (no lighting seams)', () => {
    const a = generateChunk(hf, { size: 512, x0: 12000, z0: -9000 });
    const b = generateChunk(hf, { size: 512, x0: 12512, z0: -9000 });
    for (let j = 0; j <= CHUNK_N; j += 4) {
      const va = j * (CHUNK_N + 1) + CHUNK_N, vb = j * (CHUNK_N + 1);
      for (let d = 0; d < 8; d++) expect(Math.abs(a.hor[va * 8 + d] - b.hor[vb * 8 + d])).toBeLessThanOrEqual(1);
    }
  });
});

describe('createWorld (main-thread fallback, no GPU)', () => {
  it('builds, streams chunks within a per-frame budget, and disposes', async () => {
    const THREE = await import('three');
    const { createWorld } = await import('../src/world');
    const scene = new THREE.Scene();
    const registered: unknown[] = [];
    scene.userData.registerShadowReceiver = (m: unknown) => registered.push(m);
    const world = createWorld(scene, terrain);
    expect(world.airports).toBe(AIRPORTS);
    expect(typeof world.setNightLights).toBe('function');
    expect(typeof world.setWeather).toBe('function');
    // every custom world material was offered to the shadow system (terrain, props, buildings, trees, billboards ...)
    expect(registered.length).toBeGreaterThanOrEqual(8);
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 1, 200000);
    cam.position.set(0, 420, 800);
    cam.lookAt(0, 300, -5000);
    cam.updateMatrixWorld();
    const sun = new THREE.Vector3(0.3, 0.8, 0.2).normalize();
    let worst = 0;
    let drawn = 0;
    for (let i = 0; i < 120; i++) {
      const t0 = performance.now();
      world.update(cam, 1 / 60, sun);
      worst = Math.max(worst, performance.now() - t0);
      drawn = (world as unknown as { stats(): { drawn: number } }).stats().drawn;
    }
    expect(drawn).toBeGreaterThan(0);
    expect(world.group.children.length).toBeGreaterThanOrEqual(4);
    // weather + night-light controls feed the shared uniforms
    scene.userData.wetness = 0.7;
    world.update(cam, 1 / 60, sun);
    expect((world.stats() as { wet: number }).wet).toBeCloseTo(0.7, 5);
    world.setWeather(0.2);
    world.update(cam, 1 / 60, sun);
    expect((world.stats() as { wet: number }).wet).toBeCloseTo(0.2, 5);
    expect((world.stats() as { lightsLevel: number }).lightsLevel).toBeCloseTo(0, 5); // midday: lights off
    world.setNightLights(1);
    world.update(cam, 1 / 60, sun);
    expect((world.stats() as { lightsLevel: number }).lightsLevel).toBeCloseTo(1, 5);
    world.setNightLights(null);
    world.update(cam, 1 / 60, new THREE.Vector3(0.2, -0.3, 0.1).normalize());
    expect((world.stats() as { lightsLevel: number }).lightsLevel).toBeGreaterThan(0.9); // night: automatic
    // each frame must stay well below a frame budget of work (generation is time-sliced)
    expect(worst).toBeLessThan(120);
    world.dispose();
    expect(scene.children.includes(world.group)).toBe(false);
  });
});
