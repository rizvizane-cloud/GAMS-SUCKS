/** Flight-control-unit strip (1536 x 384) and standby instrument (512 x 512). Both are display-only. */
import { C, COL, line, poly, rrect, sevenSeg, txt } from './gfx';
import { GlassModel } from './model';
import { DEG, wrap360 } from '../dynamics';
import { tapeY } from './logic';

export const FCU_W = 1536, FCU_H = 384;
const SEG_ON = '#ffae1c', SEG_OFF = '#2b1c05';

function window7(ctx: C, x: number, y: number, w: number, h: number, text: string, managedDot: boolean): void {
  rrect(ctx, x, y, w, h, 8);
  ctx.fillStyle = '#080604'; ctx.fill();
  ctx.lineWidth = 4; ctx.strokeStyle = '#3a4048'; ctx.stroke();
  const digits = text.replace('.', '').length;
  const cw = Math.min(46, (w - 40) / (digits * 1.3));
  const ch = h - 34;
  const tw = digits * cw + (digits - 1) * cw * 0.28;
  sevenSeg(ctx, text, x + (w - tw) / 2 + (text.startsWith('.') ? cw * 0.3 : 0), y + 17, cw, ch, SEG_ON, SEG_OFF);
  if (managedDot) { ctx.fillStyle = SEG_ON; ctx.beginPath(); ctx.arc(x + w - 16, y + h / 2, 7, 0, Math.PI * 2); ctx.fill(); }
}

function button(ctx: C, x: number, y: number, w: number, h: number, label: string, lit: boolean, sub?: string): void {
  rrect(ctx, x, y, w, h, 10);
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, '#2b323b'); g.addColorStop(1, '#14181d');
  ctx.fillStyle = g; ctx.fill();
  ctx.lineWidth = 2.5; ctx.strokeStyle = '#4b555f'; ctx.stroke();
  // light bar
  rrect(ctx, x + 14, y + 12, w - 28, 12, 4);
  ctx.fillStyle = lit ? COL.green : '#17301f'; ctx.fill();
  if (lit) { ctx.shadowColor = COL.green; ctx.shadowBlur = 14; ctx.fill(); ctx.shadowBlur = 0; }
  txt(ctx, label, x + w / 2, y + h / 2 + 10, 25, lit ? COL.white : COL.grey, 'center', 800);
  if (sub) txt(ctx, sub, x + w / 2, y + h - 12, 14, COL.dim, 'center', 700);
}

function knob(ctx: C, cx: number, cy: number, r: number, label: string): void {
  let g = ctx.createRadialGradient(cx - r * 0.3, cy - r * 0.35, r * 0.1, cx, cy, r);
  g.addColorStop(0, '#59616b'); g.addColorStop(0.7, '#20262d'); g.addColorStop(1, '#0c0f12');
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fillStyle = g; ctx.fill();
  ctx.lineWidth = 3; ctx.strokeStyle = '#5c6670'; ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,0.10)'; ctx.lineWidth = 2;
  for (let i = 0; i < 28; i++) { const a = (i / 28) * Math.PI * 2; ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * (r - 9), cy + Math.sin(a) * (r - 9)); ctx.lineTo(cx + Math.cos(a) * (r - 3), cy + Math.sin(a) * (r - 3)); ctx.stroke(); }
  line(ctx, cx, cy - r + 6, cx, cy - r * 0.45, 4, COL.white, 'round');
  g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r * 0.4);
  g.addColorStop(0, '#2a3036'); g.addColorStop(1, '#14181c');
  ctx.beginPath(); ctx.arc(cx, cy, r * 0.4, 0, Math.PI * 2); ctx.fillStyle = g; ctx.fill();
  txt(ctx, label, cx, cy + r + 24, 20, COL.grey, 'center', 800);
}

