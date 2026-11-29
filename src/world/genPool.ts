/**
 * Job runner for chunk / vegetation generation: a small pool of module Web Workers when available,
 * otherwise a time-sliced main-thread queue (the generation functions are identical).
 */
import type { Heightfield } from './heightfield';
import { generateChunk, ChunkData } from './terrainGen';
import { generateVegCell } from './vegGen';
import { generateCityCell } from './cityGen';
import type { WorkerRequest } from './terrainWorker';

type Req = Exclude<WorkerRequest, { type: 'init' }>;
type ReqNoId = Req extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never;

interface Pending {
  req: Req;
  cb: (data: unknown) => void;
}

export class GenPool {
  private workers: Worker[] = [];
  private inflight = 0;
  private perWorker = 3;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private local: Pending[] = [];
  readonly usingWorkers: boolean;

  constructor(private seed: number, private fallback: Heightfield, allowWorkers: boolean) {
    let n = 0;
    if (allowWorkers && typeof Worker !== 'undefined') {
      const hc = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4;
      n = Math.max(1, Math.min(3, hc - 1));
      try {
        for (let i = 0; i < n; i++) {
          const w = new Worker(new URL('./terrainWorker.ts', import.meta.url), { type: 'module' });
          w.onmessage = (ev: MessageEvent) => this.onMessage(ev.data);
          w.onerror = (e) => {
            console.warn('[world] terrain worker failed, falling back to main thread', e.message);
            this.abandonWorkers();
          };
          w.postMessage({ type: 'init', seed });
          this.workers.push(w);
        }
      } catch (e) {
        this.abandonWorkers();
      }
    }
    this.usingWorkers = this.workers.length > 0;
  }

  private abandonWorkers() {
    for (const w of this.workers) w.terminate();
    this.workers = [];
    this.inflight = 0;
    // re-run everything that was in flight on the main thread
    for (const p of this.pending.values()) this.local.push(p);
    this.pending.clear();
  }

  private onMessage(m: { type: string; id: number; data: unknown }) {
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    this.inflight--;
    p.cb(m.data);
  }

  /** Number of additional jobs that should be handed to the pool right now. */
  freeSlots(): number {
    if (this.workers.length > 0) return this.workers.length * this.perWorker - this.inflight;
    return Math.max(0, 2 - this.local.length);
  }

  run(req: ReqNoId, cb: (data: unknown) => void) {
    const id = this.nextId++;
    const full = { ...req, id } as Req;
    if (this.workers.length > 0) {
      this.pending.set(id, { req: full, cb });
      this.workers[id % this.workers.length].postMessage(full);
      this.inflight++;
    } else {
      this.local.push({ req: full, cb });
    }
  }

  /** Main-thread fallback: process queued jobs within a time budget (ms). Returns true if work remains. */
  pump(budgetMs: number): boolean {
    if (this.local.length === 0) return false;
    const t0 = performance.now();
    while (this.local.length > 0) {
      const j = this.local.shift()!;
      j.cb(this.exec(j.req));
      if (performance.now() - t0 > budgetMs) break;
    }
    return this.local.length > 0;
  }

  private exec(r: Req): unknown {
    if (r.type === 'terrain') return generateChunk(this.fallback, { size: r.size, x0: r.x0, z0: r.z0 }) as ChunkData;
    if (r.type === 'city') return generateCityCell(this.fallback, r.cellType, r.ci, r.cj);
    return generateVegCell(this.fallback, r.cellType, r.ci, r.cj);
  }

  get busy(): number {
    return this.inflight + this.local.length;
  }

  dispose() {
    for (const w of this.workers) w.terminate();
    this.workers = [];
    this.pending.clear();
    this.local = [];
  }
}
