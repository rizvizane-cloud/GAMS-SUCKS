/** Engine / alert display ("eicas") and systems page ("ecam"), both 691 x 768. */
import { C, COL, box, line, poly, rrect, txt } from './gfx';
import { GlassModel } from './model';
import type { MsgLevel } from './logic';
import { DEG, clamp } from '../dynamics';

export const EICAS_W = 691, EICAS_H = 768;

const A0 = -125, A1 = 125; // dial sweep, degrees clockwise from 12 o'clock

function aPt(cx: number, cy: number, a: number, r: number): [number, number] {
  return [cx + Math.sin(a * DEG) * r, cy - Math.cos(a * DEG) * r];
}
function arcPath(ctx: C, cx: number, cy: number, r: number, a0: number, a1: number): void {
  ctx.beginPath();
  ctx.arc(cx, cy, r, (a0 - 90) * DEG, (a1 - 90) * DEG);
}

interface GaugeOpts {
  max: number; value: number; label: string; unit?: string; digits?: number; amberFrom?: number; redFrom?: number;
  major?: number; minor?: number; bad?: boolean; dead?: boolean; showMarks?: number[];
}
function gauge(ctx: C, cx: number, cy: number, R: number, o: GaugeOpts): void {
  const ang = (v: number) => A0 + (A1 - A0) * clamp(v / o.max, 0, 1.04);
  // face
  ctx.save();
  arcPath(ctx, cx, cy, R, A0, A1);
  ctx.lineWidth = 3; ctx.strokeStyle = COL.white; ctx.stroke();
  if (o.amberFrom !== undefined) { arcPath(ctx, cx, cy, R + 5, ang(o.amberFrom), ang(o.redFrom ?? o.max)); ctx.lineWidth = 8; ctx.strokeStyle = COL.amber; ctx.stroke(); }
  if (o.redFrom !== undefined) { arcPath(ctx, cx, cy, R + 5, ang(o.redFrom), A1 + 3); ctx.lineWidth = 8; ctx.strokeStyle = COL.red; ctx.stroke(); }
  const major = o.major ?? o.max / 5;
  for (let v = 0; v <= o.max + 1e-6; v += major) {
    const a = ang(v);
    const [x0, y0] = aPt(cx, cy, a, R), [x1, y1] = aPt(cx, cy, a, R - 14);
    line(ctx, x0, y0, x1, y1, 3, COL.white);
    const [tx, ty] = aPt(cx, cy, a, R - 30);
    txt(ctx, String(Math.round(o.max <= 12 ? v : v / (o.max >= 200 ? 100 : 10))), tx, ty, 15, COL.grey, 'center', 700);
  }
  if (o.minor) for (let v = 0; v <= o.max + 1e-6; v += o.minor) { const a = ang(v); const [x0, y0] = aPt(cx, cy, a, R), [x1, y1] = aPt(cx, cy, a, R - 7); line(ctx, x0, y0, x1, y1, 2, COL.grey); }
  // needle
  const v = o.dead ? 0 : o.value;
  const col = o.dead ? COL.amber : o.redFrom !== undefined && v >= o.redFrom ? COL.red : o.amberFrom !== undefined && v >= o.amberFrom ? COL.amber : COL.green;
  const a = ang(v);
  const [nx, ny] = aPt(cx, cy, a, R - 4);
  line(ctx, cx, cy, nx, ny, 5, col, 'butt');
  ctx.beginPath(); ctx.arc(cx, cy, 6, 0, Math.PI * 2); ctx.fillStyle = COL.panel2; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = col; ctx.stroke();
  ctx.restore();
  // digital readout
  const dig = o.digits ?? 1;
  const txtV = o.dead ? 'XX' : v.toFixed(dig);
  const bw = R * 1.6, bh = Math.max(28, R * 0.36);
  box(ctx, cx - bw / 2, cy + R * 0.42, bw, bh, col === COL.green ? COL.line : col, 'rgba(0,0,0,0.9)', 1.8);
  txt(ctx, txtV, cx + bw / 2 - 8, cy + R * 0.42 + bh / 2 + 1, Math.max(21, R * 0.3), col, 'right', 800);
  txt(ctx, o.label, cx - bw / 2 + 8, cy + R * 0.42 + bh / 2 + 1, Math.max(16, R * 0.2), COL.cyan, 'left', 800);
}

