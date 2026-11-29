/** Individual instrument artwork. Each gauge has `*Static` (face art, drawn once) and `*Dyn` (per frame) parts. */
import { DEG } from './dynamics';
import {
  C, INK, INK_DIM, RED, GREEN, YELLOW, AMBER, ORANGE, FONT, MONO,
  arcDeg, tick, text, dialText, pt, circle, roundRect, needle, hub, miniMount, mulberry32,
} from './draw';
import { asiAngle, vsiAngle, tachAngle, lin, inHgToHpa, altimeterHands, ASI_MAX_KT, TACH_MAX } from './scales';
import { VSPEEDS_KT } from './warnings';

export const PANEL_W = 1800;
export const PANEL_H = 860;
export const PANEL_ASPECT = PANEL_W / PANEL_H;
/** Outer (bezel) and face radius of the main gauges. */
export const G = 160;
export const F = 139;

export const POS = {
  asi: { x: 220, y: 270 }, ai: { x: 580, y: 270 }, alt: { x: 940, y: 270 },
  tc: { x: 220, y: 650 }, dg: { x: 580, y: 650 }, vsi: { x: 940, y: 650 },
  tach: { x: 1290, y: 270 }, oil: { x: 1620, y: 270 }, fuel: { x: 1290, y: 650 }, cluster: { x: 1620, y: 650 },
};
export const MINI = {
  R: 66, F: 57,
  egt: { x: -83, y: -80 }, mp: { x: 83, y: -80 }, amp: { x: -83, y: 80 }, digi: { x: 83, y: 80 },
};
export const STRIP = {
  compass: { x: 40, y: 12, w: 470, h: 56 },
  lamps: [
    { x: 585, y: 16, w: 160, h: 48, label: 'STALL', color: '#ff3b30' },
    { x: 765, y: 16, w: 160, h: 48, label: 'OVERSPEED', color: '#ff3b30' },
    { x: 945, y: 16, w: 160, h: 48, label: 'LOW FUEL', color: '#ffb020' },
  ],
  flaps: { x0: 1290, x1: 1690, y: 38 },
};

export const g = (ctx: C, p: { x: number; y: number }, fn: () => void): void => {
  ctx.save();
  ctx.translate(p.x, p.y);
  fn();
  ctx.restore();
};

/* ------------------------------------------------------------------ panel background */
export function panelBackground(ctx: C): void {
  const W = PANEL_W, H = PANEL_H;
  let gr = ctx.createLinearGradient(0, 0, 0, H);
  gr.addColorStop(0, '#2b2d31');
  gr.addColorStop(0.5, '#222428');
  gr.addColorStop(1, '#17181b');
  ctx.fillStyle = gr;
  ctx.fillRect(0, 0, W, H);
  // fine leather-ish grain
  const rnd = mulberry32(1337);
  for (let i = 0; i < 26000; i++) {
    const x = rnd() * W, y = rnd() * H, a = rnd();
    ctx.fillStyle = a < 0.5 ? `rgba(255,255,255,${0.012 + rnd() * 0.03})` : `rgba(0,0,0,${0.05 + rnd() * 0.12})`;
    ctx.fillRect(x, y, 1.2 + rnd() * 1.2, 1.2 + rnd() * 1.2);
  }
  // top strip recess
  roundRect(ctx, 14, 6, W - 28, 68, 10);
  ctx.fillStyle = 'rgba(0,0,0,0.34)';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.stroke();
  // seam between flight group and engine group
  for (const [x, a] of [[1116, 0.55], [1118, 0.09]] as [number, number][]) {
    ctx.beginPath();
    ctx.moveTo(x, 92);
    ctx.lineTo(x, H - 14);
    ctx.lineWidth = 2;
    ctx.strokeStyle = (x === 1116 ? 'rgba(0,0,0,' : 'rgba(255,255,255,') + a + ')';
    ctx.stroke();
  }
  // bevelled outer frame
  gr = ctx.createLinearGradient(0, 0, W, H);
  gr.addColorStop(0, 'rgba(255,255,255,0.18)');
  gr.addColorStop(0.5, 'rgba(255,255,255,0)');
  gr.addColorStop(1, 'rgba(0,0,0,0.35)');
  ctx.lineWidth = 6;
  ctx.strokeStyle = gr;
  ctx.strokeRect(3, 3, W - 6, H - 6);
  // vignette
  const vg = ctx.createRadialGradient(W / 2, H / 2, H * 0.45, W / 2, H / 2, W * 0.62);
  vg.addColorStop(0, 'rgba(0,0,0,0)');
  vg.addColorStop(1, 'rgba(0,0,0,0.38)');
  ctx.fillStyle = vg;
  ctx.fillRect(0, 0, W, H);
  // engraved placard
  text(ctx, 'SPARROW  GS-1', 1118 + 330, H - 28, 17, 'rgba(235,235,225,0.28)', 600, 'center');
}

