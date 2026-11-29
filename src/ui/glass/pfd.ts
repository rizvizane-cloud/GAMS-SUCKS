/** Primary flight display (768 x 768). Original generic airliner PFD layout. */
import { C, COL, box, hatch, line, poly, txt, txtO } from './gfx';
import { GlassModel } from './model';
import { fdBarOffsets, fmaCells, fmtHdg, gpwsColor, targetSpeedKt, tapeY, vsScalePx } from './logic';
import { DEG, angleDiffDeg, wrap360 } from '../dynamics';

export const PFD_W = 768, PFD_H = 768;
const AI = { x: 128, y: 70, w: 484, h: 478, cx: 370, cy: 309 };
const PPD = 7.4; // pixels per degree of pitch
const SPD = { x: 8, w: 108, y: 70, h: 478 };
const ALT = { x: 626, w: 94, y: 70, h: 478 };
const PPK = 5.6; // px per knot
const PPF = 0.5; // px per foot

function fmaCell(ctx: C, m: GlassModel, key: 'speed' | 'vert' | 'lat' | 'appr', x: number, w: number, cell: { text: string; sub: string; color: string }): void {
  const colors: Record<string, string> = { green: COL.green, cyan: COL.cyan, magenta: COL.magenta, white: COL.white, amber: COL.amber };
  const col = colors[cell.color] ?? COL.green;
  if (cell.text) {
    txt(ctx, cell.text, x + w / 2, 24, 25, col, 'center', 800);
    if (cell.sub) txt(ctx, cell.sub, x + w / 2, 49, 18, key === 'appr' ? COL.white : col, 'center', 700);
  }
  const age = m.time - (m.fmaChanged as Record<string, number>)[key];
  if (age >= 0 && age < 4 && cell.text) {
    ctx.strokeStyle = COL.white; ctx.lineWidth = 2.5;
    ctx.strokeRect(x + 6, 4, w - 12, 58);
  }
}

function drawFma(ctx: C, m: GlassModel): void {
  ctx.fillStyle = '#0b1016';
  ctx.fillRect(0, 0, PFD_W, 66);
  line(ctx, 0, 66, PFD_W, 66, 2, COL.line);
  const f = fmaCells(m.s.autopilot);
  const cw = 144;
  [0, 1, 2, 3].forEach((i) => line(ctx, (i + 1) * cw, 6, (i + 1) * cw, 60, 1.5, COL.line));
  fmaCell(ctx, m, 'speed', 0, cw, f.speed);
  fmaCell(ctx, m, 'vert', cw, cw, f.vert);
  fmaCell(ctx, m, 'lat', cw * 2, cw, f.lat);
  fmaCell(ctx, m, 'appr', cw * 3, cw, f.appr);
  // AP / FD / A-THR status
  const items: [string, boolean][] = [['AP', f.status.ap], ['FD', f.status.fd], ['A/THR', f.status.athr]];
  items.forEach(([label, on], i) => {
    const y = 6 + i * 19;
    txt(ctx, label, 748, y + 9, 15, on ? COL.green : COL.dim, 'right', 800);
    if (on) { ctx.strokeStyle = COL.green; ctx.lineWidth = 1.5; ctx.strokeRect(672 + (label === 'A/THR' ? 0 : 28), y + 1, label === 'A/THR' ? 80 : 52, 16); }
  });
}

