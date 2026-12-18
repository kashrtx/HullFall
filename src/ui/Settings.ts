/**
 * User settings, persisted in localStorage. Every module reads from `settings.data` and subscribes
 * with `settings.onChange` to react live.
 */
import { DEFAULT_TERRAIN, type TerrainSettings } from '../world/Terrain';

export type Action =
  | 'bothAhead' | 'bothAstern' | 'portAhead' | 'portAstern' | 'stbdAhead' | 'stbdAstern'
  | 'helmPort' | 'helmStbd' | 'helmCentre' | 'whistle'
  | 'camera' | 'cycleShip' | 'freeCamera' | 'watchBow' | 'watchStern' | 'wreckGuide' | 'realDark' | 'cutaway' | 'pause' | 'hideAll' | 'toggleBridge' | 'toggleMetrics' | 'toggleHints' | 'wtDoors'
  | 'tool0' | 'tool1' | 'tool2' | 'tool3' | 'tool4' | 'tool5' | 'tool6' | 'tool7' | 'tool8' | 'tool9'
  | 'camForward' | 'camBack' | 'camLeft' | 'camRight' | 'camUp' | 'camDown';

export const ACTION_LABELS: Record<Action, string> = {
  bothAhead: 'Both telegraphs — one notch ahead',
  bothAstern: 'Both telegraphs — one notch astern',
  portAhead: 'Port telegraph — ahead',
  portAstern: 'Port telegraph — astern',
  stbdAhead: 'Starboard telegraph — ahead',
  stbdAstern: 'Starboard telegraph — astern',
  helmPort: 'Wheel — bow to port (hold)',
  helmStbd: 'Wheel — bow to starboard (hold)',
  helmCentre: 'Wheel — midships',
  whistle: 'Whistle (hold)',
  camera: 'Cycle camera',
  cycleShip: 'Camera on the next ship (Shift: the one before)',
  freeCamera: 'Free camera on / off (WASD flies while it is on)',
  watchBow: 'Go to the bow',
  watchStern: 'Go to the stern',
  wreckGuide: 'Show / hide the wreck outlines and paths',
  realDark: 'Under water: real darkness on / off (until you surface)',
  cutaway: 'Cutaway view',
  pause: 'Pause',
  hideAll: 'Hide / show all panels',
  toggleBridge: 'Show / hide bridge controls',
  toggleMetrics: 'Show / hide metrics',
  toggleHints: 'Show / hide the key guide',
  wtDoors: 'Watertight doors switch',
  tool0: 'Tool: none (camera)',
  tool1: 'Tool: hammer',
  tool2: 'Tool: slicer',
  tool3: 'Tool: explosion',
  tool4: 'Tool: ice',
  tool5: 'Tool: flood',
  tool6: 'Tool: drain',
  tool7: 'Tool: pull',
  tool8: 'Tool: throw',
  tool9: 'Tool: place icebergs and mines',
  camForward: 'Camera — forward / zoom in (also Shift+W)',
  camBack: 'Camera — back / zoom out (also Shift+S)',
  camLeft: 'Camera — left / orbit left (also Shift+A)',
  camRight: 'Camera — right / orbit right (also Shift+D)',
  camUp: 'Camera — up / tilt (also Shift+E)',
  camDown: 'Camera — down / tilt (also Shift+Q)',
};

export type GraphicsPreset = 'low' | 'medium' | 'high' | 'ultra';

