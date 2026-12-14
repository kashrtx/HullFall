import { beforeAll, expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { G, v3 } from '../core/math';
import { ShipPhysics } from '../ship/ShipPhysics';
import { titanic } from '../ship/titanic/particulars';
import { stillWater } from './Hydrostatics';

beforeAll(async () => { await RAPIER.init(); });

/**
 * The whole ship is breakable by the tools: cut her through amidships (both sides from the keel to
 * the deck, and across the deck) and the girder there has almost nothing left, so her own weight
 * cracks and breaks her at the cut, not somewhere else.
 */
it('cutting the hull through amidships breaks her there under her own weight', async () => {
  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  const dt = 1 / 20;
  world.timestep = dt;
  const ship = new ShipPhysics(titanic, world, { renderMeshes: false });
  const x = 135, top = ship.hull.top(x);
  const d = ship.damage;
  for (const side of [1, -1]) d.cut(d.surfacePoint(x, 0.3, side), d.surfacePoint(x, top - 0.2, side), 0.02, 0);
  const hb = ship.hull.halfBreadth(x, top - 0.1);
  d.cutDeck(v3(x, top, -hb), v3(x, top, hb), 0.02, 0);
  // Give her a load to break under: the forward end flooding (bow down, hogging amidships).
  ship.compartments.forEach((c, i) => { if (c.xAft > 190) ship.flooding.addBreach(i, v3((c.xAft + c.xFwd) / 2, 1, 0), 3, 'test', 0); });
  let t = 0, minStrength = 1;
  for (; t < 900 && !ship.broken; t += dt) {
    ship.preStep(dt, stillWater, t);
    world.step(ship.events);
    ship.postStep(dt, t);
    const g = ship.girder;
    minStrength = Math.min(minStrength, g.strength[Math.round((x - g.p.x0) / g.dx)]);
  }
  expect(minStrength).toBeLessThan(0.15);
  expect(ship.broken).toBe(true);
  expect(Math.abs(ship.hullBreak!.x - x)).toBeLessThan(8);
  // Cut right through: she parts at once, and the sea pours into the cut straight away.
  expect(t).toBeLessThan(1);
  const brk = ship.hullBreak!;
  for (let k = 0; k < 4; k++) { ship.preStep(dt, stillWater, t); world.step(ship.events); ship.postStep(dt, t); t += dt; }
  expect(brk.separated).toBe(true);
  expect(Math.min(...brk.openings.slice(0, 2).map((o) => o.area))).toBeGreaterThan(100);
}, 120_000);

/** Pliers: a part-cut section is wrenched apart by a hard enough pull on the bow. */
it('a strong pull on the bow wrenches a weakened hull apart at the weak section', async () => {
  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  const dt = 1 / 20;
  world.timestep = dt;
  const ship = new ShipPhysics(titanic, world, { renderMeshes: false });
  const x = 180, top = ship.hull.top(x);
  const d = ship.damage;
  // Both sides cut from the deck halfway down: not enough to part on her own in still water.
  for (const side of [1, -1]) d.cut(d.surfacePoint(x, top * 0.5, side), d.surfacePoint(x, top - 0.2, side), 0.02, 0);
  let t = 0;
  for (; t < 3; t += dt) { ship.preStep(dt, stillWater, t); world.step(ship.events); ship.postStep(dt, t); }
  expect(ship.broken).toBe(false);
  const p = ship.segments[0].body.translation();
  ship.addPull(v3(255, top, 0), v3(p.x + 255, p.y + top + 200, p.z), 600e6);
  for (; t < 30 && !ship.broken; t += dt) { ship.preStep(dt, stillWater, t); world.step(ship.events); ship.postStep(dt, t); }
  expect(ship.broken).toBe(true);
  expect(Math.abs(ship.hullBreak!.x - x)).toBeLessThan(8);
}, 120_000);

/** No fixed number of pieces: cut her through in three places and she floats as four. */
it('cutting the hull through in several places leaves that many floating pieces', async () => {
  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  const dt = 1 / 20;
  world.timestep = dt;
  const ship = new ShipPhysics(titanic, world, { renderMeshes: false });
  const m0 = ship.massProps.mass;
  const d = ship.damage;
  let t = 0;
  const run = (s: number) => { for (const end = t + s; t < end; t += dt) { ship.preStep(dt, stillWater, t); world.step(ship.events); ship.postStep(dt, t); } };
  for (const x of [60, 135, 210]) {
    const top = ship.hull.top(x);
    for (const side of [1, -1]) d.cut(d.surfacePoint(x, 0.3, side), d.surfacePoint(x, top - 0.2, side), 0.02, t);
    const hb = ship.hull.halfBreadth(x, top - 0.1);
    d.cutDeck(v3(x, top, -hb), v3(x, top, hb), 0.02, t);
    run(0.5);
  }
  expect(ship.segments.length).toBe(4);
  expect(ship.breaks.map((b) => Math.round(b.x)).sort((a, b) => a - b).every((x, i) => Math.abs(x - [60, 135, 210][i]) < 8)).toBe(true);
  // Pieces bow first, end to end, and together as heavy as the ship.
  for (let i = 1; i < ship.segments.length; i++) expect(ship.segments[i].xb).toBeCloseTo(ship.segments[i - 1].xa, 6);
  expect(ship.segments.reduce((a, sg) => a + sg.massProps.mass, 0)).toBeGreaterThan(m0 * 0.98);
  // Every compartment belongs to a piece; each piece floods and floats on.
  expect(ship.flooding.segOf!.every((k) => k >= 0 && k < 4)).toBe(true);
  run(20);
  for (const sg of ship.segments) expect(Number.isFinite(sg.body.translation().y)).toBe(true);
  expect(ship.flooding.totalWater).toBeGreaterThan(1000);
  ship.reset();
  expect(ship.segments.length).toBe(1);
}, 120_000);
