/**
 * Chunked quadtree LOD terrain.
 *  - Quadtree of square chunks, each (CHUNK_N+1)^2 vertices + skirts. Finest chunk = MIN_SIZE (2 m vertices).
 *  - A node splits when the 3D distance from the camera to its box is < SPLIT_K * size; vertex geomorphing in the
 *    shader (aEnv.x) hides the pop; skirts hide any remaining T-junction cracks.
 *  - A node is only replaced by its children once all visible children are ready, so there are never holes
 *    or overlaps; coarser ancestors stay as fallback while finer chunks are generated (worker / budgeted).
 *  - Chunk data is generated off the hot path (Web Worker pool or time-sliced main thread).
 */
import * as THREE from 'three';
import { CHUNK_N, VERTS_TOTAL, ChunkData, buildChunkIndices } from './terrainGen';
import { GenPool } from './genPool';
import { createTerrainMaterial, SPLIT_K } from './terrainShader';
import { createWaterMaterial } from './waterShader';
import type { WorldUniforms } from './uniforms';

export const MIN_SIZE = 64; // finest chunk: 64 m / 32 = 2 m vertex spacing
export const TOP_LEVEL = 9; // 64 * 2^9 = 32768 m
const MAX_CACHED = 1000;
const SKIRT_TRIS = 4 * CHUNK_N * 2;
const TRIS_PER_CHUNK = CHUNK_N * CHUNK_N * 2 + SKIRT_TRIS;

class Node {
  readonly size: number;
  readonly cx: number;
  readonly cz: number;
  state: 0 | 1 | 2 = 0; // 0 none, 1 loading, 2 ready
  mesh: THREE.Mesh | null = null;
  water: THREE.Mesh | null = null;
  geom: THREE.BufferGeometry | null = null;
  children: Node[] | null = null;
  lastUsed = 0;
  minY: number;
  maxY: number;
  hasData = false;
  readonly box = new THREE.Box3();
  constructor(readonly level: number, readonly ix: number, readonly iz: number, readonly parent: Node | null) {
    this.size = MIN_SIZE * Math.pow(2, level);
    this.cx = (ix + 0.5) * this.size;
    this.cz = (iz + 0.5) * this.size;
    this.minY = parent ? parent.minY : -250;
    this.maxY = parent ? parent.maxY : 2700;
    this.updateBox();
  }
  updateBox() {
    const h = this.size / 2;
    this.box.min.set(this.cx - h, this.minY, this.cz - h);
    this.box.max.set(this.cx + h, this.maxY, this.cz + h);
  }
}

export interface TerrainStats {
  loaded: number;
  drawn: number;
  waterDrawn: number;
  triangles: number;
  pending: number;
  inflight: number;
  workers: boolean;
  generatedThisFrame: number;
}

export class TerrainLOD {
  readonly group = new THREE.Group();
  readonly material: THREE.ShaderMaterial;
  readonly waterMaterial: THREE.ShaderMaterial;
  private nodes = new Map<string, Node>();
  private roots = new Map<string, Node>();
  private drawn: Node[] = [];
  private prevDrawn: Node[] = [];
  private wanted = new Map<Node, number>();
  private frame = 0;
  private indices = buildChunkIndices();
  private frustum = new THREE.Frustum();
  private pv = new THREE.Matrix4();
  private inv = new THREE.Matrix4();
  private tmpV = new THREE.Vector3();
  private cam = new THREE.Vector3();
  private results: { node: Node; data: ChunkData }[] = [];
  private stats: TerrainStats = { loaded: 0, drawn: 0, waterDrawn: 0, triangles: 0, pending: 0, inflight: 0, workers: false, generatedThisFrame: 0 };
  private loaded = 0;
  maxViewDist = 100000;
  /** max number of finished chunks turned into GPU geometry per frame */
  finalizePerFrame = 4;
  /** main-thread fallback budget in ms per frame */
  fallbackBudgetMs = 5;

  constructor(private pool: GenPool, u: WorldUniforms, waterLevel: number, register?: (m: THREE.Material) => void) {
    this.material = createTerrainMaterial(u);
    this.waterMaterial = createWaterMaterial(u, waterLevel);
    register?.(this.material);
    this.group.name = 'terrain';
  }

  private getNode(level: number, ix: number, iz: number, parent: Node | null): Node {
    const key = level + ':' + ix + ':' + iz;
    let n = this.nodes.get(key);
    if (!n) {
      n = new Node(level, ix, iz, parent);
      this.nodes.set(key, n);
    }
    return n;
  }

  private childrenOf(n: Node): Node[] {
    if (!n.children) {
      const l = n.level - 1;
      const x = n.ix * 2;
      const z = n.iz * 2;
      n.children = [
        this.getNode(l, x, z, n),
        this.getNode(l, x + 1, z, n),
        this.getNode(l, x, z + 1, n),
        this.getNode(l, x + 1, z + 1, n),
      ];
    }
    return n.children;
  }

