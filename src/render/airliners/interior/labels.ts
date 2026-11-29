/**
 * Procedural legends: text is drawn once into a canvas atlas (system sans-serif; no font files) and mapped onto small quads
 * in a single batch, so hundreds of panel labels cost one draw call. Without a DOM (unit tests) labels are skipped.
 */
import { CanvasTexture, LinearFilter, LinearMipmapLinearFilter, SRGBColorSpace } from 'three';
import { Batch, type RGB } from './batch';
import { hasDOM } from './materials';

interface Entry { u0: number; v0: number; u1: number; v1: number; aspect: number }

export class LabelAtlas {
  readonly texture: CanvasTexture | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private entries = new Map<string, Entry>();
  private cx = 2; private cy = 2;
  private readonly size = 1024; private readonly rowH = 40;
  private dirty = false;

  constructor() {
    if (!hasDOM()) return;
    const c = document.createElement('canvas'); c.width = c.height = this.size;
    this.ctx = c.getContext('2d');
    if (!this.ctx) return;
    const t = new CanvasTexture(c);
    t.colorSpace = SRGBColorSpace; t.generateMipmaps = true; t.minFilter = LinearMipmapLinearFilter; t.magFilter = LinearFilter; t.anisotropy = 8;
    this.texture = t;
  }

  get(text: string): Entry | null {
    if (!this.ctx) return null;
    const hit = this.entries.get(text);
    if (hit) return hit;
    const g = this.ctx;
    g.font = '600 26px "Helvetica Neue", Arial, "Liberation Sans", sans-serif';
    const w = Math.ceil(g.measureText(text).width) + 6;
    if (this.cx + w > this.size) { this.cx = 2; this.cy += this.rowH; }
    if (this.cy + this.rowH > this.size) return null;
    g.fillStyle = '#ffffff'; g.textBaseline = 'middle'; g.textAlign = 'left';
    g.fillText(text, this.cx + 3, this.cy + this.rowH / 2 + 1);
    const e: Entry = { u0: this.cx / this.size, u1: (this.cx + w) / this.size, v0: 1 - (this.cy + this.rowH) / this.size, v1: 1 - this.cy / this.size, aspect: w / this.rowH };
    this.entries.set(text, e);
    this.cx += w + 2;
    this.dirty = true;
    return e;
  }

  /** Call after all labels were requested. */
  finish() { if (this.texture && this.dirty) { this.texture.needsUpdate = true; this.dirty = false; } }
}

/** Basis for placing labels on a surface: `right` and `up` unit vectors in body space. */
export interface LabelFrame { right: [number, number, number]; up: [number, number, number] }

export class Labels {
  readonly batch = new Batch();
  readonly atlas = new LabelAtlas();
  /** Place `text` centred at p, `h` metres tall (text cap-height is ~60% of that), on a surface with the given frame. */
  put(text: string, p: [number, number, number], h: number, f: LabelFrame, color: RGB = 0xffffff, align: 'c' | 'l' | 'r' = 'c'): this {
    const e = this.atlas.get(text);
    if (!e) return this;
    const w = h * e.aspect;
    const off = align === 'c' ? 0 : align === 'l' ? w / 2 : -w / 2;
    const c: [number, number, number] = [p[0] + f.right[0] * off, p[1] + f.right[1] * off, p[2] + f.right[2] * off];
    const pt = (sx: number, sy: number): [number, number, number] => [
      c[0] + f.right[0] * sx * w / 2 + f.up[0] * sy * h / 2, c[1] + f.right[1] * sx * w / 2 + f.up[1] * sy * h / 2, c[2] + f.right[2] * sx * w / 2 + f.up[2] * sy * h / 2];
    const n: [number, number, number] = [
      f.right[1] * f.up[2] - f.right[2] * f.up[1], f.right[2] * f.up[0] - f.right[0] * f.up[2], f.right[0] * f.up[1] - f.right[1] * f.up[0]];
    this.batch.quadUV([pt(-1, -1), pt(1, -1), pt(1, 1), pt(-1, 1)], [[e.u0, e.v0], [e.u1, e.v0], [e.u1, e.v1], [e.u0, e.v1]], color, n);
    return this;
  }
}
