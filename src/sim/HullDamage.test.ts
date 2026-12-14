import { beforeAll, describe, expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { G, v3 } from '../core/math';
import { ShipPhysics } from '../ship/ShipPhysics';
import { titanic } from '../ship/titanic/particulars';
import { stillWater } from './Hydrostatics';
import { DEFAULT_ICE_ENERGY_PER_M } from './HullDamage';

let ship: ShipPhysics;
let world: RAPIER.World;

beforeAll(async () => {
  await RAPIER.init();
  world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  ship = new ShipPhysics(titanic, world, { renderMeshes: false });
});

const fresh = () => { ship.reset(); return ship.damage; };
const at = (x: number, y: number, side = 1) => ship.damage.surfacePoint(x, y, side);

describe('hull damage', () => {
  it('grids the shell into plate-sized cells mapped to the right compartments', () => {
    const d = fresh();
    expect(d.cells.length).toBe(2 * d.nx * d.ny);
    // Plates ≈ 9.1 m long at most, broken at every bulkhead: no cell straddles two compartments.
    for (const c of d.cells) {
      expect(c.x1 - c.x0).toBeLessThan(9.2 + 1.5);
      const k0 = d.compartmentAt(c.x0 + 0.01), k1 = d.compartmentAt(c.x1 - 0.01);
      expect(k0).toBe(k1);
    }
    for (const c of ship.compartments) {
      const cell = d.cellAt((c.xAft + c.xFwd) / 2, 3, 1)!;
      expect(ship.compartments[cell.compartment].name).toBe(c.name);
    }
    // Wrought-iron rivets in the end fifths, steel amidships.
    expect(d.cellAt(10, 3, 1)!.wroughtRivets).toBe(true);
    expect(d.cellAt(130, 3, 1)!.wroughtRivets).toBe(false);
  });

  it('a tear right on a bulkhead floods both compartments and lets water through the bulkhead', () => {
    const d = fresh();
    const bh = ship.flooding.bulkheads.find((b) => b.x > 60 && b.x < 200)!;
    d.impact(at(bh.x, 4), 4e7, 1.0, 0);
    const comps = new Set(ship.flooding.openings.filter((o) => o.kind === 'breach').map((o) => o.compartment));
    expect(comps.size).toBeGreaterThanOrEqual(2);
    const rupture = ship.flooding.doors.find((dr) => dr.rupture);
    expect(rupture?.bulkhead).toBe(bh.letter);
    expect(rupture!.area).toBeGreaterThan(0);
    // A repair takes the tears away again.
    ship.repairHull();
    expect(ship.flooding.doors.some((dr) => dr.rupture)).toBe(false);
  });

  it('a slit cut across a bulkhead opens both compartments and the bulkhead', () => {
    const d = fresh();
    const bh = ship.flooding.bulkheads.find((b) => b.x > 60 && b.x < 200)!;
    d.cut(at(bh.x - 3, 5), at(bh.x + 3, 5), 0.05, 0);
    const comps = new Set(ship.flooding.openings.filter((o) => o.kind === 'breach').map((o) => o.compartment));
    expect(comps.size).toBe(2);
    expect(ship.flooding.doors.some((dr) => dr.rupture && dr.bulkhead === bh.letter)).toBe(true);
  });

  it('a slit cut down the side severs the plating however narrow it is', () => {
    const d = fresh();
    d.cut(at(120, 2), at(120, 14), 0.01, 0);
    const cut = d.cells.filter((c) => c.cutY > 0);
    expect(cut.length).toBeGreaterThan(3);
    expect(cut.reduce((a, c) => a + c.cutY, 0)).toBeGreaterThan(10);
  });

  it('a big charge on the deck blows a hole through it and buckles it', () => {
    const d = fresh();
    const r = d.explodeTop(v3(120, ship.hull.top(120), 0), 1000, 0);
    expect(r.holeRadius).toBeGreaterThan(2);
    expect(d.deckHits.length).toBe(1);
    expect(d.deckHits[0].loss).toBeGreaterThan(0.2);
    expect(ship.flooding.openings.some((o) => o.label.startsWith('Deck blown open'))).toBe(true);
  });

  it('a moderate blow dents without leaking; a heavy one tears the plate', () => {
    const d = fresh();
    const r1 = d.impact(at(130, 6), 2e5, 0.5, 0);
    expect(r1.dent).toBeGreaterThan(0.05);
    expect(r1.leakAdded).toBe(0);
    const r2 = d.impact(at(100, 6), 2e7, 0.5, 0);
    expect(r2.tore).toBe(true);
    expect(r2.leakAdded).toBeGreaterThan(0.3);
    expect(ship.flooding.openings.filter((o) => o.kind === 'breach').length).toBeGreaterThan(0);
  });

  it('repeated blows accumulate until the seams spring', () => {
    const d = fresh();
    let leaked = 0, hits = 0;
    while (leaked === 0 && hits < 40) { leaked += d.impact(at(130, 6), 2e5, 0.5, 0).leakAdded; hits++; }
    expect(hits).toBeGreaterThan(1);
    expect(leaked).toBeGreaterThan(0);
  });

  it('wrought-iron ends leak at lower strain than the steel-riveted middle', () => {
    const d = fresh();
    const mid = d.impact(at(130, 6), 4e5, 0.5, 0).leakAdded;
    const end = d.impact(at(240, 6), 4e5, 0.5, 0).leakAdded;
    expect(end).toBeGreaterThan(mid);
  });

  it('ice rubbing along the 1912 path opens ≈ the calibrated 0.75 m² over several compartments', () => {
    const d = fresh();
    const y = 4, x0 = 256, x1 = 180;
    let prev = at(x0, y);
    for (let x = x0 - 1; x >= x1; x -= 1) { const p = at(x, y); d.rub(prev, p, DEFAULT_ICE_ENERGY_PER_M, 0.6, 0); prev = p; }
    const area = d.totalLeakArea();
    const comps = new Set(d.cells.filter((c) => d.leakArea(c) > 0).map((c) => c.compartment));
    console.log(`ice rub 76 m: ${area.toFixed(2)} m² over ${comps.size} compartments`);
    expect(area).toBeGreaterThan(0.4);
    expect(area).toBeLessThan(1.3);
    expect(comps.size).toBeGreaterThanOrEqual(4);
    expect(d.cells.every((c) => c.holeArea === 0)).toBe(true); // seams, not holes
  });

  it('a 200 kg contact charge below the waterline blows a torpedo-sized hole', () => {
    const d = fresh();
    const r = d.explode(at(120, 4), 200, 0, true, 0);
    console.log(`200 kg underwater: hole Ø ${(2 * r.holeRadius).toFixed(1)} m, leak ${d.totalLeakArea().toFixed(1)} m²`);
    expect(2 * r.holeRadius).toBeGreaterThan(4);
    expect(2 * r.holeRadius).toBeLessThan(10);
    expect(d.totalLeakArea()).toBeGreaterThan(15);
    // Standoff weakens it.
    const d2 = fresh();
    const r2 = d2.explode(at(120, 4), 200, 5, true, 0);
    expect(r2.holeRadius).toBeLessThan(r.holeRadius);
  });

  it('the slicer cuts a slit of length × width', () => {
    const d = fresh();
    const a = d.cut(at(100, 3), at(110, 3), 0.05, 0);
    expect(a).toBeCloseTo(0.5, 2);
  });

  it('breaches from damage drive flooding, and reset repairs everything', () => {
    const d = fresh();
    d.explode(at(200, 3), 100, 0, true, 0);
    let t = 0;
    for (; t < 60; t += 0.25) { ship.preStep(0.25, stillWater, t); world.step(); }
    expect(ship.flooding.totalWater).toBeGreaterThan(100);
    ship.reset();
    expect(d.totalLeakArea()).toBe(0);
    expect(ship.flooding.openings.filter((o) => o.kind === 'breach').length).toBe(0);
  });

  it('a pull beyond the plate\'s tear-out strength rips the plate out', () => {
    fresh();
    const local = at(130, 15);
    const cap = ship.damage.pullCapacity(local);
    expect(cap).toBeGreaterThan(10e6);
    let torn = false;
    ship.onPullTear = () => { torn = true; };
    ship.addPull(local, v3(130 - titanic.lengthBP / 2, 200, 300), cap * 2, false);   // no clamp: the plating is what gives
    for (let t = 0; t < 4 && !torn; t += 0.05) { world.timestep = 0.05; ship.preStep(0.05, stillWater, t); world.step(); }
    expect(torn).toBe(true);
    expect(ship.damage.totalLeakArea()).toBeGreaterThan(0.5);
    ship.onPullTear = null;
  });
});
