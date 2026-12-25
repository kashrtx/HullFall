import { liners, type Liner, type ShipParticulars } from '../ship/titanic/particulars';
import { settings, applyPreset, firstPreset, type GraphicsPreset } from './Settings';

const CSS = `
#menu { position: fixed; inset: 0; z-index: 19; display: none; overflow: hidden; color: #f0e6d2; font: 17px/1.45 Georgia, serif; opacity: 0; transition: opacity .7s ease; }
#menu.up { display: block; } #menu.in { opacity: 1; }
#menu .veil, #menu .dip { position: absolute; inset: 0; background: #04090e; opacity: 0; pointer-events: none; }
#menu .dip { transition: opacity .38s ease; } #menu .dip.on { opacity: 1; }
#menu .shade { position: absolute; inset: 0; background: linear-gradient(to right, rgba(4,10,16,.84), rgba(4,10,16,.5) 32%, rgba(4,10,16,0) 60%), linear-gradient(to top, rgba(4,10,16,.6), rgba(4,10,16,0) 34%); }
#menu .film { position: absolute; left: 0; right: 0; height: 7.5vh; background: #04090e; transition: transform .9s cubic-bezier(.3,.7,.2,1); }
#menu .film.t { top: 0; transform: translateY(-100%); } #menu .film.b { bottom: 0; transform: translateY(100%); } #menu.in .film { transform: none; }
#menu .col { position: absolute; left: clamp(18px, 5vw, 76px); top: 7.5vh; bottom: 7.5vh; width: min(560px, calc(100vw - 36px)); display: flex; flex-direction: column; justify-content: center; gap: clamp(14px, 3.4vh, 34px); overflow-y: auto; scrollbar-width: none; }
#menu .col:has(section.new:not([hidden])) { width: min(680px, calc(100vw - 36px)); }
#menu .col > * { flex: none; }
#menu h1 { width: min(100%, 470px); margin: 0; filter: drop-shadow(0 8px 26px rgba(0,0,0,.75)); }
#menu h1 svg { display: block; width: 100%; height: auto; }
#menu button { all: unset; box-sizing: border-box; cursor: pointer; }
#menu .list { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; }
#menu .list button { position: relative; padding: 7px 18px 8px 0; font-size: clamp(19px, 2.7vh, 25px); color: #d9ceb6; text-shadow: 0 1px 10px rgba(0,0,0,.8); transition: color .16s, transform .16s; }
#menu .list button small { display: block; font-size: 14px; color: #b3a98f; }
#menu .list button.primary { font-size: clamp(32px, 5.2vh, 48px); line-height: 1.15; color: #fff6e0; }
#menu .list button.primary small { font-size: 15px; line-height: 1.4; margin-top: 2px; }
#menu .list button:hover, #menu .list button:focus-visible { color: #ffd98a; transform: translateX(10px); }
#menu .list button::before { content: ''; position: absolute; left: -14px; top: 22%; bottom: 22%; width: 3px; background: #e0b85a; opacity: 0; transition: opacity .16s; }
#menu .list button:hover::before, #menu .list button:focus-visible::before { opacity: 1; }
#menu .list .rule { width: 210px; height: 1px; margin: 8px 0; background: linear-gradient(to right, rgba(224,184,90,.55), rgba(224,184,90,0)); }
#menu h2 { margin: 0 0 10px; font-size: 25px; font-weight: normal; color: #fff6e0; }
#menu h3 { margin: 14px 0 7px; font: 600 12px/1 system-ui, sans-serif; letter-spacing: .16em; text-transform: uppercase; color: #d9b56e; }
#menu .lede { margin: 0 0 6px; font: 14px/1.5 system-ui, sans-serif; color: #d8cfbb; max-width: 520px; }
#menu .cards { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
#menu .cards.three { grid-template-columns: repeat(3, 1fr); } #menu .cards.four { grid-template-columns: repeat(4, 1fr); }
#menu .cards button { padding: 11px 14px 12px; border: 1px solid rgba(240,220,174,.28); border-radius: 4px; background: rgba(6,13,20,.62); transition: background .16s, border-color .16s, transform .16s; }
#menu .cards.compact button { padding: 8px 10px 9px; }
#menu .cards button:hover { background: rgba(30,40,48,.74); transform: translateY(-1px); }
#menu .cards button[aria-checked=true] { border-color: #e0b85a; background: rgba(90,64,24,.62); box-shadow: inset 0 0 0 1px rgba(224,184,90,.5); }
#menu .cards b { display: block; font-size: 19px; font-weight: normal; color: #fff6e0; }
#menu .cards.compact b { font-size: 16px; }
#menu .cards span { display: block; font: 13px/1.4 system-ui, sans-serif; color: #cfc6b1; }
#menu .cards em { display: block; font: italic 13px Georgia, serif; color: #d9b56e; margin-bottom: 2px; }
#menu .cards i { float: right; margin-top: 4px; font: 12px system-ui, sans-serif; color: #ffd98a; }
#menu .wards { display: flex; align-items: center; gap: 8px; margin-top: 8px; font: 14px system-ui, sans-serif; color: #e1dacf; cursor: pointer; }
#menu .wards input { width: 18px; height: 18px; accent-color: #e0b85a; margin: 0; }
#menu .note { margin: 12px 0 0; font: 13px/1.45 system-ui, sans-serif; color: #e7b98a; }
#menu .opt { display: grid; grid-template-columns: 1fr minmax(120px, 190px); align-items: center; gap: 2px 16px; margin-top: 16px; }
#menu .opt small { grid-column: 1; font: 13px/1.4 system-ui, sans-serif; color: #b9b09a; }
#menu .opt input { grid-column: 2; grid-row: 1 / span 2; width: 100%; accent-color: #e0b85a; }
#menu .opt input[type=checkbox] { width: 20px; height: 20px; justify-self: end; }
#menu .fps { margin: 16px 0 0; font: 14px system-ui, sans-serif; color: #cfc6b1; font-variant-numeric: tabular-nums; }
#menu .back { display: flex; gap: 12px; margin-top: 18px; flex-wrap: wrap; }
#menu .back button { padding: 9px 20px; border: 1px solid rgba(240,220,174,.4); border-radius: 4px; background: rgba(6,13,20,.6); color: #f6ecd6; }
#menu .back button.go { padding: 10px 28px; border-color: #e0b85a; background: linear-gradient(#7a5a24, #4b3511); color: #fff6e0; font-size: 19px; }
#menu .back button:hover { background: rgba(90,64,24,.7); } #menu .back button.go:hover { background: linear-gradient(#8f6b2c, #5a4116); }
#menu .cards button:focus-visible, #menu .back button:focus-visible, #menu input:focus-visible, #menu .wards:focus-within { outline: 2px solid #ffd98a; outline-offset: 2px; }
#menu .music { position: absolute; right: clamp(14px, 3vw, 40px); bottom: calc(7.5vh + 12px); display: flex; align-items: center; gap: 10px; color: #cfc6b1; font: 13px/1.4 system-ui, sans-serif; text-shadow: 0 1px 8px rgba(0,0,0,.8); }
#menu .music button { min-width: 24px; padding: 2px 4px; color: #ffd98a; font-size: 18px; text-align: center; }
#menu .music button[aria-pressed=false] { color: #8d8779; text-decoration: line-through; }
#menu .music button:focus-visible { outline: 2px solid #ffd98a; outline-offset: 2px; }
#menu .music input { width: 110px; margin: 0; accent-color: #e0b85a; }
#menu .caption { position: absolute; right: clamp(14px, 3vw, 40px); top: calc(7.5vh + 16px); padding: 10px 16px 11px 28px; text-align: right; color: #f6eedc; text-shadow: 0 1px 6px rgba(0,0,0,.9); background: linear-gradient(to left, rgba(4,10,16,.72), rgba(4,10,16,.5) 70%, rgba(4,10,16,0)); border-right: 2px solid #e0b85a; opacity: 0; transition: opacity .5s; pointer-events: none; }
#menu .caption.on { opacity: 1; }
#menu .caption b { display: block; font-size: clamp(20px, 2.8vh, 28px); font-weight: normal; letter-spacing: .04em; }
#menu .caption span { font: italic 15px Georgia, serif; color: #f0cf8a; }
#menu [hidden] { display: none !important; }
body.in-menu #sound-hint { display: none; }
@media (max-width: 720px) { #menu .shade { background: linear-gradient(to top, rgba(4,10,16,.9), rgba(4,10,16,.5) 60%, rgba(4,10,16,.15)); } #menu .col { justify-content: flex-end; padding-bottom: 16px; box-sizing: border-box; } #menu .cards.three, #menu .cards.four { grid-template-columns: 1fr 1fr; } }
@media (max-height: 560px) { #menu h1 { width: 260px; } }
@media (max-width: 720px), (max-height: 760px) { #menu .col:has(section:not([hidden])) h1 { display: none; } }
@media (prefers-reduced-motion: reduce) { #menu, #menu .film, #menu .list button, #menu .dip { transition: none; } }
`;

