/** Hangar screen helpers: key stats estimated from the catalog and a side-profile silhouette drawn from catalog dimensions. */
import { AIRCRAFT_CATALOG, AircraftInfo } from '../aircraft/catalog';

const KT_PER_MS = 1.9438445;
const FT = 0.3048;

/** ISA density ratio at an altitude (ft). */
function sigma(altFt: number): number {
  const h = altFt * FT;
  const T = Math.max(216.65, 288.15 - 0.0065 * h);
  const p = h < 11000 ? 101325 * Math.pow(T / 288.15, 5.2559) : 22632 * Math.exp(-(h - 11000) / 6341.6);
  return (p / (287.05 * T)) / 1.225;
}

/** Typical cruise TAS (knots). Jets: cruise Mach x speed of sound; others: ~0.85 Vmo converted to TAS. */
export function cruiseSpeedKt(info: AircraftInfo): number {
  const h = info.cruiseAltFt * FT;
  const T = Math.max(216.65, 288.15 - 0.0065 * h);
  if (info.cruiseMach) return info.cruiseMach * Math.sqrt(1.4 * 287.05 * T) * KT_PER_MS;
  return (info.vmo * 0.82) / Math.sqrt(sigma(info.cruiseAltFt));
}

/** Rough still-air range (nm) from usable fuel, cruise speed and a class-typical fuel burn. A hangar-card estimate, not a performance figure. */
export function estimateRangeNm(info: AircraftInfo): number {
  const usable = info.maxFuelKg * 0.9;
  const v = cruiseSpeedKt(info);
  let ffKgH: number;
  if (info.engineKind === 'turbofan') {
    const mass = (info.mtowKg + info.oewKg) / 2 + info.maxFuelKg * 0.25;
    const ld = info.category === 'widebody' ? 19 : 17;
    ffKgH = ((mass * 9.81) / ld) * 0.056; // drag (N) x TSFC (kg/N/h)
  } else {
    const shaftKw = ((info.enginePowerW ?? 100_000) * info.engines) / 1000;
    ffKgH = shaftKw * 0.62 * (info.engineKind === 'turboprop' ? 0.29 : 0.27);
  }
  return Math.round((usable / ffKgH) * v / 10) * 10;
}

export function categoryLabel(info: AircraftInfo): string {
  const eng = info.engines === 1 ? 'single' : info.engines === 2 ? 'twin' : `${info.engines}-engine`;
  const kind = info.engineKind === 'piston' ? 'piston' : info.engineKind;
  const cat: Record<AircraftInfo['category'], string> = { trainer: 'Trainer', 'regional-turboprop': 'Regional airliner', narrowbody: 'Narrow-body airliner', widebody: 'Wide-body airliner' };
  return `${cat[info.category]} · ${eng} ${kind}`;
}

/** [label, value] rows shown on a hangar card. */
export function aircraftStats(info: AircraftInfo): [string, string][] {
  const cruise = info.cruiseMach ? `M ${info.cruiseMach.toFixed(2)}` : `${Math.round(cruiseSpeedKt(info) / 5) * 5} kt`;
  const mtow = info.mtowKg >= 10_000 ? `${(info.mtowKg / 1000).toFixed(info.mtowKg >= 100_000 ? 0 : 1)} t` : `${info.mtowKg.toLocaleString('en-US')} kg`;
  return [
    ['Seats', String(info.seats)],
    ['Max take-off', mtow],
    ['Cruise', `${cruise} @ ${info.cruiseAltFt >= 18_000 ? 'FL' + Math.round(info.cruiseAltFt / 100) : info.cruiseAltFt.toLocaleString('en-US') + ' ft'}`],
    ['Range (est.)', `${estimateRangeNm(info).toLocaleString('en-US')} nm`],
    ['Span / length', `${info.wingspanM.toFixed(1)} / ${info.lengthM.toFixed(1)} m`],
  ];
}

export type V2 = [number, number];

/** Geometry of the side profile in metres (x from the nose, y up from the ground). Pure; used by the renderer and the tests. */
export interface Profile {
  length: number; height: number;
  fuselage: V2[]; fin: V2[]; tailplane: V2[]; wing: V2[];
  nacelles: { cx: number; cy: number; rx: number; ry: number; prop?: { x: number; r: number } }[];
  gear: { x0: number; y0: number; x1: number; y1: number; wheelR: number }[];
  axisY: number; r: number; highWing: boolean; windows: { x0: number; x1: number; y: number }[];
}

