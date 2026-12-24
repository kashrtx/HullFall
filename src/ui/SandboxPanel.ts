import type { Fleet } from '../world/Fleet';
import type { Behavior, Traffic } from '../world/Traffic';
import { FORMATIONS } from '../sim/TrafficAI';
import { Pane } from 'tweakpane';
import type { WaveField } from '../world/Waves';
import type { Environment } from '../world/Environment';
import { ENV_PRESETS, saveEnv, seaToward } from '../world/EnvPresets';
import { settings } from './Settings';
import type { ShipEntity } from '../ship/ShipEntity';
import type { CompartmentStrip } from './CompartmentStrip';
import { v3 } from '../core/math';
import type { WorldObjects } from '../world/WorldObjects';

export interface SimControls {
  paused: boolean;
  timeScale: number;
  showHydroMesh: boolean;
  cutaway: boolean;
  simTime: number;
  /** Camera may go below the surface (follow the wreck down). */
  underwater: boolean;
  /** Which piece the camera follows once the hull has broken (auto: the higher piece, then both on the bottom). */
  follow: 'auto' | 'bow' | 'stern';
  /** Ship's clock (and so the sun, sky and stars) advances with simulated time. */
  clockRuns: boolean;
}

export interface SimStats { stepMs: number; oceanMs: number; renderMs: number; fps: number; renderScale: number; backend: string; stepDt: number; achievedScale: number }

/**
 * Sandbox panel (Tweakpane): time on top, then four pages: what is done to her, sky and sea, the world, and the rest.
 * H hides every panel, X toggles the cutaway view.
 */