export interface SettingsData {
  audio: {
    master: number; engines: number; water: number; collisions: number; horns: number;
    ambience: number; people: number; ui: number; music: number; muteWhenHidden: boolean;
  };
  graphics: { preset: GraphicsPreset; pixelRatio: number; shadows: boolean; particles: number; stars: boolean; shadowRes: number; oceanDetail: number; reflections: number; postFx: 'off' | 'fast' | 'full'; adaptiveRes: boolean; targetFps: number; underwaterView: 'clear' | 'realistic';
    /** 'simulated': the water moves by itself (High and Ultra). 'drawn': the lighter drawn effects (Low and Medium). */
    water: 'drawn' | 'simulated';
    /** Ambient occlusion: soft shade where surfaces meet (under boats, in corners, at the waterline). */
    ao: boolean;
    /** The camera's lens: focus, film grading and grain. */
    lens: boolean;
    motionBlur: boolean;
    /** The picture's look, a film's grade and its flaws (needs post-processing), and how much of it, 0…1. */
    look: 'natural' | 'cinematic' | 'widescreen' | 'noir1912' | 'vintage';
    lookStrength: number;
    /** FSR 1: the share of the resolution drawn and scaled up from. 'auto': all of it, less only as dynamic resolution needs. */
    upscale: 'off' | 'auto' | 'quality' | 'balanced' | 'performance';
    /** Not a setting: saved since Ultra's dynamic resolution became off by default (older saves are given that once). */
    ultraFixedRes: boolean;
    /** How much lighter than true the night is shown, 0…1. */
    nightBrightness: number };
  physics: { instantEngines: boolean; helmOrders: 'modern' | 'tiller1912'; maxTimeScale: number;
    /** Other ships that sail the sea on their own, in a normal voyage (not a scenario): none, a few, busy, or the sisters sailing with you. */
    shipsAtSea: 'off' | 'few' | 'busy' | 'convoy' };
  /** The sea floor and the land. `keepMap`: the same place every visit; off: a new one each time. */
  world: TerrainSettings & { keepMap: boolean };
  controls: Record<Action, string>;
  interface: { showBridge: boolean; showMetrics: boolean; showPanel: boolean; wreckGuide: boolean; underwaterNote: boolean; units: 'nautical' | 'metric' | 'imperial'; showHints: boolean;
    /** Pause the whole game while the window or tab is out of focus, and carry on when it is back. */
    pauseWhenAway: boolean };
  accessibility: { subtitles: boolean; reduceMotion: boolean; uiScale: number };
  camera: { fov: number; sensitivity: number };
}

export const DEFAULT_SETTINGS: SettingsData = {
  audio: { master: 0.8, engines: 1, water: 0.9, collisions: 1, horns: 0.9, ambience: 0.7, people: 1, ui: 0.6, music: 0.7, muteWhenHidden: true },
  graphics: { preset: 'high', pixelRatio: 2, shadows: true, particles: 1, stars: true, shadowRes: 4096, oceanDetail: 384, reflections: 0.5, postFx: 'full', adaptiveRes: true, targetFps: 0, underwaterView: 'clear', water: 'simulated', ao: true, lens: true, motionBlur: false, look: 'natural', lookStrength: 1, upscale: 'quality', ultraFixedRes: true, nightBrightness: 0 },
  physics: { instantEngines: false, helmOrders: 'modern', maxTimeScale: 60, shipsAtSea: 'off' },
  world: { ...DEFAULT_TERRAIN, keepMap: true },
  controls: {
    bothAhead: 'KeyW', bothAstern: 'KeyS', portAhead: 'KeyR', portAstern: 'KeyF', stbdAhead: 'KeyT', stbdAstern: 'KeyG',
    helmPort: 'KeyA', helmStbd: 'KeyD', helmCentre: 'KeyC', whistle: 'KeyB',
    camera: 'KeyV', cycleShip: 'Tab', freeCamera: 'KeyZ', watchBow: 'BracketLeft', watchStern: 'BracketRight', wreckGuide: 'KeyN', realDark: 'KeyL', cutaway: 'KeyX', pause: 'Space', hideAll: 'KeyH', toggleBridge: 'KeyU', toggleMetrics: 'KeyM', toggleHints: 'KeyK', wtDoors: 'KeyY',
    tool0: 'Digit0', tool1: 'Digit1', tool2: 'Digit2', tool3: 'Digit3', tool4: 'Digit4', tool5: 'Digit5', tool6: 'Digit6', tool7: 'Digit7', tool8: 'Digit8', tool9: 'Digit9',
    camForward: 'ArrowUp', camBack: 'ArrowDown', camLeft: 'ArrowLeft', camRight: 'ArrowRight', camUp: 'PageUp', camDown: 'PageDown',
  },
  interface: { showBridge: true, showMetrics: true, showPanel: true, wreckGuide: true, underwaterNote: true, units: 'nautical', showHints: true, pauseWhenAway: true },
  accessibility: { subtitles: false, reduceMotion: false, uiScale: 1 },
  camera: { fov: 42, sensitivity: 1 },
};

export const GRAPHICS_PRESETS: Record<GraphicsPreset, Partial<SettingsData['graphics']>> = {
  low: { pixelRatio: 1, shadows: false, particles: 0.35, shadowRes: 1024, oceanDetail: 192, reflections: 0, postFx: 'off', ao: false, lens: false, upscale: 'off', adaptiveRes: true, water: 'drawn' },
  medium: { pixelRatio: 1.5, shadows: true, particles: 0.65, shadowRes: 2048, oceanDetail: 256, reflections: 0.35, postFx: 'fast', ao: false, lens: false, upscale: 'auto', adaptiveRes: true, water: 'drawn' },
  high: { pixelRatio: 2, shadows: true, particles: 1, shadowRes: 4096, oceanDetail: 384, reflections: 0.5, postFx: 'full', ao: true, lens: true, upscale: 'quality', adaptiveRes: true, water: 'simulated' },
  // Dedicated GPUs (e.g. RTX 3060): full-resolution rendering, never lowered unless asked, 8k shadows, densest ocean mesh.
  ultra: { pixelRatio: 2, shadows: true, particles: 1.5, shadowRes: 8192, oceanDetail: 512, reflections: 0.75, postFx: 'full', ao: true, lens: true, upscale: 'auto', adaptiveRes: false, water: 'simulated' },
};