function colX(m: GlassModel, i: number): number {
  const n = m.nEng;
  const w = EICAS_W / n;
  return w * (i + 0.5);
}

function drawEnginePanel(ctx: C, m: GlassModel, top: number): void {
  const tp = m.turboprop;
  const n = m.nEng;
  const R = n > 2 ? 66 : 98;
  m.engines.forEach((e, i) => {
    const g = m.gauges[i];
    const cx = colX(m, i);
    const dead = !e.running;
    // title
    txt(ctx, `ENG ${i + 1}`, cx, top + 6, 17, COL.grey, 'center', 800);
    if (tp) {
      gauge(ctx, cx, top + 34 + R, R, { max: 120, value: g.torque, label: 'TQ', digits: 0, amberFrom: 100, redFrom: 108, major: 20, minor: 10, dead });
    } else {
      gauge(ctx, cx, top + 34 + R, R, { max: 120, value: g.n1, label: 'N1', digits: 1, amberFrom: 100, redFrom: 104, major: 20, minor: 10, dead });
    }
    const eg = top + 34 + R * 2 + 86;
    gauge(ctx, cx, eg, R * 0.78, { max: 1000, value: g.egt, label: tp ? 'ITT' : 'EGT', digits: 0, amberFrom: tp ? 750 : 900, redFrom: tp ? 820 : 960, major: 200, minor: 100, dead: false });
    // secondary digital rows
    let y = eg + R * 0.78 * 0.42 + R * 0.78 * 0.4 + 30;
    const row = (label: string, val: string, col: string = COL.green) => {
      txt(ctx, label, cx - 82, y, 18, COL.cyan, 'left', 800);
      txt(ctx, val, cx + 78, y, 22, col, 'right', 800);
      y += 27;
    };
    if (tp) {
      row('NP %', g.n1.toFixed(0)); row('NG %', g.n2.toFixed(1));
    } else {
      row('N2 %', g.n2.toFixed(1));
    }
    row('FF KG/H', Math.round(g.ff).toString());
    if (n <= 2) row('OIL PSI', Math.round(g.oilP).toString(), g.oilP < 15 && e.running ? COL.red : COL.green);
    if (n <= 2) row('OIL °C', Math.round(g.oilT).toString());
    if (e.failed || (dead && !m.s.onGround)) txt(ctx, 'FAIL', cx, top + 34 + R * 2 + 16, 22, COL.red, 'center', 800);
  });
}

function drawLevelRow(ctx: C, m: GlassModel, y: number): void {
  // flaps / slats / gear / speedbrake summary
  line(ctx, 14, y - 14, EICAS_W - 14, y - 14, 1.5, COL.line);
  const info = m.info;
  const flapsCol = Math.abs(m.flapsDeg - Math.round(m.flapsDeg)) > 0.4 ? COL.amber : COL.green;
  txt(ctx, 'FLAPS', 22, y + 8, 17, COL.cyan, 'left', 800);
  txt(ctx, m.flapsDeg > 0.4 ? String(Math.round(m.flapsDeg)) : '0', 100, y + 8, 28, flapsCol, 'left', 800);
  if (info.slats) txt(ctx, m.slats > 0.1 ? 'SLATS EXT' : 'SLATS RET', 22, y + 38, 15, m.slats > 0.1 ? COL.green : COL.grey, 'left', 700);
  // gear
  txt(ctx, 'L/G', 300, y + 8, 17, COL.cyan, 'left', 800);
  const gcol = m.gear > 0.98 ? COL.green : m.gear < 0.02 ? COL.white : COL.amber;
  const gtxt = !info.retractableGear ? 'FIXED' : m.gear > 0.98 ? 'DOWN' : m.gear < 0.02 ? 'UP' : 'TRANSIT';
  txt(ctx, gtxt, 352, y + 8, 24, gcol, 'left', 800);
  [[-1], [0], [1]].forEach(([k], i) => {
    const gx = 330 + i * 34, gy = y + 36;
    const dn = m.gear > 0.98;
    poly(ctx, [[gx, gy + 14], [gx - 12, gy - 4], [gx + 12, gy - 4]], dn ? COL.green : null, m.gear < 0.02 ? COL.grey : dn ? COL.green : COL.amber, 2.5);
    void k;
  });
  // speedbrake + reverser
  txt(ctx, 'SPD BRK', 500, y + 8, 17, COL.cyan, 'left', 800);
  txt(ctx, m.speedbrake > 0.03 ? Math.round(m.speedbrake * 100) + '%' : 'RET', 592, y + 8, 22, m.speedbrake > 0.03 ? COL.amber : COL.white, 'left', 800);
  if (info.reversers) txt(ctx, m.reverser > 0.05 ? (m.reverser > 0.95 ? 'REV' : 'REV TRANSIT') : 'REV STOWED', 500, y + 38, 15, m.reverser > 0.05 ? COL.green : COL.grey, 'left', 700);
}

