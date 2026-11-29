/** Canvas-2D drawing primitives for the analog instruments (all vector, no assets). */
import { DEG } from './dynamics';

export type C = CanvasRenderingContext2D;

export const FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Liberation Sans", "DejaVu Sans", sans-serif';
export const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", "DejaVu Sans Mono", monospace';

export const INK = '#ecebe4'; // dial markings
export const INK_DIM = '#a9aaa6';
export const AMBER = '#ffb020';
export const RED = '#e5372b';
export const GREEN = '#2fb04a';
export const YELLOW = '#f2d030';
export const ORANGE = '#ff9d1c';

/** Point at clock-angle `a` (deg clockwise from 12 o'clock) and radius r. */
export function pt(a: number, r: number): [number, number] {
  const t = a * DEG;
  return [Math.sin(t) * r, -Math.cos(t) * r];
}

export function arcDeg(ctx: C, r: number, a0: number, a1: number, width: number, color: string | CanvasGradient): void {
  if (a1 < a0) [a0, a1] = [a1, a0];
  ctx.beginPath();
  ctx.arc(0, 0, r, (a0 - 90) * DEG, (a1 - 90) * DEG);
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.lineCap = 'butt';
  ctx.stroke();
}

export function tick(ctx: C, a: number, r0: number, r1: number, width: number, color = INK): void {
  const [x0, y0] = pt(a, r0);
  const [x1, y1] = pt(a, r1);
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.lineCap = 'butt';
  ctx.stroke();
}

export function text(
  ctx: C, s: string, x: number, y: number, size: number, color = INK,
  weight: number | string = 600, align: CanvasTextAlign = 'center', family = FONT,
): void {
  ctx.font = `${weight} ${size}px ${family}`;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.fillText(s, x, y);
}

/** Text placed on the dial at clock-angle a / radius r, kept upright. */
export function dialText(ctx: C, s: string, a: number, r: number, size: number, color = INK, weight: number | string = 600): void {
  const [x, y] = pt(a, r);
  text(ctx, s, x, y, size, color, weight);
}

export function circle(ctx: C, x: number, y: number, r: number): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
}