export function drawFcu(ctx: C, m: GlassModel): void {
  const ap = m.ap;
  // panel
  const g = ctx.createLinearGradient(0, 0, 0, FCU_H);
  g.addColorStop(0, '#222930'); g.addColorStop(1, '#14181d');
  ctx.fillStyle = g; ctx.fillRect(0, 0, FCU_W, FCU_H);
  ctx.strokeStyle = '#3a434d'; ctx.lineWidth = 4; ctx.strokeRect(2, 2, FCU_W - 4, FCU_H - 4);

  // left button cluster
  button(ctx, 36, 36, 118, 96, 'FD', ap.fd);
  button(ctx, 168, 36, 118, 96, 'LOC', ap.lateral === 'LOC' || ap.lateral === 'ROLLOUT');
  button(ctx, 300, 36, 118, 96, 'APPR', ap.vertical === 'GS' || ap.vertical === 'FLARE');
  button(ctx, 36, 160, 118, 96, 'AP1', ap.ap);
  button(ctx, 168, 160, 118, 96, 'AP2', false);
  button(ctx, 300, 160, 118, 96, 'A/THR', ap.athr);
  // mode readout
  txt(ctx, ap.lateral === 'OFF' ? '' : 'LAT ' + ap.lateral, 36, 300, 22, COL.green, 'left', 800);
  txt(ctx, ap.vertical === 'OFF' ? '' : 'VERT ' + ap.vertical, 36, 334, 22, COL.green, 'left', 800);
  txt(ctx, ap.speedMode === 'OFF' ? '' : 'SPD ' + ap.speedMode, 240, 300, 22, COL.green, 'left', 800);

  // windows
  const wy = 74, wh = 112;
  const cols = [470, 780, 1090];
  // speed / mach
  const mach = ap.speedMode === 'MACH';
  const spdText = ap.speedMode === 'OFF' ? '---' : mach ? '.' + String(Math.round(ap.targetMach * 100)).padStart(2, '0') : String(Math.round(ap.targetSpeedKt)).padStart(3, '0');
  txt(ctx, 'SPD', 470 + 66, 34, 24, !mach ? COL.white : COL.dim, 'center', 800);
  txt(ctx, 'MACH', 470 + 160, 34, 24, mach ? COL.white : COL.dim, 'center', 800);
  window7(ctx, 470, wy, 270, wh, spdText, !!ap.speedManaged);
  knob(ctx, 470 + 135, 284, 52, 'SPEED');
  // heading
  const trk = ap.lateral === 'TRK';
  const hdgOn = ap.lateral === 'HDG' || trk;
  txt(ctx, 'HDG', 780 + 66, 34, 24, !trk ? COL.white : COL.dim, 'center', 800);
  txt(ctx, 'TRK', 780 + 160, 34, 24, trk ? COL.white : COL.dim, 'center', 800);
  window7(ctx, 780, wy, 270, wh, ap.lateral === 'OFF' && ap.targetHeadingDeg === 0 ? '---' : String(Math.round(wrap360(ap.targetHeadingDeg)) || 360).padStart(3, '0'), !hdgOn && ap.lateral === 'NAV');
  knob(ctx, 780 + 135, 284, 52, 'HEADING');
  // altitude
  txt(ctx, 'ALT', 1090 + 135, 34, 24, COL.white, 'center', 800);
  window7(ctx, 1090, wy, 270, wh, String(Math.max(0, Math.round(ap.targetAltitudeFt))).padStart(5, '0'), false);
  knob(ctx, 1090 + 135, 284, 52, 'ALTITUDE');
  void cols;
  // vertical speed
  const vsOn = ap.vertical === 'VS';
  const fpa = ap.vertical === 'FPA';
  txt(ctx, fpa ? 'FPA' : 'V/S', 1390 + 54, 34, 24, COL.white, 'center', 800);
  const vsText = vsOn ? (ap.targetVsFpm >= 0 ? '+' : '-') + String(Math.min(9999, Math.abs(Math.round(ap.targetVsFpm / 100) * 100))).padStart(4, '0') : '-----';
  // narrower window
  rrect(ctx, 1390, wy, 120, wh, 8);
  ctx.fillStyle = '#080604'; ctx.fill(); ctx.lineWidth = 4; ctx.strokeStyle = '#3a4048'; ctx.stroke();
  const t = vsText.length;
  const cw = 18, tw = t * cw + (t - 1) * cw * 0.28;
  sevenSeg(ctx, vsText, 1390 + (120 - tw) / 2, wy + 22, cw, wh - 44, SEG_ON, SEG_OFF);
  knob(ctx, 1390 + 60, 284, 44, 'V/S');
  void line; void poly; void DEG;
}

