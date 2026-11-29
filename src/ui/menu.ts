import { CONTROL_HELP } from '../input/mapping';

export type MenuScreen = 'title' | 'pause' | 'help' | 'crash';

export interface MenuHandlers {
  /** Title screen "Start flight". */
  onStart?: () => void;
  /** Pause screen "Resume". */
  onResume?: () => void;
  /** "Restart" / "Fly again" (pause + crash screens). */
  onRestart?: () => void;
  /** Called whenever the visible screen changes (null = menu closed). */
  onChange?: (screen: MenuScreen | null) => void;
}

export interface CrashInfo { title?: string; detail?: string; stats?: [string, string][] }

export interface MenuOverlay {
  root: HTMLElement;
  show(screen: MenuScreen, info?: CrashInfo): void;
  hide(): void;
  /** Help on/off; returns to the previous screen (or closes) when toggled off. */
  toggleHelp(): void;
  readonly screen: MenuScreen | null;
  readonly visible: boolean;
  setHandlers(h: MenuHandlers): void;
  dispose(): void;
}

const CSS = `
.osk-menu{position:absolute;inset:0;z-index:20;display:flex;align-items:center;justify-content:center;
  font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;color:#eaf1f7;
  background:radial-gradient(120% 90% at 50% 100%,rgba(16,40,70,.82),rgba(4,8,14,.9) 70%);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);
  animation:osk-fade .22s ease-out;pointer-events:auto}
.osk-menu[hidden]{display:none}
.osk-menu.crash{background:radial-gradient(120% 90% at 50% 100%,rgba(90,16,12,.82),rgba(10,4,4,.92) 70%)}
@keyframes osk-fade{from{opacity:0}to{opacity:1}}
.osk-card{width:min(92vw,560px);max-height:92vh;overflow:auto;padding:30px 34px 26px;border-radius:16px;
  background:linear-gradient(180deg,rgba(255,255,255,.07),rgba(255,255,255,.02));border:1px solid rgba(255,255,255,.13);
  box-shadow:0 24px 70px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.08);text-align:center}
.osk-card.wide{width:min(94vw,860px);text-align:left}
.osk-emblem{display:block;margin:0 auto 6px;width:92px;height:92px}
.osk-title{margin:0;font-size:38px;font-weight:800;letter-spacing:.34em;padding-left:.34em;text-transform:uppercase;
  background:linear-gradient(180deg,#fff,#9fc4e6);-webkit-background-clip:text;background-clip:text;color:transparent}
.osk-sub{margin:6px 0 22px;font-size:13px;letter-spacing:.2em;text-transform:uppercase;color:#8fa6bb}
.osk-h{margin:0 0 4px;font-size:26px;font-weight:700;letter-spacing:.04em}
.osk-detail{margin:6px 0 18px;color:#c4d0db;font-size:15px;line-height:1.5}
.osk-stats{display:grid;grid-template-columns:1fr auto;gap:4px 18px;margin:0 auto 20px;max-width:340px;font-size:14px;text-align:left;color:#c4d0db}
.osk-stats b{color:#fff;font-variant-numeric:tabular-nums;font-weight:600;text-align:right}
.osk-btns{display:flex;flex-direction:column;gap:10px;align-items:stretch;margin:0 auto;max-width:320px}
.osk-btn{appearance:none;border:1px solid rgba(255,255,255,.2);background:rgba(255,255,255,.07);color:#eaf1f7;font:600 15px/1 inherit;font-family:inherit;
  letter-spacing:.06em;padding:14px 18px;border-radius:10px;cursor:pointer;transition:background .15s,transform .08s,border-color .15s}
.osk-btn:hover{background:rgba(255,255,255,.14);border-color:rgba(255,255,255,.35)}
.osk-btn:active{transform:translateY(1px)}
.osk-btn:focus-visible{outline:2px solid #6cb4ff;outline-offset:2px}
.osk-btn.primary{background:linear-gradient(180deg,#3f9bff,#1f6fd6);border-color:#7cbaff;color:#fff;box-shadow:0 6px 20px rgba(31,111,214,.4)}
.osk-btn.primary:hover{background:linear-gradient(180deg,#58a9ff,#2a7ae6)}
.osk-hint{margin-top:18px;font-size:12px;color:#7f93a6;letter-spacing:.04em}
.osk-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px 26px;margin:14px 0 20px}
.osk-grp h3{margin:0 0 6px;font-size:11px;letter-spacing:.2em;text-transform:uppercase;color:#7fb2e6;font-weight:700}
.osk-row{display:flex;justify-content:space-between;gap:12px;padding:3px 0;border-bottom:1px solid rgba(255,255,255,.06);font-size:13px;line-height:1.35}
.osk-row kbd{font:600 11.5px ui-monospace,"SF Mono",Menlo,Consolas,"Liberation Mono",monospace;background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.18);
  border-bottom-width:2px;border-radius:5px;padding:1px 7px;white-space:nowrap;color:#fff;align-self:flex-start}
.osk-row span{color:#c4d0db;text-align:right}
.osk-note{font-size:12px;color:#8fa6bb;line-height:1.5;margin:0 0 18px}
@media (max-width:520px){.osk-card{padding:22px 18px}.osk-title{font-size:28px}}
`;