export function roundRect(ctx: C, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** Tiny deterministic PRNG so the grain texture is identical every run. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Slotted screw head. */
export function screw(ctx: C, x: number, y: number, r: number, rot: number): void {
  ctx.save();
  ctx.translate(x, y);
  const g = ctx.createRadialGradient(-r * 0.3, -r * 0.3, r * 0.1, 0, 0, r);
  g.addColorStop(0, '#8d9096');
  g.addColorStop(0.6, '#4a4d52');
  g.addColorStop(1, '#202226');
  circle(ctx, 0, 0, r);
  ctx.fillStyle = g;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(0,0,0,0.6)';
  ctx.stroke();
  ctx.rotate(rot);
  ctx.beginPath();
  ctx.moveTo(-r * 0.75, 0);
  ctx.lineTo(r * 0.75, 0);
  ctx.lineWidth = r * 0.28;
  ctx.strokeStyle = '#15161a';
  ctx.stroke();
  ctx.restore();
}

export interface NeedleOpts {
  len: number; tail?: number; width?: number; color?: string; hub?: number; arrow?: boolean; tipWidth?: number;
}

function needleShape(ctx: C, o: NeedleOpts): void {
  const w = o.width ?? 8;
  const tail = o.tail ?? o.len * 0.18;
  const tw = (o.tipWidth ?? 0.25) * w;
  ctx.beginPath();
  if (o.arrow) {
    const hl = w * 2.1;
    ctx.moveTo(-w * 0.45, tail);
    ctx.lineTo(-w * 0.45, -o.len + hl);
    ctx.lineTo(-w * 1.05, -o.len + hl);
    ctx.lineTo(0, -o.len);
    ctx.lineTo(w * 1.05, -o.len + hl);
    ctx.lineTo(w * 0.45, -o.len + hl);
    ctx.lineTo(w * 0.45, tail);
  } else {
    ctx.moveTo(-w * 0.32, tail);
    ctx.lineTo(-w * 0.5, 0);
    ctx.lineTo(-tw / 2, -o.len);
    ctx.lineTo(tw / 2, -o.len);
    ctx.lineTo(w * 0.5, 0);
    ctx.lineTo(w * 0.32, tail);
  }
  ctx.closePath();
}

/** Needle pivoting about the current origin; angle in clock-degrees. */
export function needle(ctx: C, angle: number, o: NeedleOpts): void {
  // soft shadow (offset in dial space, as if the needle floats above the face)
  ctx.save();
  ctx.translate(3.2, 4.2);
  ctx.rotate(angle * DEG);
  needleShape(ctx, o);
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.rotate(angle * DEG);
  needleShape(ctx, o);
  const w = o.width ?? 8;
  const g = ctx.createLinearGradient(-w / 2, 0, w / 2, 0);
  const base = o.color ?? '#f6f3ea';
  g.addColorStop(0, base);
  g.addColorStop(0.5, '#ffffff');
  g.addColorStop(1, base);
  ctx.fillStyle = o.color ? o.color : g;
  ctx.fill();
  ctx.lineWidth = 0.8;
  ctx.strokeStyle = 'rgba(0,0,0,0.45)';
  ctx.stroke();
  ctx.restore();
  if (o.hub) hub(ctx, o.hub);
}

export function hub(ctx: C, r: number): void {
  const g = ctx.createRadialGradient(-r * 0.35, -r * 0.4, r * 0.1, 0, 0, r);
  g.addColorStop(0, '#9a9da3');
  g.addColorStop(0.55, '#4b4e54');
  g.addColorStop(1, '#17181b');
  circle(ctx, 0, 0, r);
  ctx.fillStyle = g;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(0,0,0,0.7)';
  ctx.stroke();
  circle(ctx, 0, 0, r * 0.22);
  ctx.fillStyle = '#0c0c0e';
  ctx.fill();
}

/** Bezel, recessed face and mounting screws. Origin at gauge centre. R = outer radius, F = face radius. */
export function mount(ctx: C, R: number, F: number, rot = 0.4): void {
  // soft drop shadow on the panel
  let g = ctx.createRadialGradient(0, 0, R * 0.92, 0, 0, R * 1.2);
  g.addColorStop(0, 'rgba(0,0,0,0.6)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  circle(ctx, 0, 0, R * 1.2);
  ctx.fillStyle = g;
  ctx.fill();

  // anodised bezel
  g = ctx.createLinearGradient(-R, -R, R, R);
  g.addColorStop(0, '#55585f');
  g.addColorStop(0.35, '#1f2125');
  g.addColorStop(0.7, '#0d0e10');
  g.addColorStop(1, '#2d3035');
  circle(ctx, 0, 0, R);
  ctx.fillStyle = g;
  ctx.fill();
  // outer rim catch-light
  g = ctx.createLinearGradient(-R, -R, R, R);
  g.addColorStop(0, 'rgba(255,255,255,0.35)');
  g.addColorStop(0.45, 'rgba(255,255,255,0)');
  g.addColorStop(1, 'rgba(255,255,255,0.12)');
  circle(ctx, 0, 0, R - 1);
  ctx.lineWidth = 2;
  ctx.strokeStyle = g;
  ctx.stroke();
  // knurled retaining ring
  ctx.save();
  const nk = Math.round(R * 0.9);
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  for (let i = 0; i < nk; i++) {
    const a = (i / nk) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * (R - 6), Math.sin(a) * (R - 6));
    ctx.lineTo(Math.cos(a) * (R - 2), Math.sin(a) * (R - 2));
    ctx.stroke();
  }
  ctx.restore();
  // chrome lip around the glass
  const lipR = (R + F) / 2 + (R - F) * 0.12;
  g = ctx.createLinearGradient(-lipR, -lipR, lipR, lipR);
  g.addColorStop(0, '#0b0b0d');
  g.addColorStop(0.5, '#7b7e85');
  g.addColorStop(1, '#17181b');
  circle(ctx, 0, 0, lipR);
  ctx.lineWidth = Math.max(2, (R - F) * 0.28);
  ctx.strokeStyle = g;
  ctx.stroke();

  // recessed face
  g = ctx.createRadialGradient(-F * 0.25, -F * 0.3, F * 0.1, 0, 0, F);
  g.addColorStop(0, '#1d1f23');
  g.addColorStop(0.7, '#0e0f11');
  g.addColorStop(1, '#050506');
  circle(ctx, 0, 0, F);
  ctx.fillStyle = g;
  ctx.fill();

  const sx = R * 0.76;
  screw(ctx, -sx, -sx, 8.5, rot);
  screw(ctx, sx, -sx, 8.5, rot + 1.1);
  screw(ctx, sx, sx, 8.5, rot + 2.3);
  screw(ctx, -sx, sx, 8.5, rot + 0.2);
}

/** Cover glass: vignette, diagonal sheen, soft edge reflections. Origin at gauge centre. */
export function glass(ctx: C, F: number): void {
  ctx.save();
  circle(ctx, 0, 0, F);
  ctx.clip();
  // inner edge shadow where the face meets the bezel
  let g = ctx.createRadialGradient(0, 0, F * 0.8, 0, 0, F);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, 'rgba(0,0,0,0.5)');
  ctx.fillStyle = g;
  ctx.fillRect(-F, -F, F * 2, F * 2);
  // large diagonal sheen
  g = ctx.createLinearGradient(-F * 0.9, -F * 0.9, F * 0.5, F * 0.1);
  g.addColorStop(0, 'rgba(255,255,255,0.20)');
  g.addColorStop(0.5, 'rgba(255,255,255,0.05)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.beginPath();
  ctx.moveTo(-F, -F * 0.2);
  ctx.bezierCurveTo(-F * 0.7, -F * 0.75, -F * 0.2, -F * 0.98, F * 0.45, -F * 0.9);
  ctx.bezierCurveTo(F * 0.1, -F * 0.55, -F * 0.45, -F * 0.2, -F, F * 0.15);
  ctx.closePath();
  ctx.fillStyle = g;
  ctx.fill();
  // small bright hotspot upper-left
  g = ctx.createRadialGradient(-F * 0.5, -F * 0.58, 0, -F * 0.5, -F * 0.58, F * 0.35);
  g.addColorStop(0, 'rgba(255,255,255,0.10)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(-F, -F, F * 2, F * 2);
  // faint reflected rim light bottom-right
  ctx.beginPath();
  ctx.arc(0, 0, F * 0.965, 0.15 * Math.PI, 0.6 * Math.PI);
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(190,215,255,0.10)';
  ctx.stroke();
  ctx.restore();
}

/** Static mini-gauge mount (cluster dials). */
export function miniMount(ctx: C, R: number, F: number): void {
  let g = ctx.createLinearGradient(-R, -R, R, R);
  g.addColorStop(0, '#4a4d54');
  g.addColorStop(0.5, '#15161a');
  g.addColorStop(1, '#2a2c31');
  circle(ctx, 0, 0, R);
  ctx.fillStyle = g;
  ctx.fill();
  g = ctx.createLinearGradient(-F, -F, F, F);
  g.addColorStop(0, '#0a0a0b');
  g.addColorStop(0.5, '#6d7077');
  g.addColorStop(1, '#141518');
  circle(ctx, 0, 0, F + 2);
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = g;
  ctx.stroke();
  g = ctx.createRadialGradient(-F * 0.25, -F * 0.3, F * 0.1, 0, 0, F);
  g.addColorStop(0, '#1d1f23');
  g.addColorStop(1, '#060607');
  circle(ctx, 0, 0, F);
  ctx.fillStyle = g;
  ctx.fill();
}