function drawHorizon(ctx: C, m: GlassModel): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(AI.x, AI.y, AI.w, AI.h);
  ctx.clip();
  ctx.translate(AI.cx, AI.cy);
  ctx.rotate(-m.roll * DEG);
  // roll scale lives in this rotated frame, drawn last; first the sky/ground, translated by pitch
  ctx.save();
  ctx.translate(0, m.pitch * PPD);
  const BIG = 1400;
  let g = ctx.createLinearGradient(0, -400, 0, 0);
  g.addColorStop(0, COL.sky0); g.addColorStop(1, COL.sky1);
  ctx.fillStyle = g;
  ctx.fillRect(-BIG, -BIG, BIG * 2, BIG);
  g = ctx.createLinearGradient(0, 0, 0, 420);
  g.addColorStop(0, COL.gnd0); g.addColorStop(1, COL.gnd1);
  ctx.fillStyle = g;
  ctx.fillRect(-BIG, 0, BIG * 2, BIG);
  line(ctx, -BIG, 0, BIG, 0, 3, COL.white);

  // pitch ladder
  const lo = Math.floor((m.pitch - 34) / 2.5) * 2.5, hi = Math.ceil((m.pitch + 34) / 2.5) * 2.5;
  for (let p = lo; p <= hi + 0.01; p += 2.5) {
    if (Math.abs(p) < 0.01 || Math.abs(p) > 90) continue;
    const y = -p * PPD;
    const major = Math.abs(p % 10) < 0.01, mid = Math.abs(p % 5) < 0.01;
    const hw = major ? 62 : mid ? 34 : 17;
    line(ctx, -hw, y, hw, y, major ? 3 : 2.4, COL.white);
    if (major) {
      const n = String(Math.abs(p));
      txt(ctx, n, -hw - 22, y, 20, COL.white, 'center', 700);
      txt(ctx, n, hw + 22, y, 20, COL.white, 'center', 700);
    }
  }
  // flight path vector
  if (m.gs > 25) {
    const fx = Math.max(-200, Math.min(200, m.drift * PPD)), fy = -m.fpa * PPD;
    ctx.lineWidth = 3.2; ctx.strokeStyle = COL.green;
    ctx.beginPath(); ctx.arc(fx, fy, 10, 0, Math.PI * 2); ctx.stroke();
    line(ctx, fx - 30, fy, fx - 10, fy, 3.2, COL.green);
    line(ctx, fx + 10, fy, fx + 30, fy, 3.2, COL.green);
    line(ctx, fx, fy - 10, fx, fy - 22, 3.2, COL.green);
  }
  ctx.restore();

  // roll scale (fixed to the horizon frame; the yellow index is fixed to the aircraft)
  const R = 204;
  ctx.lineCap = 'butt';
  ctx.beginPath(); ctx.arc(0, 0, R, (-90 - 60) * DEG, (-90 + 60) * DEG);
  ctx.lineWidth = 2.5; ctx.strokeStyle = COL.white; ctx.stroke();
  for (const a of [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60]) {
    const len = a === 0 ? 0 : Math.abs(a) % 30 === 0 || Math.abs(a) === 45 ? 20 : 12;
    if (!len) continue;
    const ca = Math.sin(a * DEG), sa = -Math.cos(a * DEG);
    line(ctx, ca * R, sa * R, ca * (R - len), sa * (R - len), a === 45 || Math.abs(a) === 60 ? 3 : 3, COL.white);
  }
  // horizon-frame sky-pointer: small triangle at 0 on scale
  poly(ctx, [[0, -R], [-9, -R - 16], [9, -R - 16]], COL.white, null);
  ctx.restore();

  // fixed bank index (yellow) with slip-skid bar
  ctx.save();
  ctx.beginPath(); ctx.rect(AI.x, AI.y, AI.w, AI.h); ctx.clip();
  ctx.translate(AI.cx, AI.cy);
  poly(ctx, [[0, -204 + 2], [-10, -204 + 19], [10, -204 + 19]], COL.yellow, '#220', 1.5);
  const sx = Math.max(-1, Math.min(1, m.slip)) * 34;
  poly(ctx, [[sx - 20, -204 + 23], [sx + 20, -204 + 23], [sx + 17, -204 + 33], [sx - 17, -204 + 33]], COL.yellow, '#220', 1.5);
  ctx.restore();
}

