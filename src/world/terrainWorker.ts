/// <reference lib="webworker" />
/**
 * Terrain/vegetation generation worker. Receives jobs, returns transferable typed arrays.
 * (The same functions run on the main thread as a time-sliced fallback when Workers are unavailable.)
 */
import { Heightfield } from './heightfield';
import { generateChunk } from './terrainGen';
import { generateVegCell } from './vegGen';
import { generateCityCell } from './cityGen';

let hf: Heightfield | null = null;

export type WorkerRequest =
  | { type: 'init'; seed: number }
  | { type: 'terrain'; id: number; size: number; x0: number; z0: number }
  | { type: 'veg'; id: number; cellType: number; ci: number; cj: number }
  | { type: 'city'; id: number; cellType: number; ci: number; cj: number };

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const m = ev.data;
  if (m.type === 'init') {
    hf = new Heightfield(m.seed);
  } else if (m.type === 'terrain' && hf) {
    const d = generateChunk(hf, { size: m.size, x0: m.x0, z0: m.z0 });
    ctx.postMessage({ type: 'terrain', id: m.id, data: d }, [
      d.position.buffer, d.normal.buffer, d.mat.buffer, d.env.buffer, d.misc.buffer, d.ext.buffer, d.hor.buffer, d.flow.buffer,
    ]);
  } else if (m.type === 'city' && hf) {
    const a = generateCityCell(hf, m.cellType, m.ci, m.cj);
    ctx.postMessage({ type: 'city', id: m.id, data: a }, [a.buffer]);
  } else if (m.type === 'veg' && hf) {
    const a = generateVegCell(hf, m.cellType, m.ci, m.cj);
    ctx.postMessage({ type: 'veg', id: m.id, data: a }, [a.buffer]);
  }
};