/* ------------------------------------------------------------------ standby instrument */
export const STBY_W = 512, STBY_H = 512;
export function drawStandby(ctx: C, m: GlassModel): void {
  ctx.fillStyle = '#04060a';
  ctx.fillRect(0, 0, STBY_W, STBY_H);
  const cx = 256, cy = 236, ppd = 5.2;
  // horizon
  ctx.save();
  ctx.beginPath(); ctx.rect(110, 70, 292, 330); ctx.clip();
  ctx.translate(cx, cy); ctx.rotate(-m.roll * DEG); ctx.translate(0, m.pitch * ppd);
  let g = ctx.createLinearGradient(0, -300, 0, 0); g.addColorStop(0, COL.sky0); g.addColorStop(1, COL.sky1);
  ctx.fillStyle = g; ctx.fillRect(-700, -900, 1400, 900);
  g = ctx.createLinearGradient(0, 0, 0, 300); g.addColorStop(0, COL.gnd0); g.addColorStop(1, COL.gnd1);
  ctx.fillStyle = g; ctx.fillRect(-700, 0, 1400, 900);
  line(ctx, -700, 0, 700, 0, 3, COL.white);
  for (let p = -30; p <= 30; p += 5) {
    if (p === 0) continue;
    const y = -p * ppd; const maj = p % 10 === 0;
    line(ctx, maj ? -34 : -18, y, maj ? 34 : 18, y, 2.5, COL.white);
    if (maj) { txt(ctx, String(Math.abs(p)), -50, y, 15, COL.white, 'center', 700); txt(ctx, String(Math.abs(p)), 50, y, 15, COL.white, 'center', 700); }
  }
  ctx.restore();
  // roll pointer
  ctx.save(); ctx.translate(cx, cy); ctx.rotate(-m.roll * DEG);
  ctx.beginPath(); ctx.arc(0, 0, 150, (-90 - 45) * DEG, (-90 + 45) * DEG); ctx.lineWidth = 2; ctx.strokeStyle = COL.white; ctx.stroke();
  for (const a of [-45, -30, -20, -10, 10, 20, 30, 45]) { const s = Math.sin(a * DEG), c = -Math.cos(a * DEG); line(ctx, s * 150, c * 150, s * 138, c * 138, 2.5, COL.white); }
  poly(ctx, [[0, -150], [-8, -164], [8, -164]], COL.white, null);
  ctx.restore();
  poly(ctx, [[cx, -150 + cy + 0], [cx - 8, cy - 134], [cx + 8, cy - 134]], COL.yellow, null);
  // aircraft symbol
  for (const s of [-1, 1]) { ctx.save(); ctx.translate(cx, cy); ctx.scale(s, 1); poly(ctx, [[24, -3], [78, -3], [78, 5], [30, 5], [30, 16], [24, 16]], COL.yellow, '#1a1200', 1.5); ctx.restore(); }
  ctx.fillStyle = COL.yellow; ctx.fillRect(cx - 4, cy - 4, 8, 8);
  ctx.strokeStyle = COL.line; ctx.lineWidth = 2; ctx.strokeRect(110, 70, 292, 330);
  // speed tape
  ctx.save(); ctx.beginPath(); ctx.rect(8, 70, 96, 330); ctx.clip();
  ctx.fillStyle = 'rgba(14,18,24,0.95)'; ctx.fillRect(8, 70, 96, 330);
  const cur = Math.max(30, m.ias);
  for (let v = Math.floor((cur - 40) / 10) * 10; v <= cur + 40; v += 10) {
    if (v < 30) continue; const y = tapeY(v, cur, 4.0, cy);
    line(ctx, 80, y, 104, y, 2.5, COL.white);
    if (v % 20 === 0) txt(ctx, String(v), 72, y, 20, COL.white, 'right', 700);
  }
  ctx.restore();
  rrect(ctx, 16, cy - 20, 90, 40, 4); ctx.fillStyle = '#000'; ctx.fill(); ctx.lineWidth = 2.5; ctx.strokeStyle = COL.yellow; ctx.stroke();
  txt(ctx, String(Math.round(m.ias)), 98, cy + 1, 30, COL.white, 'right', 800);
  // altitude tape
  ctx.save(); ctx.beginPath(); ctx.rect(408, 70, 96, 330); ctx.clip();
  ctx.fillStyle = 'rgba(14,18,24,0.95)'; ctx.fillRect(408, 70, 96, 330);
  for (let v = Math.floor((m.alt - 330) / 100) * 100; v <= m.alt + 330; v += 100) {
    const y = tapeY(v, m.alt, 0.4, cy);
    line(ctx, 408, y, 428, y, 2.5, COL.white);
    if (v % 200 === 0) txt(ctx, String(v), 436, y, 18, COL.white, 'left', 700);
  }
  ctx.restore();
  rrect(ctx, 400, cy - 20, 106, 40, 4); ctx.fillStyle = '#000'; ctx.fill(); ctx.lineWidth = 2.5; ctx.strokeStyle = COL.yellow; ctx.stroke();
  txt(ctx, String(Math.round(m.alt / 10) * 10), 500, cy + 1, 28, COL.green, 'right', 800);
  // footer
  txt(ctx, 'STBY', 256, 28, 22, COL.amber, 'center', 800);
  txt(ctx, m.baro.std ? 'STD' : String(Math.round(m.baro.hpa)), 456, 432, 24, COL.cyan, 'center', 800);
  txt(ctx, 'M ' + m.mach.toFixed(3).replace('0.', '.'), 56, 432, 22, COL.green, 'center', 800);
  txt(ctx, 'HDG ' + String(Math.round(m.hdg) || 360).padStart(3, '0'), 256, 432, 24, COL.white, 'center', 800);
  txt(ctx, 'VS ' + Math.round(m.vs / 50) * 50, 256, 470, 20, COL.green, 'center', 700);
}
