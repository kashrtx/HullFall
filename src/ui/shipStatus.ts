import type { ShipEntity } from '../ship/ShipEntity';
import type { ShipTelemetry } from '../ship/ShipPhysics';

/** `level`: healthy, hurt but holding, or lost. */
export interface ShipStatus { text: string; level: 'ok' | 'held' | 'lost' }

/** Share of her girder's strength her loads may take before it is any strain on her: her own weight in still water takes a third, and past 0.8 the panel warns. */
export const STRAINED = 0.8;

const about = (s: number) => {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h} h ${String(m).padStart(2, '0')} min` : `${Math.max(1, m)} min`;
};

/** How she is, in a few words: the one rule for the panel and the card (what founders is what the sum says: sim/Prognosis). */
export function shipStatus(ship: ShipEntity, t: ShipTelemetry, simTime: number): ShipStatus {
  if (t.foundered) return { text: 'Foundered', level: 'lost' };
  if (t.beached) return { text: 'Beached · wrecked', level: 'lost' };
  if (t.broken) return { text: `Broken in ${t.pieces > 2 ? `${t.pieces} pieces` : 'two'}`, level: 'lost' };
  const v = ship.phys.verdict;
  if (v && !v.floats) return { text: `Sinking · ${about(Math.max(0, v.at + v.secs - simTime))}`, level: 'lost' };
  if (t.sinceDamage !== null && (t.floodT > 1 || t.inflowTps > 0.05)) {
    return v ? { text: 'Holding · will float', level: 'held' } : { text: 'Taking water · assessing', level: 'held' };
  }
  const hurt = ship.crumple.crumpled || t.sinceDamage !== null || t.crackDepth > 0 || t.plasticDeg > 0.05
    || ship.screws().some((w) => w.share <= 0.5) || ship.funnels.standing('funnel').up < ship.funnels.standing('funnel').n;
  if (hurt) return { text: 'Holding after damage', level: 'held' };
  return t.girderUtil > STRAINED ? { text: 'Under strain', level: 'held' } : { text: 'Healthy', level: 'ok' };
}