function drawAircraftSymbol(ctx: C, m: GlassModel): void {
  ctx.save();
  ctx.beginPath(); ctx.rect(AI.x, AI.y, AI.w, AI.h); ctx.clip();
  ctx.translate(AI.cx, AI.cy);
  // flight director bars (magenta "fly-to" cross bars)
  const ap = m.s.autopilot;
  if (ap?.fd) {
    const o = fdBarOffsets(m.pitch, m.roll, m.fdPitchDeg, m.fdRollDeg, PPD);
    ctx.lineCap = 'butt';
    line(ctx, -90, o.dy, 90, o.dy, 9, '#2a0a28');
    line(ctx, -88, o.dy, 88, o.dy, 5, COL.magenta);
    line(ctx, o.dx, -90, o.dx, 90, 9, '#2a0a28');
    line(ctx, o.dx, -88, o.dx, 88, 5, COL.magenta);
  }
  // stall / alpha-protection cue: red chevrons at the pitch where the wing would stall (aircraft frame)
  if (m.aoaMarginDeg !== null && m.aoaMarginDeg < 9 && !m.s.onGround && !(m.aoaMarginDeg < 2 && !m.flashFast)) {
    const y = -Math.max(0, m.aoaMarginDeg) * PPD;
    for (const sx of [-1, 1]) {
      ctx.save();
      ctx.scale(sx, 1);
      for (const x0 of [-206, -160]) poly(ctx, [[x0, y - 20], [x0 + 38, y], [x0, y + 20], [x0, y + 8], [x0 + 20, y], [x0, y - 8]], COL.red, '#400', 1.5);
      ctx.restore();
    }
  }
  // fixed aircraft reference symbol
  const dark = '#1a1200';
  for (const sx of [-1, 1]) {
    ctx.save(); ctx.scale(sx, 1);
    poly(ctx, [[48, -5], [150, -5], [150, 7], [60, 7], [60, 26], [48, 26]], COL.yellow, dark, 2);
    ctx.restore();
  }
  ctx.beginPath(); ctx.rect(-7, -7, 14, 14); ctx.fillStyle = COL.yellow; ctx.fill(); ctx.strokeStyle = dark; ctx.lineWidth = 2; ctx.stroke();
  ctx.restore();
}