/* ------------------------------------------------------------------ airspeed indicator */
export function asiStatic(ctx: C): void {
  const r = F;
  // V-speed arcs
  arcDeg(ctx, r * 0.858, asiAngle(VSPEEDS_KT.vs0), asiAngle(VSPEEDS_KT.vfe), r * 0.05, '#f2f0e6'); // white (flap range)
  arcDeg(ctx, r * 0.93, asiAngle(VSPEEDS_KT.vs), asiAngle(VSPEEDS_KT.vno), r * 0.07, GREEN); // green (normal)
  arcDeg(ctx, r * 0.93, asiAngle(VSPEEDS_KT.vno), asiAngle(VSPEEDS_KT.vne), r * 0.07, YELLOW); // yellow (caution)
  tick(ctx, asiAngle(VSPEEDS_KT.vne), r * 0.78, r * 0.985, 5, RED); // red line Vne
  for (let kt = 30; kt <= ASI_MAX_KT; kt += 10) {
    const major = kt % 20 === 0;
    const a = asiAngle(kt);
    tick(ctx, a, r * 0.79, r * (major ? 0.67 : 0.72), major ? 3.2 : 2, INK);
    if (major && kt >= 40) dialText(ctx, String(kt), a, r * 0.54, r * 0.15, INK, 700);
  }
  text(ctx, 'AIRSPEED', 0, r * 0.62, r * 0.105, INK_DIM, 700);
  text(ctx, 'KNOTS', 0, r * 0.76, r * 0.105, INK_DIM, 700);
}
export function asiDyn(ctx: C, kt: number): void {
  needle(ctx, asiAngle(kt), { len: F * 0.84, tail: F * 0.2, width: 9, tipWidth: 0.2, hub: 11 });
}

/* ------------------------------------------------------------------ attitude indicator */
const AI_PPD = F * 0.0285; // pixels per degree of pitch
export function aiDyn(ctx: C, pitchDeg: number, rollDeg: number): void {
  ctx.save();
  circle(ctx, 0, 0, F * 0.955);
  ctx.clip();
  ctx.rotate(-rollDeg * DEG); // right wing down => horizon turns counter-clockwise on the face
  // roll scale (turns with the horizon; fixed pointer in front layer reads bank angle)
  ctx.save();
  ctx.translate(0, pitchDeg * AI_PPD);
  const sky = ctx.createLinearGradient(0, -F * 4, 0, 0);
  sky.addColorStop(0, '#1b4a8f');
  sky.addColorStop(1, '#5faee6');
  ctx.fillStyle = sky;
  ctx.fillRect(-F * 3, -F * 5, F * 6, F * 5);
  const gnd = ctx.createLinearGradient(0, 0, 0, F * 4);
  gnd.addColorStop(0, '#b3753a');
  gnd.addColorStop(1, '#4d2c12');
  ctx.fillStyle = gnd;
  ctx.fillRect(-F * 3, 0, F * 6, F * 5);
  ctx.beginPath();
  ctx.moveTo(-F * 3, 0);
  ctx.lineTo(F * 3, 0);
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
  // pitch ladder
  ctx.fillStyle = '#fff';
  for (let p = -30; p <= 30; p += 2.5) {
    if (p === 0) continue;
    const y = -p * AI_PPD;
    const ten = p % 10 === 0, five = p % 5 === 0;
    const hw = ten ? F * 0.3 : five ? F * 0.17 : F * 0.07;
    ctx.beginPath();
    ctx.moveTo(-hw, y);
    ctx.lineTo(hw, y);
    ctx.lineWidth = ten ? 2.6 : 2;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    if (ten) {
      text(ctx, String(Math.abs(p)), -hw - 15, y, F * 0.115, '#fff', 700);
      text(ctx, String(Math.abs(p)), hw + 15, y, F * 0.115, '#fff', 700);
    }
  }
  ctx.restore();
  // bank scale: 10/20/30 (long at 30), 45, 60
  for (const b of [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60]) {
    const long = Math.abs(b) === 30 || Math.abs(b) === 60;
    tick(ctx, b, F * 0.905, F * (long ? 0.8 : b === 0 ? 0.8 : 0.84), b === 0 ? 4 : 2.6, '#fff');
  }
  // slightly darkened rim ring so the scale reads
  arcDeg(ctx, F * 0.93, -70, 70, 1, 'rgba(255,255,255,0.0)');
  ctx.restore();
}
export function aiFront(ctx: C): void {
  // black mask outside the viewing window
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, F + 1, 0, Math.PI * 2);
  ctx.arc(0, 0, F * 0.955, 0, Math.PI * 2, true);
  ctx.fillStyle = '#08090a';
  ctx.fill('evenodd');
  ctx.restore();
  // fixed sky-pointer (index)
  ctx.beginPath();
  ctx.moveTo(0, -F * 0.77);
  ctx.lineTo(-9, -F * 0.64);
  ctx.lineTo(9, -F * 0.64);
  ctx.closePath();
  ctx.fillStyle = ORANGE;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(0,0,0,0.6)';
  ctx.stroke();
  // fixed aircraft reference
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (const s of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(s * F * 0.62, 0);
    ctx.lineTo(s * F * 0.27, 0);
    ctx.lineTo(s * F * 0.27, F * 0.09);
    ctx.lineWidth = 8;
    ctx.strokeStyle = '#1a1000';
    ctx.stroke();
    ctx.lineWidth = 5;
    ctx.strokeStyle = ORANGE;
    ctx.stroke();
  }
  circle(ctx, 0, 0, 6);
  ctx.fillStyle = ORANGE;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = '#1a1000';
  ctx.stroke();
}