/** Set everything a preset decides (commit() afterwards). */
export function applyPreset(p: GraphicsPreset): void {
  Object.assign(settings.data.graphics, GRAPHICS_PRESETS[p], { preset: p });
}

const KEY = 'sinking-ship-sandbox.settings.v1';

function merge<T>(base: T, over: unknown): T {
  if (typeof base !== 'object' || base === null || typeof over !== 'object' || over === null) {
    return (over === undefined || over === null || typeof over !== typeof base ? base : over) as T;
  }
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const k of Object.keys(out)) out[k] = merge(out[k], (over as Record<string, unknown>)[k]);
  return out as T;
}

/** Allowed values for every enumerated setting, and [min, max] for every numeric one. */
const ENUMS: { [G in keyof SettingsData]?: Partial<Record<keyof SettingsData[G], readonly (string | number)[]>> } = {
  graphics: { preset: ['low', 'medium', 'high', 'ultra'], shadowRes: [1024, 2048, 4096, 8192], oceanDetail: [192, 256, 384, 512], reflections: [0, 0.35, 0.5, 0.75], postFx: ['off', 'fast', 'full'], targetFps: [0, 30, 60, 90, 120, 144, 165, 240], underwaterView: ['clear', 'realistic'], look: ['natural', 'cinematic', 'widescreen', 'noir1912', 'vintage'], water: ['drawn', 'simulated'], upscale: ['off', 'auto', 'quality', 'balanced', 'performance'] },
  physics: { helmOrders: ['modern', 'tiller1912'], shipsAtSea: ['off', 'few', 'busy', 'convoy'] },
  world: { kind: ['flat', 'dunes', 'hills', 'ridges', 'canyon', 'seamounts'], land: ['off', 'islands', 'coast', 'strait'] },
  interface: { units: ['nautical', 'metric', 'imperial'] },
};
const RANGES: { [G in keyof SettingsData]?: Partial<Record<keyof SettingsData[G], [number, number]>> } = {
  audio: { master: [0, 1], engines: [0, 1.5], water: [0, 1.5], collisions: [0, 1.5], horns: [0, 1.5], ambience: [0, 1.5], people: [0, 1.5], ui: [0, 1.5], music: [0, 1] },
  graphics: { pixelRatio: [0.5, 2], particles: [0.1, 1.5], nightBrightness: [0, 1], lookStrength: [0, 1] },
  physics: { maxTimeScale: [1, 60] },
  world: { relief: [0, 1], roughness: [0, 1], detail: [0, 1], scale: [250, 3000], landBearing: [0, 359], landDistance: [700, 8000], landHeight: [15, 600], seed: [1, 999999] },
  accessibility: { uiScale: [0.7, 1.5] },
  camera: { fov: [25, 90], sensitivity: [0.2, 3] },
};

/**
 * Repairs stored settings in place: out-of-range numbers are clamped, unknown enum values and
 * key bindings that collide with an earlier action fall back to their defaults (or to unbound).
 */
function validate(d: SettingsData): SettingsData {
  for (const g of Object.keys(ENUMS) as (keyof SettingsData)[]) {
    const obj = d[g] as unknown as Record<string, unknown>, def = DEFAULT_SETTINGS[g] as unknown as Record<string, unknown>;
    for (const [k, allowed] of Object.entries(ENUMS[g] ?? {}) as [string, readonly unknown[]][]) {
      // Older versions stored some numeric choices as strings.
      if (typeof def[k] === 'number' && typeof obj[k] === 'string') obj[k] = Number(obj[k]);
      if (!allowed.includes(obj[k])) obj[k] = def[k];
    }
  }
  for (const g of Object.keys(RANGES) as (keyof SettingsData)[]) {
    const obj = d[g] as unknown as Record<string, number>, def = DEFAULT_SETTINGS[g] as unknown as Record<string, number>;
    for (const [k, [lo, hi]] of Object.entries(RANGES[g] ?? {}) as [string, [number, number]][]) {
      obj[k] = Number.isFinite(obj[k]) ? Math.min(hi, Math.max(lo, obj[k])) : def[k];
    }
  }
  const used = new Set<string>(['Escape']);
  for (const a of Object.keys(d.controls) as Action[]) {
    const c = d.controls[a];
    if (!c) continue;
    if (used.has(c)) {
      const def = DEFAULT_SETTINGS.controls[a];
      d.controls[a] = used.has(def) ? '' : def;
    }
    if (d.controls[a]) used.add(d.controls[a]);
  }
  return d;
}