const CARDS: [GraphicsPreset, string, string][] = [
  ['low', 'Low', 'For older laptops and phones. No shadows or reflections.'],
  ['medium', 'Medium', 'Shadows, reflections and glow, on most computers.'],
  ['high', 'High', 'For strong PCs: simulated water, sharper, soft contact shadows.'],
  ['ultra', 'Ultra', 'Simulated water and everything at its best, for a gaming graphics card.'],
];

/** The three sisters: the year she is shown as, and what sets her apart. */
const SHIPS: Record<Liner, { year: number; line: string }> = {
  'RMS Titanic': { year: 1912, line: 'Maiden voyage. Enclosed forward promenade.' },
  'RMS Olympic': { year: 1911, line: 'As built. Open A Deck and glazed B Deck.' },
  'HMHS Britannic': { year: 1915, line: 'Hospital ship. Double skin, raised bulkheads.' },
};
/** The night of 1912 with each of them: what she brings to that iceberg. */
const NIGHT_SHIPS: Record<Liner, string> = {
  'RMS Titanic': 'As it happened: six spaces opened along her starboard bow.',
  'RMS Olympic': 'Her twin below the waterline. Would she fare any better?',
  'HMHS Britannic': 'Built after the disaster: double skin, higher bulkheads.',
};
/** The morning of 1916 with each of them. */
const MORNING_SHIPS: Record<Liner, string> = {
  'RMS Titanic': 'No inner skin, lower bulkheads. How long would she last?',
  'RMS Olympic': 'Her twin, as built in 1911. Would she do any better?',
  'HMHS Britannic': 'As it happened: a mine, open ports, 55 minutes.',
};
const SCENARIOS = {
  '1912': { title: 'The night of 1912', lede: '14 April 1912, 23:39. Flat calm, no moon, 22½ knots, and an iceberg right ahead. Take her, or put one of her sisters in her place on the same course, against the same ice.', ships: NIGHT_SHIPS },
  '1916': { title: 'The morning of 1916', lede: '21 November 1916, 08:10, the Kea Channel. HMHS Britannic, outward bound for Mudros at 20 knots, and a mine laid by U-73 in her path, 120 m of water under her. Take her, or put one of her sisters in her place.', ships: MORNING_SHIPS },
} as const;
export const WATERS = [
  ['off', 'Open ocean', 'Nothing but sea'],
  ['islands', 'Islands', 'Island ports and shoals'],
  ['coast', 'Coast', 'Seaport and coastal towns'],
  ['strait', 'Strait', 'Harbours on both banks'],
] as const;
export const WEATHER = [
  ['glassy', 'Glassy', 'Mirror calm'],
  ['calm', 'Calm', 'A light breeze'],
  ['moderate', 'Moderate', 'Whitecaps'],
  ['rough', 'Rough', 'Heavy swell'],
  ['stormy', 'Storm', 'Gale and spray'],
  ['fog', 'Fog', 'A fog bank'],
] as const;
export const TIMES = [
  [6.6, 'Dawn'], [12, 'Midday'], [17.6, 'Golden hour'], [22.5, 'Night'],
] as const;

