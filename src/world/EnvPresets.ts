import { defaultEnv, night1912, type EnvSettings } from './Environment';
import { defaultSeaState, type SeaState } from './Waves';

/**
 * Weather and sea presets, and keeping the environment between visits (localStorage).
 *
 * Sea heights follow the WMO sea-state code (Hs) with winds that would raise them (Beaufort); a
 * preset leaves the time of day alone (except the night of 1912) so you can have a storm at noon
 * or at midnight.
 */
export interface EnvPreset {
  label: string;
  env: Partial<EnvSettings>;
  sea: Partial<SeaState>;
  /** Water clarity (m) underwater: churned and murky in heavy weather. */
  clarity?: number;
}

export const ENV_PRESETS: Record<string, EnvPreset> = {
  glassy: {
    label: 'Very still water (glassy)',
    env: { windSpeed: 0.3, haze: 0.08, visibilityKm: 35, cloudCover: 0.05, rain: 0 },
    sea: { significantHeight: 0, spreadDeg: 20 },
    clarity: 30,
  },
  calm: {
    label: 'Calm (rippled)',
    env: { windSpeed: 2.5, haze: 0.15, visibilityKm: 28, cloudCover: 0.15, rain: 0 },
    sea: { significantHeight: 0.25, spreadDeg: 30 },
    clarity: 26,
  },
  slight: {
    label: 'A little wavy (slight)',
    env: { windSpeed: 5.5, haze: 0.22, visibilityKm: 20, cloudCover: 0.3, rain: 0 },
    sea: { significantHeight: 0.9, spreadDeg: 35 },
    clarity: 22,
  },
  moderate: {
    label: 'Moderate',
    env: { windSpeed: 9, haze: 0.3, visibilityKm: 15, cloudCover: 0.45, rain: 0 },
    sea: { significantHeight: 1.9, spreadDeg: 35 },
    clarity: 18,
  },
  rough: {
    label: 'Rough',
    env: { windSpeed: 14, haze: 0.45, visibilityKm: 9, cloudCover: 0.75, rain: 0.25 },
    sea: { significantHeight: 3.4, spreadDeg: 30 },
    clarity: 13,
  },
  stormy: {
    label: 'Stormy',
    env: { windSpeed: 22, haze: 0.65, visibilityKm: 4, cloudCover: 0.95, rain: 0.7 },
    sea: { significantHeight: 7, spreadDeg: 25 },
    clarity: 8,
  },
  hurricane: {
    label: 'Hurricane',
    env: { windSpeed: 33, haze: 0.85, visibilityKm: 1.5, cloudCover: 1, rain: 1 },
    sea: { significantHeight: 12.5, spreadDeg: 20 },
    clarity: 5,
  },
  fog: {
    label: 'Fog bank (calm)',
    env: { windSpeed: 1.5, haze: 0.95, visibilityKm: 0.5, cloudCover: 0.85, rain: 0 },
    sea: { significantHeight: 0.3, spreadDeg: 30 },
    clarity: 20,
  },
  night1912: {
    label: 'Night of 14 April 1912 (flat calm, 23:40)',
    env: night1912,
    sea: { significantHeight: 0 },
    clarity: 30,
  },
};

/** Sea direction for a wind blowing from `fromDeg`: the waves run downwind. */
export const seaToward = (fromDeg: number) => (fromDeg + 180) % 360;

export interface StoredEnv {
  env: EnvSettings;
  sea: SeaState;
  clarity?: number;
  seaFollowsWind?: boolean;
  preset?: string;
}

const KEY = 'titanic-sim.environment.v1';

export function loadEnv(): { env: EnvSettings; sea: SeaState; clarity?: number; seaFollowsWind: boolean; preset: string } {
  let s: Partial<StoredEnv> | null = null;
  try { s = JSON.parse(localStorage.getItem(KEY) ?? 'null'); } catch { s = null; }
  const num = (o: Record<string, unknown> | undefined) => Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => typeof v === 'number' && Number.isFinite(v)));
  // (Kept from before there was a moon: the night of 1912 stays without one.)
  const old = s?.preset === 'night1912' ? { moonPhase: 0.91 } : {};
  return {
    env: { ...defaultEnv, ...old, ...num(s?.env as unknown as Record<string, unknown>) },
    sea: { ...defaultSeaState, ...num(s?.sea as unknown as Record<string, unknown>) },
    clarity: typeof s?.clarity === 'number' ? s.clarity : undefined,
    seaFollowsWind: !!s?.seaFollowsWind,
    preset: typeof s?.preset === 'string' && (s.preset in ENV_PRESETS || s.preset === 'custom') ? s.preset : 'custom',
  };
}

export function saveEnv(data: StoredEnv) {
  try { localStorage.setItem(KEY, JSON.stringify(data)); } catch { /* storage unavailable */ }
}

export function clearStoredEnv() {
  try { localStorage.removeItem(KEY); } catch { /* storage unavailable */ }
}
