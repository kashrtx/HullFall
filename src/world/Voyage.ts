import type { ShipStateMsg } from '../sim/ShipState';
import type { ObstacleSpec } from '../sim/Obstacles';
import type { DamageVisual } from '../sim/HullDamage';
import type { Watch1912 } from '../sim/Night1912';
import type { Watch1916 } from '../sim/Morning1916';
import type { Liner } from '../ship/titanic/particulars';

/**
 * The voyage under way, kept between visits, so "Continue" takes up where the chaos left off: which ship and how she was
 * fitted, the world she was in, the time of day, and the whole state of her physics (where she lay and how, her pieces,
 * every hole, dent and seam, the water in each compartment, the strain in her girder, her engines), with the ice and
 * mines about her. Traffic keeps itself (Fleet); the sky and sea are kept with the environment (EnvPresets).
 *
 * Saved every few seconds while she is at sea and when the page is left; cleared by "New voyage".
 * Not kept: wreckage adrift, fallen funnels and other loose parts, and the other ships' damage.
 */
const KEY = 'hullfall.voyage.v1';

export interface SavedVoyage {
  v: 1;
  savedAt: number;
  ship: Liner;
  portsOpen: boolean;
  /** The night of 1912 has a world of its own (open Atlantic, 3,800 m deep). */
  mode: 'sandbox' | '1912' | '1916';
  evacuation?: import('../render/Evacuation').EvacuationSave;
  /** The floating origin's map position: the poses in `state` are relative to it. */
  origin: { x: number; z: number };
  timeOfDay: number;
  dayOfYear: number;
  seabedDepth: number;
  state: Omit<ShipStateMsg, 'type' | 'ack' | 'stepMs' | 'events'> & { simTime: number };
  obstacles: ObstacleSpec[];
  /**
   * The night of 1912 or the morning of 1916 as far as it had got, to go on with or to leave; null: none was on.
   * `cleared`: seconds since she cleared the ice.
   */
  scenario?: { skipped?: boolean; cleared: number | null; night: Watch1912 | null; morning: Watch1916 | null } | null;
  /** How she has been crushed out of shape, and what was torn, holed, scraped and burnt on her, to be seen again. */
  crush?: { at: number[]; by: number[] };
  wounds?: DamageVisual[];
  /** For the menu: a line about how she is. */
  summary: { pieces: number; floodT: number; speedKn: number; sinking: boolean };
}

// JSON has no Infinity or NaN (a girder's strength past its ends is infinite: as null it read back as 0, and she broke
// on loading) and no typed arrays. Both are written as tagged values and read back as they were.
const replacer = (_k: string, v: unknown) => {
  if (typeof v === 'number' && !Number.isFinite(v)) return { $n: String(v) };
  if (ArrayBuffer.isView(v) && !(v instanceof DataView)) return { $a: v.constructor.name, d: Array.from(v as unknown as ArrayLike<number>, (x) => (Number.isFinite(x) ? x : { $n: String(x) })) };
  return v;
};
const TYPED: Record<string, new (a: number[]) => ArrayLike<number>> = { Float64Array, Float32Array, Uint8Array, Uint16Array, Int32Array, Uint32Array };
const reviver = (_k: string, v: unknown) => {
  if (v && typeof v === 'object') {
    const o = v as { $n?: string; $a?: string; d?: unknown[] };
    if (typeof o.$n === 'string' && Object.keys(o).length === 1) return Number(o.$n);
    if (typeof o.$a === 'string' && Array.isArray(o.d)) return new (TYPED[o.$a] ?? Float64Array)(o.d.map((x) => (typeof x === 'number' ? x : Number((x as { $n: string }).$n))));
  }
  return v;
};

export function saveVoyage(v: SavedVoyage): boolean {
  try { localStorage.setItem(KEY, JSON.stringify(v, replacer)); return true; } catch { return false; }
}

export function loadVoyage(): SavedVoyage | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const v = JSON.parse(raw, reviver) as SavedVoyage;
    return v && v.v === 1 && v.state?.segs?.length ? v : null;
  } catch { return null; }
}

export function clearVoyage() {
  try { localStorage.removeItem(KEY); } catch { /* storage unavailable */ }
}

/** "Saved 3 minutes ago" and the like. */
export function savedAgo(at: number): string {
  const s = Math.max(0, (Date.now() - at) / 1000);
  if (s < 90) return 'just now';
  const m = s / 60;
  if (m < 90) return `${Math.round(m)} minutes ago`;
  const h = m / 60;
  if (h < 36) return `${Math.round(h)} hours ago`;
  return `${Math.round(h / 24)} days ago`;
}