export interface NewVoyage {
  ship: Liner; portsOpen: boolean;
  waters: typeof WATERS[number][0]; weather: typeof WEATHER[number][0]; time: number;
}

/**
 * The main menu, over the living scene (filmed by MenuCamera): carry on with the voyage, begin a new one (ship, waters,
 * weather, time of day, with the ship behind the menu changing to the one picked), the night of 1912, how to play, and
 * the graphics settings most people want. Everything else is in the settings menu, one click away.
 */
export class MainMenu {
  readonly el = document.createElement('div');
  /** Carry on with the voyage (the one at sea now, or the one saved). */
  /** @param chosen the button was pressed (not Esc back out of the menu) */
  onContinue: (chosen: boolean, free?: boolean) => void = () => {};
  /** The scenario Continue would go on with (else null): then it can be gone on from without, too. */
  scenario: () => string | null = () => null;
  onNewVoyage: (o: NewVoyage) => void = () => {};
  /** Show a ship behind the menu (null: the one in command now). Called with the screen dipped to black. */
  onConditions: (choice: NewVoyage | "1912" | "1916" | null) => void = () => {};
  onPreview: (ship: Liner | null) => void = () => {};
  /** The night of 1912, with the ship chosen (Titanic, as it happened, or one of her sisters in her place). */
  onNight1912: (ship: Liner) => void = () => {};
  /** The morning of 1916, with the ship chosen and her lower-deck ports open (as they were) or shut. */
  onMorning1916: (ship: Liner, portsOpen: boolean) => void = () => {};
  /** Which of the two the history page is showing. */
  private era: '1912' | '1916' = '1912';
  onTutorial: () => void = () => {};
  onSettings: (tab?: 'graphics') => void = () => {};
  onChange: (open: boolean) => void = () => {};
  /** What Continue would take up: a heading and a line about her, or null if there is nothing to continue. */
  continuing: () => { what: string; detail: string } | null = () => null;
  /** Frames a second, for the graphics page. */
  fps: () => number = () => 0;
  /** Whether the browser is letting sound play yet. */
  soundOn: () => boolean = () => true;
  private list: HTMLElement;
  private gfx: HTMLElement;
  private fresh: HTMLElement;
  private night: HTMLElement;
  /** The ship picked for the night of 1912. */
  private nightShip: Liner = 'RMS Titanic';
  private veil: HTMLElement;
  private dip: HTMLElement;
  private caption: HTMLElement;
  private open_ = false;
  private timer = 0;
  private musicWas = 0.7;
  private choice: NewVoyage;
  /** The ship shown behind the menu now. */
  private shown: Liner;
  private swapId = 0;
  private swapping: Promise<void> = Promise.resolve();