/* ------------------------------------------------------------------ altimeter */
export function altStatic(ctx: C): void {
  const r = F;
  for (let i = 0; i < 50; i++) {
    const a = i * 7.2;
    const major = i % 5 === 0;
    tick(ctx, a, r * 0.95, r * (major ? 0.82 : 0.88), major ? 3.4 : 1.8);
    if (major) dialText(ctx, String(i / 5), a, r * 0.72, r * 0.2, INK, 700);
  }
  text(ctx, 'ALTITUDE', 0, -r * 0.34, r * 0.105, INK_DIM, 700);
  text(ctx, '100 FT', 0, -r * 0.2, r * 0.095, INK_DIM, 600);
  // Kollsman window recess
  ctx.save();
  roundRect(ctx, r * 0.17, -r * 0.13, r * 0.4, r * 0.26, 4);
  ctx.fillStyle = '#000';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#6c6f75';
  ctx.stroke();
  ctx.restore();
  text(ctx, 'IN HG', r * 0.37, -r * 0.21, r * 0.07, INK_DIM, 600);
  // adjustment knob (bottom-left, interactive)
  const kx = -G * 0.76, ky = G * 0.76;
  ctx.save();
  ctx.translate(kx, ky);
  circle(ctx, 0, 0, 17);
  const gr = ctx.createRadialGradient(-5, -6, 2, 0, 0, 18);
  gr.addColorStop(0, '#9a9da3');
  gr.addColorStop(1, '#2a2c31');
  ctx.fillStyle = gr;
  ctx.fill();
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * 12, Math.sin(a) * 12);
    ctx.lineTo(Math.cos(a) * 17, Math.sin(a) * 17);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.stroke();
  }
  ctx.restore();
}
export function altDyn(ctx: C, altFt: number, baroInHg: number): void {
  text(ctx, baroInHg.toFixed(2), F * 0.37, 0, F * 0.17, '#f3efe0', 700, 'center', MONO);
  text(ctx, Math.round(inHgToHpa(baroInHg)) + ' hPa', 0, F * 0.4, F * 0.09, INK_DIM, 600);
  const h = altimeterHands(altFt);
  // 10,000 ft: short hand with triangular head
  needle(ctx, h.h10000, { len: F * 0.46, tail: F * 0.08, width: 5, arrow: true, color: '#e9e7de' });
  // 1,000 ft: shorter, wide
  needle(ctx, h.h1000, { len: F * 0.56, tail: F * 0.1, width: 11, tipWidth: 0.9 });
  // 100 ft: long and thin
  needle(ctx, h.h100, { len: F * 0.9, tail: F * 0.22, width: 7, tipWidth: 0.35, hub: 11 });
}