function msgColor(l: MsgLevel): string {
  return l === 'warning' ? COL.red : l === 'caution' ? COL.amber : l === 'info' ? COL.white : COL.green;
}

function drawMessages(ctx: C, m: GlassModel, y0: number, max: number): void {
  line(ctx, 14, y0 - 12, EICAS_W - 14, y0 - 12, 1.5, COL.line);
  const list = m.msgs;
  if (!list.length) { txt(ctx, 'NO WARNINGS', 24, y0 + 12, 20, COL.dim, 'left', 700); return; }
  let y = y0 + 12;
  list.slice(0, max).forEach((msg) => {
    if (msg.level === 'warning' && !m.flash && false) return;
    const col = msgColor(msg.level);
    const bullet = msg.level === 'warning' || msg.level === 'caution' ? '■ ' : msg.level === 'memo' ? '  ' : '▸ ';
    txt(ctx, bullet + msg.text, 24, y, 22, col, 'left', 800);
    y += 28;
  });
  if (list.length > max) txt(ctx, '▼', EICAS_W - 30, y0 + 12 + (max - 1) * 28, 20, COL.white, 'center', 800);
}

function masterBox(ctx: C, m: GlassModel): void {
  const lvl = m.master;
  if (!lvl) return;
  const on = m.flash || lvl === 'caution';
  const col = lvl === 'warning' ? COL.red : COL.amber;
  if (on) {
    rrect(ctx, EICAS_W - 200, 6, 188, 30, 4);
    ctx.fillStyle = col; ctx.fill();
    txt(ctx, lvl === 'warning' ? 'MASTER WARN' : 'MASTER CAUT', EICAS_W - 106, 22, 19, lvl === 'warning' ? COL.white : '#1b1200', 'center', 800);
  }
}

export function drawEicas(ctx: C, m: GlassModel): void {
  ctx.fillStyle = COL.bg;
  ctx.fillRect(0, 0, EICAS_W, EICAS_H);
  txt(ctx, 'ENGINE', 22, 22, 22, COL.white, 'left', 800);
  masterBox(ctx, m);
  drawEnginePanel(ctx, m, 44);
  const n = m.nEng;
  const rowY = n > 2 ? 520 : 590;
  drawLevelRow(ctx, m, rowY);
  drawMessages(ctx, m, rowY + 76, n > 2 ? 6 : 3);
}

/* ------------------------------------------------------------------ systems page */
function cabinAltFt(altFt: number): number {
  return Math.max(0, Math.min(8000, altFt < 1500 ? altFt : 1500 + (altFt - 1500) * 0.19));
}
const pRatio = (ft: number): number => Math.pow(Math.max(0, 1 - 6.8755856e-6 * ft), 5.2559);

