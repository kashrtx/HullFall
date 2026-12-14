import * as THREE from 'three/webgpu';
import type { ParametricHull } from '../../ship/HullForm';
import type { BulkheadGeom, CompartmentGeom } from '../../sim/Compartments';
import { deckY } from '../../sim/Compartments';
import type { ShipMaterials } from './ShipMaterials';
import { GeoBuilder } from './GeoBuilder';

/**
 * Simplified interior so the hull reads as a ship of enclosed spaces, not an empty shell:
 *  - the watertight bulkheads A–P up to the deck each reaches [BWC], drawn as a pair of plates
 *    either side of the frame (so both halves show a wall when she breaks at a bulkhead);
 *  - the tank top and the decks (orlop, G, F, E, D, C) between the shell plating, following the sheer.
 *    Boiler and engine rooms are open spaces from the tank top up to E deck, so the lower decks stop there.
 * Deck heights partly estimated — see ship/titanic/subdivision.ts.
 */
export function buildInterior(hull: ParametricHull, comps: CompartmentGeom[], bulkheads: BulkheadGeom[], mats: ShipMaterials): THREE.Group {
  const b = new GeoBuilder();
  const inset = 0.985; // just inside the shell plating
  const xMin = -hull.counterLength + 0.5, xMax = hull.LBP - 0.5;
  const machinery = comps.filter((c) => /Boiler|engine|Turbine/i.test(c.name)).map((c) => [c.xAft, c.xFwd] as const);
  const inMachinery = (x: number) => machinery.some(([a, f]) => x > a && x < f);

  type DeckKey = 'tankTop' | 'orlop' | 'G' | 'F' | 'E' | 'D' | 'C';
  const decks: { key: DeckKey; low: boolean }[] = [
    { key: 'tankTop', low: false }, { key: 'orlop', low: true }, { key: 'G', low: true }, { key: 'F', low: true },
    { key: 'E', low: false }, { key: 'D', low: false }, { key: 'C', low: false },
  ];
  const step = 2.5;
  for (const d of decks) {
    const pos: number[] = [];
    // Fine steps through the stern, where the counter curves fast: a coarse plate would poke out of it.
    for (let x = xMin; x < xMax; x += x < 20 ? 0.4 : step) {
      const x2 = Math.min(xMax, x + (x < 20 ? 0.4 : step));
      if (d.low && (inMachinery(x + step / 2))) continue;
      const y1 = deckY(hull, d.key, x), y2 = deckY(hull, d.key, x2);
      // Stop below the visible top of the hull side (open well decks etc. are drawn by the exterior).
      if (y1 > hull.top(x) - 0.3 || y2 > hull.top(x2) - 0.3) continue;
      const h1 = hull.halfBreadth(x, y1) * inset, h2 = hull.halfBreadth(x2, y2) * inset;
      if (h1 < 0.3 || h2 < 0.3) continue;   // both edges inside the shell
      if (x < 4.7 && Math.min(y1, y2) < 6.9) continue;   // not across the opening the centre screw turns in
      pos.push(x, y1, -h1, x, y1, h1, x2, y2, -h2, x2, y2, -h2, x, y1, h1, x2, y2, h2);
    }
    if (!pos.length) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    b.add('interiorDeck', g);
  }

  for (const bh of bulkheads) {
    const R = 14;
    for (const off of [-0.08, 0.08]) {
      const x = bh.x + off;
      const y0 = hull.bottom(x) + 0.05, y1 = Math.min(bh.topY, hull.top(x) - 0.05);
      const ring: [number, number][] = [];
      for (let k = 0; k <= R; k++) { const y = y0 + ((y1 - y0) * k) / R; ring.push([y, hull.halfBreadth(x, y) * inset]); }
      for (let k = R; k >= 0; k--) { const y = y0 + ((y1 - y0) * k) / R; ring.push([y, -hull.halfBreadth(x, y) * inset]); }
      const cy = (y0 + y1) / 2;
      const pos: number[] = [];
      for (let k = 0; k < ring.length; k++) {
        const [ya, za] = ring[k], [yb, zb] = ring[(k + 1) % ring.length];
        pos.push(x, cy, 0, x, ya, za, x, yb, zb);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.computeVertexNormals();
      b.add('interior', g);
    }
  }
  const group = b.build(mats as unknown as Record<string, THREE.Material>, { castShadow: new Set() });
  group.name = 'interior';
  return group;
}
