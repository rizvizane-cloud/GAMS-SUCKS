import type { AircraftState, ControlInputs, FlightData } from '../contract';
import { clamp } from './dynamics';
import { MS_TO_FPM, MS_TO_KT, M_TO_FT, overspeedWarning, stallWarning } from './warnings';

export interface Hud {
  root: HTMLElement;
  /** Call every frame; DOM is refreshed at ~10 Hz. */
  update(d: FlightData, s: AircraftState, fps: number): void;
  /** Optional: supply the pilot's control inputs so the throttle bar shows the lever, not the engine. */
  setControls(c: ControlInputs): void;
  setVisible(v: boolean): void;
  toggle(): boolean;
  readonly visible: boolean;
  dispose(): void;
}

const CSS = `
.osk-hud{position:absolute;inset:0;pointer-events:none;color:#e8f0e8;font:500 12px/1.25 ui-monospace,"SF Mono",Menlo,Consolas,"Liberation Mono","DejaVu Sans Mono",monospace;
  text-shadow:0 1px 2px rgba(0,0,0,.85),0 0 6px rgba(0,0,0,.5);user-select:none;z-index:5}
.osk-hud[hidden]{display:none}
.osk-hud .box{position:absolute;padding:6px 9px;background:rgba(8,14,20,.38);border:1px solid rgba(255,255,255,.1);border-radius:6px;backdrop-filter:blur(2px)}
.osk-hud .tl{left:12px;top:12px;display:grid;grid-template-columns:auto auto auto;gap:1px 8px;min-width:150px}
.osk-hud .tl .k{opacity:.6;letter-spacing:.08em}.osk-hud .tl .v{text-align:right;font-variant-numeric:tabular-nums;font-size:14px}.osk-hud .tl .u{opacity:.55}
.osk-hud .tr{right:12px;top:12px;opacity:.75;font-variant-numeric:tabular-nums}
.osk-hud .bl{left:12px;bottom:12px;display:flex;gap:10px;align-items:flex-end}
.osk-hud .bar{position:relative;width:14px;height:84px;border:1px solid rgba(255,255,255,.35);border-radius:3px;background:rgba(0,0,0,.35);overflow:hidden}
.osk-hud .bar i{position:absolute;left:0;right:0;bottom:0;background:linear-gradient(#7ee07e,#2f9b43);height:0}
.osk-hud .bar.brk i{background:linear-gradient(#ffb84d,#e07b1a)}
.osk-hud .lbl{font-size:10px;opacity:.65;letter-spacing:.1em;text-align:center;margin-top:3px}
.osk-hud .col{display:flex;flex-direction:column;align-items:center}
.osk-hud .fl{display:flex;flex-direction:column;gap:3px;font-size:11px}
.osk-hud .pips{display:flex;gap:3px}.osk-hud .pip{width:16px;height:6px;border:1px solid rgba(255,255,255,.4);border-radius:1px}.osk-hud .pip.on{background:#e8f0e8}
.osk-hud .warn{position:absolute;left:50%;top:14%;transform:translateX(-50%);display:flex;flex-direction:column;gap:6px;align-items:center}
.osk-hud .w{padding:5px 16px;border-radius:5px;font:700 16px/1 system-ui,sans-serif;letter-spacing:.18em;color:#fff;background:rgba(200,25,20,.85);border:1px solid #ff8c84;text-shadow:none;animation:osk-blink .5s steps(2,start) infinite}
.osk-hud .w.amber{background:rgba(220,140,10,.88);border-color:#ffd37a;color:#1a1000;animation:none}
@keyframes osk-blink{50%{opacity:.35}}
`;

