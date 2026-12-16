import { liners, type Liner, type ShipParticulars } from '../ship/titanic/particulars';
import { settings, applyPreset, firstPreset, type GraphicsPreset } from './Settings';

const CSS = `
#menu { position: fixed; inset: 0; z-index: 19; display: none; overflow: hidden; color: #f0e6d2; font: 17px/1.45 Georgia, serif; opacity: 0; transition: opacity .7s ease; }
#menu.up { display: block; } #menu.in { opacity: 1; }
#menu .veil { position: absolute; inset: 0; background: #04090e; opacity: 0; }
#menu .shade { position: absolute; inset: 0; background: linear-gradient(to right, rgba(4,10,16,.82), rgba(4,10,16,.46) 30%, rgba(4,10,16,0) 58%), linear-gradient(to top, rgba(4,10,16,.6), rgba(4,10,16,0) 34%); }
#menu .film { position: absolute; left: 0; right: 0; height: 7.5vh; background: #04090e; transition: transform .9s cubic-bezier(.3,.7,.2,1); }
#menu .film.t { top: 0; transform: translateY(-100%); } #menu .film.b { bottom: 0; transform: translateY(100%); } #menu.in .film { transform: none; }
#menu .col { position: absolute; left: clamp(18px, 5vw, 76px); top: 7.5vh; bottom: 7.5vh; width: min(560px, calc(100vw - 36px)); display: flex; flex-direction: column; justify-content: center; gap: clamp(14px, 3.4vh, 34px); overflow-y: auto; scrollbar-width: none; }
#menu .col > * { flex: none; }
#menu h1 { width: min(100%, 470px); margin: 0; filter: drop-shadow(0 8px 26px rgba(0,0,0,.75)); }
#menu h1 svg { display: block; width: 100%; height: auto; }
#menu button { all: unset; box-sizing: border-box; cursor: pointer; }
#menu .vessel { margin: 4px 0 10px; padding: 9px 14px; background:#081723bb; border-left:2px solid #cfac72; color:#e3c999; font-size:15px; }
#menu .vessel select { background:#102332; color:#fff2d6; font: inherit; border:1px solid #b49763; border-radius:4px; padding:5px; margin-left:6px; }
#menu .wards { display:block; margin-top:6px; }
#menu .description { font-size:14px; margin-top:5px; color:#e1dacf; }
#menu .list { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; }
#menu .list button { position: relative; padding: 7px 18px 8px 0; font-size: clamp(19px, 2.7vh, 25px); color: #d9ceb6; text-shadow: 0 1px 10px rgba(0,0,0,.8); transition: color .16s, transform .16s; }
#menu .list button small { display: block; font-size: 14px; color: #b3a98f; }
#menu .list button.play { font-size: clamp(32px, 5.2vh, 48px); line-height: 1.15; color: #fff6e0; }
#menu .list button:hover, #menu .list button:focus-visible { color: #ffd98a; transform: translateX(10px); }
#menu .list button::before { content: ''; position: absolute; left: -14px; top: 22%; bottom: 22%; width: 3px; background: #e0b85a; opacity: 0; transition: opacity .16s; }
#menu .list button:hover::before, #menu .list button:focus-visible::before { opacity: 1; }
#menu h2 { margin: 0 0 10px; font-size: 25px; font-weight: normal; color: #fff6e0; }
#menu .cards { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
#menu .cards button { padding: 11px 14px 12px; border: 1px solid rgba(240,220,174,.28); border-radius: 4px; background: rgba(6,13,20,.6); transition: background .16s, border-color .16s; }
#menu .cards button:hover { background: rgba(30,40,48,.7); }
#menu .cards button[aria-checked=true] { border-color: #e0b85a; background: rgba(90,64,24,.6); }
#menu .cards b { display: block; font-size: 19px; font-weight: normal; color: #fff6e0; }
#menu .cards span { display: block; font: 13px/1.4 system-ui, sans-serif; color: #cfc6b1; }
#menu .cards i { float: right; margin-top: 4px; font: 12px system-ui, sans-serif; color: #ffd98a; }
#menu .opt { display: grid; grid-template-columns: 1fr minmax(120px, 190px); align-items: center; gap: 2px 16px; margin-top: 16px; }
#menu .opt small { grid-column: 1; font: 13px/1.4 system-ui, sans-serif; color: #b9b09a; }
#menu .opt input { grid-column: 2; grid-row: 1 / span 2; width: 100%; accent-color: #e0b85a; }
#menu .opt input[type=checkbox] { width: 20px; height: 20px; justify-self: end; }
#menu .fps { margin: 16px 0 0; font: 14px system-ui, sans-serif; color: #cfc6b1; font-variant-numeric: tabular-nums; }
#menu .back { display: flex; gap: 12px; margin-top: 18px; }
#menu .back button { padding: 9px 20px; border: 1px solid rgba(240,220,174,.4); border-radius: 4px; background: rgba(6,13,20,.6); color: #f6ecd6; }
#menu .back button:hover { background: rgba(90,64,24,.7); }
#menu .cards button:focus-visible, #menu .back button:focus-visible, #menu input:focus-visible { outline: 2px solid #ffd98a; outline-offset: 2px; }
#menu .music { position: absolute; right: clamp(14px, 3vw, 40px); bottom: calc(7.5vh + 12px); display: flex; align-items: center; gap: 10px; color: #cfc6b1; font: 13px/1.4 system-ui, sans-serif; text-shadow: 0 1px 8px rgba(0,0,0,.8); }
#menu .music button { min-width: 24px; padding: 2px 4px; color: #ffd98a; font-size: 18px; text-align: center; }
#menu .music button[aria-pressed=false] { color: #8d8779; text-decoration: line-through; }
#menu .music button:focus-visible { outline: 2px solid #ffd98a; outline-offset: 2px; }
#menu .music input { width: 110px; margin: 0; accent-color: #e0b85a; }
#menu [hidden] { display: none; }
body.in-menu #sound-hint { display: none; }
@media (max-width: 720px) { #menu .shade { background: linear-gradient(to top, rgba(4,10,16,.9), rgba(4,10,16,.5) 60%, rgba(4,10,16,.15)); } #menu .col { justify-content: flex-end; padding-bottom: 16px; box-sizing: border-box; } }
@media (max-height: 560px) { #menu h1 { width: 260px; } }
@media (max-width: 720px), (max-height: 680px) { #menu .col:has(section:not([hidden])) h1 { display: none; } }
@media (prefers-reduced-motion: reduce) { #menu, #menu .film, #menu .list button { transition: none; } }
`;

