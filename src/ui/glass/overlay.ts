/** 2D docked overlay: lays the glass-cockpit canvases out as a panel (toggled by the 'panel' action). */
import type { AircraftState, FlightData } from '../../contract';
import { AircraftId, SCREEN_ASPECT, ScreenName, aircraftInfo } from '../../aircraft/catalog';
import { GlassDisplays, GlassOptions, createGlassDisplays } from './index';
import type { Action } from '../../input/mapping';

export interface GlassOverlayOptions extends GlassOptions {
  /** Share an existing set of displays (so the 3D cockpit textures and the overlay use the same canvases). */
  displays?: GlassDisplays;
  /** Receives the FCU requests made by clicking the on-screen buttons / knobs (same Action values as the keyboard emits). */
  onAction?: (a: Action) => void;
}

export interface GlassOverlay {
  root: HTMLElement;
  displays: GlassDisplays;
  readonly visible: boolean;
  setVisible(v: boolean): void;
  toggle(): boolean;
  /** Updates the displays only when this overlay owns them (no `displays` option given). */
  update(d: FlightData, s: AircraftState, dt: number): void;
  dispose(): void;
}

const CSS = `
.osk-glass{position:absolute;left:50%;bottom:8px;transform:translateX(-50%);width:min(97vw,1280px);z-index:6;pointer-events:auto;
  display:flex;flex-direction:column;gap:6px;padding:8px;border-radius:12px;background:rgba(5,8,12,.88);border:1px solid rgba(255,255,255,.14);
  box-shadow:0 10px 40px rgba(0,0,0,.6);font:600 12px/1 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#cfd8e0;user-select:none}
.osk-glass[hidden]{display:none}
.osk-glass .bar{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.osk-glass .bar b{letter-spacing:.14em;font-size:11px;color:#7fb2e6;margin-right:6px}
.osk-glass .bar button{appearance:none;background:#161d26;color:#cfd8e0;border:1px solid #2f3b49;border-radius:5px;padding:5px 9px;font:inherit;cursor:pointer}
.osk-glass .bar button:hover{background:#202a36}.osk-glass .bar button.on{background:#1d4e7c;border-color:#5aa7e6;color:#fff}
.osk-glass .fcu{width:56%;margin:0 auto}
.osk-glass .fcu canvas{width:100%;height:auto;display:block}
.osk-glass .row{display:grid;gap:6px;align-items:start}
.osk-glass .row canvas{width:100%;height:auto;display:block;border-radius:4px;background:#000}
`;

export function createGlassOverlay(parent: HTMLElement, id: AircraftId, opts: GlassOverlayOptions = {}): GlassOverlay {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
  const owns = !opts.displays;
  const displays = opts.displays ?? createGlassDisplays(id, opts);
  const info = aircraftInfo(id);
  const root = document.createElement('div');
  root.className = 'osk-glass';
  root.hidden = true;
  parent.appendChild(root);

  // toolbar
  const bar = document.createElement('div');
  bar.className = 'bar';
  bar.innerHTML = `<b>${info.name.toUpperCase()}</b>ND RANGE
    ${[10, 20, 40, 80].map((r) => `<button data-r="${r}">${r}</button>`).join('')}
    <button data-a="mode">ARC / ROSE</button><button data-a="terr">TERR</button> BARO <button data-a="bm">&minus;</button><button data-a="std">STD</button><button data-a="bp">+</button>`;
  root.appendChild(bar);
  const syncBar = (): void => {
    bar.querySelectorAll<HTMLElement>('[data-r]').forEach((b) => b.classList.toggle('on', Number(b.dataset.r) === displays.ndRange));
    bar.querySelector('[data-a="std"]')?.classList.toggle('on', displays.baroStd);
  };
  bar.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b) return;
    if (b.dataset.r) displays.setNdRange(Number(b.dataset.r));
    else if (b.dataset.a === 'mode') displays.toggleNdMode();
    else if (b.dataset.a === 'terr') { /* toggled below */ terrOn = !terrOn; displays.setTerrainOverlay(terrOn); }
    else if (b.dataset.a === 'bm') displays.adjustBaro(-1);
    else if (b.dataset.a === 'bp') displays.adjustBaro(1);
    else if (b.dataset.a === 'std') displays.toggleStd();
    syncBar();
  });
  let terrOn = !!opts.terrain;

  const c = displays.canvases;
  if (c.fcu) {
    const w = document.createElement('div');
    w.className = 'fcu';
    w.appendChild(c.fcu);
    root.appendChild(w);
  }
  if (c.fcu) {
    const fc = c.fcu;
    const hit = (e: MouseEvent): { x: number; y: number } => { const r = fc.getBoundingClientRect(); return { x: ((e.clientX - r.left) / r.width) * 1536, y: ((e.clientY - r.top) / r.height) * 384 }; };
    const BTN: [number, number, Action][] = [[36, 36, 'fdToggle'], [168, 36, 'locToggle'], [300, 36, 'apprToggle'], [36, 160, 'apToggle'], [300, 160, 'athrToggle']];
    const KNOB: [number, number, number, Action, Action][] = [[605, 284, 55, 'spdDec', 'spdInc'], [915, 284, 55, 'hdgDec', 'hdgInc'], [1225, 284, 55, 'altDec', 'altInc'], [1450, 284, 48, 'vsDec', 'vsInc']];
    fc.style.cursor = 'pointer';
    fc.addEventListener('click', (e) => {
      const p = hit(e);
      for (const [x, y, a] of BTN) if (p.x >= x && p.x <= x + 118 && p.y >= y && p.y <= y + 96) { opts.onAction?.(a); return; }
      for (const [kx, ky, r, dec, inc] of KNOB) if (Math.hypot(p.x - kx, p.y - ky) <= r) { opts.onAction?.(p.x < kx ? dec : inc); return; }
    });
    fc.addEventListener('wheel', (e) => {
      const p = hit(e);
      for (const [kx, ky, r, dec, inc] of KNOB) if (Math.hypot(p.x - kx, p.y - ky) <= r + 40) { e.preventDefault(); opts.onAction?.(e.deltaY < 0 ? inc : dec); return; }
    }, { passive: false });
  }
  const order: ScreenName[] = ['pfd1', 'nd1', 'eicas', 'ecam'];
  const present = order.filter((n) => c[n]);
  if (present.length) {
    const row = document.createElement('div');
    row.className = 'row';
    row.style.gridTemplateColumns = present.map((n) => `${SCREEN_ASPECT[n]}fr`).join(' ');
    for (const n of present) row.appendChild(c[n]!);
    root.appendChild(row);
  }
  if (c.standby && !present.length) root.appendChild(c.standby);
  // wheel over the PFD adjusts the barometric setting; click the ND to cycle the range
  c.pfd1?.addEventListener('wheel', (e) => { e.preventDefault(); displays.adjustBaro(e.deltaY < 0 ? 1 : -1); syncBar(); }, { passive: false });
  c.nd1?.addEventListener('click', () => { displays.cycleNdRange(); syncBar(); });
  syncBar();

  let visible = false;
  return {
    root,
    displays,
    get visible() { return visible; },
    setVisible(v) { visible = v; root.hidden = !v; if (v) { syncBar(); displays.invalidate(); } },
    toggle() { this.setVisible(!visible); return visible; },
    update(d, s, dt) { if (owns) displays.update(d, s, dt); },
    dispose() { if (owns) displays.dispose(); root.remove(); style.remove(); },
  };
}
