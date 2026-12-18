import { keyFor } from './Settings';

const SEEN = 'hullfall.tutorial.v1';

const CSS = `
#tour { position: fixed; inset: 0; z-index: 1000; pointer-events: none; font: 16px/1.55 system-ui, -apple-system, 'Segoe UI', sans-serif; color: #f4ecda; }
#tour .spot { position: fixed; border-radius: 10px; box-shadow: 0 0 0 200vmax rgba(2, 8, 14, .62); outline: 2px solid #f0c66e; outline-offset: 3px;
  transition: left .45s cubic-bezier(.3,.7,.2,1), top .45s cubic-bezier(.3,.7,.2,1), width .45s cubic-bezier(.3,.7,.2,1), height .45s cubic-bezier(.3,.7,.2,1), opacity .3s; }
#tour .spot::after { content: ''; position: absolute; inset: -9px; border-radius: 14px; border: 2px solid rgba(240,198,110,.55); animation: tour-pulse 1.8s ease-out infinite; }
@keyframes tour-pulse { from { opacity: .9; transform: scale(.98); } to { opacity: 0; transform: scale(1.06); } }
#tour .spot.none { opacity: 0; }
#tour .card { position: fixed; width: min(380px, calc(100vw - 32px)); box-sizing: border-box; padding: 18px 20px 16px; pointer-events: auto;
  background: linear-gradient(#13232f, #0b1720); border: 1px solid #c9a35c; border-radius: 10px; box-shadow: 0 14px 40px rgba(0,0,0,.6);
  transition: left .45s cubic-bezier(.3,.7,.2,1), top .45s cubic-bezier(.3,.7,.2,1), opacity .25s; }
#tour .card h4 { margin: 0 0 6px; font: 600 20px/1.25 Georgia, serif; color: #ffe1a3; }
#tour .card p { margin: 0 0 8px; color: #ece3cf; }
#tour .card kbd { display: inline-block; min-width: 1.4em; padding: 0 6px; margin: 0 1px; border: 1px solid #b89a5e; border-bottom-width: 2px; border-radius: 4px; background: #1d3240; color: #fff3d6; font: 600 13px/1.6 system-ui, sans-serif; text-align: center; }
#tour .card .foot { display: flex; align-items: center; gap: 8px; margin-top: 12px; }
#tour .card .dots { display: flex; gap: 5px; margin-right: auto; }
#tour .card .dots i { width: 7px; height: 7px; border-radius: 50%; background: #4b5d69; } #tour .card .dots i.on { background: #f0c66e; }
#tour .card button { all: unset; cursor: pointer; padding: 7px 14px; border-radius: 5px; font: 600 14px system-ui, sans-serif; }
#tour .card button.next { background: #c9a35c; color: #1a1206; } #tour .card button.next:hover { background: #e0bb72; }
#tour .card button.prev, #tour .card button.skip { color: #d8cdb4; } #tour .card button.prev:hover, #tour .card button.skip:hover { color: #fff; background: rgba(255,255,255,.08); }
#tour .card button:focus-visible { outline: 2px solid #ffe1a3; outline-offset: 2px; }
#tour .card .skip { position: absolute; top: 8px; right: 8px; padding: 4px 9px !important; font-weight: 500 !important; }
@media (prefers-reduced-motion: reduce) { #tour .spot, #tour .card { transition: none; } #tour .spot::after { animation: none; } }
`;

interface Step {
  title: string;
  /** HTML (keys as <kbd>). */
  text: () => string;
  /** What it points at: a selector, or a function that finds it (none: the card stands in the middle). */
  at?: string | (() => Element | null);
}

const k = (a: Parameters<typeof keyFor>[0]) => `<kbd>${keyFor(a)}</kbd>`;