function drawSpeedTape(ctx: C, m: GlassModel): void {
  const { x, w, y, h } = SPD;
  const cy = AI.cy;
  const cur = Math.max(m.ias, 30);
  ctx.save();
  ctx.fillStyle = 'rgba(14,18,24,0.94)';
  ctx.fillRect(x, y, w, h);
  ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
  const xr = x + w; // tick edge
  const vmin = Math.max(30, Math.floor((cur - 50) / 10) * 10), vmax = cur + 50;
  // limit bands (drawn first)
  const yOf = (v: number) => tapeY(v, cur, PPK, cy);
  const lim = m.lim;
  hatch(ctx, xr - 9, y, 9, Math.max(0, Math.min(h, yOf(lim.vmo) - y)), COL.red, '#000', 9);
  line(ctx, xr - 22, yOf(lim.vmo), xr, yOf(lim.vmo), 3.5, COL.red);
  if (lim.mmo !== null) {
    // Mmo expressed as an IAS ceiling for the current altitude is approximated by the Mach ratio
    const ratio = m.mach > 0.3 ? lim.mmo / m.mach : 0;
    if (ratio > 0) { const vm = m.ias * ratio; if (vm < lim.vmo) { hatch(ctx, xr - 9, y, 9, Math.max(0, Math.min(h, yOf(vm) - y)), COL.red, '#000', 9); line(ctx, xr - 22, yOf(vm), xr, yOf(vm), 3.5, COL.red); } }
  }
  if (m.flapsDeg > 0.5) {
    line(ctx, xr - 26, yOf(m.info.vfe), xr, yOf(m.info.vfe), 4, COL.red);
    txt(ctx, 'F', xr - 36, yOf(m.info.vfe) - 8, 15, COL.red, 'center', 800);
  }
  if (m.gear > 0.05 && m.info.retractableGear) {
    line(ctx, xr - 26, yOf(m.info.vle), xr, yOf(m.info.vle), 4, COL.red);
    txt(ctx, 'G', xr - 36, yOf(m.info.vle) - 8, 15, COL.red, 'center', 800);
  }
  const ys = yOf(lim.vs);
  hatch(ctx, xr - 9, ys, 9, Math.max(0, y + h - ys), COL.red, '#000', 9);
  line(ctx, xr - 18, ys, xr, ys, 3, COL.red);
  // Vls (amber)
  const yl = yOf(lim.vls);
  ctx.fillStyle = COL.amber;
  ctx.fillRect(xr - 9, yl, 9, Math.max(0, ys - yl));
  line(ctx, xr - 22, yl, xr, yl, 4, COL.amber);
  // ticks + labels
  for (let v = Math.ceil(vmin / 5) * 5; v <= vmax; v += 5) {
    if (v < 30) continue;
    const yy = yOf(v);
    if (yy < y - 20 || yy > y + h + 20) continue;
    if (v % 10 === 0) {
      line(ctx, xr - 36, yy, xr - 10, yy, 3, COL.white);
      if (v % 20 === 0 || true) txt(ctx, String(v), xr - 48, yy, 25, COL.white, 'right', 700);
    } else line(ctx, xr - 22, yy, xr - 10, yy, 2.5, COL.white);
  }
  // target bug
  const tgt = targetSpeedKt(m.ap, m.d);
  if (tgt !== null) {
    const managed = !!m.ap.speedManaged;
    const col = managed ? COL.magenta : COL.cyan;
    const yy = Math.max(y + 14, Math.min(y + h - 14, yOf(tgt)));
    poly(ctx, [[xr - 4, yy], [xr - 24, yy - 12], [xr - 24, yy + 12]], null, col, 3.5);
  }
  // trend vector
  if (Math.abs(m.trend) > 2 && m.ias > 30) {
    const ty = cy - m.trend * PPK;
    line(ctx, xr - 5, cy, xr - 5, ty, 4, COL.green, 'butt');
    const dir = Math.sign(-m.trend);
    poly(ctx, [[xr - 5, ty + dir * -2], [xr - 15, ty + dir * 12], [xr + 5, ty + dir * 12]], COL.green, null);
  }
  ctx.restore();
  // frame + current box
  ctx.strokeStyle = COL.line; ctx.lineWidth = 2; ctx.strokeRect(x, y, w, h);
  const spdCol = m.alerts.overspeed ? COL.red : m.ias < m.lim.vls && !m.s.onGround && m.ias > 60 ? COL.amber : COL.white;
  box(ctx, x + 14, cy - 24, w - 12, 48, COL.yellow);
  poly(ctx, [[x + w + 2, cy], [x + w + 14, cy - 8], [x + w + 14, cy + 8]], COL.yellow, null);
  txt(ctx, m.ias < 30 ? '---' : String(Math.round(m.ias)), x + w - 6, cy + 1, 36, spdCol, 'right', 800);
  // header: selected speed
  const tg = targetSpeedKt(m.ap, m.d);
  box(ctx, x, 30 + 40, w, 26, COL.line, 'rgba(0,0,0,0.9)', 1.5);
  const selCol = m.ap.speedManaged ? COL.magenta : COL.cyan;
  if (tg !== null) {
    if (m.ap.speedMode === 'MACH') txt(ctx, '.' + String(Math.round(m.ap.targetMach * 1000)).padStart(3, '0'), x + w / 2, 83, 22, selCol, 'center', 800);
    else txt(ctx, String(Math.round(tg)), x + w / 2, 83, 22, selCol, 'center', 800);
  } else txt(ctx, '---', x + w / 2, 83, 22, COL.dim, 'center', 800);
  // mach + ground speed below the tape
  txt(ctx, m.mach >= 0.4 ? 'M ' + m.mach.toFixed(3).replace('0.', '.') : 'M  ---', x + w / 2, 575, 27, COL.green, 'center', 800);
  txt(ctx, 'GS ' + Math.round(m.gs), x + w / 2, 606, 22, COL.green, 'center', 700);
}