function drawWing(ctx: C, m: GlassModel, cx: number, y: number): void {
  const info = m.info;
  ctx.save();
  ctx.translate(cx, y);
  // fuselage + wings (plan view), schematic
  const half = 150;
  poly(ctx, [[-14, -34], [14, -34], [14, 90], [-14, 90]], '#1a222c', COL.grey, 2.5);
  for (const s of [-1, 1]) {
    ctx.save(); ctx.scale(s, 1);
    poly(ctx, [[14, 0], [half, 52], [half, 74], [14, 54]], '#141b23', COL.grey, 2.5);
    // slats (leading edge)
    if (info.slats) poly(ctx, [[18, 0], [half - 4, 50], [half - 6, 55 - m.slats * 0 + 0], [24, 8]], m.slats > 0.1 ? 'rgba(56,228,255,0.55)' : null, COL.cyan, 1.5);
    // flaps: filled according to deployment
    const f = clamp(m.flaps, 0, 1);
    poly(ctx, [[24, 58], [half - 12, 70], [half - 12, 70 + 6 + f * 22], [24, 58 + 6 + f * 18]], f > 0.02 ? COL.green : null, f > 0.02 ? COL.green : COL.grey, 2);
    // spoilers
    if (info.spoilers) {
      for (let k = 0; k < 4; k++) {
        const x0 = 36 + k * 26, y0 = 30 + k * 6;
        const lift = m.speedbrake * 20;
        poly(ctx, [[x0, y0 - lift], [x0 + 20, y0 + 3 - lift], [x0 + 20, y0 + 10], [x0, y0 + 7]], m.speedbrake > 0.02 ? COL.amber : null, m.speedbrake > 0.02 ? COL.amber : COL.grey, 1.8);
      }
    }
    ctx.restore();
  }
  poly(ctx, [[-14, 88], [-52, 112], [-52, 120], [-14, 104]], '#141b23', COL.grey, 2);
  poly(ctx, [[14, 88], [52, 112], [52, 120], [14, 104]], '#141b23', COL.grey, 2);
  txt(ctx, 'FLAPS ' + Math.round(m.flapsDeg), -half - 6, 90, 17, m.flapsDeg > 0.4 ? COL.green : COL.white, 'left', 800);
  if (info.spoilers) txt(ctx, 'SPLR ' + (m.speedbrake > 0.03 ? Math.round(m.speedbrake * 100) + '%' : 'RET'), half + 6, 90, 17, m.speedbrake > 0.03 ? COL.amber : COL.white, 'right', 800);
  ctx.restore();
}

function drawGearPanel(ctx: C, m: GlassModel, cx: number, y: number): void {
  const col = m.gear > 0.98 ? COL.green : m.gear < 0.02 ? COL.grey : COL.amber;
  txt(ctx, 'L/G', cx, y - 4, 18, COL.cyan, 'center', 800);
  const pos: [number, number][] = [[0, 8], [-64, 38], [64, 38]];
  pos.forEach(([dx, dy], i) => {
    const x = cx + dx, yy = y + dy + 10;
    rrect(ctx, x - 18, yy - 14, 36, 28, 4);
    ctx.fillStyle = m.gear > 0.98 ? 'rgba(53,224,112,0.22)' : 'rgba(0,0,0,0.4)'; ctx.fill();
    ctx.lineWidth = 2.5; ctx.strokeStyle = col; ctx.stroke();
    txt(ctx, m.gear > 0.98 ? 'DN' : m.gear < 0.02 ? 'UP' : '--', x, yy + 1, 16, col, 'center', 800);
    txt(ctx, ['NOSE', 'L', 'R'][i], x, yy + 28, 13, COL.grey, 'center', 700);
  });
  const c = m.controls;
  txt(ctx, 'A/BRK ' + (c?.autobrake ? ['', 'LO', 'MED', 'MAX'][c.autobrake] : 'OFF'), cx, y + 96, 17, c?.autobrake ? COL.green : COL.grey, 'center', 800);
  txt(ctx, 'BRK ' + Math.round((c?.brakes ?? 0) * 100) + '%', cx, y + 118, 15, (c?.brakes ?? 0) > 0.05 ? COL.amber : COL.grey, 'center', 700);
}