/* ------------------------------------------------------------------ turn coordinator */
const TC_PIVOT_Y = -F * 0.12;
const TC_TUBE_R = F * 0.82;
export function tcStatic(ctx: C): void {
  const r = F;
  text(ctx, 'TURN COORDINATOR', 0, -r * 0.56, r * 0.098, INK_DIM, 700);
  text(ctx, '2 MIN', 0, r * 0.22, r * 0.1, INK, 700);
  text(ctx, 'NO PITCH INFORMATION', 0, r * 0.36, r * 0.07, INK_DIM, 600);
  // level + standard-rate marks, on each side
  for (const s of [-1, 1]) {
    tick(ctx, s * 90, r * 0.95, r * 0.8, 4, INK);
    tick(ctx, s * (90 + 20), r * 0.95, r * 0.8, 4, INK);
    // shaded wedge between level and standard-rate mark
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.95, (s * 90 - 90) * DEG, (s * 110 - 90) * DEG, s < 0);
    ctx.arc(0, 0, r * 0.8, (s * 110 - 90) * DEG, (s * 90 - 90) * DEG, s > 0);
    ctx.closePath();
    ctx.fillStyle = 'rgba(255,255,255,0.1)';
    ctx.fill();
  }
  text(ctx, 'L', -r * 0.82, -r * 0.2, r * 0.17, INK, 700);
  text(ctx, 'R', r * 0.82, -r * 0.2, r * 0.17, INK, 700);
  // inclinometer tube
  ctx.save();
  ctx.translate(0, TC_PIVOT_Y);
  ctx.lineCap = 'round';
  const a0 = 180 - 25, a1 = 180 + 25;
  arcDeg(ctx, TC_TUBE_R, a0, a1, 27, '#0a0b0c');
  const tg = ctx.createLinearGradient(0, TC_TUBE_R - 12, 0, TC_TUBE_R + 12);
  tg.addColorStop(0, '#9fa8ae');
  tg.addColorStop(0.45, '#e4eaee');
  tg.addColorStop(1, '#8e979d');
  arcDeg(ctx, TC_TUBE_R, a0, a1, 21, tg);
  // calibration lines (two vertical bars either side of centre)
  for (const s of [-1, 1]) {
    const [x, y] = pt(180 + s * 4.4, TC_TUBE_R);
    ctx.beginPath();
    ctx.moveTo(x, y - 13);
    ctx.lineTo(x, y + 13);
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = '#111';
    ctx.stroke();
  }
  ctx.restore();
}
export function tcDyn(ctx: C, tiltDeg: number, slip: number): void {
  // inclinometer ball
  ctx.save();
  ctx.translate(0, TC_PIVOT_Y);
  const [bx, by] = pt(180 - slip * 23, TC_TUBE_R); // slip > 0: ball to the right
  const bg = ctx.createRadialGradient(bx - 3, by - 4, 1, bx, by, 10.5);
  bg.addColorStop(0, '#8a8d92');
  bg.addColorStop(0.35, '#1d1e21');
  bg.addColorStop(1, '#030303');
  circle(ctx, bx, by, 10);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.restore();
  // airplane symbol (rear view)
  ctx.save();
  ctx.rotate(tiltDeg * DEG);
  const w = F * 0.78;
  ctx.fillStyle = '#f6f3ea';
  ctx.strokeStyle = 'rgba(0,0,0,0.5)';
  ctx.lineWidth = 1;
  // wing
  ctx.beginPath();
  ctx.moveTo(-w, 3);
  ctx.lineTo(-w, -4);
  ctx.lineTo(-F * 0.12, -6);
  ctx.lineTo(F * 0.12, -6);
  ctx.lineTo(w, -4);
  ctx.lineTo(w, 3);
  ctx.lineTo(F * 0.12, 8);
  ctx.lineTo(-F * 0.12, 8);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  // fuselage/hub + fin + tailplane
  circle(ctx, 0, 0, F * 0.085);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-3, -F * 0.05);
  ctx.lineTo(-3, -F * 0.3);
  ctx.lineTo(3, -F * 0.3);
  ctx.lineTo(3, -F * 0.05);
  ctx.fill();
  ctx.fillRect(-F * 0.15, -F * 0.3, F * 0.3, 5);
  ctx.restore();
  ctx.save();
  hub(ctx, 5);
  ctx.restore();
}