  constructor(private active: ShipParticulars) {
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    const el = this.el;
    el.id = 'menu';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', 'Main menu');
    this.shown = active.name as Liner;
    this.choice = { ship: active.name as Liner, portsOpen: !!active.portsOpen, waters: (settings.data.world.land as NewVoyage['waters']) ?? 'off', weather: 'calm', time: 12 };
    // The riveted name of the loading screen. Its parts get names of their own: that screen is gone by now, and hidden parts are not drawn.
    const name = (document.querySelector('#loading h1')?.innerHTML ?? 'Hullfall').replace(/(id="|url\(#|href="#)/g, '$1m-');
    const best = firstPreset();
    const radio = (group: string, items: readonly (readonly [string | number, string, string?])[], cls = '') =>
      `<div class="cards ${cls}" role="radiogroup" data-g="${group}">${items.map(([v, l, t]) => `<button role="radio" data-v="${v}"><b>${l}</b>${t ? `<span>${t}</span>` : ''}</button>`).join('')}</div>`;
    el.innerHTML = `<div class="veil"></div><div class="shade"></div><div class="film t"></div><div class="film b"></div>
      <div class="caption"><b></b><span></span></div>
      <div class="col"><h1 aria-label="Hullfall">${name}</h1>
      <nav class="list">
        <button class="primary" data-a="continue">Continue<small></small></button>
        <button data-a="continue-free" hidden>Continue without the scenario<small>Same ship, same spot and damage: no script, no endings</small></button>
        <button data-a="new">New voyage<small>Choose a ship, the waters and the weather</small></button>
        <button data-a="1912">The night of 1912<small>One minute before the iceberg</small></button>
        <button data-a="1916">The morning of 1916<small>Britannic and the mine in the Kea Channel</small></button>
        <div class="rule" aria-hidden="true"></div>
        <button data-a="tutorial">How to play</button>
        <button data-a="gfx">Graphics</button>
        <button data-a="all">Settings</button></nav>
      <section class="new" hidden aria-labelledby="menu-new"><h2 id="menu-new">New voyage</h2>
        <h3>Ship</h3>
        <div class="cards three" role="radiogroup" data-g="ship">${liners.map((n) => `<button role="radio" data-v="${n}"><em>${SHIPS[n].year}</em><b>${n.replace(/^(RMS|HMHS) /, '')}</b><span>${SHIPS[n].line}</span></button>`).join('')}</div>
        <label class="wards" hidden><input type="checkbox"> Open ward portholes (as she was lost, in 1916)</label>
        <h3>Waters</h3>${radio('waters', WATERS, 'four compact')}
        <h3>Weather</h3>${radio('weather', WEATHER, 'three compact')}
        <h3>Time of day</h3>${radio('time', TIMES.map(([h, l]) => [h, l] as const), 'four compact')}
        <p class="note" hidden></p>
        <div class="back"><button class="go" data-a="sail">Set sail</button><button data-a="back">Back</button></div></section>
      <section class="night" hidden aria-labelledby="menu-night"><h2 id="menu-night"></h2>
        <p class="lede"></p>
        <h3>Ship</h3>
        <div class="cards three" role="radiogroup" data-g="night">${liners.map((n) => `<button role="radio" data-v="${n}"><em>${SHIPS[n].year}</em><b>${n.replace(/^(RMS|HMHS) /, '')}</b><span></span></button>`).join('')}</div>
        <label class="wards ports1916" hidden><input type="checkbox" checked> Lower-deck ports open (as her nurses had them, to air the wards)</label>
        <div class="back"><button class="go" data-a="steam">Steam on</button><button data-a="back">Back</button></div></section>
      <section class="gfx" hidden aria-labelledby="menu-gfx"><h2 id="menu-gfx">Graphics</h2>
        <div class="cards" role="radiogroup" aria-labelledby="menu-gfx">${CARDS.map(([k, l, t]) => `<button role="radio" data-p="${k}">${k === best ? '<i>Suggested</i>' : ''}<b>${l}</b><span>${t}</span></button>`).join('')}</div>
        <label class="opt"><span>Brighten the night</span><small>See her on a moonless night. 0 is as dark as it was.</small><input type="range" data-k="night" min="0" max="1" step="0.01"></label>
        <label class="opt"><span>Keep it smooth</span><small>Lowers the resolution by itself when the frame rate drops.</small><input type="checkbox" data-k="adaptive"></label>
        <p class="fps"></p>
        <div class="back"><button data-a="back">Back</button><button data-a="more">More graphics settings</button></div></section></div>
      <div class="dip"></div>
      <div class="music"><span class="wake">Click anywhere for music</span><button data-a="music" aria-label="Music" title="Music on / off">♪</button><input type="range" data-k="music" min="0" max="1" step="0.01" aria-label="Music volume"></div>`;
    document.body.appendChild(el);
    this.list = el.querySelector('nav')!;
    this.gfx = el.querySelector('section.gfx')!;
    this.fresh = el.querySelector('section.new')!;
    this.night = el.querySelector('section.night')!;
    this.veil = el.querySelector('.veil')!;
    this.dip = el.querySelector('.dip')!;
    this.caption = el.querySelector('.caption')!;
    const wards = el.querySelector<HTMLInputElement>('.wards input')!;
    wards.onchange = () => { this.choice.portsOpen = wards.checked; this.syncNew(); };
    el.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (!b) return;
      const p = b.dataset.p as GraphicsPreset | undefined;
      if (p) { if (settings.data.graphics.preset !== p) { applyPreset(p); settings.commit(); } return; }
      const g = b.closest<HTMLElement>('[data-g]')?.dataset.g, v = b.dataset.v;
      if (g && v !== undefined) { this.pick(g, v); return; }
      switch (b.dataset.a) {
        // (Before closing: the voyage is put back first, and the traffic then placed round her.)
        case 'continue': this.onContinue(true); this.close(); break;
        case 'continue-free': this.onContinue(true, true); this.close(); break;
        case 'new': this.page('new'); break;
        case 'sail': this.onConditions(null); this.onNewVoyage({ ...this.choice }); this.close(); break;
        case '1912': this.era = '1912'; this.page('night'); break;
        case '1916': this.era = '1916'; this.page('night'); break;
        case 'steam': {
          this.close();
          if (this.era === '1916') this.onMorning1916(this.nightShip, this.night.querySelector<HTMLInputElement>('.ports1916 input')!.checked);
          else this.onNight1912(this.nightShip);
          break;
        }
        case 'tutorial': this.close(); this.onTutorial(); break;
        case 'gfx': this.page('gfx'); break;
        case 'back': this.page('list'); break;
        case 'all': this.onSettings(); break;
        case 'more': this.onSettings('graphics'); break;
        case 'music': {
          const a = settings.data.audio;
          if (a.music > 0) { this.musicWas = a.music; a.music = 0; } else a.music = this.musicWas;
          settings.commit();
          break;
        }
      }
    });
    el.addEventListener('input', (e) => {
      const i = e.target as HTMLInputElement, g = settings.data.graphics;
      if (i.dataset.k === 'music') settings.data.audio.music = Number(i.value);
      else if (i.dataset.k === 'night') g.nightBrightness = Number(i.value);
      else if (i.dataset.k === 'adaptive') g.adaptiveRes = i.checked;
      else return;
      settings.commit();
    });
    el.addEventListener('keydown', (e) => {
      const arrows = ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'];
      if (!arrows.includes(e.code) || (e.target as HTMLElement).matches('input[type=range]')) return;
      const all = [...el.querySelectorAll<HTMLElement>('button, input')].filter((b) => b.offsetParent);
      const i = all.indexOf(document.activeElement as HTMLElement);
      all[(i + (e.code === 'ArrowDown' || e.code === 'ArrowRight' ? 1 : all.length - 1)) % all.length].focus();
      e.preventDefault();
    });
    settings.onChange(() => this.sync());
  }