function drawAltTape(ctx: C, m: GlassModel): void {
  const { x, w, y, h } = ALT;
  const cy = AI.cy;
  const cur = m.alt;
  ctx.save();
  ctx.fillStyle = 'rgba(14,18,24,0.94)';
  ctx.fillRect(x, y, w, h);
  ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
  const yOf = (v: number) => tapeY(v, cur, PPF, cy);
  // ground
  if (m.d.altitudeAGL < 1400 / 3.28) {
    const gAlt = m.alt - m.agl; // approximately ground elevation on the tape
    const gy = yOf(gAlt);
    if (gy < y + h) hatch(ctx, x, Math.max(y, gy), w, y + h - Math.max(y, gy), '#c0803d', '#6b4520', 12);
  }
  const lo = Math.floor((cur - h / 2 / PPF - 40) / 20) * 20, hi = cur + h / 2 / PPF + 40;
  for (let v = lo; v <= hi; v += 20) {
    const yy = yOf(v);
    if (v % 100 === 0) {
      line(ctx, x, yy, x + 22, yy, 3, COL.white);
      if (v % 200 === 0) {
        const label = String(Math.abs(v)).padStart(1, '0');
        txt(ctx, (v < 0 ? '-' : '') + label, x + 28, yy, 22, COL.white, 'left', 700);
      }
    } else line(ctx, x, yy, x + 11, yy, 2, COL.white);
  }
  // target altitude bug
  const tgt = m.ap.targetAltitudeFt;
  if (tgt && (m.ap.ap || m.ap.fd || m.ap.vertical !== 'OFF')) {
    const ty = yOf(tgt);
    const yy = Math.max(y + 30, Math.min(y + h - 30, ty));
    const col = COL.cyan;
    poly(ctx, [[x - 1, yy - 19], [x + 28, yy - 19], [x + 28, yy - 6], [x + 10, yy], [x + 28, yy + 6], [x + 28, yy + 19], [x - 1, yy + 19]], null, col, 3.5, true);
  }
  ctx.restore();
  ctx.strokeStyle = COL.line; ctx.lineWidth = 2; ctx.strokeRect(x, y, w, h);
  // rolling readout box
  const a = Math.round(m.alt / 20) * 20;
  const big = Math.floor(Math.abs(a) / 100), small = Math.abs(a) % 100;
  box(ctx, x - 14, cy - 26, w + 14, 52, COL.yellow);
  poly(ctx, [[x - 16, cy], [x - 28, cy - 8], [x - 28, cy + 8]], COL.yellow, null);
  const altCol = m.alerts.gearWarning ? COL.amber : COL.green;
  txt(ctx, (a < 0 ? '-' : '') + String(big), x + w - 36, cy + 1, 31, altCol, 'right', 800);
  txt(ctx, String(small).padStart(2, '0'), x + w - 5, cy + 3, 23, altCol, 'right', 800);
  // selected altitude header
  const hasSel = m.ap.targetAltitudeFt > 0;
  box(ctx, x - 8, 70, w + 8, 28, COL.line, 'rgba(0,0,0,0.9)', 1.5);
  txt(ctx, hasSel ? String(Math.round(m.ap.targetAltitudeFt)) : '-----', x + w / 2 - 2, 85, 23, hasSel ? COL.cyan : COL.dim, 'center', 800);
  // baro
  const bs = m.baro.std ? 'STD' : String(Math.round(m.baro.hpa));
  txt(ctx, bs, x + w / 2, 576, 28, COL.cyan, 'center', 800);
  txt(ctx, m.baro.std ? 'FL' + String(Math.round(m.alt / 100)).padStart(3, '0') : 'QNH hPa', x + w / 2, 603, 17, COL.grey, 'center', 700);
}

function drawVsi(ctx: C, m: GlassModel): void {
  const x0 = 726, x1 = 766, cy = AI.cy;
  ctx.fillStyle = 'rgba(14,18,24,0.94)';
  ctx.fillRect(x0, AI.y, x1 - x0, AI.h);
  ctx.strokeStyle = COL.line; ctx.lineWidth = 2; ctx.strokeRect(x0, AI.y, x1 - x0, AI.h);
  for (const v of [-6000, -4000, -2000, -1000, -500, 0, 500, 1000, 2000, 4000, 6000]) {
    const yy = cy - vsScalePx(v);
    line(ctx, x0 + 1, yy, x0 + (Math.abs(v) % 1000 === 0 || v === 0 ? 13 : 7), yy, 2.5, COL.white);
    if (v !== 0 && Math.abs(v) % 1000 === 0 && Math.abs(v) <= 4000) txt(ctx, String(Math.abs(v) / 1000), x0 + 23, yy, 17, COL.white, 'center', 700);
  }
  const clamped = Math.max(-6000, Math.min(6000, m.vs));
  const py = cy - vsScalePx(clamped);
  const col = Math.abs(m.vs) > 6000 ? COL.amber : COL.green;
  line(ctx, x1 - 1, cy, x0 + 4, py, 4.5, col, 'butt');
  if (Math.abs(m.vs) >= 200) {
    const v = Math.round(m.vs / 50) * 50;
    const ty = py + (m.vs >= 0 ? -17 : 17);
    txt(ctx, (v > 0 ? '+' : '') + v, x1 - 1, Math.max(AI.y + 12, Math.min(AI.y + AI.h - 12, ty)), 15, col, 'right', 800);
  }
}

