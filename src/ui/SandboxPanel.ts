import { Pane } from 'tweakpane';
import { seaStateLabel, type WaveField } from '../world/Waves';
import type { Environment } from '../world/Environment';
import { ENV_PRESETS, saveEnv, seaToward } from '../world/EnvPresets';
import { settings } from './Settings';
import type { ShipEntity } from '../ship/ShipEntity';
import type { ShipTelemetry } from '../ship/ShipPhysics';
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
 * Sandbox panel (Tweakpane). The realistic bridge UI (telegraphs, wheel, instruments) arrives in M3;
 * this panel stays as the sandbox/debug layer. H hides every panel, X toggles the cutaway view.
 */
export function createSandboxPanel(opts: {
  env: Environment; waves: WaveField; ship: ShipEntity; sim: SimControls; stats: SimStats; strip: CompartmentStrip;
  /** Open or close the watertight doors (with the bridge's alarm bell and caption). */
  onDoors: (open: boolean) => void;
  objects: WorldObjects;
  /** Put her back as she was, where she started. */
  onReset: () => void;
  /** Play the collision of 14 April 1912. */
  onNight1912: () => void;
  /** How far you can see into the water (m); the ocean shader's uniform. */
  waterClarity?: { value: number };
  /** The environment as loaded from storage (which preset, whether the sea follows the wind). */
  envStore?: { seaFollowsWind: boolean; preset: string };
}) {
  const { env, waves, ship, sim, stats, strip } = opts;
  const phys = ship.phys;
  const pane = new Pane({ title: 'Hullfall', expanded: true });
  (pane.element.parentElement as HTMLElement).style.width = '320px';

  const fmtTime = (s: number | null) => {
    if (s === null) return '—';
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = Math.floor(s % 60);
    return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m ${String(ss).padStart(2, '0')}s` : `${m}m ${String(ss).padStart(2, '0')}s`;
  };

  pane.addButton({ title: '▶ Re-enact 14 April 1912, 23:40' }).on('click', () => opts.onNight1912());

  // ---- Metrics ----
  const m: ShipTelemetry & { sea: string; damage: string; founder: string } = { ...phys.telemetry(0), sea: '', damage: '—', founder: '—' };
  const fm = pane.addFolder({ title: 'Ship metrics' });
  const mon = (key: keyof typeof m, label: string, fmt = (v: number) => v.toFixed(2)) =>
    fm.addBinding(m, key, { readonly: true, label, format: fmt as (v: unknown) => string });
  mon('heelDeg', 'Heel ° (+stbd)');
  mon('trimDeg', 'Trim ° (+bow dn)');
  mon('draftFwd', 'Draft fwd (m)');
  mon('draftAft', 'Draft aft (m)');
  mon('massT', 'Displacement (t)', (v) => v.toFixed(0));
  mon('floodT', 'Floodwater (t)', (v) => v.toFixed(0));
  mon('inflowTps', 'Inflow (t/s)', (v) => v.toFixed(2));
  mon('gm', 'Intact GM (m)');
  fm.addBinding(m, 'damage', { readonly: true, label: 'Since damage' });
  fm.addBinding(m, 'founder', { readonly: true, label: 'Foundered after' });
  fm.addBinding(m, 'sea', { readonly: true, label: 'Sea state' });

  // ---- Hull girder (longitudinal strength) ----
  const fg = pane.addFolder({ title: 'Hull strength', expanded: false });
  const girder = { util: 0, deck: 0, keel: 0, where: '', state: 'Intact', bend: ship.bendScale };
  fg.addBinding(girder, 'state', { readonly: true, label: 'State' });
  fg.addBinding(girder, 'util', { readonly: true, label: 'Load / strength', format: (v: number) => `${(v * 100).toFixed(0)} %` });
  fg.addBinding(girder, 'util', { readonly: true, view: 'graph', min: 0, max: 1.1, label: '' });
  fg.addBinding(girder, 'deck', { readonly: true, label: 'Deck stress MPa', format: (v: number) => v.toFixed(0) });
  fg.addBinding(girder, 'keel', { readonly: true, label: 'Keel stress MPa', format: (v: number) => v.toFixed(0) });
  fg.addBinding(girder, 'where', { readonly: true, label: 'Critical section' });
  fg.addBinding(phys, 'breakable', { label: 'Hull can break' });
  fg.addBinding(girder, 'bend', { min: 1, max: 200, step: 1, label: 'Show bending ×' }).on('change', (ev) => { ship.bendScale = ev.value; });
  fg.addButton({ title: 'Break the hull now (at max stress)' }).on('click', () => phys.breakHull(sim.simTime));

  // ---- Seabed & land ----
  const fw = pane.addFolder({ title: 'Seabed & land', expanded: false });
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
  fw.addBinding(phys, 'seabedDepth', { label: 'Seabed depth (m)', options: { 'Real: 3,800 m': 3800, '1,000 m': 1000, '600 m': 600, '400 m': 400, '200 m': 200, '80 m (shallow)': 80, '40 m (very shallow)': 40 } }).on('change', saveWorld);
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
  fw.addBinding(sim, 'underwater', { label: 'Camera can dive' }).on('change', saveWorld);
  fw.addBinding(sim, 'follow', { label: 'Camera follows', options: { 'Auto (the piece still afloat, then the wreck site)': 'auto', Bow: 'bow', Stern: 'stern' } }).on('change', saveWorld);

  // ---- Icebergs & mines (the Place tool has the rest) ----
  {
    const fo = pane.addFolder({ title: 'Icebergs & mines', expanded: false }), ob = opts.objects, op = ob.params, save = () => ob.save();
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

  // ---- Flooding ----
  const ff = pane.addFolder({ title: 'Flooding & damage' });
  ff.addButton({ title: '1912 iceberg damage (starboard)' }).on('click', () => phys.applyIcebergDamage1912(sim.simTime));
  // Reads the real door state, so the bridge switch and the keyboard keep this box in step.
  const doors = {
    get open() { return phys.flooding.doors.some((d) => d.open && !d.rupture); },
    set open(v: boolean) { if (v !== this.open) opts.onDoors(v); },
  };
  ff.addBinding(doors, 'open', { label: 'WT doors open' });
  ff.addBinding(sim, 'cutaway', { label: 'Cutaway (X)' }).on('change', (ev) => ship.cutaway.setEnabled(ev.value));
  const sel = { name: '' };
  ff.addBinding(sel, 'name', { readonly: true, label: 'Selected' });
  const tool = { floodRate: 1.0, drainRate: 0.5, flooding: false, draining: false, holeArea: 0.3, holeHeight: 4, holeSide: 1 };
  const applyTools = () => {
    for (const s of phys.flooding.state) { s.source = 0; s.drain = 0; }
    const s = phys.flooding.state[strip.selected];
    if (tool.flooding) s.source = tool.floodRate;
    if (tool.draining) s.drain = tool.drainRate;
  };
  strip.onSelect = () => { applyTools(); sel.name = phys.compartments[strip.selected].name; pane.refresh(); };
  sel.name = phys.compartments[strip.selected].name;
  ff.addBinding(tool, 'floodRate', { min: 0.05, max: 40, step: 0.05, label: 'Flood m³/s' }).on('change', applyTools);
  ff.addBinding(tool, 'flooding', { label: 'Flood tool on' }).on('change', applyTools);
  ff.addBinding(tool, 'drainRate', { min: 0.05, max: 40, step: 0.05, label: 'Drain m³/s' }).on('change', applyTools);
  ff.addBinding(tool, 'draining', { label: 'Drain tool on' }).on('change', applyTools);
  ff.addBinding(tool, 'holeArea', { min: 0.01, max: 20, step: 0.01, label: 'Hole area (m²)' });
  ff.addBinding(tool, 'holeHeight', { min: 0.5, max: 22, step: 0.1, label: 'Hole height (m)' });
  ff.addBinding(tool, 'holeSide', { label: 'Side', options: { Starboard: 1, Port: -1 } });
  ff.addButton({ title: 'Hole the selected compartment' }).on('click', () => {
    const c = phys.compartments[strip.selected];
    const x = (c.xAft + c.xFwd) / 2;
    const y = Math.max(c.floorY(x) + 0.3, tool.holeHeight);
    const z = tool.holeSide * phys.hull.halfBreadth(x, y);
    phys.damage.tear(v3(x, y, z), tool.holeArea, sim.simTime);
  });
  ff.addButton({ title: 'Repair hull & pump out' }).on('click', () => {
    phys.repairHull();
    tool.flooding = tool.draining = false;
    applyTools();
    pane.refresh();
  });

  // ---- Environment ----
  // Every change is kept (localStorage); picking a preset sets weather, wind and sea together, and
  // touching any slider afterwards makes it "Custom".
  const fe = pane.addFolder({ title: 'Environment', expanded: false });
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
  fe.addBinding(envUi, 'preset', { label: 'Preset', options: presetOptions }).on('change', (ev) => {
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
  fe.addBinding(e, 'timeOfDay', { min: 0, max: 23.99, step: 0.05, label: 'Time (h)' }).on('change', () => { env.set({}); if (!applying) persist(); });
  fe.addBinding(sim, 'clockRuns', { label: 'Clock runs' });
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
  fe.addBinding(windSea, 'follow', { label: 'Sea follows wind' }).on('change', () => { seaFromWind(); edited(); });
  fe.addBinding(ws, 'significantHeight', { min: 0, max: 14, step: 0.1, label: 'Wave Hs (m)' }).on('change', () => { waves.rebuild(); edited(); });
  fe.addBinding(ws, 'directionDeg', { min: 0, max: 360, step: 1, label: 'Waves toward °' }).on('change', () => { waves.rebuild(); edited(); });
  fe.addBinding(ws, 'spreadDeg', { min: 0, max: 90, step: 1, label: 'Spread °' }).on('change', () => { waves.rebuild(); edited(); });
  if (opts.waterClarity) fe.addBinding(opts.waterClarity, 'value', { min: 3, max: 45, step: 1, label: 'Water clarity (m)' }).on('change', edited);

  // ---- Simulation ----
  const fs = pane.addFolder({ title: 'Simulation' });
  fs.addBinding(sim, 'paused', { label: 'Paused (Space)' });
  let tsBinding = fs.addBinding(sim, 'timeScale', { min: 0.1, max: settings.data.physics.maxTimeScale, step: 0.1, label: 'Time scale' });
  let maxTs = settings.data.physics.maxTimeScale;
  settings.onChange((d) => {
    if (d.physics.maxTimeScale === maxTs) return;
    maxTs = d.physics.maxTimeScale;
    sim.timeScale = Math.min(sim.timeScale, maxTs);
    const idx = fs.children.indexOf(tsBinding);
    tsBinding.dispose();
    tsBinding = fs.addBinding(sim, 'timeScale', { min: 0.1, max: maxTs, step: 0.1, label: 'Time scale', index: idx });
  }, false);
  fs.addButton({ title: 'Reset ship' }).on('click', () => { opts.onReset(); tool.flooding = tool.draining = false; pane.refresh(); });
  fs.addButton({ title: 'Start under way: Full Ahead, 22 kn' }).on('click', () => {
    phys.propulsion.setImmediate('FULL_AHEAD');
    phys.setForwardSpeed(22);
  });
  fs.addBinding(stats, 'achievedScale', { readonly: true, label: 'Achieved ×', format: (v: number) => v.toFixed(1) });
  fs.addBinding(stats, 'stepDt', { readonly: true, label: 'Step (s)', format: (v: number) => v.toFixed(3) });
  fs.addBinding(stats, 'stepMs', { readonly: true, label: 'Physics ms/step', format: (v: number) => v.toFixed(2) });
  fs.addBinding(stats, 'oceanMs', { readonly: true, label: 'Ocean ms', format: (v: number) => v.toFixed(2) });
  fs.addBinding(stats, 'renderMs', { readonly: true, label: 'Render submit ms', format: (v: number) => v.toFixed(2) });
  fs.addBinding(stats, 'renderScale', { readonly: true, label: 'Render scale', format: (v: number) => `${Math.round(v * 100)} %` });
  fs.addBinding(stats, 'fps', { readonly: true, label: 'FPS', format: (v: number) => v.toFixed(0) });
  fs.addBinding(stats, 'backend', { readonly: true, label: 'Renderer' });

  // ---- Loading (weights) ----
  const fl = pane.addFolder({ title: 'Loading / weights', expanded: false });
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

  // ---- Debug ----
  const fd = pane.addFolder({ title: 'Debug', expanded: false });
  fd.addBinding(sim, 'showHydroMesh', { label: 'Hydro panels' }).on('change', (ev) => { ship.debugHydroMesh.visible = ev.value; });

  return {
    pane,
    usePreset,
    update() {
      const t = phys.telemetry(sim.simTime);
      Object.assign(m, t);
      m.damage = fmtTime(t.sinceDamage);
      m.founder = fmtTime(t.founderedAt);
      m.sea = `${seaStateLabel(ws.significantHeight)}${ws.significantHeight > 0 ? `, Tp ${waves.peakPeriod().toFixed(1)} s` : ''}`;
      girder.util = t.girderUtil; girder.deck = t.deckStressMPa; girder.keel = t.keelStressMPa;
      girder.where = `${t.hogging ? 'hogging' : 'sagging'} at ${t.girderX.toFixed(0)} m fwd of AP`;
      girder.state = t.freed || t.pieces > 2 ? `Broken — ${t.pieces} pieces` : t.separated ? 'Torn through — double bottom holds' : t.broken ? `Tearing — hinge ${t.hingeDeg.toFixed(1)}°` : t.crackDepth > 0 ? `Cracking — ${t.crackDepth.toFixed(1)} m into the ${t.hogging ? 'deck' : 'bottom'}, bent ${t.plasticDeg.toFixed(1)}°` : t.plasticDeg > 0.05 ? `Yielding — permanent bend ${t.plasticDeg.toFixed(1)}°` : 'Intact';
    },
  };
}
