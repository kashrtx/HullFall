import { beforeAll, expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { G } from '../core/math';
import { ShipPhysics } from '../ship/ShipPhysics';
import { titanic } from '../ship/titanic/particulars';
import { stillWater } from './Hydrostatics';

beforeAll(async () => { await RAPIER.init(); });

it('partial repair keeps fractures and full repair rejoins the hull', () => {
  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  const dt = 1 / 20;
  world.timestep = dt;
  const ship = new ShipPhysics(titanic, world, { renderMeshes: false });
  let t = 0;
  const step = () => { ship.preStep(dt, stillWater, t); world.step(ship.events); ship.postStep(dt, t); t += dt; };
  ship.applyIcebergDamage1912(0);
  for (let i = 0; i < 20; i++) step();
  ship.breakHull(t, 85);
  ship.breakHull(t, 170);
  for (let i = 0; i < 20; i++) step();
  expect(ship.broken).toBe(true);
  expect(ship.breaks).toHaveLength(2);
  const fractures = ship.breaks.flatMap(b => b.openings);

  ship.repairHull(false);
  expect(() => { for (let i = 0; i < 40; i++) step(); }).not.toThrow();
  expect(ship.broken).toBe(true);
  expect(ship.flooding.segOf).not.toBeNull();
  // The fracture can't be repaired: its openings are still there; the iceberg damage is gone.
  for (const o of fractures) expect(ship.flooding.openings).toContain(o);
  expect(ship.flooding.openings.filter((o) => o.kind === 'breach').length).toBe(fractures.length);
  ship.repairHull();
  expect(ship.segments).toHaveLength(1);
  expect(ship.breaks).toHaveLength(0);
  expect(ship.flooding.segOf).toBeNull();
  expect(ship.flooding.openings.some(o => o.kind === 'breach')).toBe(false);
  for (let i = 0; i < 60; i++) step();
  expect(ship.flooding.totalWater).toBe(0);
  expect(Math.abs(ship.body.translation().y + titanic.designDraft)).toBeLessThan(1);
}, 240_000);

it('repairing an intact ship empties it and clears the damage time', () => {
  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  const dt = 1 / 20;
  world.timestep = dt;
  const ship = new ShipPhysics(titanic, world, { renderMeshes: false });
  let t = 0;
  ship.applyIcebergDamage1912(0);
  for (let i = 0; i < 100; i++) { ship.preStep(dt, stillWater, t); world.step(ship.events); ship.postStep(dt, t); t += dt; }
  expect(ship.flooding.totalWater).toBeGreaterThan(1);
  ship.repairHull();
  expect(ship.flooding.totalWater).toBe(0);
  expect(ship.flooding.damageTime).toBeNull();
  expect(ship.flooding.totalInflowRate).toBe(0);
  expect(ship.flooding.openings.some((o) => o.kind === 'breach')).toBe(false);
}, 240_000);