/* ------------------------------------------------------------------ directional gyro */
const DG_LABELS: Record<number, string> = { 0: 'N', 30: '3', 60: '6', 90: 'E', 120: '12', 150: '15', 180: 'S', 210: '21', 240: '24', 270: 'W', 300: '30', 330: '33' };
export function dgDyn(ctx: C, headingDeg: number): void {
  ctx.save();
  ctx.rotate(-headingDeg * DEG);
  for (let a = 0; a < 360; a += 5) {
    const ten = a % 10 === 0, thirty = a % 30 === 0;
    tick(ctx, a, F * 0.95, F * (thirty ? 0.82 : ten ? 0.86 : 0.9), thirty ? 3.4 : ten ? 2.4 : 1.6);
  }
  for (let a = 0; a < 360; a += 30) {
    ctx.save();
    ctx.rotate(a * DEG);
    const cardinal = a % 90 === 0;
    text(ctx, DG_LABELS[a], 0, -F * 0.68, F * (cardinal ? 0.2 : 0.17), cardinal ? '#ffffff' : INK, 700);
    ctx.restore();
  }
  ctx.restore();
}
export function dgFront(ctx: C): void {
  // lubber index
  ctx.beginPath();
  ctx.moveTo(0, -F * 0.82);
  ctx.lineTo(-9, -F * 0.97);
  ctx.lineTo(9, -F * 0.97);
  ctx.closePath();
  ctx.fillStyle = ORANGE;
  ctx.fill();
  // fixed aircraft symbol (top view)
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.fillStyle = '#f6f3ea';
  ctx.strokeStyle = 'rgba(0,0,0,0.65)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(0, -F * 0.3);
  ctx.lineTo(5, -F * 0.2);
  ctx.lineTo(6, -F * 0.05);
  ctx.lineTo(F * 0.3, F * 0.04);
  ctx.lineTo(F * 0.3, F * 0.1);
  ctx.lineTo(6, F * 0.07);
  ctx.lineTo(4, F * 0.24);
  ctx.lineTo(F * 0.12, F * 0.3);
  ctx.lineTo(F * 0.12, F * 0.34);
  ctx.lineTo(0, F * 0.32);
  ctx.lineTo(-F * 0.12, F * 0.34);
  ctx.lineTo(-F * 0.12, F * 0.3);
  ctx.lineTo(-4, F * 0.24);
  ctx.lineTo(-6, F * 0.07);
  ctx.lineTo(-F * 0.3, F * 0.1);
  ctx.lineTo(-F * 0.3, F * 0.04);
  ctx.lineTo(-6, -F * 0.05);
  ctx.lineTo(-5, -F * 0.2);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/* ------------------------------------------------------------------ vertical speed indicator */
export function vsiStatic(ctx: C): void {
  const r = F;
  for (let v = -2000; v <= 2000; v += 100) {
    const a = vsiAngle(v);
    const half = Math.abs(v) % 500 === 0;
    if (Math.abs(v) <= 2000) tick(ctx, a, r * 0.95, r * (half ? 0.82 : 0.88), half ? 3.4 : 1.8);
  }
  for (const v of [500, 1000, 1500, 2000]) {
    const lbl = String(v / 100);
    for (const s of [1, -1]) dialText(ctx, lbl, vsiAngle(s * v), r * 0.67, r * 0.17, INK, 700);
  }
  dialText(ctx, '0', vsiAngle(0), r * 0.7, r * 0.18, INK, 700);
  dialText(ctx, 'UP', -44, r * 0.5, r * 0.12, INK_DIM, 700);
  dialText(ctx, 'DN', -136, r * 0.5, r * 0.12, INK_DIM, 700);
  text(ctx, 'VERTICAL', r * 0.2, -r * 0.2, r * 0.085, INK_DIM, 700);
  text(ctx, 'SPEED', r * 0.2, -r * 0.1, r * 0.085, INK_DIM, 700);
  text(ctx, '100 FT/MIN', r * 0.2, r * 0.2, r * 0.075, INK_DIM, 600);
}
export function vsiDyn(ctx: C, fpm: number): void {
  needle(ctx, vsiAngle(fpm), { len: F * 0.86, tail: F * 0.16, width: 8, tipWidth: 0.3, hub: 11 });
}

/* ------------------------------------------------------------------ tachometer */
export function tachStatic(ctx: C): void {
  const r = F;
  arcDeg(ctx, r * 0.935, tachAngle(2100), tachAngle(2700), r * 0.07, GREEN);
  arcDeg(ctx, r * 0.935, tachAngle(2700), tachAngle(TACH_MAX), r * 0.07, 'rgba(229,55,43,0.0)');
  tick(ctx, tachAngle(2700), r * 0.78, r * 0.985, 5, RED);
  for (let rpm = 0; rpm <= TACH_MAX; rpm += 100) {
    const major = rpm % 500 === 0;
    const a = tachAngle(rpm);
    tick(ctx, a, r * 0.84, r * (major ? 0.7 : 0.77), major ? 3.4 : 1.7);
    if (major) dialText(ctx, String(rpm / 100), a, r * 0.6, r * 0.16, INK, 700);
  }
  text(ctx, 'TACH', 0, -r * 0.2, r * 0.115, INK, 700);
  text(ctx, 'RPM x100', 0, r * 0.2, r * 0.085, INK_DIM, 700);
  // hour meter recess
  roundRect(ctx, -r * 0.31, r * 0.56, r * 0.62, r * 0.16, 3);
  ctx.fillStyle = '#000';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = '#5c5f65';
  ctx.stroke();
}
export function tachDyn(ctx: C, rpm: number, hours: number): void {
  // hour drums
  const digits = Math.floor(hours * 10 + 1e-6).toString().padStart(5, '0').slice(-5);
  const r = F;
  const cw = r * 0.12, x0 = -cw * 2.5;
  for (let i = 0; i < 5; i++) {
    const last = i === 4;
    ctx.fillStyle = last ? '#e8e5da' : '#0f1012';
    ctx.fillRect(x0 + i * cw + 1, r * 0.575, cw - 2, r * 0.125);
    text(ctx, digits[i], x0 + i * cw + cw / 2, r * 0.64, r * 0.115, last ? '#111' : '#f3efe0', 700, 'center', MONO);
  }
  needle(ctx, tachAngle(rpm), { len: F * 0.86, tail: F * 0.18, width: 9, tipWidth: 0.2, hub: 11 });
}

/* ------------------------------------------------------------------ oil temp / pressure (dual) */
const OIL_T = { lo: 100, hi: 250 };
const oilTAngle = (t: number) => lin(t, OIL_T.lo, OIL_T.hi, -140, -20);
const oilPAngle = (p: number) => lin(p, 0, 100, 140, 20);
export function oilStatic(ctx: C): void {
  const r = F;
  // oil temperature, left
  arcDeg(ctx, r * 0.93, oilTAngle(140), oilTAngle(225), r * 0.06, GREEN);
  tick(ctx, oilTAngle(245), r * 0.8, r * 0.985, 4.5, RED);
  for (let t = 100; t <= 250; t += 10) {
    const major = t % 50 === 0;
    tick(ctx, oilTAngle(t), r * 0.86, r * (major ? 0.72 : 0.79), major ? 3 : 1.6);
    if (major) dialText(ctx, String(t), oilTAngle(t), r * 0.58, r * 0.125, INK, 700);
  }
  // oil pressure, right
  arcDeg(ctx, r * 0.93, oilPAngle(0), oilPAngle(20), r * 0.06, RED);
  arcDeg(ctx, r * 0.93, oilPAngle(20), oilPAngle(40), r * 0.06, YELLOW);
  arcDeg(ctx, r * 0.93, oilPAngle(40), oilPAngle(85), r * 0.06, GREEN);
  arcDeg(ctx, r * 0.93, oilPAngle(85), oilPAngle(100), r * 0.06, YELLOW);
  for (let p = 0; p <= 100; p += 5) {
    const major = p % 20 === 0;
    tick(ctx, oilPAngle(p), r * 0.86, r * (major ? 0.72 : 0.79), major ? 3 : 1.6);
    if (major) dialText(ctx, String(p), oilPAngle(p), r * 0.58, r * 0.125, INK, 700);
  }
  text(ctx, 'OIL TEMP', -r * 0.3, r * 0.2, r * 0.085, INK_DIM, 700);
  text(ctx, '\u00b0F', -r * 0.3, r * 0.31, r * 0.08, INK_DIM, 600);
  text(ctx, 'OIL PRESS', r * 0.3, r * 0.2, r * 0.085, INK_DIM, 700);
  text(ctx, 'PSI', r * 0.3, r * 0.31, r * 0.08, INK_DIM, 600);
}
export function oilDyn(ctx: C, tempF: number, pressPsi: number): void {
  needle(ctx, oilTAngle(tempF), { len: F * 0.82, tail: F * 0.12, width: 7, tipWidth: 0.3 });
  needle(ctx, oilPAngle(pressPsi), { len: F * 0.82, tail: F * 0.12, width: 7, tipWidth: 0.3, hub: 10 });
}

/* ------------------------------------------------------------------ fuel quantity (dual) */
const fuelAngleL = (f: number) => lin(f, 0, 1, -140, -20);
const fuelAngleR = (f: number) => lin(f, 0, 1, 140, 20);
export function fuelStatic(ctx: C): void {
  const r = F;
  const lbl: [number, string][] = [[0, 'E'], [0.25, '1/4'], [0.5, '1/2'], [0.75, '3/4'], [1, 'F']];
  for (const [side, fn] of [[-1, fuelAngleL], [1, fuelAngleR]] as [number, (f: number) => number][]) {
    arcDeg(ctx, r * 0.93, fn(0), fn(0.1), r * 0.06, RED);
    for (let i = 0; i <= 20; i++) {
      const f = i / 20;
      const major = i % 5 === 0;
      tick(ctx, fn(f), r * 0.86, r * (major ? 0.72 : 0.79), major ? 3 : 1.6);
    }
    for (const [f, s] of lbl) dialText(ctx, s, fn(f), r * 0.58, r * (s.length > 1 ? 0.105 : 0.14), s === 'E' ? '#ff6a5c' : INK, 700);
    text(ctx, side < 0 ? 'L' : 'R', side * r * 0.2, r * 0.7, r * 0.15, INK, 700);
  }
  text(ctx, 'FUEL', 0, r * 0.2, r * 0.12, INK, 700);
  text(ctx, 'QTY', 0, r * 0.33, r * 0.085, INK_DIM, 700);
}
export function fuelDyn(ctx: C, fl: number, fr: number): void {
  needle(ctx, fuelAngleL(fl), { len: F * 0.82, tail: F * 0.1, width: 7, tipWidth: 0.3 });
  needle(ctx, fuelAngleR(fr), { len: F * 0.82, tail: F * 0.1, width: 7, tipWidth: 0.3, hub: 10 });
}

/* ------------------------------------------------------------------ engine cluster (EGT, MP, amps, digital) */
export function clusterStatic(ctx: C): void {
  // backing plate
  const w = 320, h = 320;
  roundRect(ctx, -w / 2, -h / 2, w, h, 26);
  const gr = ctx.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2);
  gr.addColorStop(0, '#34363b');
  gr.addColorStop(1, '#141518');
  ctx.fillStyle = gr;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(255,255,255,0.14)';
  ctx.stroke();
  text(ctx, 'ENGINE', 0, -h / 2 + 12, 15, 'rgba(235,235,225,0.4)', 700);
  const { R, F: f } = MINI;
  // EGT
  g(ctx, MINI.egt, () => {
    miniMount(ctx, R, f);
    const a = (v: number) => lin(v, 800, 1700, -120, 120);
    arcDeg(ctx, f * 0.92, a(1000), a(1500), 5, GREEN);
    tick(ctx, a(1650), f * 0.72, f * 0.99, 3.5, RED);
    for (let v = 800; v <= 1700; v += 100) tick(ctx, a(v), f * 0.84, f * (v % 300 === 200 ? 0.66 : 0.74), v % 300 === 200 ? 2.6 : 1.5);
    text(ctx, 'EGT', 0, f * 0.5, 18, INK, 700);
  });
  // manifold pressure
  g(ctx, MINI.mp, () => {
    miniMount(ctx, R, f);
    const a = (v: number) => lin(v, 10, 32, -120, 120);
    arcDeg(ctx, f * 0.92, a(14), a(28.5), 5, GREEN);
    arcDeg(ctx, f * 0.92, a(28.5), a(31), 5, YELLOW);
    tick(ctx, a(31), f * 0.72, f * 0.99, 3.5, RED);
    for (let v = 10; v <= 32; v += 2) tick(ctx, a(v), f * 0.84, f * (v % 10 === 0 ? 0.66 : 0.74), v % 10 === 0 ? 2.6 : 1.5);
    text(ctx, 'MP', 0, f * 0.5, 18, INK, 700);
  });
  // ammeter
  g(ctx, MINI.amp, () => {
    miniMount(ctx, R, f);
    const a = (v: number) => lin(v, -40, 40, -70, 70);
    arcDeg(ctx, f * 0.92, a(0), a(40), 5, GREEN);
    arcDeg(ctx, f * 0.92, a(-40), a(0), 5, YELLOW);
    for (let v = -40; v <= 40; v += 10) tick(ctx, a(v), f * 0.84, f * (v % 20 === 0 ? 0.66 : 0.74), v % 20 === 0 ? 2.6 : 1.5);
    dialText(ctx, '\u2212', a(-40), f * 0.5, 20, INK, 700);
    dialText(ctx, '+', a(40), f * 0.5, 20, INK, 700);
    text(ctx, 'AMPS', 0, f * 0.55, 17, INK, 700);
  });
  // digital box recess
  g(ctx, MINI.digi, () => {
    roundRect(ctx, -R, -R, R * 2, R * 2, 10);
    ctx.fillStyle = '#050706';
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#555960';
    ctx.stroke();
  });
}
export function clusterDyn(ctx: C, v: { egt: number; mp: number; amps: number; ffGph: number; volts: number; tasKt: number }): void {
  const { F: f } = MINI;
  g(ctx, MINI.egt, () => {
    needle(ctx, lin(v.egt, 800, 1700, -120, 120), { len: f * 0.88, tail: f * 0.15, width: 5, tipWidth: 0.3, hub: 7 });
    text(ctx, Math.round(v.egt / 5) * 5 + '°', 0, f * 0.82, 15, '#9fe3a0', 600, 'center', MONO);
  });
  g(ctx, MINI.mp, () => {
    needle(ctx, lin(v.mp, 10, 32, -120, 120), { len: f * 0.88, tail: f * 0.15, width: 5, tipWidth: 0.3, hub: 7 });
    text(ctx, v.mp.toFixed(1), 0, f * 0.78, 15, '#9fe3a0', 600, 'center', MONO);
  });
  g(ctx, MINI.amp, () => {
    needle(ctx, lin(v.amps, -40, 40, -70, 70), { len: f * 0.88, tail: f * 0.15, width: 5, tipWidth: 0.3, hub: 7 });
  });
  g(ctx, MINI.digi, () => {
    text(ctx, 'FUEL FLOW', 0, -32, 14, 'rgba(150,230,150,0.55)', 600, 'center', MONO);
    text(ctx, v.ffGph.toFixed(1), 0, -9, 25, '#8ff29a', 700, 'center', MONO);
    text(ctx, 'GPH', 38, -9, 12, 'rgba(150,230,150,0.6)', 600, 'center', MONO);
    text(ctx, 'BUS', 0, 16, 13, 'rgba(150,230,150,0.55)', 600, 'center', MONO);
    text(ctx, v.volts.toFixed(1) + ' V', 0, 37, 22, '#8ff29a', 700, 'center', MONO);
  });
}