function drawFuel(ctx: C, m: GlassModel, x: number, y: number, w: number): void {
  txt(ctx, 'FUEL', x, y, 20, COL.white, 'left', 800);
  const cap = m.info.maxFuelKg;
  const total = m.fuel;
  const ff = m.engines.reduce((a, e) => a + e.ff, 0);
  const tanks = m.info.engines === 1 ? 1 : 2;
  for (let i = 0; i < tanks; i++) {
    const tx = x + 14 + i * 74, ty = y + 24, th = 96, tw = 44;
    const frac = clamp(total / cap, 0, 1);
    ctx.strokeStyle = COL.grey; ctx.lineWidth = 2; ctx.strokeRect(tx, ty, tw, th);
    ctx.fillStyle = frac < 0.1 ? COL.amber : COL.green;
    ctx.fillRect(tx + 3, ty + th - 3 - (th - 6) * frac, tw - 6, (th - 6) * frac);
    txt(ctx, Math.round((total / tanks) / 10) * 10 + '', tx + tw / 2, ty + th + 14, 15, COL.white, 'center', 700);
  }
  const rx = x + 14 + tanks * 74 + 6;
  txt(ctx, 'FOB', rx, y + 40, 15, COL.cyan, 'left', 800);
  txt(ctx, Math.round(total / 10) * 10 + ' KG', rx, y + 64, 25, total / cap < 0.1 ? COL.amber : COL.green, 'left', 800);
  txt(ctx, 'FF', rx, y + 92, 15, COL.cyan, 'left', 800);
  txt(ctx, Math.round(ff) + ' KG/H', rx, y + 112, 20, COL.green, 'left', 800);
  const endur = ff > 20 ? (total / ff) * 60 : 0;
  txt(ctx, endur > 0 ? `ENDUR ${Math.floor(endur / 60)}H${String(Math.round(endur % 60)).padStart(2, '0')}` : 'ENDUR --', rx, y + 136, 15, COL.grey, 'left', 700);
  void w;
}

export function drawEcam(ctx: C, m: GlassModel): void {
  ctx.fillStyle = COL.bg;
  ctx.fillRect(0, 0, EICAS_W, EICAS_H);
  txt(ctx, 'SYSTEMS', 22, 22, 22, COL.white, 'left', 800);
  masterBox(ctx, m);
  // flight controls
  txt(ctx, 'F/CTL', 22, 62, 17, COL.cyan, 'left', 800);
  drawWing(ctx, m, EICAS_W / 2, 84);
  line(ctx, 14, 232, EICAS_W - 14, 232, 1.5, COL.line);
  // gear
  drawGearPanel(ctx, m, 120, 256);
  // fuel
  drawFuel(ctx, m, 250, 256, 420);
  line(ctx, 14, 418, EICAS_W - 14, 418, 1.5, COL.line);
  // oil / vibration per engine
  txt(ctx, 'ENGINES', 22, 440, 17, COL.cyan, 'left', 800);
  m.engines.forEach((e, i) => {
    const x = 24 + i * 170;
    txt(ctx, `ENG ${i + 1}`, x, 470, 17, COL.white, 'left', 800);
    txt(ctx, 'OIL', x, 498, 15, COL.grey, 'left', 700);
    txt(ctx, `${Math.round(e.oilP)} PSI`, x + 112, 498, 18, e.oilP < 15 && e.running ? COL.red : COL.green, 'right', 800);
    txt(ctx, `${Math.round(e.oilT)}°C`, x + 112, 522, 18, COL.green, 'right', 800);
    txt(ctx, 'VIB', x, 546, 15, COL.grey, 'left', 700);
    txt(ctx, e.vib.toFixed(1), x + 112, 546, 18, e.vib > 5 ? COL.amber : COL.green, 'right', 800);
  });
  // air data / cabin
  const d = m.d;
  const altFt = Math.max(0, d.altitudeMSL * 3.28084);
  const cab = cabinAltFt(altFt);
  const dp = Math.max(0, 14.696 * (pRatio(cab) - pRatio(altFt)));
  const x0 = 380;
  txt(ctx, 'CABIN', x0, 440, 17, COL.cyan, 'left', 800);
  txt(ctx, 'ALT', x0, 470, 15, COL.grey, 'left', 700); txt(ctx, Math.round(cab / 50) * 50 + ' FT', x0 + 270, 470, 20, COL.green, 'right', 800);
  txt(ctx, 'ΔP', x0, 498, 15, COL.grey, 'left', 700); txt(ctx, dp.toFixed(1) + ' PSI', x0 + 270, 498, 20, dp > 8.6 ? COL.amber : COL.green, 'right', 800);
  txt(ctx, 'SAT', x0, 526, 15, COL.grey, 'left', 700); txt(ctx, Math.round(d.temperature - 273.15) + '°C', x0 + 270, 526, 20, COL.white, 'right', 800);
  txt(ctx, 'G LOAD', x0, 554, 15, COL.grey, 'left', 700); txt(ctx, d.nz.toFixed(2), x0 + 270, 554, 20, Math.abs(d.nz - 1) > 1 ? COL.amber : COL.white, 'right', 800);
  // messages
  drawMessages(ctx, m, 600, 5);
}