  get isOpen() { return this.open_; }

  /** Open the menu; `page` 'new' goes straight to the new voyage (as "Change ship" in the game does). */
  open(page: 'list' | 'new' = 'list') {
    if (this.open_) { this.page(page); return; }
    this.open_ = true;
    this.el.classList.add('up');
    document.body.classList.add('in-menu');
    void this.el.offsetWidth;   // (so it fades in)
    this.el.classList.add('in');
    this.refreshList();
    this.onChange(true);
    this.page(page);
    clearInterval(this.timer);
    this.waking();
    this.timer = window.setInterval(() => { this.rate(); this.waking(); }, 500);
  }

  close() {
    if (!this.open_) return;
    this.onConditions(null);
    this.swapId++;
    this.reveal?.(); this.reveal = undefined;
    this.dip.classList.remove("on");
    this.open_ = false;
    clearInterval(this.timer);
    // (Closed, the ship in command is the one on show again: see onChange.)
    this.shown = this.active.name as Liner;
    this.caption.classList.remove('on');
    (document.activeElement as HTMLElement | null)?.blur();
    document.body.classList.remove('in-menu');
    this.el.classList.remove('in');
    this.el.style.pointerEvents = 'none';
    setTimeout(() => { this.el.style.pointerEvents = ''; if (!this.open_) this.el.classList.remove('up'); }, 900);
    this.onChange(false);
  }