/* ------------------------------------------------------------------ top strip */
export function stripStatic(ctx: C): void {
  const c = STRIP.compass;
  // compass window frame
  roundRect(ctx, c.x - 8, c.y - 6, c.w + 16, c.h + 12, 8);
  ctx.fillStyle = '#0c0d0f';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#555961';
  ctx.stroke();
  // lamp bezels
  for (const l of STRIP.lamps) {
    roundRect(ctx, l.x - 6, l.y - 6, l.w + 12, l.h + 12, 8);
    ctx.fillStyle = '#0a0a0b';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#4b4e55';
    ctx.stroke();
  }
  // flap scale
  const f = STRIP.flaps;
  text(ctx, 'FLAPS', 1210, f.y + 6, 24, INK, 700, 'center');
  ctx.beginPath();
  ctx.moveTo(f.x0, f.y);
  ctx.lineTo(f.x1, f.y);
  ctx.lineWidth = 4;
  ctx.strokeStyle = INK;
  ctx.stroke();
  for (let d = 0; d <= 30; d += 5) {
    const x = f.x0 + (f.x1 - f.x0) * (d / 30);
    const major = d % 10 === 0;
    ctx.beginPath();
    ctx.moveTo(x, f.y);
    ctx.lineTo(x, f.y + (major ? 17 : 10));
    ctx.lineWidth = major ? 3 : 2;
    ctx.strokeStyle = INK;
    ctx.stroke();
    if (major) text(ctx, d === 0 ? 'UP' : String(d), x, f.y + 33, 20, INK, 700);
  }
  // white arc equivalent: take-off/approach range stripe
  ctx.fillStyle = 'rgba(255,255,255,0.0)';
}
function compassTapeStrokes(ctx: C, headingDeg: number): void {
  const c = STRIP.compass;
  const ppd = 5.2;
  const cx = c.x + c.w / 2, cy = c.y + c.h / 2;
  const start = Math.floor((headingDeg - c.w / 2 / ppd - 10) / 5) * 5;
  const end = headingDeg + c.w / 2 / ppd + 10;
  for (let d = start; d <= end; d += 5) {
    const x = cx + (d - headingDeg) * ppd;
    const dd = ((d % 360) + 360) % 360;
    const major = dd % 30 === 0;
    ctx.beginPath();
    ctx.moveTo(x, c.y + c.h);
    ctx.lineTo(x, c.y + c.h - (major ? 16 : dd % 10 === 0 ? 11 : 7));
    ctx.lineWidth = major ? 2.4 : 1.4;
    ctx.strokeStyle = INK;
    ctx.stroke();
    if (major) {
      const lab = DG_LABELS[dd];
      const card = dd % 90 === 0;
      text(ctx, lab, x, cy - 6, card ? 30 : 25, card ? '#ffffff' : INK, 700);
    }
  }
}
export function compassDyn(ctx: C, headingDeg: number): void {
  const c = STRIP.compass;
  ctx.save();
  roundRect(ctx, c.x, c.y, c.w, c.h, 5);
  ctx.clip();
  const bg = ctx.createLinearGradient(0, c.y, 0, c.y + c.h);
  bg.addColorStop(0, '#26292e');
  bg.addColorStop(1, '#0d0e10');
  ctx.fillStyle = bg;
  ctx.fillRect(c.x, c.y, c.w, c.h);
  compassTapeStrokes(ctx, headingDeg);
  // edge fade to suggest the card curving away
  const fade = ctx.createLinearGradient(c.x, 0, c.x + c.w, 0);
  fade.addColorStop(0, 'rgba(0,0,0,0.85)');
  fade.addColorStop(0.18, 'rgba(0,0,0,0)');
  fade.addColorStop(0.82, 'rgba(0,0,0,0)');
  fade.addColorStop(1, 'rgba(0,0,0,0.85)');
  ctx.fillStyle = fade;
  ctx.fillRect(c.x, c.y, c.w, c.h);
  ctx.restore();
}
export function compassFront(ctx: C): void {
  const c = STRIP.compass;
  // lubber line
  ctx.beginPath();
  ctx.moveTo(c.x + c.w / 2, c.y);
  ctx.lineTo(c.x + c.w / 2, c.y + c.h);
  ctx.lineWidth = 3;
  ctx.strokeStyle = ORANGE;
  ctx.stroke();
  ctx.save();
  roundRect(ctx, c.x, c.y, c.w, c.h, 5);
  ctx.clip();
  const g1 = ctx.createLinearGradient(c.x, c.y, c.x, c.y + c.h);
  g1.addColorStop(0, 'rgba(255,255,255,0.22)');
  g1.addColorStop(0.45, 'rgba(255,255,255,0.05)');
  g1.addColorStop(0.5, 'rgba(255,255,255,0)');
  ctx.fillStyle = g1;
  ctx.fillRect(c.x, c.y, c.w, c.h);
  ctx.restore();
}