function drawCompass(ctx: C, m: GlassModel): void {
  const cx = AI.cx, ccy = 976, R = 372;
  const visible = 44;
  ctx.save();
  ctx.beginPath(); ctx.rect(0, 590, PFD_W, 178); ctx.clip();
  ctx.beginPath(); ctx.arc(cx, ccy, R + 40, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(14,18,24,0.94)'; ctx.fill();
  ctx.beginPath(); ctx.arc(cx, ccy, R, -Math.PI / 2 - visible * DEG, -Math.PI / 2 + visible * DEG);
  ctx.lineWidth = 2.5; ctx.strokeStyle = COL.white; ctx.stroke();
  const at = (deg: number, r: number): [number, number] => {
    const a = (deg - m.hdg) * DEG;
    return [cx + Math.sin(a) * r, ccy - Math.cos(a) * r];
  };
  const start = Math.floor((m.hdg - visible - 2) / 5) * 5;
  for (let d = start; d <= m.hdg + visible + 2; d += 5) {
    const ten = d % 10 === 0;
    const [x0, y0] = at(d, R), [x1, y1] = at(d, R - (ten ? 20 : 11));
    line(ctx, x0, y0, x1, y1, ten ? 3 : 2.2, COL.white);
    if (ten) {
      const [tx, ty] = at(d, R - 44);
      ctx.save(); ctx.translate(tx, ty); ctx.rotate((d - m.hdg) * DEG);
      txt(ctx, String(Math.round(wrap360(d) / 10) % 36 || 36).padStart(2, '0'), 0, 0, 24, COL.white, 'center', 700);
      ctx.restore();
    }
  }
  // track diamond
  const dt = angleDiffDeg(m.hdg, m.trk);
  if (m.gs > 25 && Math.abs(dt) < visible) {
    const [tx, ty] = at(m.trk, R);
    poly(ctx, [[tx, ty - 3], [tx - 11, ty + 10], [tx, ty + 23], [tx + 11, ty + 10]], null, COL.green, 3.5);
  }
  // selected heading bug
  const hasHdg = m.ap.lateral === 'HDG' || m.ap.lateral === 'TRK';
  const bug = m.ap.targetHeadingDeg;
  if (m.ap.targetHeadingDeg !== undefined && (hasHdg || m.ap.fd || m.ap.ap)) {
    const db = Math.max(-visible + 3, Math.min(visible - 3, angleDiffDeg(m.hdg, bug)));
    const [bx, by] = at(m.hdg + db, R);
    ctx.save(); ctx.translate(bx, by); ctx.rotate(db * DEG);
    poly(ctx, [[-17, -6], [-5, -6], [0, 5], [5, -6], [17, -6], [17, -1], [8, -1], [0, 14], [-8, -1], [-17, -1]], COL.cyan, null);
    ctx.restore();
  }
  ctx.restore();
  // fixed index + digital heading
  poly(ctx, [[cx, 600], [cx - 11, 585], [cx + 11, 585]], COL.yellow, '#220', 1.5);
  box(ctx, cx - 36, 555, 72, 28, COL.line, 'rgba(0,0,0,0.9)', 1.5);
  txt(ctx, fmtHdg(m.hdg), cx, 570, 24, COL.white, 'center', 800);
  if (m.ap.targetHeadingDeg !== undefined && (hasHdg || m.ap.ap)) txt(ctx, 'HDG ' + fmtHdg(m.ap.targetHeadingDeg), cx + 134, 570, 21, COL.cyan, 'left', 800);
  txt(ctx, 'TRK ' + fmtHdg(m.trk), cx - 134, 570, 21, COL.green, 'right', 700);
}

function drawStatus(ctx: C, m: GlassModel): void {
  // configuration (lower corners)
  const info = m.info;
  const gearTxt = !info.retractableGear ? null : m.gear > 0.98 ? ['GEAR DN', COL.green] : m.gear < 0.02 ? ['GEAR UP', COL.white] : ['GEAR', COL.amber];
  if (gearTxt) txt(ctx, gearTxt[0], 16, 644, 21, gearTxt[1], 'left', 800);
  const flapMoving = Math.abs(m.flapsDeg - Math.round(m.flapsDeg)) > 0.4 && m.flapsDeg > 0.2;
  txt(ctx, m.flapsDeg > 0.4 || m.s.onGround ? 'FLAPS ' + Math.round(m.flapsDeg) : 'FLAPS UP', 16, 670, 21, flapMoving ? COL.amber : m.flapsDeg > 0.4 ? COL.green : COL.white, 'left', 800);
  if (m.speedbrake > 0.05) txt(ctx, 'SPD BRK', 16, 696, 21, COL.amber, 'left', 800);
  if (m.reverser > 0.05) txt(ctx, m.reverser > 0.95 ? 'REV' : 'REV TRANSIT', 752, 696, 21, m.reverser > 0.95 ? COL.green : COL.amber, 'right', 800);
}

function drawWarnings(ctx: C, m: GlassModel): void {
  ctx.save();
  ctx.beginPath(); ctx.rect(AI.x, AI.y, AI.w, AI.h); ctx.clip();
  const lines: [string, string][] = [];
  const a = m.alerts;
  if (a.stall) lines.push(['STALL', COL.red]);
  if (a.overspeed) lines.push(['OVERSPEED', COL.red]);
  const gc = gpwsColor(a.gpws);
  if (gc && a.gpws) lines.push([a.gpws, gc === 'red' ? COL.red : COL.amber]);
  if (a.gearWarning && a.gpws !== 'TOO LOW GEAR') lines.push(['GEAR', COL.red]);
  if (a.flapOverspeed) lines.push(['FLAP OVERSPEED', COL.amber]);
  if (a.takeoffConfig) lines.push(['CONFIG', COL.red]);
  if (m.s.crashed) lines.push(['CRASH', COL.red]);
  let y = AI.cy + 82;
  const blink = m.flashFast || a.gpws !== 'PULL UP';
  lines.slice(0, 3).forEach(([t, c]) => {
    if (blink || c !== COL.red) txtO(ctx, t, AI.cx, y, 38, c, 'center', 800);
    y += 40;
  });
  ctx.restore();
  // radio altitude
  if (m.ra !== null && !m.s.crashed && !m.s.onGround) {
    const col = m.ra < 400 ? COL.amber : COL.green;
    txtO(ctx, String(Math.max(0, Math.round(m.ra / (m.ra < 100 ? 2 : 10)) * (m.ra < 100 ? 2 : 10))), AI.cx, AI.y + AI.h - 28, 34, m.ra < 100 || m.ra < 400 ? col : COL.green, 'center', 800);
  }
}

/** Draw the whole PFD. When `fd2` the first-officer side is drawn (identical here). */
export function drawPfd(ctx: C, m: GlassModel): void {
  ctx.fillStyle = COL.bg;
  ctx.fillRect(0, 0, PFD_W, PFD_H);
  drawHorizon(ctx, m);
  drawAircraftSymbol(ctx, m);
  // thin frame around the attitude display
  ctx.strokeStyle = COL.line; ctx.lineWidth = 2; ctx.strokeRect(AI.x, AI.y, AI.w, AI.h);
  drawSpeedTape(ctx, m);
  drawAltTape(ctx, m);
  drawVsi(ctx, m);
  drawCompass(ctx, m);
  drawWarnings(ctx, m);
  drawStatus(ctx, m);
  drawFma(ctx, m);
}
