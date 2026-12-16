import { beforeAll, expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { G } from '../core/math';
import { ShipPhysics } from '../ship/ShipPhysics';
import { titanic } from '../ship/titanic/particulars';
import { contactShips } from './ShipContact';
import { stillWater } from './Hydrostatics';

beforeAll(async () => { await RAPIER.init(); });

it('exchanges momentum, folds both bows and admits water without repeat impact damage at rest', () => {
  const pair = [0, 1].map(i => {
    const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
    const ship = new ShipPhysics({ ...titanic, name: i ? 'RMS Olympic' : 'RMS Titanic' }, world, { renderMeshes: false });
    ship.body.setTranslation({ x: (i ? 1 : -1) * (titanic.lengthBP + 1), y: -titanic.designDraft, z: 0 }, true);
    if (i) ship.body.setRotation({ x: 0, y: 1, z: 0, w: 0 }, true);
    ship.propulsion.setImmediate('FULL_AHEAD');
    ship.setForwardSpeed(22);
    return { world, ship };
  });
  const [a, b] = pair.map(o => o.ship);
  let hits = 0;
  for (let i = 0; i < 120; i++) {
    contactShips(a, b, i / 60, () => hits++);
    if (!i) expect(hits).toBe(0);
    for (const { world, ship } of pair) {
      ship.preStep(1 / 60, stillWater, i / 60);
      world.step(ship.events);
      ship.postStep(1 / 60, i / 60);
    }
  }
  expect(hits).toBe(1);
  for (const { ship } of pair) {
    expect(ship.damage.totalEnergy).toBeGreaterThan(1e8);
    expect(ship.damage.field.crumpled).toBe(true);
    expect(ship.flooding.state.some(c => c.volume > 0)).toBe(true);
    expect(Math.abs(ship.body.linvel().x)).toBeLessThan(4);
  }
  expect(Math.abs(a.body.linvel().x + b.body.linvel().x)).toBeLessThan(0.1);
  for (const { world, ship } of pair) { ship.events.free(); world.free(); }
});

it('finds a ship coming alongside (the broad phase never hides a real contact) and none passing well clear', () => {
  const run = (gap: number) => {
    const pair = [0, 1].map(i => {
      const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
      const ship = new ShipPhysics({ ...titanic, name: i ? 'RMS Olympic' : 'RMS Titanic' }, world, { renderMeshes: false });
      ship.body.setTranslation({ x: 0, y: -titanic.designDraft, z: i ? gap : 0 }, true);
      // Olympic drifts sideways onto Titanic's starboard side.
      if (i) ship.body.setLinvel({ x: 0, y: 0, z: -4 }, true);
      return { world, ship };
    });
    const [a, b] = pair.map(o => o.ship);
    let hits = 0;
    for (let i = 0; i < 240; i++) {
      contactShips(a, b, i / 60, () => hits++);
      for (const { world, ship } of pair) {
        ship.preStep(1 / 60, stillWater, i / 60);
        world.step(ship.events);
        ship.postStep(1 / 60, i / 60);
      }
    }
    const pushed = Math.abs(a.body.linvel().z);
    for (const { world, ship } of pair) { ship.events.free(); world.free(); }
    return { hits, pushed };
  };
  const alongside = run(40);
  expect(alongside.pushed).toBeGreaterThan(0.3);
  const clear = run(400);
  expect(clear.hits).toBe(0);
  expect(clear.pushed).toBeLessThan(0.05);
});

it("a bow at speed cuts metres into a ship's side and stays there: 45,000 tons does not bounce", () => {
  const pair = [0, 1].map(i => {
    const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
    const ship = new ShipPhysics({ ...titanic, name: i ? 'RMS Olympic' : 'RMS Titanic' }, world, { renderMeshes: false });
    if (i) {
      // Olympic's stem 3 m off Titanic's starboard side amidships, heading straight for it at 22 knots.
      ship.body.setRotation({ x: 0, y: Math.sin(Math.PI / 4), z: 0, w: Math.cos(Math.PI / 4) }, true);   // bow toward −z
      ship.body.setTranslation({ x: titanic.lengthBP / 2, y: -titanic.designDraft, z: titanic.lengthBP + 14 + 3 }, true);
      ship.setForwardSpeed(22);
    } else ship.body.setTranslation({ x: 0, y: -titanic.designDraft, z: 0 }, true);
    return { world, ship };
  });
  const [a, b] = pair.map(o => o.ship);
  // How far her stem is outside Titanic's starboard side (14 m off her centreline), Titanic being pushed along too.
  const stem = () => b.body.translation().z - titanic.lengthBP - (a.body.translation().z + 14);
  let deepest = Infinity;
  for (let i = 0; i < 300; i++) {
    contactShips(a, b, i / 60, () => {});
    for (const { world, ship } of pair) { ship.preStep(1 / 60, stillWater, i / 60); world.step(ship.events); ship.postStep(1 / 60, i / 60); }
    deepest = Math.min(deepest, stem());
  }
  const cut = -deepest;
  expect(cut).toBeGreaterThan(3);      // in, like a knife
  expect(cut).toBeLessThan(16);        // but the steel it crushes stops her
  expect(stem() - deepest).toBeLessThan(2.5);   // and she stays there: no rebound
  expect(a.damage.totalEnergy).toBeGreaterThan(1e8);
  expect(a.flooding.state.some(c => c.volume > 0)).toBe(true);
  for (const { world, ship } of pair) { ship.events.free(); world.free(); }
});