export function lampsDyn(ctx: C, on: boolean[], t: number): void {
  STRIP.lamps.forEach((l, i) => {
    const lit = on[i];
    ctx.save();
    roundRect(ctx, l.x, l.y, l.w, l.h, 5);
    if (lit) {
      const pulse = 0.85 + 0.15 * Math.sin(t * 14);
      ctx.shadowColor = l.color;
      ctx.shadowBlur = 22;
      const gr = ctx.createLinearGradient(0, l.y, 0, l.y + l.h);
      gr.addColorStop(0, '#ffffff');
      gr.addColorStop(0.2, l.color);
      gr.addColorStop(1, l.color);
      ctx.globalAlpha = pulse;
      ctx.fillStyle = gr;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.shadowBlur = 0;
      text(ctx, l.label, l.x + l.w / 2, l.y + l.h / 2 + 1, 24, '#220505', 800);
    } else {
      const gr = ctx.createLinearGradient(0, l.y, 0, l.y + l.h);
      gr.addColorStop(0, l.color === '#ff3b30' ? '#3a1210' : '#3a2a0a');
      gr.addColorStop(1, l.color === '#ff3b30' ? '#1c0807' : '#1d1405');
      ctx.fillStyle = gr;
      ctx.fill();
      text(ctx, l.label, l.x + l.w / 2, l.y + l.h / 2 + 1, 24, l.color === '#ff3b30' ? '#6a2723' : '#6a5320', 800);
    }
    ctx.restore();
  });
}

export function flapsDyn(ctx: C, flapDeg: number): void {
  const f = STRIP.flaps;
  const x = f.x0 + (f.x1 - f.x0) * Math.min(1, Math.max(0, flapDeg / 30));
  // slider marker
  ctx.save();
  ctx.translate(x, f.y);
  ctx.shadowColor = 'rgba(0,0,0,0.7)';
  ctx.shadowBlur = 5;
  ctx.shadowOffsetY = 2;
  ctx.beginPath();
  ctx.moveTo(0, -1);
  ctx.lineTo(-11, -22);
  ctx.lineTo(11, -22);
  ctx.closePath();
  ctx.fillStyle = ORANGE;
  ctx.fill();
  ctx.restore();
  text(ctx, Math.round(flapDeg) + '°', f.x1 + 24, f.y + 2, 24, '#f3efe0', 700, 'left');
}
