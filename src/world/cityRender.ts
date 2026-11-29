/**
 * Streaming + instanced rendering of buildings (cities, towns, farmsteads, bridges).
 * Two tiers of cells (generated in the worker pool): NEAR (832x840 m, every building, to ~5.6 km) and FAR (3x, only tall
 * buildings, out to ~32 km). Instances live in two interleaved buffers (flat-roofed boxes, gable roofs) = 2 draw calls.
 */
import * as THREE from 'three';
import { GenPool } from './genPool';
import { CITY_REC, CityCellType, CELL_NEAR_X, CELL_NEAR_Z, CELL_FAR_X, CELL_FAR_Z, TALL_MIN } from './cityGen';
import { buildUnitBox, buildUnitGable, createBuildingMaterial } from './buildingShader';
import type { WorldUniforms } from './uniforms';

const R_NEAR = 5600;
const R_FAR = 34000;
const R_FAR_MIN = 4200;
const CAP_BOX = 60000;
const CAP_GABLE = 90000;

interface Cell { type: CityCellType; ci: number; cj: number; cx: number; cz: number; state: 0 | 1 | 2; data: Float32Array | null; lastUsed: number }

class Buf {
  readonly array: Float32Array;
  readonly buffer: THREE.InstancedInterleavedBuffer;
  count = 0;
  constructor(readonly cap: number) {
    this.array = new Float32Array(cap * CITY_REC);
    this.buffer = new THREE.InstancedInterleavedBuffer(this.array, CITY_REC, 1);
    this.buffer.setUsage(THREE.DynamicDrawUsage);
  }
  reset() { this.count = 0; }
  push(src: Float32Array, o: number) {
    if (this.count >= this.cap) return;
    this.array.set(src.subarray(o, o + CITY_REC), this.count * CITY_REC);
    this.count++;
  }
  commit() { this.buffer.clearUpdateRanges?.(); this.buffer.addUpdateRange(0, Math.max(1, this.count) * CITY_REC); this.buffer.needsUpdate = true; }
}

export class Cities {
  readonly group = new THREE.Group();
  readonly material: THREE.ShaderMaterial;
  private cells = new Map<string, Cell>();
  private queue: Cell[] = [];
  private frame = 0;
  private time = 0;
  private lastRebuild = -10;
  private lastPos = new THREE.Vector3(1e9, 0, 0);
  private dirty = true;
  private box = new Buf(CAP_BOX);
  private gable = new Buf(CAP_GABLE);
  private geoms: THREE.BufferGeometry[] = [];
  private gBox: THREE.InstancedBufferGeometry;
  private gGable: THREE.InstancedBufferGeometry;
  private cp = new THREE.Vector3();
  private inv = new THREE.Matrix4();
  enabled = true;
  stats = { cells: 0, pendingCells: 0, buildings: 0, boxes: 0, gables: 0 };

  constructor(private pool: GenPool, u: WorldUniforms, register?: (m: THREE.Material) => void) {
    this.group.name = 'cities';
    this.material = createBuildingMaterial(u);
    register?.(this.material);
    const mk = (geo: THREE.BufferGeometry, buf: Buf, name: string) => {
      const g = new THREE.InstancedBufferGeometry();
      g.index = geo.index;
      g.setAttribute('position', geo.getAttribute('position'));
      g.setAttribute('normal', geo.getAttribute('normal'));
      g.setAttribute('aPart', geo.getAttribute('aPart'));
      g.setAttribute('iA', new THREE.InterleavedBufferAttribute(buf.buffer, 4, 0));
      g.setAttribute('iB', new THREE.InterleavedBufferAttribute(buf.buffer, 4, 4));
      g.setAttribute('iC', new THREE.InterleavedBufferAttribute(buf.buffer, 4, 8));
      g.instanceCount = 0;
      const mesh = new THREE.Mesh(g, this.material);
      mesh.frustumCulled = false;
      mesh.name = name;
      this.group.add(mesh);
      this.geoms.push(g, geo);
      return g;
    };
    this.gBox = mk(buildUnitBox(), this.box, 'buildings-box');
    this.gGable = mk(buildUnitGable(), this.gable, 'buildings-gable');
  }

  private ensure(type: CityCellType, ci: number, cj: number): Cell {
    const k = type + ':' + ci + ':' + cj;
    let c = this.cells.get(k);
    if (!c) {
      const w = type === CityCellType.Near ? CELL_NEAR_X : CELL_FAR_X, h = type === CityCellType.Near ? CELL_NEAR_Z : CELL_FAR_Z;
      c = { type, ci, cj, cx: (ci + 0.5) * w, cz: (cj + 0.5) * h, state: 0, data: null, lastUsed: this.frame };
      this.cells.set(k, c);
    }
    c.lastUsed = this.frame;
    return c;
  }