const CARDS: [GraphicsPreset, string, string][] = [
  ['low', 'Low', 'For older laptops and phones. No shadows or reflections.'],
  ['medium', 'Medium', 'Shadows, reflections and glow, on most computers.'],
  ['high', 'High', 'For strong PCs: simulated water, sharper, soft contact shadows.'],
  ['ultra', 'Ultra', 'Simulated water and everything at its best, for a gaming graphics card.'],
];

/**
 * The main menu: over the living scene (filmed by MenuCamera), with Play, the night of 1912 and the graphics settings
 * most people want. Everything else is in the settings menu, one click away.
 */
export class MainMenu {
  readonly el = document.createElement('div');
  onPlay: () => void = () => {};
  onNight1912: () => void = () => {};
  onSettings: (tab?: 'graphics') => void = () => {};
  onChange: (open: boolean) => void = () => {};
  /** Frames a second, for the graphics page. */
  fps: () => number = () => 0;
  private root: HTMLElement;
  private gfx: HTMLElement;
  private veil: HTMLElement;
  private play: HTMLButtonElement;
  private played = false;
  private resetChoice: () => void;
  private open_ = false;
  private timer = 0;
  private musicWas = 0.7;
  /** Whether the browser is letting sound play yet. */
  soundOn: () => boolean = () => true;