/** The preset for a first visit: what a machine like this can be expected to run smoothly. Changed in Settings, or by hand. */
export function firstPreset(): GraphicsPreset {
  if (typeof navigator === 'undefined' || typeof matchMedia === 'undefined') return DEFAULT_SETTINGS.graphics.preset;
  const n = navigator as Navigator & { deviceMemory?: number; gpu?: unknown };
  if (matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820) return 'low';
  if (!n.gpu || (n.hardwareConcurrency ?? 8) <= 4 || (n.deviceMemory ?? 8) <= 4) return 'medium';
  return 'high';
}

class SettingsStore {
  data: SettingsData;
  private listeners: ((d: SettingsData) => void)[] = [];

  constructor() {
    let stored: unknown;
    try { stored = JSON.parse(localStorage.getItem(KEY) ?? 'null'); } catch { stored = null; }
    this.data = validate(merge(structuredClone(DEFAULT_SETTINGS), stored));
    if (!stored) Object.assign(this.data.graphics, { preset: firstPreset() }, GRAPHICS_PRESETS[firstPreset()]);
    // Settings saved before post-processing existed: take it from the saved preset.
    const g = (stored as { graphics?: Record<string, unknown> } | null)?.graphics;
    if (!this.data.world.keepMap) this.data.world.seed = 1 + Math.floor(Math.random() * 99998);
    if (g && g.postFx === undefined) this.data.graphics.postFx = GRAPHICS_PRESETS[this.data.graphics.preset].postFx ?? 'full';
    if (g && g.water === undefined) this.data.graphics.water = GRAPHICS_PRESETS[this.data.graphics.preset].water ?? 'drawn';
    if (g && g.lens === undefined) this.data.graphics.lens = GRAPHICS_PRESETS[this.data.graphics.preset].lens ?? false;
    if (g && g.upscale === undefined) this.data.graphics.upscale = GRAPHICS_PRESETS[this.data.graphics.preset].upscale ?? 'off';
    if (g && g.ao === undefined) this.data.graphics.ao = GRAPHICS_PRESETS[this.data.graphics.preset].ao ?? false;
    if (g && g.ultraFixedRes === undefined && this.data.graphics.preset === 'ultra') this.data.graphics.adaptiveRes = false;
  }

  onChange(fn: (d: SettingsData) => void, fireNow = true) {
    this.listeners.push(fn);
    if (fireNow) fn(this.data);
  }

  /** Call after mutating `data`. */
  commit() {
    try { localStorage.setItem(KEY, JSON.stringify(this.data)); } catch { /* storage unavailable */ }
    for (const fn of this.listeners) fn(this.data);
  }

  reset() {
    // (The sandbox panel is bound to this very object.)
    const world = this.data.world;
    this.data = structuredClone(DEFAULT_SETTINGS);
    this.data.world = Object.assign(world, this.data.world);
    this.commit();
  }

  /** Which action, if any, a key code is bound to. */
  actionFor(code: string): Action | null {
    if (!code) return null;
    for (const [a, c] of Object.entries(this.data.controls)) if (c === code) return a as Action;
    return null;
  }
}

export const settings = new SettingsStore();

/** Readable key name for a KeyboardEvent.code. */
export function keyLabel(code: string) {
  if (!code) return '—';
  if (code === 'BracketLeft') return '[';
  if (code === 'BracketRight') return ']';
  return code.replace(/^Key/, '').replace(/^Digit/, '').replace(/^Numpad/, 'Num ').replace(/^Arrow/, 'Arrow ');
}

/** Key label for an action under the current bindings. */
export function keyFor(a: Action) {
  return keyLabel(settings.data.controls[a]);
}

/**
 * True when a key event should go to the focused control instead of the game: text fields and
 * editable content. Checkboxes, sliders, dropdowns and buttons don't block the game's keys.
 */
export function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.isContentEditable || el.tagName === 'TEXTAREA') return true;
  if (el.tagName !== 'INPUT') return false;
  const type = (el as HTMLInputElement).type;
  return ['text', 'number', 'search', 'email', 'password', 'url', 'tel'].includes(type);
}