export function profileGeometry(info: AircraftInfo): Profile {
  const L = info.lengthM, D = info.fuselageDiameterM, r = D / 2;
  const axis = info.cgHeightAboveGroundM; // body origin (CG) sits on the fuselage axis for these designs
  const air = info.category !== 'trainer';
  const noseLen = air ? D * 1.35 : D * 0.9;
  const tailLen = air ? L * 0.2 : L * 0.28;
  const upsweep = air ? r * 0.55 : r * 0.45;
  const top = axis + r, bot = axis - r;
  const fuselage: V2[] = [];
  const N = 14;
  // nose: quarter ellipses from the tip to full height
  for (let i = 0; i <= N; i++) { const t = i / N; fuselage.push([noseLen * (1 - Math.cos(t * Math.PI / 2)), axis + (top - axis) * Math.sin(t * Math.PI / 2) - r * 0.1 * (1 - t)]); }
  fuselage.push([L - tailLen, top]);
  for (let i = 1; i <= 8; i++) { const t = i / 8; fuselage.push([L - tailLen + tailLen * t, top - (top - (axis + upsweep + 0.2)) * (t * t * (3 - 2 * t))]); }
  for (let i = 8; i >= 0; i--) { const t = i / 8; fuselage.push([L - tailLen + tailLen * t, bot + (axis + upsweep - 0.2 - bot) * (t * t * (3 - 2 * t))]); }
  fuselage.push([noseLen, bot]);
  for (let i = N; i >= 0; i--) { const t = i / N; fuselage.push([noseLen * (1 - Math.cos(t * Math.PI / 2)), axis - (axis - bot) * Math.sin(t * Math.PI / 2) - r * 0.1 * (1 - t) - 0 ]); }

  const tTop = axis + r * 0.9;
  const finRootLE = L - L * (air ? 0.2 : 0.17);
  const finRootChord = L * (air ? 0.14 : 0.12);
  const finTipChord = finRootChord * 0.5;
  const sweep = L * (air ? 0.075 : 0.04);
  const tTail = info.engineKind === 'turboprop' && air; // T-tail on the regional turboprop
  const fin: V2[] = [[finRootLE, tTop - 0.1], [finRootLE + sweep, info.heightM - 0.05], [finRootLE + sweep + finTipChord, info.heightM - 0.05], [finRootLE + finRootChord, tTop - 0.1]];
  const tpY = tTail ? info.heightM - 0.35 : axis + r * 0.55;
  const tpChord = finRootChord * 0.8, tpX = tTail ? finRootLE + sweep + finTipChord - tpChord : L - tailLen * 0.78;
  const tailplane: V2[] = [[tpX, tpY + 0.12], [tpX + tpChord, tpY + 0.12], [tpX + tpChord * 0.95, tpY - 0.1], [tpX + 0.15, tpY - 0.1]];

  const highWing = info.engineKind === 'turboprop' || !air;
  const meanChord = info.wingAreaM2 / info.wingspanM;
  const rootChord = meanChord * 1.4;
  const wy = highWing ? axis + r * (air ? 0.62 : 0.78) : axis - r * 0.55;
  const wle = info.cgFromNoseM - rootChord * 0.4;
  const th = rootChord * 0.1;
  const wing: V2[] = [[wle, wy], [wle + rootChord * 0.45, wy + th], [wle + rootChord, wy + th * 0.1], [wle + rootChord * 0.45, wy - th]];

  const nacelles: Profile['nacelles'] = [];
  const e0 = info.enginePos[Math.min(1, info.enginePos.length - 1)] ?? info.enginePos[0];
  if (e0) {
    const cx = info.cgFromNoseM + e0.z, cy = axis + e0.y;
    if (info.engineKind === 'turbofan') {
      const dd = (info.fanDiameterM ?? 2) * 1.12;
      nacelles.push({ cx: cx + dd * 0.9, cy, rx: dd * 1.1, ry: dd / 2 });
    } else if (info.engineKind === 'turboprop') {
      nacelles.push({ cx: cx + 0.5, cy, rx: 2.6, ry: 0.55, prop: { x: cx - 2.1, r: (info.propDiameterM ?? 3.5) / 2 } });
    } else {
      nacelles.push({ cx: cx + 0.9, cy, rx: 0.9, ry: r * 0.5, prop: { x: cx - 0.05, r: (info.propDiameterM ?? 1.9) / 2 } });
    }
  }
  const gear: Profile['gear'] = [];
  if (info.gear.length) {
    for (const g of [info.gear[0], info.gear[1]]) {
      if (!g) continue;
      gear.push({ x0: info.cgFromNoseM + g.attach.z, y0: axis + g.attach.y, x1: info.cgFromNoseM + g.contact.z, y1: axis + g.contact.y + g.wheelDiameterM / 2, wheelR: g.wheelDiameterM / 2 });
    }
  } else {
    gear.push({ x0: 1.3, y0: axis - r * 0.7, x1: 1.3, y1: 0.25, wheelR: 0.25 }, { x0: info.cgFromNoseM + 0.2, y0: axis - r * 0.7, x1: info.cgFromNoseM + 0.4, y1: 0.27, wheelR: 0.27 });
  }
  const windows: Profile['windows'] = [];
  if (air) windows.push({ x0: info.cabinStartZ !== undefined ? info.cgFromNoseM + info.cabinStartZ + 1 : noseLen, x1: info.cabinEndZ !== undefined ? info.cgFromNoseM + info.cabinEndZ - 1 : L - tailLen, y: axis + r * 0.32 });
  return { length: L, height: info.heightM, fuselage, fin, tailplane, wing, nacelles, gear, axisY: axis, r, highWing, windows };
}