const STEPS: Step[] = [
  { title: 'Welcome aboard', text: () => '<p>A one-minute tour of how to sail her, and how to sink her.</p><p>Skip it any time with <kbd>Esc</kbd>. It is under <b>How to play</b> in the main menu whenever you want it again.</p>' },
  { title: 'The helm', at: '#bridge', text: () => `<p>Ring the engine telegraphs for speed: ${k('bothAhead')} ahead, ${k('bothAstern')} astern. Hold ${k('helmPort')} or ${k('helmStbd')} to turn the wheel: let go and it springs back to midships. To hold a turn, set the wheel on the bridge (${k('helmCentre')} centres it).</p><p>She is 46,000 tons: she answers slowly, and needs half a mile to stop.</p>` },
  { title: 'How she is doing', at: '#metrics', text: () => '<p>Speed, heading, heel and trim, the water coming in and how stable she still is. Watch the inflow and the stability once she is holed.</p>' },
  { title: 'Her compartments', at: '#compartments', text: () => `<p>Each box is a watertight compartment, filling as she floods. Click one to choose it for the flooding tools.</p><p>${k('wtDoors')} closes the watertight doors. Close them early.</p>` },
  { title: 'The damage tools', at: '#tools', text: () => `<p>Hammer, slicer, explosives, ice and more: pick one with ${k('tool1')} to ${k('tool9')} (or click it), then click on her hull. ${k('tool0')} puts the tool away.</p><p>Every hole lets the sea in where it really would.</p>` },
  { title: 'The world around her', at: () => document.querySelector('.tp-dfwv'), text: () => '<p>The sandbox panel: weather, sea, time of day, the seabed and land, icebergs and mines, and other ships. Send her sisters out from here.</p>' },
  { title: 'Looking around', text: () => `<p>Drag to look around her, scroll to come closer. ${k('camera')} changes the camera (orbit, chase, bridge and more), ${k('freeCamera')} flies freely.</p><p>${k('cutaway')} cuts her open to show the water inside, and you can follow her below the surface.</p>` },
  { title: 'Keys, menu and ships', at: '#hint', text: () => '<p>Every key is listed here. <kbd>Esc</kbd> opens the settings, where <b>Change ship</b> lets you take command of another sister.</p><p>Your voyage is kept as you go: <b>Continue</b> in the main menu takes up where you left off.</p>' },
];

/**
 * A short guided tour of the game for new players: it outlines each part of the screen in turn and says what it is for,
 * in plain words and the player's own keys. Shown on the first voyage, from "How to play" after that; Esc, the ✕ or
 * "Skip" end it, and once seen it does not come back by itself.
 */
