/** Canvas-2D helpers for the glass-cockpit displays (original generic styling; all vector, no assets). */
import { FONT, MONO } from '../draw';

export type C = CanvasRenderingContext2D;

/** Display palette: bright, saturated, readable in daylight. */
export const COL = {
  bg: '#05070a',
  panel: '#0d1218',
  panel2: '#161d26',
  line: '#2a3440',
  white: '#f3f6f9',
  grey: '#98a3ae',
  dim: '#5b6672',
  green: '#35e070',
  cyan: '#38e4ff',
  magenta: '#ff5ae8',
  amber: '#ffb21a',
  red: '#ff3a30',
  yellow: '#ffe53a',
  sky0: '#1e6fd9',
  sky1: '#7dbcf7',
  gnd0: '#b57a43',
  gnd1: '#5a3a1e',
  black: '#000',
} as const;

export { FONT, MONO };

export function txt(
  ctx: C, s: string, x: number, y: number, size: number, color: string = COL.white,
  align: CanvasTextAlign = 'center', weight: number | string = 700, mono = true,
): void {
  ctx.font = `${weight} ${size}px ${mono ? MONO : FONT}`;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.fillText(s, x, y);
}

/** Text with a dark outline so it stays legible over the horizon. */
export function txtO(ctx: C, s: string, x: number, y: number, size: number, color: string, align: CanvasTextAlign = 'center', weight: number | string = 800): void {
  ctx.font = `${weight} ${size}px ${MONO}`;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(3, size * 0.2);
  ctx.strokeStyle = 'rgba(0,0,0,0.85)';
  ctx.strokeText(s, x, y);
  ctx.fillStyle = color;
  ctx.fillText(s, x, y);
}

export function rrect(ctx: C, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

export function line(ctx: C, x0: number, y0: number, x1: number, y1: number, w: number, color: string, cap: CanvasLineCap = 'butt'): void {
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.lineWidth = w;
  ctx.strokeStyle = color;
  ctx.lineCap = cap;
  ctx.stroke();
}

export function poly(ctx: C, pts: [number, number][], fill?: string | null, stroke?: string | null, lw = 2, close = true): void {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  if (close) ctx.closePath();
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.lineWidth = lw; ctx.strokeStyle = stroke; ctx.lineJoin = 'round'; ctx.stroke(); }
}

/** Diagonal two-colour "barber pole" fill (limit speeds). */
export function hatch(ctx: C, x: number, y: number, w: number, h: number, c1: string, c2: string, step = 9): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.fillStyle = c2;
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = c1;
  ctx.lineWidth = step * 0.5;
  ctx.beginPath();
  for (let k = -h; k < w + h; k += step) { ctx.moveTo(x + k, y + h); ctx.lineTo(x + k + h, y); }
  ctx.stroke();
  ctx.restore();
}

/** Labelled readout box: dark fill, coloured outline. */
export function box(ctx: C, x: number, y: number, w: number, h: number, outline: string, fill = 'rgba(0,0,0,0.92)', lw = 2.5): void {
  rrect(ctx, x, y, w, h, 3);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = lw;
  ctx.strokeStyle = outline;
  ctx.stroke();
}

/* ---------------- 7-segment digits (FCU windows) ---------------- */
const SEG: Record<string, number> = {
  '0': 0b1111110, '1': 0b0110000, '2': 0b1101101, '3': 0b1111001, '4': 0b0110011, '5': 0b1011011, '6': 0b1011111, '7': 0b1110000,
  '8': 0b1111111, '9': 0b1111011, '-': 0b0000001, ' ': 0,
};
/** Draw one 7-segment glyph; segments a..g are bits 6..0. Returns nothing. */
export function sevenSegChar(ctx: C, ch: string, x: number, y: number, w: number, h: number, on: string, off: string): void {
  const m = SEG[ch] ?? 0;
  const t = Math.max(3, w * 0.17);
  const gap = t * 0.18;
  const hw = w - t * 1.1;
  const segs: [number, number, number, number, boolean][] = [
    [x + t * 0.55, y, hw, t, true], // a
    [x + w - t, y + t * 0.55, t, h / 2 - t * 0.8, false], // b
    [x + w - t, y + h / 2 + t * 0.25, t, h / 2 - t * 0.8, false], // c
    [x + t * 0.55, y + h - t, hw, t, true], // d
    [x, y + h / 2 + t * 0.25, t, h / 2 - t * 0.8, false], // e
    [x, y + t * 0.55, t, h / 2 - t * 0.8, false], // f
    [x + t * 0.55, y + h / 2 - t / 2, hw, t, true], // g
  ];
  segs.forEach(([sx, sy, sw, sh, horiz], i) => {
    const bit = 1 << (6 - i);
    const lit = (m & bit) !== 0;
    ctx.fillStyle = lit ? on : off;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(sx + gap, sy + sh / 2); ctx.lineTo(sx + sh / 2 + gap, sy); ctx.lineTo(sx + sw - sh / 2 - gap, sy); ctx.lineTo(sx + sw - gap, sy + sh / 2);
      ctx.lineTo(sx + sw - sh / 2 - gap, sy + sh); ctx.lineTo(sx + sh / 2 + gap, sy + sh);
    } else {
      ctx.moveTo(sx + sw / 2, sy + gap); ctx.lineTo(sx + sw, sy + sw / 2 + gap); ctx.lineTo(sx + sw, sy + sh - sw / 2 - gap); ctx.lineTo(sx + sw / 2, sy + sh - gap);
      ctx.lineTo(sx, sy + sh - sw / 2 - gap); ctx.lineTo(sx, sy + sw / 2 + gap);
    }
    ctx.closePath();
    ctx.fill();
  });
}

export function sevenSeg(ctx: C, s: string, x: number, y: number, cw: number, h: number, on: string, off: string, gap = cw * 0.28): void {
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '.') {
      ctx.fillStyle = on;
      ctx.beginPath();
      ctx.arc(x - gap * 0.5, y + h - cw * 0.1, cw * 0.1, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    sevenSegChar(ctx, ch, x, y, cw, h, on, off);
    x += cw + gap;
  }
}