export function createHud(parent: HTMLElement): Hud {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
  const root = document.createElement('div');
  root.className = 'osk-hud';
  root.setAttribute('aria-hidden', 'true');
  root.innerHTML = `
    <div class="box tl">
      <span class="k">IAS</span><span class="v" data-k="ias">0</span><span class="u">kt</span>
      <span class="k">ALT</span><span class="v" data-k="alt">0</span><span class="u">ft</span>
      <span class="k">VS</span><span class="v" data-k="vs">0</span><span class="u">fpm</span>
      <span class="k">HDG</span><span class="v" data-k="hdg">000</span><span class="u">°</span>
      <span class="k">G</span><span class="v" data-k="g">1.0</span><span class="u"></span>
    </div>
    <div class="box tr"><span data-k="fps">-- fps</span></div>
    <div class="box bl">
      <div class="col"><div class="bar"><i data-k="thr"></i></div><div class="lbl">THR <span data-k="thrv">0</span></div></div>
      <div class="col"><div class="bar brk"><i data-k="brk"></i></div><div class="lbl">BRK</div></div>
      <div class="fl"><div>FLAPS <span data-k="flv">0</span>°</div><div class="pips" data-k="pips"><span class="pip"></span><span class="pip"></span><span class="pip"></span><span class="pip"></span></div><div data-k="gnd" style="opacity:.6"></div></div>
    </div>
    <div class="warn" data-k="warn"></div>`;
  parent.appendChild(root);
  const q = (k: string) => root.querySelector(`[data-k="${k}"]`) as HTMLElement;
  const el = { ias: q('ias'), alt: q('alt'), vs: q('vs'), hdg: q('hdg'), g: q('g'), fps: q('fps'), thr: q('thr'), thrv: q('thrv'), brk: q('brk'), flv: q('flv'), pips: q('pips'), gnd: q('gnd'), warn: q('warn') };
  const cache = new Map<HTMLElement, string>();
  const setText = (e: HTMLElement, v: string) => { if (cache.get(e) !== v) { cache.set(e, v); e.textContent = v; } };
  const setStyle = (e: HTMLElement, v: string) => { if (cache.get(e) !== v) { cache.set(e, v); e.style.height = v; } };

  let visible = true;
  let lastUpdate = -Infinity;
  let controls: ControlInputs | null = null;
  let warnKey = '';
  let fpsAvg = 0;

  return {
    root,
    get visible() { return visible; },
    setControls(c) { controls = c; },
    setVisible(v) { visible = v; root.hidden = !v; },
    toggle() { this.setVisible(!visible); return visible; },
    update(d, s, fps) {
      if (!visible) return;
      fpsAvg = fpsAvg ? fpsAvg * 0.9 + fps * 0.1 : fps;
      const now = performance.now();
      if (now - lastUpdate < 100) return;
      lastUpdate = now;
      setText(el.ias, String(Math.round(d.ias * MS_TO_KT)));
      setText(el.alt, String(Math.round(d.altitudeMSL * M_TO_FT)));
      const vs = Math.round((d.verticalSpeed * MS_TO_FPM) / 10) * 10;
      setText(el.vs, (vs > 0 ? '+' : '') + vs);
      setText(el.hdg, String(Math.round(((d.heading * 180) / Math.PI + 360) % 360) % 360).padStart(3, '0'));
      setText(el.g, d.nz.toFixed(1));
      setText(el.fps, Math.round(fpsAvg) + ' fps');
      const thr = controls ? controls.throttle : clamp(d.rpm / 2700, 0, 1);
      setStyle(el.thr, Math.round(thr * 100) + '%');
      setText(el.thrv, Math.round(thr * 100) + '%');
      setStyle(el.brk, Math.round((controls?.brakes ?? 0) * 100) + '%');
      const fl = s.flapsActual * 30;
      setText(el.flv, String(Math.round(fl)));
      const pipsOn = Math.round(s.flapsActual * 3);
      for (let i = 0; i < el.pips.children.length; i++) (el.pips.children[i] as HTMLElement).classList.toggle('on', i <= pipsOn);
      setText(el.gnd, s.crashed ? 'CRASHED' : s.onGround ? 'ON GROUND' : '');
      const warns: [string, string][] = [];
      if (s.crashed) warns.push(['CRASHED', '']);
      else {
        if (stallWarning(d, s)) warns.push(['STALL', '']);
        if (overspeedWarning(d)) warns.push(['OVERSPEED', '']);
        if (!s.engineRunning) warns.push(['ENGINE OUT', 'amber']);
        if (s.fuelKg < 8) warns.push(['LOW FUEL', 'amber']);
      }
      const key = warns.map((w) => w.join(':')).join('|');
      if (key !== warnKey) {
        warnKey = key;
        el.warn.innerHTML = warns.map(([t, c]) => `<div class="w ${c}">${t}</div>`).join('');
      }
    },
    dispose() { root.remove(); style.remove(); },
  };
}