  update(camera: THREE.Camera, dt: number, parentMatrix?: THREE.Matrix4) {
    if (!this.enabled) return;
    this.frame++;
    this.time += dt;
    const cp = this.cp.setFromMatrixPosition(camera.matrixWorld);
    if (parentMatrix) cp.applyMatrix4(this.inv.copy(parentMatrix).invert());

    if (this.frame % 8 === 1) {
      const want: Cell[] = [];
      const collect = (type: CityCellType, w: number, h: number, radius: number, minR: number) => {
        const i0 = Math.floor((cp.x - radius) / w), i1 = Math.floor((cp.x + radius) / w);
        const j0 = Math.floor((cp.z - radius) / h), j1 = Math.floor((cp.z + radius) / h);
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
          const cx = (i + 0.5) * w, cz = (j + 0.5) * h;
          const d = Math.hypot(cx - cp.x, cz - cp.z);
          if (d > radius + Math.max(w, h) * 0.75 || d < minR - Math.max(w, h) * 0.75) continue;
          const c = this.ensure(type, i, j);
          if (c.state === 0) want.push(c);
        }
      };
      collect(CityCellType.Near, CELL_NEAR_X, CELL_NEAR_Z, R_NEAR, 0);
      collect(CityCellType.Far, CELL_FAR_X, CELL_FAR_Z, R_FAR, R_FAR_MIN);
      want.sort((a, b) => Math.hypot(a.cx - cp.x, a.cz - cp.z) - Math.hypot(b.cx - cp.x, b.cz - cp.z));
      this.queue = want;
      if (this.cells.size > 1800) {
        for (const [k, c] of this.cells) if (c.state === 2 && this.frame - c.lastUsed > 600) { this.cells.delete(k); this.dirty = true; }
      }
    }
    {
      let slots = this.pool.freeSlots();
      while (slots > 0 && this.queue.length > 0) {
        const c = this.queue.shift()!;
        if (c.state !== 0) continue;
        c.state = 1;
        slots--;
        this.pool.run({ type: 'city', cellType: c.type, ci: c.ci, cj: c.cj }, (data) => {
          c.data = data as Float32Array;
          c.state = 2;
          this.dirty = true;
        });
      }
      let pend = 0;
      for (const c of this.queue) if (c.state === 0) pend++;
      this.stats.pendingCells = pend;
    }
    const moved = cp.distanceToSquared(this.lastPos) > 80 * 80;
    if ((this.dirty || moved) && this.time - this.lastRebuild > 0.4) {
      this.rebuild(cp);
      this.lastRebuild = this.time;
      this.dirty = false;
      this.lastPos.copy(cp);
    }
  }

  private rebuild(cp: THREE.Vector3) {
    this.box.reset();
    this.gable.reset();
    let cells = 0;
    for (const c of this.cells.values()) {
      if (c.state !== 2 || !c.data || c.data.length === 0) { if (c.state === 2) cells++; continue; }
      cells++;
      const d = c.data;
      const far = c.type === CityCellType.Far;
      const cellDist = Math.hypot(c.cx - cp.x, c.cz - cp.z);
      if (far && cellDist < R_FAR_MIN - CELL_FAR_X * 0.5) continue; // near cells draw these
      for (let o = 0; o < d.length; o += CITY_REC) {
        const dx = d[o] - cp.x, dz = d[o + 2] - cp.z;
        const dist = Math.sqrt(dx * dx + dz * dz);
        const h = d[o + 5];
        const cut = (3300 + 140 * Math.min(h, 260)) * 1.14 + 120;
        if (dist > cut) continue;
        if (far && h < TALL_MIN) continue;
        if (d[o + 7] > 0.5) this.gable.push(d, o); else this.box.push(d, o);
      }
    }
    this.box.commit();
    this.gable.commit();
    this.gBox.instanceCount = this.box.count;
    this.gGable.instanceCount = this.gable.count;
    this.stats.cells = cells;
    this.stats.boxes = this.box.count;
    this.stats.gables = this.gable.count;
    this.stats.buildings = this.box.count + this.gable.count;
  }

  dispose() {
    for (const g of this.geoms) g.dispose();
    this.material.dispose();
    this.cells.clear();
    this.group.clear();
  }
}
