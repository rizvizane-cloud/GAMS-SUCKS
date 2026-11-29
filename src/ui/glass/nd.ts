/** Navigation display (768 x 768): ARC / ROSE heading-up map, terrain relief, airports, wind, range rings. */
import { C, COL, box, line, poly, txt } from './gfx';
import { GlassModel } from './model';
import type { AirportRef } from './model';
import { NM, fmtHdg, toHeadingUp } from './logic';
import { TerrainMap, MAP_N } from './terrainMap';
import { DEG, angleDiffDeg, wrap360 } from '../dynamics';

export const ND_W = 768, ND_H = 768;
export type NdMode = 'arc' | 'rose';
export interface NdState { mode: NdMode; rangeNm: number; terrain: boolean }

function layout(mode: NdMode): { ox: number; oy: number; R: number; half: number } {
  return mode === 'arc' ? { ox: 384, oy: 668, R: 540, half: 46 } : { ox: 384, oy: 420, R: 296, half: 180 };
}

function drawAirplane(ctx: C, x: number, y: number, k: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(k, k);
  poly(ctx, [[0, -26], [4, -10], [34, 6], [34, 12], [4, 7], [3, 22], [12, 28], [12, 33], [0, 30], [-12, 33], [-12, 28], [-3, 22], [-4, 7], [-34, 12], [-34, 6], [-4, -10]], COL.yellow, '#201800', 1.5);
  ctx.restore();
}

export function ndMapRows(mode: NdMode): number { return mode === 'arc' ? Math.floor(MAP_N / 2) + 8 : MAP_N; }