  /** Esc: from a page back to the list; from there back to the voyage, if there is one. */
  back() {
    if (!this.gfx.hidden || !this.fresh.hidden || !this.night.hidden) this.page('list');
    else if (this.continuing()) { this.onContinue(false); this.close(); }
  }

  setVeil(k: number) { this.veil.style.opacity = k.toFixed(3); }

  private refreshList() {
    const c = this.continuing(), btn = this.list.querySelector<HTMLElement>('[data-a=continue]')!, fresh = this.list.querySelector<HTMLElement>('[data-a=new]')!;
    btn.hidden = !c;
    // (A scenario under way: asked, with it or without.)
    const under = c && this.scenario();
    this.list.querySelector<HTMLElement>('[data-a=continue-free]')!.hidden = !under;
    if (c) { btn.firstChild!.textContent = under ? `Continue ${under}` : c.what; btn.querySelector('small')!.textContent = c.detail; }
    // With nothing to continue, the new voyage is the big way in.
    fresh.classList.toggle('primary', !c);
  }

  private page(p: 'list' | 'gfx' | 'new' | 'night') {
    const was = !this.gfx.hidden ? 'gfx' : !this.fresh.hidden ? 'new' : !this.night.hidden ? 'night' : 'list';
    if (p !== 'new' && p !== 'night') this.onConditions(null);
    this.gfx.hidden = p !== 'gfx';
    this.fresh.hidden = p !== 'new';
    this.night.hidden = p !== 'night';
    this.list.hidden = p !== 'list';
    if (p === 'gfx') { this.sync(); this.rate(); this.gfx.querySelector<HTMLElement>('[aria-checked=true]')?.focus({ preventScroll: true }); }
    else if (p === 'new') {
      this.choice = { ...this.choice, ship: this.active.name as Liner, portsOpen: !!this.active.portsOpen, waters: (settings.data.world.land as NewVoyage['waters']) ?? 'off' };
      this.syncNew();
      this.onConditions(this.choice);
      this.preview(this.choice.ship);
      this.fresh.querySelector<HTMLElement>('[data-g=ship] [aria-checked=true]')?.focus({ preventScroll: true });
    } else if (p === 'night') {
      this.onConditions(this.era);
      const sc = SCENARIOS[this.era];
      this.night.querySelector('h2')!.textContent = sc.title;
      this.night.querySelector('.lede')!.textContent = sc.lede;
      for (const b of this.night.querySelectorAll<HTMLElement>('[data-g=night] button')) b.querySelector('span')!.textContent = sc.ships[b.dataset.v as Liner];
      this.night.querySelector<HTMLElement>('.ports1916')!.hidden = this.era !== '1916';
      this.nightShip = this.era === '1916' && this.active.name === 'RMS Titanic' ? 'HMHS Britannic' : this.active.name as Liner;
      this.preview(this.nightShip);
      this.syncNight();
      this.night.querySelector<HTMLElement>('[aria-checked=true]')?.focus({ preventScroll: true });
    } else {
      this.refreshList();
      if (was === 'new' || was === 'night') this.preview(null);
      (this.list.querySelector<HTMLElement>(was === 'gfx' ? '[data-a=gfx]' : was === 'new' ? '[data-a=new]' : was === 'night' ? `[data-a="${this.era}"]` : 'button:not([hidden])'))?.focus({ preventScroll: true });
    }
  }