  private distToBox(n: Node): number {
    const b = n.box;
    const c = this.cam;
    const dx = Math.max(b.min.x - c.x, 0, c.x - b.max.x);
    const dy = Math.max(b.min.y - c.y, 0, c.y - b.max.y);
    const dz = Math.max(b.min.z - c.z, 0, c.z - b.max.z);
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  private inView(n: Node): boolean {
    return this.distToBox(n) < this.maxViewDist && this.frustum.intersectsBox(n.box);
  }

  private want(n: Node, prio: number) {
    if (n.state !== 0) return;
    const old = this.wanted.get(n);
    if (old === undefined || prio < old) this.wanted.set(n, prio);
  }

  /** Recursively request the chunks that would be drawn (used to prefetch while ancestors are shown). */
  private prefetch(n: Node, dist: number) {
    this.want(n, -n.level * 1e7 + dist);
    if (n.level > 0 && dist < SPLIT_K * n.size) {
      for (const k of this.childrenOf(n)) {
        if (this.inView(k)) this.prefetch(k, this.distToBox(k));
      }
    }
  }

  private visit(n: Node) {
    const dist = this.distToBox(n);
    n.lastUsed = this.frame;
    const split = n.level > 0 && dist < SPLIT_K * n.size;
    if (split) {
      const kids = this.childrenOf(n);
      let allReady = true;
      let any = false;
      for (const k of kids) {
        if (this.inView(k)) {
          any = true;
          if (k.state !== 2) allReady = false;
        }
      }
      if (allReady) {
        if (any) for (const k of kids) if (this.inView(k)) this.visit(k);
        return;
      }
      for (const k of kids) if (this.inView(k)) this.prefetch(k, this.distToBox(k));
    }
    if (n.state === 2) this.drawn.push(n);
    else this.want(n, -n.level * 1e7 + dist - 5e6);
  }

  /**
   * `parentMatrix` = matrixWorld of the group holding the terrain (a floating-origin root may offset it); all
   * selection maths is done in the group's local (= true world) frame.
   */
  update(camera: THREE.Camera, parentMatrix?: THREE.Matrix4) {
    this.frame++;
    camera.updateMatrixWorld();
    this.cam.setFromMatrixPosition(camera.matrixWorld);
    this.pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    if (parentMatrix) {
      this.pv.multiply(parentMatrix);
      this.inv.copy(parentMatrix).invert();
      this.cam.applyMatrix4(this.inv);
    }
    this.frustum.setFromProjectionMatrix(this.pv);

    // 1. integrate finished chunks (budgeted)
    this.pool.pump(this.fallbackBudgetMs);
    let made = 0;
    while (this.results.length > 0 && made < this.finalizePerFrame) {
      const r = this.results.shift()!;
      this.finalize(r.node, r.data);
      made++;
    }

    // 2. select visible nodes
    this.wanted.clear();
    this.prevDrawn = this.drawn;
    this.drawn = [];
    const top = MIN_SIZE * Math.pow(2, TOP_LEVEL);
    const c = this.cam;
    const x0 = Math.floor((c.x - this.maxViewDist) / top);
    const x1 = Math.floor((c.x + this.maxViewDist) / top);
    const z0 = Math.floor((c.z - this.maxViewDist) / top);
    const z1 = Math.floor((c.z + this.maxViewDist) / top);
    for (let iz = z0; iz <= z1; iz++) {
      for (let ix = x0; ix <= x1; ix++) {
        const key = 'r' + ix + ':' + iz;
        let root = this.roots.get(key);
        if (!root) {
          root = this.getNode(TOP_LEVEL, ix, iz, null);
          this.roots.set(key, root);
        }
        if (this.inView(root)) this.visit(root);
      }
    }

    // 3. toggle visibility
    for (const n of this.prevDrawn) {
      if (n.mesh) n.mesh.visible = false;
      if (n.water) n.water.visible = false;
    }
    let tris = 0;
    let water = 0;
    for (const n of this.drawn) {
      if (n.mesh) n.mesh.visible = true;
      if (n.water) {
        n.water.visible = true;
        water++;
      }
      tris += TRIS_PER_CHUNK;
    }

    // 4. dispatch generation jobs in priority order
    let slots = this.pool.freeSlots();
    if (slots > 0 && this.wanted.size > 0) {
      const list = Array.from(this.wanted.entries());
      list.sort((a, b) => a[1] - b[1]);
      for (let i = 0; i < list.length && slots > 0; i++, slots--) {
        const n = list[i][0];
        n.state = 1;
        this.pool.run({ type: 'terrain', size: n.size, x0: n.cx - n.size / 2, z0: n.cz - n.size / 2 }, (data) => {
          this.results.push({ node: n, data: data as ChunkData });
        });
      }
    }

    // 5. evict
    if (this.loaded > MAX_CACHED) this.evict();

    this.stats.loaded = this.loaded;
    this.stats.drawn = this.drawn.length;
    this.stats.waterDrawn = water;
    this.stats.triangles = tris;
    this.stats.pending = this.wanted.size;
    this.stats.inflight = this.pool.busy;
    this.stats.workers = this.pool.usingWorkers;
    this.stats.generatedThisFrame = made;
  }

  getStats(): TerrainStats {
    return this.stats;
  }

  /** true when everything wanted for the current view has been generated */
  isSettled(): boolean {
    return this.wanted.size === 0 && this.pool.busy === 0 && this.results.length === 0;
  }

  private finalize(node: Node, d: ChunkData) {
    if (node.state === 2) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(d.position, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(d.normal, 3));
    g.setAttribute('aMat', new THREE.BufferAttribute(d.mat, 4));
    g.setAttribute('aEnv', new THREE.BufferAttribute(d.env, 4));
    g.setAttribute('aMisc', new THREE.BufferAttribute(d.misc, 2));
    g.setAttribute('aExt', new THREE.BufferAttribute(d.ext, 4, true));
    g.setAttribute('aFlow', new THREE.BufferAttribute(d.flow, 4, true));
    const horBuf = new THREE.InterleavedBuffer(d.hor, 8);
    g.setAttribute('aHor', new THREE.InterleavedBufferAttribute(horBuf, 4, 0, true));
    g.setAttribute('aHor2', new THREE.InterleavedBufferAttribute(horBuf, 4, 4, true));
    g.setIndex(new THREE.BufferAttribute(this.indices, 1));
    // free the CPU copies once uploaded (chunks are regenerated on demand, never read back)
    for (const name of ['position', 'normal', 'aMat', 'aEnv', 'aMisc', 'aExt', 'aFlow']) {
      const a = g.getAttribute(name) as THREE.BufferAttribute;
      a.onUpload(() => { (a as unknown as { array: unknown }).array = null; });
    }
    horBuf.onUpload(() => { (horBuf as unknown as { array: unknown }).array = null; });
    const half = node.size / 2;
    const hasWater = d.minY < 3.5;
    const skirt = node.size / CHUNK_N * 1.1 + 1;
    const minY = (hasWater ? Math.min(d.minY, -2) : d.minY) - skirt;
    const maxY = hasWater ? Math.max(d.maxY, 4) : d.maxY;
    g.boundingBox = new THREE.Box3(new THREE.Vector3(-half, minY, -half), new THREE.Vector3(half, maxY, half));
    const cy = (minY + maxY) / 2;
    const hy = (maxY - minY) / 2;
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, cy, 0), Math.sqrt(2 * half * half + hy * hy) + 1);
    const mesh = new THREE.Mesh(g, this.material);
    mesh.position.set(node.cx, 0, node.cz);
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.visible = false;
    mesh.name = 'chunk';
    node.mesh = mesh;
    node.geom = g;
    this.group.add(mesh);
    if (hasWater) {
      const wm = new THREE.Mesh(g, this.waterMaterial);
      wm.position.copy(mesh.position);
      wm.matrixAutoUpdate = false;
      wm.updateMatrix();
      wm.visible = false;
      wm.renderOrder = 2;
      node.water = wm;
      this.group.add(wm);
    }
    node.minY = d.minY;
    node.maxY = d.maxY;
    node.hasData = true;
    node.updateBox();
    // propagate refined bounds to not-yet-loaded children
    if (node.children) for (const k of node.children) if (!k.hasData) { k.minY = d.minY; k.maxY = d.maxY; k.updateBox(); }
    node.state = 2;
    this.loaded++;
  }

  private evict() {
    const cand: Node[] = [];
    for (const n of this.nodes.values()) {
      if (n.state === 2 && n.level < TOP_LEVEL - 2 && this.frame - n.lastUsed > 240) cand.push(n);
    }
    cand.sort((a, b) => a.lastUsed - b.lastUsed);
    const target = this.loaded - Math.floor(MAX_CACHED * 0.85);
    for (let i = 0; i < Math.min(cand.length, target); i++) {
      const n = cand[i];
      if (n.mesh) this.group.remove(n.mesh);
      if (n.water) this.group.remove(n.water);
      n.geom?.dispose();
      n.mesh = null; n.water = null; n.geom = null;
      n.state = 0;
      this.loaded--;
    }
  }

  dispose() {
    for (const n of this.nodes.values()) n.geom?.dispose();
    this.material.dispose();
    this.waterMaterial.dispose();
    this.nodes.clear();
    this.roots.clear();
    this.group.clear();
  }
}

export const TERRAIN_VERTS_PER_CHUNK = VERTS_TOTAL;