export interface SilhouetteStyle { body: string; shade: string; accent: string; line: string; ground: string }
const ACCENTS: Record<string, string> = { 'sparrow-gs1': '#f5a623', 'corvid-n200': '#3aa0ff', 'albatross-w300': '#38d6b0', 'kestrel-t70': '#ff7a59' };

/** Draw the side-profile silhouette (nose to the right) into a w x h canvas context. */
export function drawSilhouette(ctx: CanvasRenderingContext2D, info: AircraftInfo, w: number, h: number): void {
  const P = profileGeometry(info);
  const pad = 22, bottomPad = 26;
  const sx = (w - pad * 2) / (P.length + (P.nacelles[0]?.prop ? 1.5 : 0.4));
  const sy = (h - pad - bottomPad) / (P.height + 0.2);
  const k = Math.min(sx, sy);
  const ox = (w - P.length * k) / 2 + (P.nacelles[0]?.prop ? 0.5 * k : 0);
  const gy = h - bottomPad;
  const X = (x: number) => w - ox - x * k;  // nose to the right
  const Y = (y: number) => gy - y * k;
  const accent = ACCENTS[info.id] ?? '#7fb2e6';
  ctx.save();
  ctx.clearRect(0, 0, w, h);
  // ground + soft shadow
  const g = ctx.createLinearGradient(0, gy, 0, h);
  g.addColorStop(0, 'rgba(120,150,180,0.28)'); g.addColorStop(1, 'rgba(120,150,180,0)');
  ctx.fillStyle = g; ctx.fillRect(0, gy, w, h - gy);
  ctx.strokeStyle = 'rgba(160,190,220,0.45)'; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(8, gy); ctx.lineTo(w - 8, gy); ctx.stroke();
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.beginPath(); ctx.ellipse(w / 2, gy + 3, P.length * k * 0.45, 3.5, 0, 0, Math.PI * 2); ctx.fill();

  const path = (pts: V2[]) => { ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y)))); ctx.closePath(); };
  const edge = '#0d1520';
  // far-side wing tip + tailplane (darker)
  const bodyGrad = ctx.createLinearGradient(0, Y(P.axisY + P.r), 0, Y(P.axisY - P.r));
  bodyGrad.addColorStop(0, '#f4f8fc'); bodyGrad.addColorStop(0.55, '#cfd9e4'); bodyGrad.addColorStop(1, '#8fa0b2');
  const finGrad = ctx.createLinearGradient(X(P.fin[0][0]), 0, X(P.fin[3][0]), 0);
  finGrad.addColorStop(0, accent); finGrad.addColorStop(1, accent);

  // gear (behind the fuselage)
  for (const l of P.gear) {
    ctx.strokeStyle = '#6c7a89'; ctx.lineWidth = Math.max(1.5, 0.12 * k);
    ctx.beginPath(); ctx.moveTo(X(l.x0), Y(l.y0)); ctx.lineTo(X(l.x1), Y(l.y1)); ctx.stroke();
    ctx.fillStyle = '#1b222b'; ctx.strokeStyle = '#8796a6'; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.arc(X(l.x1), Y(l.y1), Math.max(2.4, l.wheelR * k), 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  // tailplane then fin
  path(P.tailplane); ctx.fillStyle = '#aebccb'; ctx.fill(); ctx.strokeStyle = edge; ctx.lineWidth = 1.2; ctx.stroke();
  path(P.fin); ctx.fillStyle = finGrad; ctx.fill(); ctx.strokeStyle = edge; ctx.stroke();
  // fuselage
  path(P.fuselage); ctx.fillStyle = bodyGrad; ctx.fill(); ctx.strokeStyle = edge; ctx.lineWidth = 1.6; ctx.stroke();
  // accent cheat line + belly stripe
  ctx.save(); path(P.fuselage); ctx.clip();
  ctx.fillStyle = accent; ctx.globalAlpha = 0.9;
  ctx.fillRect(0, Y(P.axisY - P.r * 0.18), w, Math.max(2, P.r * 0.16 * k));
  ctx.globalAlpha = 1;
  // cockpit windows + cabin windows
  ctx.fillStyle = '#17324a';
  if (info.category !== 'trainer') {
    ctx.beginPath(); ctx.moveTo(X(P.r * 1.55), Y(P.axisY + P.r * 0.52)); ctx.lineTo(X(P.r * 2.45), Y(P.axisY + P.r * 0.5)); ctx.lineTo(X(P.r * 2.3), Y(P.axisY + P.r * 0.18)); ctx.lineTo(X(P.r * 1.25), Y(P.axisY + P.r * 0.22)); ctx.closePath(); ctx.fill();
  } else {
    ctx.beginPath(); ctx.moveTo(X(1.7), Y(P.axisY + P.r * 0.95)); ctx.lineTo(X(3.6), Y(P.axisY + P.r * 0.95)); ctx.lineTo(X(3.9), Y(P.axisY + P.r * 0.1)); ctx.lineTo(X(1.45), Y(P.axisY + P.r * 0.1)); ctx.closePath(); ctx.fill();
  }
  ctx.fillStyle = '#243f58';
  for (const wnd of P.windows) {
    const n = Math.max(3, Math.floor((wnd.x1 - wnd.x0) / 1.0));
    for (let i = 0; i < n; i++) {
      const x = wnd.x0 + ((i + 0.5) / n) * (wnd.x1 - wnd.x0);
      ctx.fillRect(X(x) - 0.28 * k, Y(wnd.y) - 0.05, Math.max(1.6, 0.42 * k), Math.max(2.2, 0.55 * k));
    }
  }
  ctx.restore();
  // wing
  path(P.wing); ctx.fillStyle = '#b8c5d2'; ctx.fill(); ctx.strokeStyle = edge; ctx.lineWidth = 1.4; ctx.stroke();
  // engines
  for (const n of P.nacelles) {
    const e = n;
    // pylon
    ctx.strokeStyle = '#6a7886'; ctx.lineWidth = Math.max(2, 0.25 * k);
    if (info.engineKind === 'turbofan') { ctx.beginPath(); ctx.moveTo(X(e.cx), Y(e.cy + e.ry)); ctx.lineTo(X(e.cx - 0.2), Y(P.axisY - P.r * 0.4)); ctx.stroke(); }
    const gd = ctx.createLinearGradient(0, Y(e.cy + e.ry), 0, Y(e.cy - e.ry));
    gd.addColorStop(0, '#e8eef5'); gd.addColorStop(1, '#8798aa');
    ctx.beginPath(); ctx.ellipse(X(e.cx), Y(e.cy), e.rx * k, e.ry * k, 0, 0, Math.PI * 2);
    ctx.fillStyle = gd; ctx.fill(); ctx.strokeStyle = edge; ctx.lineWidth = 1.5; ctx.stroke();
    if (info.engineKind === 'turbofan') { ctx.fillStyle = '#26323f'; ctx.beginPath(); ctx.ellipse(X(e.cx + e.rx * 0.93), Y(e.cy), Math.max(1.5, e.rx * 0.07 * k), e.ry * 0.86 * k, 0, 0, Math.PI * 2); ctx.fill(); }
    if (e.prop) {
      ctx.fillStyle = 'rgba(210,225,240,0.25)'; ctx.strokeStyle = 'rgba(210,225,240,0.8)'; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.ellipse(X(e.prop.x), Y(e.cy), Math.max(1.6, 0.14 * k), e.prop.r * k, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
  }
  // length dimension
  ctx.strokeStyle = 'rgba(160,190,220,0.5)'; ctx.fillStyle = 'rgba(190,210,230,0.85)'; ctx.lineWidth = 1;
  ctx.font = '600 11px ui-monospace,Menlo,Consolas,monospace'; ctx.textAlign = 'center';
  ctx.beginPath(); ctx.moveTo(X(P.length), gy + 14); ctx.lineTo(X(0), gy + 14); ctx.stroke();
  ctx.fillText(`${info.lengthM.toFixed(1)} m`, w / 2, gy + 24);
  ctx.restore();
}

export const HANGAR_ORDER = Object.keys(AIRCRAFT_CATALOG);