  private pick(group: string, v: string) {
    if (group === 'night') { this.nightShip = v as Liner; this.preview(this.nightShip); this.syncNight(); return; }
    const c = this.choice;
    if (group === 'ship') { c.ship = v as Liner; if (c.ship !== 'HMHS Britannic') c.portsOpen = false; this.preview(c.ship); }
    else if (group === 'waters') c.waters = v as NewVoyage['waters'];
    else if (group === 'weather') c.weather = v as NewVoyage['weather'];
    else if (group === 'time') c.time = Number(v);
    if (group === 'waters' || group === 'weather' || group === 'time') this.onConditions(c);
    this.syncNew();
  }

  private syncNight() {
    for (const b of this.night.querySelectorAll<HTMLElement>('[data-g=night] button')) b.setAttribute('aria-checked', String(b.dataset.v === this.nightShip));
  }

  private syncNew() {
    const c = this.choice;
    for (const [g, val] of [['ship', c.ship], ['waters', c.waters], ['weather', c.weather], ['time', String(c.time)]] as const) {
      for (const b of this.fresh.querySelectorAll<HTMLElement>(`[data-g=${g}] button`)) b.setAttribute('aria-checked', String(b.dataset.v === val));
    }
    const wards = this.fresh.querySelector<HTMLElement>('.wards')!;
    wards.hidden = c.ship !== 'HMHS Britannic';
    wards.querySelector('input')!.checked = c.portsOpen;
    const note = this.fresh.querySelector<HTMLElement>('.note')!, c0 = this.continuing();
    note.hidden = !c0;
    note.textContent = c.ship !== this.active.name || c.portsOpen !== !!this.active.portsOpen
      ? `The ${c.ship} takes command after a short load. The voyage under way now will be put aside for good.`
      : 'The voyage under way now will be put aside for good.';
  }