export function createSandboxPanel(opts: {
  fleet: Fleet; env: Environment; waves: WaveField; ship: ShipEntity; sim: SimControls; stats: SimStats; strip: CompartmentStrip;
  /** Open or close the watertight doors (with the bridge's alarm bell and caption). */
  onDoors: (open: boolean) => void;
  objects: WorldObjects;
  /** Put her back as she was, where she started. */
  onReset: () => void;
  /** Play the collision of 14 April 1912. */
  onNight1912: () => void;
  /** The morning of 1916 (Kea Channel, the mine), with the ship in command. */
  onMorning1916: () => void;
  /** An order the engines can't carry out, and why. */
  onEngineFault?: (why: string) => void;
  /** How far you can see into the water (m); the ocean shader's uniform. */
  waterClarity?: { value: number };
  /** The navigation of the ships at sea: what the ship chosen under Ship traffic is told to do. */
  ai?: Traffic;
  wireless?: { status: () => string; send: () => void; cancel: () => void };
  /** The environment as loaded from storage (which preset, whether the sea follows the wind). */
  envStore?: { seaFollowsWind: boolean; preset: string };
}) {
  const { env, waves, ship, sim, stats, strip } = opts;
  const phys = ship.phys;
  const pane = new Pane({ title: 'Hullfall', expanded: true });
  (pane.element.parentElement as HTMLElement).style.width = '320px';
  const tool = { floodRate: 1.0, drainRate: 0.5, flooding: false, draining: false, holeArea: 0.3, holeHeight: 4, holeSide: 1 };

  // ---- Time, and the ship as a whole ----
  pane.addBinding(sim, 'paused', { label: 'Paused (Space)' });
  let tsBinding = pane.addBinding(sim, 'timeScale', { min: 0.1, max: settings.data.physics.maxTimeScale, step: 0.1, label: 'Speed of time ×' });
  let maxTs = settings.data.physics.maxTimeScale;
  settings.onChange((d) => {
    if (d.physics.maxTimeScale === maxTs) return;
    maxTs = d.physics.maxTimeScale;
    sim.timeScale = Math.min(sim.timeScale, maxTs);
    const idx = pane.children.indexOf(tsBinding);
    tsBinding.dispose();
    tsBinding = pane.addBinding(sim, 'timeScale', { min: 0.1, max: maxTs, step: 0.1, label: 'Speed of time ×', index: idx });
  }, false);
  pane.addButton({ title: 'Start again with a new ship' }).on('click', () => { opts.onReset(); tool.flooding = tool.draining = false; pane.refresh(); });
  pane.addButton({ title: 'Full ahead at once: 22 knots' }).on('click', () => {
    const fault = phys.engineFault();
    if (fault) { opts.onEngineFault?.(fault); return; }
    phys.propulsion.setImmediate('FULL_AHEAD');
    phys.setForwardSpeed(22);
  });
  pane.addButton({ title: 'The night of 1912: a minute before the ice' }).on('click', () => opts.onNight1912());
  pane.addButton({ title: 'The morning of 1916: the mine in the Kea Channel' }).on('click', () => opts.onMorning1916());

  const [pDamage, pSky, pWorld, pMore] = pane.addTab({ pages: [{ title: 'Damage' }, { title: 'Sky & sea' }, { title: 'World' }, { title: 'More' }] }).pages;

  // ---- Flooding ----
  pDamage.addButton({ title: 'The iceberg’s damage of 1912' }).on('click', () => phys.applyIcebergDamage1912(sim.simTime));
  pDamage.addButton({ title: 'The mine’s damage of 1916' }).on('click', () => phys.applyMineDamage1916(sim.simTime));
  // Reads the real door state, so the bridge switch and the keyboard keep this box in step.
  const doors = {
    get open() { return phys.flooding.doors.some((d) => d.open && !d.rupture); },
    set open(v: boolean) { if (v !== this.open) opts.onDoors(v); },
  };
  pDamage.addButton({ title: 'Repair hull & pump out' }).on('click', () => {
    const split = phys.broken;
    phys.repairHull();
    if (split) {
      ship.forgetMotion(); ship.snapshot(sim.simTime); ship.syncVisual(sim.simTime);
      for (const notify of ship.onReset) notify();
    }
    tool.flooding = tool.draining = false;
    applyTools();
    pane.refresh();
  });
  pDamage.addBinding(doors, 'open', { label: 'Watertight doors open' });
  pDamage.addBinding(sim, 'cutaway', { label: 'Cutaway view (X)' }).on('change', (ev) => ship.cutaway.setEnabled(ev.value));
  const sel = { name: '' };
  // (Another is picked in the diagram at the top of the screen.)
  const ff = pDamage.addFolder({ title: 'One compartment' });
  ff.addBinding(sel, 'name', { readonly: true, label: 'Selected' });
  const applyTools = () => {
    for (const s of phys.flooding.state) { s.source = 0; s.drain = 0; }
    const s = phys.flooding.state[strip.selected];
    if (tool.flooding) s.source = tool.floodRate;
    if (tool.draining) s.drain = tool.drainRate;
  };
  strip.onSelect = () => { applyTools(); sel.name = phys.compartments[strip.selected].name; pane.refresh(); };
  sel.name = phys.compartments[strip.selected].name;
  ff.addBinding(tool, 'flooding', { label: 'Flood it' }).on('change', applyTools);
  ff.addBinding(tool, 'floodRate', { min: 0.05, max: 40, step: 0.05, label: 'Water in (m³/s)' }).on('change', applyTools);
  ff.addBinding(tool, 'draining', { label: 'Pump it out' }).on('change', applyTools);
  ff.addBinding(tool, 'drainRate', { min: 0.05, max: 40, step: 0.05, label: 'Water out (m³/s)' }).on('change', applyTools);
  ff.addBinding(tool, 'holeArea', { min: 0.01, max: 20, step: 0.01, label: 'Hole size (m²)' });
  ff.addBinding(tool, 'holeHeight', { min: 0.5, max: 22, step: 0.1, label: 'Hole height (m)' });
  ff.addBinding(tool, 'holeSide', { label: 'Hole on', options: { Starboard: 1, Port: -1 } });
  ff.addButton({ title: 'Make the hole' }).on('click', () => {
    const c = phys.compartments[strip.selected];
    const x = (c.xAft + c.xFwd) / 2;
    const y = Math.max(c.floorY(x) + 0.3, tool.holeHeight);
    const z = tool.holeSide * phys.hull.halfBreadth(x, y);
    phys.damage.tear(v3(x, y, z), tool.holeArea, sim.simTime);
  });
  // ---- Hull girder (longitudinal strength) ----
  const fg = pDamage.addFolder({ title: 'Hull strength', expanded: false });
  const girder = { util: 0, deck: 0, keel: 0, where: '', state: 'Intact', bend: ship.bendScale };
  fg.addBinding(girder, 'state', { readonly: true, label: 'State' });
  fg.addBinding(girder, 'util', { readonly: true, label: 'Load / strength', format: (v: number) => `${(v * 100).toFixed(0)} %` });
  fg.addBinding(girder, 'util', { readonly: true, view: 'graph', min: 0, max: 1.1, label: '' });
  fg.addBinding(girder, 'deck', { readonly: true, label: 'Deck stress MPa', format: (v: number) => v.toFixed(0) });
  fg.addBinding(girder, 'keel', { readonly: true, label: 'Keel stress MPa', format: (v: number) => v.toFixed(0) });
  fg.addBinding(girder, 'where', { readonly: true, label: 'Critical section' });
  fg.addBinding(phys, 'breakable', { label: 'Hull can break' });
  fg.addBinding(girder, 'bend', { min: 1, max: 200, step: 1, label: 'Show bending ×' }).on('change', (ev) => { ship.bendScale = ev.value; });
  fg.addButton({ title: 'Break her in two' }).on('click', () => phys.breakHull(sim.simTime));

  // ---- Weights ----
  const fl = pDamage.addFolder({ title: 'Weights', expanded: false });
  const w = { tonnes: 2000, x: 130, y: 15, z: 10 };
  fl.addBinding(w, 'tonnes', { min: 10, max: 20000, step: 10, label: 'Mass (t)' });
  fl.addBinding(w, 'x', { min: 0, max: 259, step: 1, label: 'x from AP (m)' });
  fl.addBinding(w, 'y', { min: 0, max: 45, step: 0.5, label: 'Height (m)' });
  fl.addBinding(w, 'z', { min: -14, max: 14, step: 0.5, label: 'Offset (+stbd)' });
  let n = 0;
  fl.addButton({ title: 'Place weight' }).on('click', () =>
    phys.addWeight({ id: `w${n++}`, label: 'Test weight', massKg: w.tonnes * 1000, pos: v3(w.x, w.y, w.z) }),
  );
  fl.addButton({ title: 'Remove all weights' }).on('click', () => phys.clearWeights());

  // ---- Environment ----
  // Every change is kept (localStorage); picking a preset sets weather, wind and sea together, and
  // touching any slider afterwards makes it "Custom".
  const e = env.settings;
  const ws = waves.state;
  const windSea = { follow: opts.envStore?.seaFollowsWind ?? false };
  const envUi = { preset: opts.envStore?.preset ?? 'custom' };
  let applying = false;
  const persist = () => saveEnv({ env: { ...e }, sea: { ...ws }, clarity: opts.waterClarity?.value, seaFollowsWind: windSea.follow, preset: envUi.preset });
  const edited = () => {
    if (applying) return;
    if (envUi.preset !== 'custom') { envUi.preset = 'custom'; applying = true; pane.refresh(); applying = false; }
    persist();
  };
  // The clock moves the time of day on its own: keep where it got to when the page goes away.
  window.addEventListener('pagehide', persist);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') persist(); });
  setInterval(persist, 15000);
  const presetOptions: Record<string, string> = { Custom: 'custom' };
  for (const [key, p] of Object.entries(ENV_PRESETS)) presetOptions[p.label] = key;
  pSky.addBinding(envUi, 'preset', { label: 'Weather', options: presetOptions }).on('change', (ev) => {
    if (applying || ev.value === 'custom') { persist(); return; }
    usePreset(ev.value);
  });
  const usePreset = (key: string) => {
    const p = ENV_PRESETS[key];
    applying = true;
    envUi.preset = key;
    Object.assign(e, p.env);
    Object.assign(ws, p.sea);
    ws.directionDeg = seaToward(e.windFromDeg);
    windSea.follow = false;
    if (p.clarity !== undefined && opts.waterClarity) opts.waterClarity.value = p.clarity;
    env.set({});
    waves.rebuild();
    pane.refresh();
    applying = false;
    persist();
  };
  const ft = pSky.addFolder({ title: 'Time of day and light' }), fe = pSky.addFolder({ title: 'Air and wind' }), fse = pSky.addFolder({ title: 'Sea' });
  ft.addBinding(e, 'timeOfDay', { min: 0, max: 23.99, step: 0.05, label: 'Time (h)' }).on('change', () => { env.set({}); if (!applying) persist(); });
  ft.addBinding(sim, 'clockRuns', { label: 'Clock runs' });
  ft.addBinding(e, 'moonPhase', { label: 'Moon', options: {
    'Full (up all night)': 0.5, 'Nearly full': 0.46, 'First quarter (evening)': 0.25, 'Last quarter (after midnight)': 0.75,
    'Crescent (at dusk)': 0.12, 'Old crescent (14 April 1912)': 0.91, 'None (new moon)': 0,
  } }).on('change', () => { env.set({}); edited(); });
  ft.addBinding({
    get v() { return settings.data.graphics.nightBrightness; },
    set v(x: number) { if (x !== this.v) { settings.data.graphics.nightBrightness = x; settings.commit(); } },
  }, 'v', { label: 'Brighten night', min: 0, max: 1, step: 0.05 });
  fe.addBinding(e, 'haze', { min: 0, max: 1, label: 'Haze' }).on('change', () => { env.set({}); edited(); });
  fe.addBinding(e, 'visibilityKm', { min: 0.3, max: 40, label: 'Visibility (km)' }).on('change', () => { env.set({}); edited(); });
  fe.addBinding(e, 'cloudCover', { min: 0, max: 1, label: 'Cloud cover' }).on('change', () => { env.set({}); edited(); });
  fe.addBinding(e, 'rain', { min: 0, max: 1, label: 'Rain' }).on('change', () => { env.set({}); edited(); });
  const seaFromWind = () => {
    if (!windSea.follow || applying) return;
    // Fully developed sea (Pierson–Moskowitz): Hs = 0.21 U²/g, travelling downwind.
    ws.significantHeight = Math.min(14, (0.21 * e.windSpeed ** 2) / 9.81);
    ws.directionDeg = seaToward(e.windFromDeg);
    waves.rebuild();
    applying = true; pane.refresh(); applying = false;
  };
  fe.addBinding(e, 'windSpeed', { min: 0, max: 35, step: 0.5, label: 'Wind (m/s)' }).on('change', () => { env.set({}); seaFromWind(); edited(); });
  fe.addBinding(e, 'windFromDeg', { min: 0, max: 360, step: 1, label: 'Wind from °' }).on('change', () => { env.set({}); seaFromWind(); edited(); });
  fse.addBinding(windSea, 'follow', { label: 'Sea follows wind' }).on('change', () => { seaFromWind(); edited(); });
  fse.addBinding(ws, 'significantHeight', { min: 0, max: 14, step: 0.1, label: 'Wave height (m)' }).on('change', () => { waves.rebuild(); edited(); });
  fse.addBinding(ws, 'directionDeg', { min: 0, max: 360, step: 1, label: 'Waves toward °' }).on('change', () => { waves.rebuild(); edited(); });
  fse.addBinding(ws, 'spreadDeg', { min: 0, max: 90, step: 1, label: 'Mixed directions °' }).on('change', () => { waves.rebuild(); edited(); });
  if (opts.waterClarity) fse.addBinding(opts.waterClarity, 'value', { min: 3, max: 45, step: 1, label: 'Water clarity (m)' }).on('change', edited);

  const traffic = pWorld.addFolder({ title: 'Ship traffic' });
  const fleet = opts.fleet, opt = fleet.options;
  const choices = (...items: string[]) => Object.fromEntries(items.map(x => [x, x]));

  // ---- 1. Ships that come on their own: nothing to place, they are sent out and sail by themselves ----
  // Removing one liner excludes her until the mode changes. Clearing all turns traffic off.
  const MODES: Record<string, string> = {
    off: 'Off. No ships appear by themselves: only the ones you place yourself below.',
    few: 'One other liner appears in the distance by itself and sails on, steering clear of land and of other ships. You place nothing.',
    busy: 'Both sister liners appear in the distance by themselves and sail on, steering clear of land and of other ships. You place nothing.',
    convoy: 'Both sisters appear beside you by themselves and follow your course and speed. Change how they line up under "Tell the ship what to do".',
  };
  /** A line of ordinary wrapped text in a folder (the panel's own text boxes do not wrap: a sentence is cut off), kept current by `text`. */
  const note = (folder: ReturnType<typeof traffic.addFolder>, text: () => string) => {
    const el = document.createElement('div');
    el.style.cssText = 'padding: 4px 10px 8px; font: 12px/1.45 var(--ui-font, system-ui); color: #a9bccb; white-space: normal; overflow-wrap: anywhere;';
    (folder.element.querySelector('.tp-fldv_c') ?? folder.element).appendChild(el);
    let last = '';
    const sync = () => { const t = text(); if (t !== last) el.textContent = last = t; };
    sync();
    window.setInterval(sync, 400);
  };
  if (opts.wireless) {
    const radio = traffic.addFolder({ title: 'Marconi wireless · SOS' });
    note(radio, opts.wireless.status);
    radio.addButton({ title: 'Transmit SOS   ··· ——— ···' }).on('click', opts.wireless.send);
    radio.addButton({ title: 'Cancel distress call' }).on('click', opts.wireless.cancel);
  }
  const autoFolder = traffic.addFolder({ title: 'Ships that appear on their own' });
  autoFolder.addBinding(settings.data.physics, 'shipsAtSea', { label: 'Mode', options: { 'Off': 'off', 'A few': 'few', 'Busy': 'busy', 'Sail together': 'convoy' } })
    .on('change', () => settings.commit());
  // (Read each time, so that it is right when clearing the traffic turns the mode off.)
  note(autoFolder, () => MODES[settings.data.physics.shipsAtSea] ?? '');

  // ---- 2. Which ship the buttons below are about ----
  const linerBinding = traffic.addBinding(opt, 'liner', { label: 'Choose ship', options: choices(...fleet.available) });

  // ---- 3. Placing her yourself ----
  const placeFolder = traffic.addFolder({ title: 'Place the chosen ship yourself' });
  placeFolder.addBinding(opt, 'route', { label: 'Approach', options: choices('Starboard', 'Port', 'Head-on', 'Crossing') });
  placeFolder.addBinding(opt, 'distance', { label: 'Gap (m)', min: 80, max: 1500, step: 10 });
  placeFolder.addBinding(opt, 'speed', { label: 'Engines', options: choices('Stopped', 'Slow', 'Full') }).on('change', () => {
    const s = fleet.ships.find(s => s.p.name === opt.liner);
    if (s) {
      fleet.manual(s);
      fleet.order(s, { knots: opt.speed === 'Stopped' ? 0 : opt.speed === 'Slow' ? 10 : 22 });
    }
  });
  if (fleet.available.includes('HMHS Britannic')) placeFolder.addBinding(opt, 'portsOpen', { label: 'Open ward ports' }).on('change', () =>
    fleet.ships.find(s => s.p.name === 'HMHS Britannic')?.phys.setWardPorts(opt.portsOpen));
  placeFolder.addBinding(opt, 'remember', { label: 'Keep on reload' });
  traffic.on('change', () => fleet.save());
  placeFolder.addButton({ title: 'Place her at sea now' }).on('click', () => fleet.spawn());
  placeFolder.addButton({ title: 'Take her off the sea' }).on('click', () => fleet.remove());
  placeFolder.addButton({ title: 'Take every ship off the sea' }).on('click', () => fleet.remove(true));

  // ---- 4. Orders for her, once she is at sea: what she does from now on ----
  const ai = opts.ai;
  if (ai) {
    const at = () => fleet.ships.find((s) => s.p.name === opt.liner);
    const now = () => {
      const target = at(), course = target && fleet.course(target);
      const speed = course ? ` · ${course.knots.toFixed(1)} kn` : '';
      return `${opt.liner} · ${ai.describe(target)}${speed}`;
    };
    const show = () => pane.refresh();
    const give = (b: Behavior, told: string) => {
      const s = at();
      if (!s) { fleet.note(`${opt.liner} is not at sea yet: place her first`); return; }
      fleet.manual(s);
      ai.command(s, b);
      fleet.note(`${opt.liner}: ${told}`);
      show();
    };
    const orders = traffic.addFolder({ title: 'Tell the chosen ship what to do' });
    note(orders, now);
    orders.addButton({ title: 'Mind her own business' }).on('click', () => give('business', 'minding her own business'));
    orders.addButton({ title: 'Follow me' }).on('click', () => give('follow', 'following you'));
    orders.addButton({ title: 'Ram me' }).on('click', () => give('ram', 'making to ram you'));
    orders.addButton({ title: 'Hold her course' }).on('click', () => give('hold', 'holding her course'));
    orders.addBinding(ai, 'formation', { label: 'Formation', options: Object.fromEntries(Object.entries(FORMATIONS).map(([k, f]) => [f.label, k])) }).on('change', show);
    linerBinding.on('change', () => fleet.selectionChanged());
  }

  // ---- Seabed & land ----
  const fw = pWorld.addFolder({ title: 'Seabed and land' });
  // Remembered between visits, like the environment.
  const WORLD_KEY = 'titanic-sim.world.v1';
  try {
    const w = JSON.parse(localStorage.getItem(WORLD_KEY) ?? 'null') as { seabedDepth?: number; underwater?: boolean; follow?: string } | null;
    if (w && typeof w.seabedDepth === 'number' && w.seabedDepth > 0) phys.seabedDepth = w.seabedDepth;
    if (w && typeof w.underwater === 'boolean') sim.underwater = w.underwater;
    if (w && (w.follow === 'auto' || w.follow === 'bow' || w.follow === 'stern')) sim.follow = w.follow;
  } catch { /* storage unavailable */ }
  const saveWorld = () => {
    try { localStorage.setItem(WORLD_KEY, JSON.stringify({ seabedDepth: phys.seabedDepth, underwater: sim.underwater, follow: sim.follow })); } catch { /* storage unavailable */ }
  };
  fw.addBinding(phys, 'seabedDepth', { label: 'Seabed depth (m)', options: { 'Real: 3,800 m': 3800, '1,000 m': 1000, '600 m': 600, '400 m': 400, '200 m': 200, '120 m (Kea Channel)': 120, '80 m (shallow)': 80, '40 m (very shallow)': 40 } }).on('change', saveWorld);
  // The same settings as in the menu (Settings > World).
  {
    const wd = settings.data.world, laid = () => settings.commit();
    const under = { get m() { const s = phys.main, t = s.body.translation(); return Math.max(0, -phys.groundY(t.x, t.z) + Math.min(0, t.y)); } };
    fw.addBinding(under, 'm', { readonly: true, label: 'Water under her (m)', format: (v: number) => v.toFixed(0) });
    fw.addBinding(wd, 'kind', { label: 'Sea floor', options: { 'Flat': 'flat', 'Dunes': 'dunes', 'Hills': 'hills', 'Ridges': 'ridges', 'Canyon': 'canyon', 'Seamounts': 'seamounts' } }).on('change', laid);
    fw.addBinding(wd, 'relief', { min: 0, max: 1, step: 0.01, label: 'Relief' }).on('change', laid);
    fw.addBinding(wd, 'roughness', { min: 0, max: 1, step: 0.01, label: 'Rough (0 smooth)' }).on('change', laid);
    fw.addBinding(wd, 'detail', { min: 0, max: 1, step: 0.01, label: 'Persistence' }).on('change', laid);
    fw.addBinding(wd, 'scale', { min: 250, max: 3000, step: 50, label: 'Feature size (m)' }).on('change', laid);
    fw.addBinding(wd, 'land', { label: 'Land', options: { 'None (open ocean)': 'off', 'Islands': 'islands', 'A coast': 'coast', 'A strait (land on both sides)': 'strait' } }).on('change', laid);
    fw.addBinding(wd, 'landBearing', { min: 0, max: 359, step: 1, label: 'Land toward °' }).on('change', laid);
    fw.addBinding(wd, 'landDistance', { min: 700, max: 8000, step: 100, label: 'Nearest land (m)' }).on('change', laid);
    fw.addBinding(wd, 'landHeight', { min: 15, max: 600, step: 5, label: 'Land height (m)' }).on('change', laid);
    fw.addButton({ title: 'New map' }).on('click', () => { wd.seed = 1 + Math.floor(Math.random() * 99998); laid(); pane.refresh(); });
    fw.addBinding(wd, 'keepMap', { label: 'Keep map' }).on('change', laid);
  }

  // ---- Icebergs & mines (the Place tool has the rest) ----
  {
    const fo = pWorld.addFolder({ title: 'Icebergs and mines' }), ob = opts.objects, op = ob.params, save = () => ob.save();
    const there = { get n() { return `${ob.count('berg')} icebergs, ${ob.count('mine')} mines`; } };
    fo.addBinding(there, 'n', { readonly: true, label: 'In the sea' });
    fo.addButton({ title: 'Iceberg ahead' }).on('click', () => { op.what = 'berg'; ob.placeAhead(); });
    fo.addButton({ title: 'Mine ahead' }).on('click', () => { op.what = 'mine'; ob.placeAhead(); });
    fo.addBinding(op, 'ahead', { min: 60, max: 3000, step: 10, label: 'Distance (m)' }).on('change', save);
    fo.addBinding(op, 'offset', { min: -200, max: 200, step: 5, label: 'To starboard (m)' }).on('change', save);
    fo.addBinding(op, 'bergs', { min: 0, max: 40, step: 1, label: 'Icebergs' }).on('change', save);
    fo.addBinding(op, 'mines', { min: 0, max: 150, step: 1, label: 'Mines' }).on('change', save);
    fo.addBinding(op, 'radius', { min: 500, max: 6000, step: 100, label: 'Within (m)' }).on('change', save);
    fo.addButton({ title: 'Scatter at random' }).on('click', () => ob.scatter(true));
    fo.addBinding(op, 'field', { label: 'More ahead', options: { No: 'off', Icebergs: 'ice', Mines: 'mines', 'Icebergs and mines': 'both' } }).on('change', save);
    fo.addBinding(op, 'start', { label: 'Next visit', options: { 'Keep them': 'keep', 'Scatter new ones': 'scatter', 'Open water': 'clear' } }).on('change', save);
    fo.addButton({ title: 'Clear them all' }).on('click', () => ob.clear());
  }

  // ---- The rest ----
  const fc = pMore.addFolder({ title: 'Camera' });
  fc.addBinding(sim, 'underwater', { label: 'Camera can dive' }).on('change', saveWorld);
  fc.addBinding(sim, 'follow', { label: 'Camera follows', options: { 'Auto (the piece still afloat, then the wreck site)': 'auto', Bow: 'bow', Stern: 'stern' } }).on('change', saveWorld);
  const fp = pMore.addFolder({ title: 'Performance' });
  fp.addBinding(stats, 'fps', { readonly: true, label: 'Frames a second', format: (v: number) => v.toFixed(0) });
  fp.addBinding(stats, 'renderScale', { readonly: true, label: 'Resolution', format: (v: number) => `${Math.round(v * 100)} %` });
  fp.addBinding(stats, 'achievedScale', { readonly: true, label: 'Time reached ×', format: (v: number) => v.toFixed(1) });
  fp.addBinding(stats, 'stepDt', { readonly: true, label: 'Physics step (s)', format: (v: number) => v.toFixed(3) });
  fp.addBinding(stats, 'stepMs', { readonly: true, label: 'Physics (ms)', format: (v: number) => v.toFixed(2) });
  fp.addBinding(stats, 'oceanMs', { readonly: true, label: 'Sea (ms)', format: (v: number) => v.toFixed(2) });
  fp.addBinding(stats, 'renderMs', { readonly: true, label: 'Drawing (ms)', format: (v: number) => v.toFixed(2) });
  fp.addBinding(stats, 'backend', { readonly: true, label: 'Renderer' });
  pMore.addBinding(sim, 'showHydroMesh', { label: 'Show hull panels' }).on('change', (ev) => { ship.debugHydroMesh.visible = ev.value; });

  return {
    pane,
    usePreset,
    persist,
    update() {
      const t = phys.telemetry(sim.simTime);
      girder.util = t.girderUtil; girder.deck = t.deckStressMPa; girder.keel = t.keelStressMPa;
      girder.where = `${t.hogging ? 'hogging' : 'sagging'} at ${t.girderX.toFixed(0)} m fwd of AP`;
      girder.state = t.freed || t.pieces > 2 ? `Broken — ${t.pieces} pieces` : t.separated ? 'Torn through — double bottom holds' : t.broken ? `Tearing — hinge ${t.hingeDeg.toFixed(1)}°` : t.crackDepth > 0 ? `Cracking — ${t.crackDepth.toFixed(1)} m into the ${t.hogging ? 'deck' : 'bottom'}, bent ${t.plasticDeg.toFixed(1)}°` : t.plasticDeg > 0.05 ? `Yielding — permanent bend ${t.plasticDeg.toFixed(1)}°` : 'Intact';
    },
  };
}
