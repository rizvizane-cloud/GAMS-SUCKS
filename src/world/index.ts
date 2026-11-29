import * as THREE from 'three';
import type { TerrainProvider } from '../contract';
import { Heightfield, createTerrainProvider, SEA_LEVEL } from './heightfield';
import { RUNWAY } from './airportLayout';
import { GenPool } from './genPool';
import { TerrainLOD } from './terrainChunks';
import { createWorldUniforms, updateWorldLighting } from './uniforms';

export { createTerrainProvider, RUNWAY };
export type { TerrainProviderEx } from './heightfield';

export interface World {
  group: THREE.Group;
  update(camera: THREE.PerspectiveCamera, dt: number, sunDir: THREE.Vector3): void;
  dispose(): void;
}

export function createWorld(scene: THREE.Scene, terrain: TerrainProvider): World & { stats(): Record<string, unknown> } {
  const group = new THREE.Group();
  group.name = 'world';
  scene.add(group);
  const uniforms = createWorldUniforms();
  const ex = terrain as unknown as { seed?: number; heightfield?: Heightfield };
  const hf = ex.heightfield ?? new Heightfield(ex.seed ?? 1337);
  const pool = new GenPool(hf.seed, hf, true);
  const lod = new TerrainLOD(pool, uniforms, SEA_LEVEL);
  group.add(lod.group);
  const fogCol = new THREE.Color();
  let t = 0;
  return {
    group,
    update(camera, dt, sunDir) {
      t += dt;
      uniforms.time.value = t;
      const fog = scene.fog;
      updateWorldLighting(uniforms, sunDir, fog ? fogCol.copy(fog.color) : null);
      lod.update(camera);
    },
    stats() {
      return { ...lod.getStats(), settled: lod.isSettled() };
    },
    dispose() {
      lod.dispose();
      pool.dispose();
      scene.remove(group);
    },
  };
}