  // Reveal only after complete frames, even if shader compilation spans many refreshes.
  private readyFrames = 0;
  private reveal?: () => void;
  private waitForPicture() {
    this.readyFrames = 0;
    return new Promise<void>(resolve => { this.reveal = resolve; });
  }
  rendered(complete: boolean) {
    if (!this.reveal) return;
    this.readyFrames = complete ? this.readyFrames + 1 : 0;
    if (this.readyFrames >= 2) { this.reveal(); this.reveal = undefined; }
  }
  /**
   * Show a ship behind the menu (null: the one in command), through a dip to black: the screen darkens, the ship is
   * changed while nothing can be seen, and the picture comes back with her in it, named in the corner.
   */
  private preview(ship: Liner | null) {
    const want = ship ?? (this.active.name as Liner);
    const id = ++this.swapId;
    this.swapping = this.swapping.then(async () => {
      if (id !== this.swapId) return;
      if (want === this.shown) { this.dip.classList.remove('on'); return; }
      const reduce = settings.data.accessibility.reduceMotion || matchMedia('(prefers-reduced-motion: reduce)').matches;
      this.caption.classList.remove('on');
      this.dip.classList.add('on');
      if (!reduce) await Promise.allSettled(this.dip.getAnimations().map(a => a.finished));
      // Give the compositor a painted, fully opaque frame before a cold build.
      await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
      if (id !== this.swapId) return;
      this.onPreview(want === this.active.name ? null : want);
      this.shown = want;
      // (A frame or two to draw her before the picture comes back.)
      await this.waitForPicture();
      if (id !== this.swapId) return;
      this.dip.classList.remove('on');
      this.caption.querySelector('b')!.textContent = want;
      this.caption.querySelector('span')!.textContent = `${SHIPS[want].year} · ${SHIPS[want].line}`;
      this.caption.classList.add('on');
      clearTimeout(this.captionTimer);
      this.captionTimer = window.setTimeout(() => this.caption.classList.remove('on'), 4200);
    });
  }
  private captionTimer = 0;

  private sync() {
    const g = settings.data.graphics;
    for (const b of this.gfx.querySelectorAll<HTMLElement>('[data-p]')) b.setAttribute('aria-checked', String(b.dataset.p === g.preset));
    this.gfx.querySelector<HTMLInputElement>('[data-k=night]')!.value = String(g.nightBrightness);
    this.gfx.querySelector<HTMLInputElement>('[data-k=adaptive]')!.checked = g.adaptiveRes;
    const music = settings.data.audio.music;
    this.el.querySelector<HTMLInputElement>('[data-k=music]')!.value = String(music);
    this.el.querySelector('[data-a=music]')!.setAttribute('aria-pressed', String(music > 0));
    this.waking();
  }

  /** (Browsers start sound only after a click or a key.) */
  private waking() {
    this.el.querySelector<HTMLElement>('.wake')!.hidden = settings.data.audio.music === 0 || this.soundOn();
  }

  private rate() {
    const f = this.fps();
    if (!this.gfx.hidden) this.gfx.querySelector('.fps')!.textContent = f > 0 ? `Running at ${Math.round(f)} frames a second` : '';
  }
}
