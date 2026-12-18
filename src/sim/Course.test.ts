import { beforeAll, expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { G, rotateInv } from '../core/math';
import { ShipPhysics } from '../ship/ShipPhysics';
import { titanic } from '../ship/titanic/particulars';
import { stillWater } from './Hydrostatics';

beforeAll(async () => { await RAPIER.init(); });

it('holds course after a lateral disturbance', () => {
  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  const dt = 0.25;
  world.timestep = dt;
  const ship = new ShipPhysics(titanic, world, { renderMeshes: false });
  ship.setForwardSpeed(22);
  ship.body.setLinvel({ ...ship.body.linvel(), z: 0.3 }, true);
  for (let t = 0; t < 120; t += dt) {
    ship.preStep(dt, stillWater, t);
    world.step(ship.events);
    ship.postStep(dt, t);
  }
  const local = rotateInv(ship.body.rotation(), ship.body.linvel());
  expect(local.x).toBeGreaterThan(7);
  expect(Math.abs(local.z)).toBeLessThan(0.01);
  expect(Math.abs(ship.body.rotation().y)).toBeLessThan(0.009);
  ship.events.free(); world.free();
});

it.each([-1, 0, 1])('tracks straight in calm water and takes leeway from a beam wind (%i)', (side) => {
  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  const dt = 1 / 30;
  world.timestep = dt;
  const ship = new ShipPhysics(titanic, world, { renderMeshes: false });
  ship.propulsion.setImmediate('FULL_AHEAD');
  ship.setForwardSpeed(22);
  ship.wind = { speed: Math.abs(side) * 12, fromDeg: -90 * side };
  for (let t = 0; t < 30; t += dt) {
    ship.preStep(dt, stillWater, t);
    world.step(ship.events);
    ship.postStep(dt, t);
  }
  const v = rotateInv(ship.body.rotation(), ship.body.linvel());
  expect(v.x).toBeGreaterThan(10);
  if (side) expect(side * v.z).toBeGreaterThan(0.01);
  else expect(Math.abs(v.z)).toBeLessThan(0.01);
  expect(Math.abs(v.z / v.x)).toBeLessThan(0.03);
  ship.events.free(); world.free();
});
