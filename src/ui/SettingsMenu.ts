import { settings, ACTION_LABELS, applyPreset, keyLabel, type Action, type GraphicsPreset, type SettingsData } from './Settings';

const CSS = `
#settings { position: fixed; inset: 0; z-index: 20; display: none; align-items: center; justify-content: center; background: rgba(0,0,0,.55); font: 14px var(--ui-font); color: #e8eef2; }
#settings.open { display: flex; }
/* Choosing a look: the menus step right out of the way and a small picker floats over the live picture. */
body.looking #settings, body.looking #menu { visibility: hidden !important; }
#lookpick { position: fixed; left: 50%; bottom: 6vh; transform: translateX(-50%); z-index: 40; display: none; flex-direction: column; gap: 8px; width: min(640px, 94vw); box-sizing: border-box; padding: 12px 14px 12px; background: rgba(11,19,27,.88); backdrop-filter: blur(8px); border: 1px solid rgba(224,196,140,.4); border-radius: 12px; box-shadow: 0 8px 30px rgba(0,0,0,.55); font: 14px var(--ui-font); color: #e8eef2; }
#lookpick.open { display: flex; }
#lookpick .chips { display: flex; gap: 6px; flex-wrap: wrap; }
#lookpick .chip { flex: 1 1 100px; background: #1d2833; color: #cfdbe4; border: 1px solid #39495a; border-radius: 7px; padding: 8px 6px; cursor: pointer; font: inherit; text-align: center; }
#lookpick .chip:hover { border-color: #e0b85a; }
#lookpick .chip.on { background: rgba(90,64,24,.75); border-color: #e0b85a; color: #fff; }
#lookpick .desc { color: #aab9c4; min-height: 1.3em; }
#lookpick .line { display: flex; align-items: center; gap: 10px; } #lookpick .line label { color: #cfdbe4; }
#lookpick input[type=range] { flex: 1; accent-color: #e0b85a; } #lookpick .val { width: 42px; text-align: right; font-variant-numeric: tabular-nums; }
#lookpick .done { background: var(--ui-btn); color: #f6e6c2; border: 1px solid var(--ui-line); border-radius: 6px; padding: 6px 16px; cursor: pointer; font: inherit; }
#lookpick .hint { color: #7f95a5; font-size: 12px; }
#settings .box { width: min(720px, 94vw); max-height: 86vh; display: flex; flex-direction: column; background: rgba(11,19,27,.97); border: 1px solid rgba(224,196,140,.35); border-radius: 10px; box-shadow: 0 10px 40px rgba(0,0,0,.6); }
#settings header { display: flex; align-items: center; justify-content: space-between; padding: 12px 16px; border-bottom: 1px solid var(--ui-line); }
#settings header h3 { margin: 0; font: 22px var(--ui-serif); color: var(--ui-brass); }
#settings nav { display: flex; gap: 2px; padding: 8px 12px 0; flex-wrap: wrap; }
#settings nav button { background: none; border: none; color: #9fb7c8; padding: 6px 10px; cursor: pointer; border-bottom: 2px solid transparent; font: inherit; }
#settings nav button.on { color: #fff; border-color: #e0b85a; }
#settings .body { padding: 12px 18px; overflow: hidden auto; color-scheme: dark; scrollbar-width: thin; scrollbar-color: #8a7a56 transparent; }
#settings select { max-width: 220px; }
#settings .row { display: grid; grid-template-columns: 1fr 220px; align-items: center; gap: 10px; padding: 5px 0; border-bottom: 1px solid rgba(224,196,140,.1); }
#settings .row small { color: #8aa0b0; display: block; }
#settings input { accent-color: #e0b85a; } #settings input[type=checkbox] { width: 18px; height: 18px; }
#settings input[type=range] { width: 160px; vertical-align: middle; }
#settings button:focus-visible, #settings input:focus-visible, #settings select:focus-visible { outline: 2px solid #ffd98a; outline-offset: 2px; }
#settings .val { display: inline-block; width: 42px; text-align: right; color: #cfe; font-variant-numeric: tabular-nums; }
#settings select, #settings .key { background: #1d2833; color: #fff; border: 1px solid #39495a; border-radius: 4px; padding: 4px 8px; font: inherit; }
#settings .key { cursor: pointer; min-width: 110px; }
#settings .key.wait { border-color: #e0b85a; color: #e0b85a; }
#settings footer { display: flex; justify-content: space-between; padding: 10px 16px; border-top: 1px solid var(--ui-line); }
#settings footer button, #settings header button { background: var(--ui-btn); color: #f6e6c2; border: 1px solid var(--ui-line); border-radius: 5px; padding: 6px 12px; cursor: pointer; font: inherit; }
`;

