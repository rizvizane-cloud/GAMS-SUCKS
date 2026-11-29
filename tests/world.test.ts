import { describe, it, expect } from 'vitest';
import { createTerrainProvider, RUNWAY } from '../src/world';
import { Heightfield } from '../src/world/heightfield';
import { Noise2 } from '../src/world/noise';
import { buildChunkIndices, generateChunk, CHUNK_N, VERTS_TOTAL } from '../src/world/terrainGen';
import { generateVegCell, CellType } from '../src/world/vegGen';
import { pavementSDF } from '../src/world/airportLayout';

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

describe('airfield plateau', () => {
  it('is exactly flat at runway elevation within 2.5 km', () => {
    const r = rng(11);
    for (let i = 0; i < 3000; i++) {
      const a = r() * Math.PI * 2, d = Math.sqrt(r()) * 2500;
      expect(terrain.heightAt(Math.cos(a) * d, Math.sin(a) * d)).toBe(RUNWAY.elevationM);
    }
  });
  it('normals on the plateau point straight up', () => {
    const n = terrain.normalAt(10, -300);
    expect(n.y).toBeCloseTo(1, 6);
  });
  it('blends smoothly outwards (no step at the plateau edge)', () => {
    for (let a = 0; a < Math.PI * 2; a += 0.4) {
      let prev = terrain.heightAt(Math.cos(a) * 2400, Math.sin(a) * 2400);
      for (let d = 2400; d < 7000; d += 5) {
        const h = terrain.heightAt(Math.cos(a) * d, Math.sin(a) * d);
        expect(Math.abs(h - prev)).toBeLessThan(5 * 1.0); // < 1:1 slope over 5 m steps even in hills
        prev = h;
      }
    }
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
  it('runway strip is runway', () => {
    for (let z = -750; z <= 750; z += 25) {
      expect(terrain.surfaceAt(0, z)).toBe('runway');
      expect(terrain.surfaceAt(14.9, z)).toBe('runway');
      expect(terrain.surfaceAt(-14.9, z)).toBe('runway');
    }
  });
  it('just outside the strip is not runway, taxiway/apron are paved', () => {
    expect(terrain.surfaceAt(25, 100)).toBe('grass');
    expect(terrain.surfaceAt(60, 0)).toBe('runway'); // taxiway
    expect(terrain.surfaceAt(135, 320)).toBe('runway'); // apron
    expect(pavementSDF(0, 0)).toBeLessThan(0);
    expect(pavementSDF(300, 0)).toBeGreaterThan(0);
  });
  it('returns plausible surface types across the world and covers water, rock and snow', () => {
    const seen = new Set<string>();
    const r = rng(21);
    for (let i = 0; i < 40000; i++) {
      seen.add(terrain.surfaceAt((r() - 0.5) * 120000, (r() - 0.5) * 120000));
    }
    for (const s of ['grass', 'water', 'rock', 'snow', 'dirt']) expect(seen.has(s)).toBe(true);
  });
  it('water only where terrain is at or below sea level', () => {
    const r = rng(33);
    for (let i = 0; i < 3000; i++) {
      const x = (r() - 0.5) * 100000, z = (r() - 0.5) * 100000;
      if (terrain.surfaceAt(x, z) === 'water') expect(terrain.heightAt(x, z)).toBeLessThanOrEqual(0);
    }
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
    expect(RUNWAY.elevationM).toBe(120);
    expect(RUNWAY.lengthM).toBe(1500);
    expect(RUNWAY.widthM).toBe(30);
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

describe('createWorld (main-thread fallback, no GPU)', () => {
  it('builds, streams chunks within a per-frame budget, and disposes', async () => {
    const THREE = await import('three');
    const { createWorld } = await import('../src/world');
    const scene = new THREE.Scene();
    const world = createWorld(scene, terrain);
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
    expect(world.group.children.length).toBeGreaterThanOrEqual(3);
    // each frame must stay well below a frame budget of work (generation is time-sliced)
    expect(worst).toBeLessThan(120);
    world.dispose();
    expect(scene.children.includes(world.group)).toBe(false);
  });
});