  constructor(active: ShipParticulars, change: (name: Liner, open: boolean) => void) {
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    const el = this.el;
    el.id = 'menu';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', 'Main menu');
    // The riveted name of the loading screen. Its parts get names of their own: that screen is gone by now, and hidden parts are not drawn.
    const name = (document.querySelector('#loading h1')?.innerHTML ?? 'Hullfall').replace(/(id="|url\(#|href="#)/g, '$1m-');
    const best = firstPreset();
    el.innerHTML = `<div class="veil"></div><div class="shade"></div><div class="film t"></div><div class="film b"></div>
      <div class="col"><h1 aria-label="Hullfall">${name}</h1>
      <nav class="list">
        <div class="vessel">
          <label>Command <select aria-label="Select liner">${liners.map((name,i) =>
            `<option value="${name}" ${name === active.name ? 'selected' : ''}>${name} · ${[1912,1911,1915][i]}</option>`).join('')}</select></label>
          <label class="wards"><input type="checkbox" ${active.portsOpen ? 'checked' : ''}> Open ward portholes</label>
          <div class="description"></div>
        </div>
        <button class="play" data-a="play">Play</button>
        <button data-a="1912">The night of 1912<small>One minute before the iceberg</small></button>
        <button data-a="gfx">Graphics</button><button data-a="all">All settings</button></nav>
      <section hidden><h2 id="menu-gfx">Graphics</h2>
        <div class="cards" role="radiogroup" aria-labelledby="menu-gfx">${CARDS.map(([k, l, t]) => `<button role="radio" data-p="${k}">${k === best ? '<i>Suggested</i>' : ''}<b>${l}</b><span>${t}</span></button>`).join('')}</div>
        <label class="opt"><span>Brighten the night</span><small>See her on a moonless night. 0 is as dark as it was.</small><input type="range" data-k="night" min="0" max="1" step="0.01"></label>
        <label class="opt"><span>Keep it smooth</span><small>Lowers the resolution by itself when the frame rate drops.</small><input type="checkbox" data-k="adaptive"></label>
        <p class="fps"></p>
        <div class="back"><button data-a="back">Back</button><button data-a="more">More graphics settings</button></div></section></div>
      <div class="music"><span class="wake">Click anywhere for music</span><button data-a="music" aria-label="Music" title="Music on / off">♪</button><input type="range" data-k="music" min="0" max="1" step="0.01" aria-label="Music volume"></div>`;
    document.body.appendChild(el);
    this.root = el.querySelector('nav')!;
    this.gfx = el.querySelector('section')!;
    this.veil = el.querySelector('.veil')!;
    this.play = el.querySelector('.play')!;
    const select = el.querySelector('select')!;
    const ports = el.querySelector<HTMLInputElement>('.wards input')!;
    const changed = () => select.value !== active.name || (select.value === 'HMHS Britannic' && ports.checked !== !!active.portsOpen);
    const refresh = () => {
      el.querySelector<HTMLElement>('.wards')!.hidden = select.value !== 'HMHS Britannic';
      el.querySelector('.description')!.textContent = changed() ? 'Starts a fresh voyage. Current damage and progress will be lost.' :
        ['Maiden voyage · Enclosed forward promenade', 'As built · Open promenade and lower gallery', 'Hospital service · Double skin and raised bulkheads'][select.selectedIndex];
      this.play.textContent = changed() ? 'Start new voyage' : this.played ? 'Continue' : 'Play';
    };
    select.onchange = ports.onchange = refresh;
    this.resetChoice = () => { select.value = active.name; ports.checked = !!active.portsOpen; refresh(); };
    el.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (!b) return;
      const p = b.dataset.p as GraphicsPreset | undefined;
      if (p) { if (settings.data.graphics.preset !== p) { applyPreset(p); settings.commit(); } return; }
      switch (b.dataset.a) {
        case 'play': if (changed()) return change(select.value as Liner, ports.checked); this.close(); this.onPlay(); break;
        case '1912': this.close(); this.onNight1912(); break;
        case 'gfx': this.page(true); break;
        case 'back': this.page(false); break;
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
      if (e.code !== 'ArrowDown' && e.code !== 'ArrowUp') return;
      if ((e.target as HTMLElement).matches('input, select')) return;
      const all = [...el.querySelectorAll<HTMLElement>('button, input, select')].filter((b) => b.offsetParent);
      const i = all.indexOf(document.activeElement as HTMLElement);
      all[(i + (e.code === 'ArrowDown' ? 1 : all.length - 1)) % all.length].focus();
      e.preventDefault();
    });
    settings.onChange(() => this.sync());
  }

  get isOpen() { return this.open_; }

  open() {
    if (this.open_) return;
    this.open_ = true;
    this.resetChoice();
    this.page(false);
    this.el.classList.add('up');
    document.body.classList.add('in-menu');
    void this.el.offsetWidth;   // (so it fades in)
    this.el.classList.add('in');
    this.play.focus({ preventScroll: true });
    clearInterval(this.timer);
    this.waking();
    this.timer = window.setInterval(() => { this.rate(); this.waking(); }, 500);
    this.onChange(true);
  }

  close() {
    if (!this.open_) return;
    this.open_ = false;
    this.played = true;
    clearInterval(this.timer);
    (document.activeElement as HTMLElement | null)?.blur();
    document.body.classList.remove('in-menu');
    this.el.classList.remove('in');
    this.el.style.pointerEvents = 'none';
    setTimeout(() => { this.el.style.pointerEvents = ''; if (!this.open_) this.el.classList.remove('up'); }, 900);
    this.onChange(false);
  }

  /** Esc: from the graphics page back to the list; from there back to the game, once there is one. */
  back() {
    if (!this.gfx.hidden) this.page(false);
    else if (this.played) { this.close(); this.onPlay(); }
  }

  setVeil(k: number) { this.veil.style.opacity = k.toFixed(3); }

  private page(gfx: boolean) {
    const was = !this.gfx.hidden;
    this.gfx.hidden = !gfx;
    this.root.hidden = gfx;
    if (gfx) { this.sync(); this.rate(); this.gfx.querySelector<HTMLElement>('[aria-checked=true]')?.focus(); }
    else if (was) this.root.querySelector<HTMLElement>('[data-a=gfx]')?.focus();
  }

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