type Tab = 'world' | 'audio' | 'graphics' | 'physics' | 'controls' | 'interface' | 'accessibility' | 'camera';
const TABS: [Tab, string][] = [['world', 'World'], ['audio', 'Audio'], ['graphics', 'Graphics'], ['physics', 'Physics'], ['controls', 'Controls'], ['interface', 'Interface'], ['accessibility', 'Accessibility'], ['camera', 'Camera']];

/** Settings menu (Esc). Changes apply live and persist in localStorage. */
export class SettingsMenu {
  readonly el: HTMLDivElement;
  private tab: Tab = 'world';
  private body: HTMLDivElement;
  private picker: HTMLDivElement | null = null;
  private static readonly LOOKS: [SettingsData['graphics']['look'], string, string][] = [
    ['natural', 'Natural', 'The picture as drawn: realism'],
    ['cinematic', 'Cinematic', 'Warm highlights, cool shadows, a little film grain'],
    ['widescreen', 'Widescreen', 'The cinematic grade in a 2.39:1 frame'],
    ['noir1912', '1912', 'Silent film: black and white, grain, scratches, dust and flicker'],
    ['vintage', 'Vintage', 'A faded, warm colour print'],
  ];
  /** The picker for the look: the menus hide, and a small bar floats over the live picture, so each choice is seen as it is made. */
  private openLookPicker() {
    const g = settings.data.graphics;
    if (!this.picker) {
      const p = (this.picker = document.createElement('div'));
      p.id = 'lookpick'; p.setAttribute('role', 'dialog'); p.setAttribute('aria-label', 'Choose a look');
      p.innerHTML = `<div class="chips">${SettingsMenu.LOOKS.map(([k, n]) => `<button class="chip" data-k="${k}">${n}</button>`).join('')}</div>
        <div class="desc"></div>
        <div class="line"><label>Strength</label><input type="range" min="0" max="1" step="0.05"><span class="val"></span><button class="done">Done</button></div>
        <div class="hint">← → to change the look, Esc or Enter when done</div>`;
      document.body.appendChild(p);
      const sync = () => {
        const cur = settings.data.graphics;
        p.querySelectorAll<HTMLElement>('.chip').forEach((c) => c.classList.toggle('on', c.dataset.k === cur.look));
        p.querySelector('.desc')!.textContent = SettingsMenu.LOOKS.find(([k]) => k === cur.look)?.[2] ?? '';
        const r = p.querySelector('input')!; r.value = String(cur.lookStrength);
        p.querySelector('.val')!.textContent = `${Math.round(cur.lookStrength * 100)}%`;
      };
      (p as unknown as { sync: () => void }).sync = sync;
      p.querySelector('.chips')!.addEventListener('click', (e) => {
        const k = (e.target as HTMLElement).dataset.k as SettingsData['graphics']['look'] | undefined;
        if (!k) return;
        settings.data.graphics.look = k;
        // (Choosing a look from "natural" with the strength at nothing would show nothing: bring it up.)
        if (settings.data.graphics.lookStrength < 0.05) settings.data.graphics.lookStrength = 1;
        settings.commit(); sync();
      });
      p.querySelector('input')!.addEventListener('input', (e) => { settings.data.graphics.lookStrength = Number((e.target as HTMLInputElement).value); settings.commit(); sync(); });
      p.querySelector('.done')!.addEventListener('click', () => this.closeLookPicker());
      window.addEventListener('keydown', (e) => {
        if (!p.classList.contains('open')) return;
        if (e.code === 'Escape' || e.code === 'Enter') { e.preventDefault(); e.stopImmediatePropagation(); this.closeLookPicker(); return; }
        if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
          e.preventDefault(); e.stopImmediatePropagation();
          const i = SettingsMenu.LOOKS.findIndex(([k]) => k === settings.data.graphics.look), n = SettingsMenu.LOOKS.length;
          settings.data.graphics.look = SettingsMenu.LOOKS[(i + (e.code === 'ArrowRight' ? 1 : n - 1)) % n][0];
          if (settings.data.graphics.lookStrength < 0.05) settings.data.graphics.lookStrength = 1;
          settings.commit(); sync();
        }
      }, { capture: true });
    }
    void g;
    (this.picker as unknown as { sync: () => void }).sync();
    this.picker.classList.add('open');
    document.body.classList.add('looking');
    (this.picker.querySelector('.chip.on') as HTMLElement | null)?.focus();
  }
  private closeLookPicker() {
    if (!this.picker?.classList.contains('open')) return;
    this.picker.classList.remove('open');
    document.body.classList.remove('looking');
    if (this.isOpen) this.render();
  }
  private waitingFor: Action | null = null;
  /** Play the collision of 1912. */
  onNight1912: (() => void) | null = null;
  /** Play the mine of 1916. */
  onMorning1916: (() => void) | null = null;
  /** Back to the main menu. */
  onMainMenu: (() => void) | null = null;
  /** Take command of another ship (the main menu's new voyage, with her shown as she is chosen). */
  onChangeShip: (() => void) | null = null;
  onOpenChange: ((open: boolean) => void) | null = null;

  constructor() {
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    const el = (this.el = document.createElement('div'));
    el.id = 'settings';
    el.innerHTML = `<div class="box"><header><h3>Settings</h3><button data-a="close">Close (Esc)</button></header>
      <nav>${TABS.map(([k, l]) => `<button data-t="${k}">${l}</button>`).join('')}</nav>
      <div class="body"></div>
      <footer><button data-a="reset">Reset all to defaults</button><span style="color:#8aa0b0;align-self:center">Saved automatically</span><button data-a="ship">Change ship</button><button data-a="main">Main menu</button></footer></div>`;
    document.body.appendChild(el);
    this.body = el.querySelector('.body')!;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', 'Settings');
    el.querySelector('nav')!.addEventListener('click', (e) => {
      const t = (e.target as HTMLElement).dataset.t as Tab | undefined;
      if (t) { this.tab = t; this.waitingFor = null; this.render(); }
    });
    el.querySelector('[data-a="close"]')!.addEventListener('click', () => this.toggle(false));
    el.querySelector('[data-a="reset"]')!.addEventListener('click', () => { if (confirm('Reset every setting to its default?')) { settings.reset(); this.render(); } });
    el.querySelector('[data-a="main"]')!.addEventListener('click', () => { this.toggle(false); this.onMainMenu?.(); });
    el.querySelector('[data-a="ship"]')!.addEventListener('click', () => { this.toggle(false); this.onChangeShip?.(); });
    el.addEventListener('click', (e) => { if (e.target === el) this.toggle(false); });
    window.addEventListener('keydown', (e) => {
      if (!this.waitingFor) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.code !== 'Escape') {
        // Swap with any action already on that key.
        const other = settings.actionFor(e.code);
        if (other) settings.data.controls[other] = settings.data.controls[this.waitingFor];
        settings.data.controls[this.waitingFor] = e.code;
        settings.commit();
      }
      this.waitingFor = null;
      this.render();
    }, { capture: true });
  }

  get isOpen() { return this.el.classList.contains('open'); }

  toggle(open = !this.isOpen, tab?: Tab) {
    if (tab) this.tab = tab;
    // Closing cancels a key capture in progress (otherwise the next key would bind out of sight).
    this.waitingFor = null;
    if (!open) this.closeLookPicker();
    if (open === this.isOpen) return;
    this.el.classList.toggle('open', open);
    if (open) {
      this.render();
      (this.el.querySelector('header button') as HTMLElement | null)?.focus();
    } else if (this.el.contains(document.activeElement)) {
      (document.activeElement as HTMLElement).blur();
    }
    this.onOpenChange?.(open);
  }

  private render() {
    this.el.querySelectorAll('nav button').forEach((b) => b.classList.toggle('on', (b as HTMLElement).dataset.t === this.tab));
    const d = settings.data;
    const b = this.body;
    b.innerHTML = '';
    const row = (label: string, hint: string, control: HTMLElement) => {
      const r = document.createElement('div'); r.className = 'row';
      r.innerHTML = `<div>${label}${hint ? `<small>${hint}</small>` : ''}</div>`;
      const c = document.createElement('div'); c.appendChild(control); r.appendChild(c);
      b.appendChild(r);
    };
    const slider = <G extends keyof SettingsData>(g: G, k: keyof SettingsData[G], label: string, min: number, max: number, step: number, hint = '', pct = true) => {
      const wrap = document.createElement('span');
      const inp = document.createElement('input'); inp.type = 'range'; inp.min = String(min); inp.max = String(max); inp.step = String(step);
      const obj = d[g] as unknown as Record<string, number>;
      inp.value = String(obj[k as string]);
      const val = document.createElement('span'); val.className = 'val';
      const show = () => { val.textContent = pct ? `${Math.round(Number(inp.value) * 100)}%` : inp.value; };
      show();
      inp.addEventListener('input', () => { obj[k as string] = Number(inp.value); show(); settings.commit(); });
      wrap.append(inp, val);
      row(label, hint, wrap);
    };
    const check = <G extends keyof SettingsData>(g: G, k: keyof SettingsData[G], label: string, hint = '') => {
      const inp = document.createElement('input'); inp.type = 'checkbox';
      const obj = d[g] as unknown as Record<string, boolean>;
      inp.checked = obj[k as string];
      inp.addEventListener('change', () => { obj[k as string] = inp.checked; settings.commit(); });
      row(label, hint, inp);
    };
    const select = <G extends keyof SettingsData>(g: G, k: keyof SettingsData[G], label: string, opts: [string, string][], hint = '', after?: () => void) => {
      const s = document.createElement('select');
      const obj = d[g] as unknown as Record<string, string>;
      for (const [v, l] of opts) { const o = document.createElement('option'); o.value = v; o.textContent = l; s.appendChild(o); }
      s.value = String(obj[k as string]);
      // Keep numeric settings numeric (a string would be rejected, and reset, on the next load).
      const numeric = typeof obj[k as string] === 'number';
      s.addEventListener('change', () => {
        (obj as Record<string, unknown>)[k as string] = numeric ? Number(s.value) : s.value;
        after?.();
        settings.commit();
        if (after) this.render(); // a preset changes other controls on this tab
      });
      row(label, hint, s);
    };

    switch (this.tab) {
      case 'world': {
        const n = document.createElement('button'); n.className = 'key'; n.textContent = 'Start';
        n.addEventListener('click', () => { this.toggle(false); this.onNight1912?.(); });
        row('Play out 14 April 1912', 'A loose re-creation from a minute before the collision: the berg is sighted, she turns too late, and the ice opens six compartments, as it did in 1912. Left alone she founders in about 2 h 40 min here; the model is an approximation and can differ from history (speed up time in the sandbox panel)', n);
        const m = document.createElement('button'); m.className = 'key'; m.textContent = 'Start';
        m.addEventListener('click', () => { this.toggle(false); this.onMorning1916?.(); });
        row('Play out 21 November 1916', 'Britannic in the Kea Channel: a mine against her starboard bow, the door to boiler room 5 jammed, her lower-deck ports open. She lists to starboard as the sea comes in at them, and founders in about 55 minutes, her bow striking the bottom 120 m down while her stern is still afloat. With the ship in command (her ports open, as they were)', m);
        select('world', 'kind', 'Sea floor', [['flat', 'Flat'], ['dunes', 'Dunes'], ['hills', 'Hills'], ['ridges', 'Ridges'], ['canyon', 'Canyon'], ['seamounts', 'Seamounts']], 'The depth is in the sandbox panel (Seabed & land)');
        slider('world', 'relief', 'Relief', 0, 1, 0.01, 'How far hills and valleys rise above and fall below the plain');
        slider('world', 'roughness', 'Roughness', 0, 1, 0.01, 'Smooth, or broken up into knolls, gullies and boulders');
        slider('world', 'detail', 'Persistence', 0, 1, 0.01, 'How much of the height is left in ever smaller features: low is rounded, high is craggy');
        slider('world', 'scale', 'Size of features (m)', 250, 3000, 50, 'From one hill to the next', false);
        select('world', 'land', 'Land', [['off', 'None (open ocean)'], ['islands', 'Islands'], ['coast', 'A coast'], ['strait', 'A strait (land on both sides)']]);
        slider('world', 'landBearing', 'Land lies toward (°)', 0, 359, 1, '0 is north, the way she points at the start', false);
        slider('world', 'landDistance', 'Nearest land (m)', 700, 8000, 100, 'From where she starts', false);
        slider('world', 'landHeight', 'Height of the land (m)', 15, 600, 5, '', false);
        slider('world', 'seed', 'Map number', 1, 99999, 1, 'The same number is always the same place', false);
        const b = document.createElement('button'); b.className = 'key'; b.textContent = 'New map';
        b.addEventListener('click', () => { d.world.seed = 1 + Math.floor(Math.random() * 99998); settings.commit(); this.render(); });
        row('Somewhere else', 'Another map with these settings', b);
        check('world', 'keepMap', 'Keep this map between visits', 'Off: a new one each time you open the page');
        break;
      }
      case 'audio':
        slider('audio', 'master', 'Master volume', 0, 1, 0.01);
        slider('audio', 'music', 'Music', 0, 1, 0.01, 'Departure and Grand Staircase on the menus, Promenade at sea');
        slider('audio', 'engines', 'Engines & machinery', 0, 1.5, 0.01, 'Engines, turbine, and the funnels\' breath close by');
        slider('audio', 'water', 'Water', 0, 1.5, 0.01, 'Water lapping her side, bow wave, wash, screws, flooding');
        slider('audio', 'collisions', 'Collisions & damage', 0, 1.5, 0.01);
        slider('audio', 'horns', 'Whistles & horns', 0, 1.5, 0.01, 'Your whistle and other ships\' signals');
        slider('audio', 'ambience', 'Ambience', 0, 1.5, 0.01, 'Open sea, wind, rain');
        slider('audio', 'people', 'People', 0, 1.5, 0.01, 'Passengers and crew (from M9)');
        slider('audio', 'ui', 'Interface & telegraph bells', 0, 1.5, 0.01);
        check('audio', 'muteWhenHidden', 'Mute when the tab is hidden');
        break;
      case 'graphics':
        select('graphics', 'preset', 'Preset', [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['ultra', 'Ultra (dedicated GPU)']], 'Sets resolution, shadows, ocean detail and particle density',
          () => applyPreset(d.graphics.preset as GraphicsPreset));
        slider('graphics', 'pixelRatio', 'Resolution scale', 0.5, 2, 0.25, 'Capped by your display', false);
        check('graphics', 'adaptiveRes', 'Dynamic resolution', 'Lowers the resolution (to 60 % at most) when the frame rate drops below the target, and raises it again when there is headroom');
        select('graphics', 'targetFps', 'Target frame rate', [['0', 'Match display'], ['30', '30 fps'], ['60', '60 fps'], ['90', '90 fps'], ['120', '120 fps'], ['144', '144 fps'], ['165', '165 fps'], ['240', '240 fps']], 'What dynamic resolution aims for. Match display: your screen\'s refresh rate (frames are never capped below it)');
        check('graphics', 'shadows', 'Shadows');
        select('graphics', 'shadowRes', 'Shadow detail', [['1024', '1024'], ['2048', '2048'], ['4096', '4096'], ['8192', '8192']], 'Sun shadow map size (GPU memory and fill rate)');
        select('graphics', 'oceanDetail', 'Ocean detail', [['192', 'Low'], ['256', 'Medium'], ['384', 'High'], ['512', 'Ultra']], 'Wave mesh vertices, computed on the GPU');
        select('graphics', 'water', 'Water', [['drawn', 'Effects (lighter)'], ['simulated', 'Simulated (strong PCs)']], 'Simulated: the bow pushes real waves, the screws cavitate, water pours and sloshes inside her. High and Ultra. WebGPU adds the interactive wave grid.');
        select('graphics', 'reflections', 'Water reflections', [['0', 'Off (sky only)'], ['0.35', 'Low'], ['0.5', 'Medium'], ['0.75', 'High']], 'Mirror image of the ship, sky and lit portholes on the sea');
        select('graphics', 'postFx', 'Post-processing', [['off', 'Off'], ['fast', 'Bloom + FXAA'], ['full', 'Bloom + 4× MSAA']], 'Glare from the sun and lamps, anti-aliasing, lens vignette');
        slider('graphics', 'particles', 'Particle density', 0.1, 1.5, 0.05, 'Wake foam, smoke, steam');
        check('graphics', 'motionBlur', 'Motion blur', 'Softens camera pans. Requires post-processing and respects Reduce motion.');
        {
          const lb = document.createElement('button'); lb.className = 'key';
          const cur = SettingsMenu.LOOKS.find(([k]) => k === d.graphics.look);
          lb.textContent = `${cur?.[1] ?? 'Natural'} ▸`;
          lb.addEventListener('click', () => this.openLookPicker());
          row('Look', 'A film\'s grade and its flaws over the picture: colour, grain, dust, scratches, flicker. Opens a picker over the live picture. Needs post-processing', lb);
        }
        check('graphics', 'lens', 'Cinematic lens', 'Focus on what you are looking at, film colour and grain, as through a camera (needs post-processing)');
        select('graphics', 'upscale', 'Upscaling (AMD FSR 1)', [['off', 'Off'], ['auto', 'Auto: full, less when slow'], ['quality', 'Quality (77 %)'], ['balanced', 'Balanced (67 %)'], ['performance', 'Performance (59 %)']], 'Draws at a lower resolution and scales up with sharp edges: higher frame rates for a little fine detail (needs post-processing)');
        check('graphics', 'ao', 'Ambient occlusion', 'Soft shade where surfaces meet: under the boats, in corners, along the waterline (needs post-processing)');
        slider('graphics', 'nightBrightness', 'Night brightness', 0, 1, 0.05, 'Lifts the dark so you can follow a night sinking, even with no moon. 0: as dark as it was');
        check('graphics', 'stars', 'Stars at night');
        select('graphics', 'underwaterView', 'Underwater visibility', [['clear', 'Clear (follow the wreck)'], ['realistic', 'Realistic (≈ 60–250 m, dark at depth)']], 'Clear: long visibility, an ROV light and auto-exposure so the sinking stays visible');
        break;
      case 'physics':
        check('physics', 'instantEngines', 'Instant engine response', 'Skip the engine room\'s answer time, rpm ramps and the reversing pause');
        select('physics', 'helmOrders', 'Helm orders', [['modern', 'Modern (rudder direction)'], ['tiller1912', '1912 tiller orders (reversed words)']],
          'In 1912, "hard a-starboard" turned the bow to PORT');
        slider('physics', 'maxTimeScale', 'Max time scale', 1, 60, 1, 'Upper limit of the time-scale slider', false);
        break;
      case 'controls':
        for (const a of Object.keys(ACTION_LABELS) as Action[]) {
          const k = document.createElement('button'); k.className = 'key';
          const waiting = this.waitingFor === a;
          k.textContent = waiting ? 'Press a key… (Esc cancels)' : keyLabel(d.controls[a]);
          if (waiting) k.classList.add('wait');
          k.addEventListener('click', () => { this.waitingFor = a; this.render(); });
          row(ACTION_LABELS[a], '', k);
        }
        row('Settings menu', 'Fixed', Object.assign(document.createElement('span'), { textContent: 'Esc' }));
        break;
      case 'interface':
        check('interface', 'showBridge', 'Bridge controls', 'Telegraphs, wheel and instruments (hide to drive from the keyboard)');
        check('interface', 'showMetrics', 'Metrics panel');
        check('interface', 'underwaterNote', 'Note when underwater is brightened', 'Shown once a visit, the first time the camera dips into dark water');
        check('interface', 'wreckGuide', 'Wreck outlines and paths', 'Once she breaks or founders: where each half is, where it has been and where it is going');
        check('interface', 'showPanel', 'Sandbox panel');
        check('interface', 'showHints', 'Key guide', 'Bottom-left card; K folds it to a chip');
        check('interface', 'pauseWhenAway', 'Pause when away', 'Pauses the whole game while this window or tab is out of focus (not choppy in the background), and carries on when you are back');
        select('interface', 'units', 'Units', [['nautical', 'Nautical (kn, m, t)'], ['metric', 'Metric (m/s, m, t)'], ['imperial', 'Imperial (kn, ft, long tons)']]);
        break;
      case 'accessibility':
        check('accessibility', 'subtitles', 'Subtitles for sounds', 'Captions for whistles, horns, impacts and alarms');
        check('accessibility', 'reduceMotion', 'Reduce motion', 'Camera does not roll with the ship');
        slider('accessibility', 'uiScale', 'Interface scale', 0.7, 1.5, 0.05);
        break;
      case 'camera':
        slider('camera', 'fov', 'Field of view', 25, 90, 1, 'Vertical, degrees', false);
        slider('camera', 'sensitivity', 'Look sensitivity', 0.2, 3, 0.1, 'Bridge and free cameras');
        break;
    }
  }
}