export class Tutorial {
  private root: HTMLElement | null = null;
  private i = 0;
  private onKey = (e: KeyboardEvent) => {
    if (!this.root) return;
    if (e.code === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); this.end(); }
    else if (e.code === 'ArrowRight' || e.code === 'Enter') { e.preventDefault(); e.stopImmediatePropagation(); this.go(this.i + 1); }
    else if (e.code === 'ArrowLeft') { e.preventDefault(); e.stopImmediatePropagation(); this.go(this.i - 1); }
  };
  private onResize = () => this.place();
  /** Called when the tour starts and ends (the game might pause meanwhile). */
  onOpenChange: (open: boolean) => void = () => {};

  get seen(): boolean { try { return localStorage.getItem(SEEN) === '1'; } catch { return true; } }
  get isOpen(): boolean { return !!this.root; }

  start() {
    if (this.root) return;
    if (!document.getElementById('tour-css')) {
      const st = document.createElement('style'); st.id = 'tour-css'; st.textContent = CSS; document.head.appendChild(st);
    }
    const root = (this.root = document.createElement('div'));
    root.id = 'tour';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'false');
    root.innerHTML = `<div class="spot none"></div><div class="card" aria-live="polite"><button class="skip" data-a="end" aria-label="End the tour">✕</button><h4></h4><div class="body"></div>
      <div class="foot"><span class="dots">${STEPS.map(() => '<i></i>').join('')}</span><button class="prev" data-a="prev">Back</button><button class="next" data-a="next">Next</button></div></div>`;
    document.body.appendChild(root);
    root.addEventListener('click', (e) => {
      const a = (e.target as HTMLElement).closest('button')?.dataset.a;
      if (a === 'end') this.end(); else if (a === 'prev') this.go(this.i - 1); else if (a === 'next') this.go(this.i + 1);
    });
    window.addEventListener('keydown', this.onKey, true);
    window.addEventListener('resize', this.onResize);
    this.onOpenChange(true);
    this.go(0);
  }

  end() {
    if (!this.root) return;
    try { localStorage.setItem(SEEN, '1'); } catch { /* storage unavailable */ }
    this.root.remove();
    this.root = null;
    window.removeEventListener('keydown', this.onKey, true);
    window.removeEventListener('resize', this.onResize);
    this.onOpenChange(false);
  }

  private go(i: number) {
    if (!this.root) return;
    if (i >= STEPS.length) { this.end(); return; }
    this.i = Math.max(0, i);
    const s = STEPS[this.i], card = this.root.querySelector<HTMLElement>('.card')!;
    card.querySelector('h4')!.textContent = s.title;
    card.querySelector('.body')!.innerHTML = s.text();
    card.querySelectorAll('.dots i').forEach((d, j) => d.classList.toggle('on', j === this.i));
    card.querySelector<HTMLElement>('.prev')!.style.visibility = this.i ? 'visible' : 'hidden';
    card.querySelector<HTMLElement>('.next')!.textContent = this.i === STEPS.length - 1 ? 'Done' : this.i === 0 ? 'Show me' : 'Next';
    this.place();
    card.querySelector<HTMLElement>('.next')!.focus({ preventScroll: true });
  }

  /** Outline what this step is about and set the card beside it (where there is room), or in the middle. */
  private place() {
    if (!this.root) return;
    const s = STEPS[this.i], spot = this.root.querySelector<HTMLElement>('.spot')!, card = this.root.querySelector<HTMLElement>('.card')!;
    const el = typeof s.at === 'function' ? s.at() : s.at ? document.querySelector(s.at) : null;
    // (Not offsetParent: it is null for every fixed panel, and they all are.)
    const cs = el ? getComputedStyle(el) : null;
    const r = el && cs!.display !== 'none' && cs!.visibility !== 'hidden' ? el.getBoundingClientRect() : null;
    const W = innerWidth, H = innerHeight, cw = card.offsetWidth, ch = card.offsetHeight, gap = 18;
    if (!r || r.width < 4 || r.height < 4) {
      spot.classList.add('none');
      Object.assign(spot.style, { left: `${W / 2}px`, top: `${H / 2}px`, width: '0px', height: '0px' });
      card.style.left = `${(W - cw) / 2}px`; card.style.top = `${(H - ch) / 2}px`;
      return;
    }
    spot.classList.remove('none');
    const pad = 6;
    Object.assign(spot.style, { left: `${r.left - pad}px`, top: `${r.top - pad}px`, width: `${r.width + 2 * pad}px`, height: `${r.height + 2 * pad}px` });
    // Beside it where there is the most room: right, left, below, above.
    const room = [['right', W - r.right], ['left', r.left], ['below', H - r.bottom], ['above', r.top]] as const;
    const side = [...room].sort((a, b) => b[1] - a[1])[0][0];
    let x = 0, y = 0;
    if (side === 'right' || side === 'left') {
      x = side === 'right' ? r.right + gap : r.left - gap - cw;
      y = r.top + r.height / 2 - ch / 2;
    } else {
      x = r.left + r.width / 2 - cw / 2;
      y = side === 'below' ? r.bottom + gap : r.top - gap - ch;
    }
    card.style.left = `${Math.max(12, Math.min(W - cw - 12, x))}px`;
    card.style.top = `${Math.max(12, Math.min(H - ch - 12, y))}px`;
  }
}