const EMBLEM = `<svg class="osk-emblem" viewBox="0 0 96 96" aria-hidden="true">
  <defs><linearGradient id="osk-g1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#58a9ff"/><stop offset="1" stop-color="#1b4f9c"/></linearGradient>
  <linearGradient id="osk-g2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#c58a4a"/><stop offset="1" stop-color="#6b3d17"/></linearGradient>
  <clipPath id="osk-c"><circle cx="48" cy="48" r="40"/></clipPath></defs>
  <circle cx="48" cy="48" r="45" fill="#0b0f14" stroke="#7a8794" stroke-width="2"/>
  <g clip-path="url(#osk-c)" transform="rotate(-12 48 48)"><rect x="0" y="-20" width="96" height="68" fill="url(#osk-g1)"/><rect x="0" y="48" width="96" height="60" fill="url(#osk-g2)"/><rect x="0" y="47" width="96" height="2" fill="#fff"/></g>
  <path d="M10 56 H34 V62 M86 56 H62 V62" fill="none" stroke="#ffaa1c" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="48" cy="56" r="3.5" fill="#ffaa1c"/>
  <circle cx="48" cy="48" r="40" fill="none" stroke="rgba(255,255,255,.25)" stroke-width="1"/>
</svg>`;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));

function helpHtml(): string {
  const groups = CONTROL_HELP.map(
    (g) => `<div class="osk-grp"><h3>${esc(g.group)}</h3>${g.rows.map(([k, d]) => `<div class="osk-row"><kbd>${esc(k)}</kbd><span>${esc(d)}</span></div>`).join('')}</div>`,
  ).join('');
  return `<h2 class="osk-h">Controls</h2>
    <p class="osk-note">Keyboard, mouse yoke and any standard gamepad are supported. Keys ramp smoothly and self-centre like a real yoke. Trim with T / Y and set the altimeter with [ and ].</p>
    <div class="osk-grid">${groups}</div>
    <div class="osk-btns"><button class="osk-btn primary" data-act="close">Back</button></div>
    <div class="osk-hint">Press H or F1 to close</div>`;
}

export function createMenuOverlay(parent: HTMLElement, handlers: MenuHandlers = {}): MenuOverlay {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
  const root = document.createElement('div');
  root.className = 'osk-menu';
  root.hidden = true;
  parent.appendChild(root);

  let h = handlers;
  let screen: MenuScreen | null = null;
  let returnTo: MenuScreen | null = null;
  let lastInfo: CrashInfo | undefined;

  function render(s: MenuScreen, info?: CrashInfo): void {
    root.className = 'osk-menu' + (s === 'crash' ? ' crash' : '');
    let inner = '';
    switch (s) {
      case 'title':
        inner = `<div class="osk-card">${EMBLEM}<h1 class="osk-title">Open Skies</h1><div class="osk-sub">Flight simulator</div>
          <div class="osk-btns"><button class="osk-btn primary" data-act="start">Start flight</button><button class="osk-btn" data-act="help">Controls</button></div>
          <div class="osk-hint">Every pixel and sound is generated by code • Press H for help</div></div>`;
        break;
      case 'pause':
        inner = `<div class="osk-card"><h2 class="osk-h">Paused</h2><p class="osk-detail">Take a breath. The sky will wait.</p>
          <div class="osk-btns"><button class="osk-btn primary" data-act="resume">Resume</button><button class="osk-btn" data-act="restart">Restart flight</button><button class="osk-btn" data-act="help">Controls</button></div>
          <div class="osk-hint">P to resume • R to restart • N to mute</div></div>`;
        break;
      case 'crash': {
        const stats = (info?.stats ?? []).map(([k, v]) => `<span>${esc(k)}</span><b>${esc(v)}</b>`).join('');
        inner = `<div class="osk-card"><h2 class="osk-h">${esc(info?.title ?? 'You crashed')}</h2>
          <p class="osk-detail">${esc(info?.detail ?? 'The aircraft was destroyed on impact. Check your descent rate and airspeed on approach.')}</p>
          ${stats ? `<div class="osk-stats">${stats}</div>` : ''}
          <div class="osk-btns"><button class="osk-btn primary" data-act="restart">Fly again</button><button class="osk-btn" data-act="help">Controls</button></div>
          <div class="osk-hint">Press R to reset</div></div>`;
        break;
      }
      case 'help':
        inner = `<div class="osk-card wide">${helpHtml()}</div>`;
        break;
    }
    root.innerHTML = inner;
    const primary = root.querySelector('.primary') as HTMLElement | null;
    primary?.focus({ preventScroll: true });
  }

  function setScreen(s: MenuScreen | null, info?: CrashInfo): void {
    if (s) {
      if (s === 'help' && screen && screen !== 'help') returnTo = screen;
      else if (s !== 'help') returnTo = null;
      if (s === 'crash') lastInfo = info;
      render(s, info ?? (s === 'crash' ? lastInfo : undefined));
      root.hidden = false;
    } else {
      root.hidden = true;
      root.innerHTML = '';
    }
    screen = s;
    h.onChange?.(s);
  }

  const onClick = (e: Event) => {
    const b = (e.target as HTMLElement).closest('[data-act]') as HTMLElement | null;
    if (!b) return;
    switch (b.dataset.act) {
      case 'start': setScreen(null); h.onStart?.(); break;
      case 'resume': setScreen(null); h.onResume?.(); break;
      case 'restart': setScreen(null); h.onRestart?.(); break;
      case 'help': setScreen('help'); break;
      case 'close': api.toggleHelp(); break;
    }
  };
  root.addEventListener('click', onClick);

  const api: MenuOverlay = {
    root,
    get screen() { return screen; },
    get visible() { return screen !== null; },
    show: (s, info) => setScreen(s, info),
    hide: () => setScreen(null),
    toggleHelp() {
      if (screen === 'help') {
        const back = returnTo;
        returnTo = null;
        setScreen(back, back === 'crash' ? lastInfo : undefined);
      } else setScreen('help');
    },
    setHandlers(nh) { h = nh; },
    dispose() { root.removeEventListener('click', onClick); root.remove(); style.remove(); },
  };
  return api;
}