export function drawNd(ctx: C, m: GlassModel, st: NdState, tmap: TerrainMap | null, airports: AirportRef[]): void {
  const { ox, oy, R, half } = layout(st.mode);
  const rangeM = st.rangeNm * NM;
  const ppm = R / rangeM;
  ctx.fillStyle = COL.bg;
  ctx.fillRect(0, 0, ND_W, ND_H);
  const hdgRad = (m.hdg * Math.PI) / 180;

  // ---- terrain relief
  ctx.save();
  ctx.beginPath();
  if (st.mode === 'arc') { ctx.rect(0, 0, ND_W, oy + 2); ctx.clip(); ctx.beginPath(); }
  ctx.arc(ox, oy, R, 0, Math.PI * 2);
  ctx.clip();
  if (st.terrain && tmap?.canvas && !m.s.onGround) {
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(tmap.canvas, ox - R, oy - R, 2 * R, 2 * R);
  }

  const proj = (dxEast: number, dnNorth: number): [number, number] => {
    const p = toHeadingUp(dxEast, dnNorth, hdgRad);
    return [ox + p.right * ppm, oy - p.fwd * ppm];
  };

  // ---- range rings
  ctx.setLineDash([6, 9]);
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(140,170,190,0.75)';
  for (const f of [0.5]) { ctx.beginPath(); ctx.arc(ox, oy, R * f, 0, Math.PI * 2); ctx.stroke(); }
  ctx.setLineDash([]);

  // ---- airports + runways
  const px = m.s.position.x, pz = m.s.position.z;
  for (const a of airports) {
    const dx = a.x - px, dn = -(a.z - pz);
    const [sx, sy] = proj(dx, dn);
    if (Math.hypot(sx - ox, sy - oy) > R + 60) continue;
    const rx = Math.sin(a.headingRad), rn = Math.cos(a.headingRad);
    const [x0, y0] = proj(dx - (rx * a.lengthM) / 2, dn - (rn * a.lengthM) / 2);
    const [x1, y1] = proj(dx + (rx * a.lengthM) / 2, dn + (rn * a.lengthM) / 2);
    // extended centre line (8 nm) for orientation on approach
    if (st.rangeNm <= 20) {
      const [e0x, e0y] = proj(dx - rx * 8 * NM - 0, dn - rn * 8 * NM - 0);
      const [e1x, e1y] = proj(dx + rx * 8 * NM, dn + rn * 8 * NM);
      ctx.setLineDash([10, 12]); ctx.lineWidth = 1.8; ctx.strokeStyle = 'rgba(80,220,255,0.55)';
      ctx.beginPath(); ctx.moveTo(e0x, e0y); ctx.lineTo(sx, sy); ctx.moveTo(sx, sy); ctx.lineTo(e1x, e1y); ctx.stroke();
      ctx.setLineDash([]);
    }
    const pxLen = Math.hypot(x1 - x0, y1 - y0);
    if (pxLen > 5) line(ctx, x0, y0, x1, y1, Math.max(3, Math.min(9, pxLen / 18)), COL.white, 'butt');
    ctx.beginPath(); ctx.arc(sx, sy, 7 + (pxLen > 5 ? 3 : 0), 0, Math.PI * 2);
    ctx.lineWidth = 2.5; ctx.strokeStyle = COL.magenta; ctx.stroke();
    txt(ctx, a.id, sx + 14, sy - 16, 20, COL.magenta, 'left', 800);
    if (st.rangeNm <= 20) txt(ctx, a.name.slice(0, 18), sx + 14, sy + 6, 15, COL.grey, 'left', 600);
  }

  // ---- heading / track lines
  const drift = m.drift;
  line(ctx, ox, oy, ox, oy - R, 2.5, COL.white);
  if (m.gs > 25) {
    const a = drift * DEG;
    line(ctx, ox, oy, ox + Math.sin(a) * R, oy - Math.cos(a) * R, 3.2, COL.green);
    for (const f of [0.5, 1]) {
      const rr = R * f * 0.5;
      const tx = ox + Math.sin(a) * rr, ty = oy - Math.cos(a) * rr;
      line(ctx, tx - 10 * Math.cos(a), ty - 10 * Math.sin(a), tx + 10 * Math.cos(a), ty + 10 * Math.sin(a), 3, COL.green);
    }
  }
  // selected-heading line
  const ap = m.ap;
  if (ap.lateral === 'HDG' || ap.lateral === 'TRK') {
    const dd = (angleDiffDeg(m.hdg, ap.targetHeadingDeg)) * DEG;
    ctx.setLineDash([14, 10]);
    line(ctx, ox, oy, ox + Math.sin(dd) * R, oy - Math.cos(dd) * R, 2.8, COL.cyan);
    ctx.setLineDash([]);
  }
  ctx.restore();

  // ---- compass scale
  ctx.save();
  const a0 = st.mode === 'arc' ? (-90 - half) * DEG : 0, a1 = st.mode === 'arc' ? (-90 + half) * DEG : Math.PI * 2;
  ctx.beginPath(); ctx.arc(ox, oy, R, a0, a1);
  ctx.lineWidth = 2.5; ctx.strokeStyle = COL.white; ctx.stroke();
  const span = st.mode === 'arc' ? half + 3 : 180;
  const start = Math.floor((m.hdg - span) / 5) * 5;
  for (let d = start; d <= m.hdg + span; d += 5) {
    const rel = (d - m.hdg) * DEG;
    const sx = Math.sin(rel), cy = -Math.cos(rel);
    const major = d % 10 === 0;
    const len = major ? 20 : 10;
    line(ctx, ox + sx * R, oy + cy * R, ox + sx * (R - len), oy + cy * (R - len), major ? 3 : 2, COL.white);
    if (major) {
      const w360 = wrap360(d);
      const lab = w360 === 0 ? 'N' : w360 === 90 ? 'E' : w360 === 180 ? 'S' : w360 === 270 ? 'W' : String(Math.round(w360 / 10));
      const big = d % 30 === 0;
      ctx.save();
      ctx.translate(ox + sx * (R - 40), oy + cy * (R - 40));
      ctx.rotate(rel);
      txt(ctx, lab, 0, 0, big ? 27 : 19, 'NESW'.includes(lab) ? COL.cyan : big ? COL.white : COL.grey, 'center', 800);
      ctx.restore();
    }
  }
  // selected heading bug on the scale
  if (ap.lateral === 'HDG' || ap.lateral === 'TRK') {
    const dd = angleDiffDeg(m.hdg, ap.targetHeadingDeg);
    if (st.mode !== 'arc' || Math.abs(dd) < half - 2) {
      const rel = dd * DEG;
      ctx.save(); ctx.translate(ox + Math.sin(rel) * R, oy - Math.cos(rel) * R); ctx.rotate(rel);
      poly(ctx, [[-14, -4], [14, -4], [14, 4], [6, 4], [0, 15], [-6, 4], [-14, 4]], COL.cyan, null);
      ctx.restore();
    }
  }
  // track diamond on scale
  if (m.gs > 25 && (st.mode !== 'arc' || Math.abs(drift) < half - 2)) {
    const rel = drift * DEG;
    ctx.save(); ctx.translate(ox + Math.sin(rel) * (R - 1), oy - Math.cos(rel) * (R - 1)); ctx.rotate(rel);
    poly(ctx, [[0, 2], [-9, 12], [0, 22], [9, 12]], null, COL.green, 3);
    ctx.restore();
  }
  // heading index
  poly(ctx, [[ox, oy - R - 1], [ox - 11, oy - R - 18], [ox + 11, oy - R - 18]], COL.yellow, '#221', 1.5);
  ctx.restore();

  // ring labels
  txt(ctx, String(st.rangeNm / 2), ox + 6, oy - R / 2 + 15, 18, COL.cyan, 'left', 700);
  drawAirplane(ctx, ox, oy, st.mode === 'arc' ? 1.3 : 1.15);

  // ---- data blocks
  txt(ctx, 'GS', 14, 24, 19, COL.grey, 'left', 700); txt(ctx, String(Math.round(m.gs)), 56, 24, 26, COL.white, 'left', 800);
  txt(ctx, 'TAS', 14, 52, 19, COL.grey, 'left', 700); txt(ctx, String(Math.round(m.tas)), 66, 52, 26, COL.white, 'left', 800);
  // wind
  if (m.windSpd > 1) {
    ctx.save();
    ctx.translate(46, 118);
    ctx.rotate(((m.windFrom + 180 - m.hdg) * Math.PI) / 180);
    poly(ctx, [[0, 24], [0, -20]], null, COL.green, 3.5, false);
    poly(ctx, [[-10, -8], [0, -24], [10, -8]], COL.green, null);
    ctx.restore();
    txt(ctx, `${fmtHdg(m.windFrom)}°/${Math.round(m.windSpd)}`, 14, 160, 21, COL.green, 'left', 800);
  } else txt(ctx, 'WIND CALM', 14, 108, 18, COL.dim, 'left', 700);
  // top-centre heading + mode
  box(ctx, 384 - 44, 8, 88, 32, COL.line, 'rgba(0,0,0,0.92)', 1.5);
  txt(ctx, fmtHdg(m.hdg), 384, 25, 26, COL.green, 'center', 800);
  txt(ctx, st.mode === 'arc' ? 'ARC' : 'ROSE', 384, 54, 17, COL.grey, 'center', 700);
  // range + terrain label
  txt(ctx, `RANGE ${st.rangeNm} NM`, 754, 24, 21, COL.cyan, 'right', 800);
  if (st.terrain) {
    txt(ctx, 'TERR', 754, 52, 19, COL.green, 'right', 800);
    // legend
    const lx = 726, ly = 84;
    [[COL.red, 'ABV'], [COL.yellow, '-1000'], [COL.green, '-2000']].forEach(([c, t], i) => {
      ctx.fillStyle = c as string; ctx.fillRect(lx, ly + i * 22, 16, 14);
      txt(ctx, t as string, lx - 6, ly + 7 + i * 22, 14, COL.grey, 'right', 700);
    });
  }
  if (m.terrainAhead) txt(ctx, m.terrainAhead === 'warning' ? 'TERRAIN AHEAD' : 'TERRAIN', 384, ND_H - 24, 26, m.terrainAhead === 'warning' ? COL.red : COL.amber, 'center', 800);
}
