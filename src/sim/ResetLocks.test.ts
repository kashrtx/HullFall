import { expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { G } from '../core/math';
import { ShipPhysics } from '../ship/ShipPhysics';
import { linerSpec } from '../ship/titanic/particulars';
import { stillWater } from './Hydrostatics';

/**
 * A wreck bedded on the sea floor has its sideways travel and yaw locked (axis by axis). Reset puts a whole ship in her place, and she
 * must answer to the water again: with the lock left on, she kept her last speed for ever (a ship started again after a sinking drove
 * on at 20 knots, on her side, whatever happened to her).
 */
it('a reset ship answers to the water after a wreck that had been bedded down', async () => {
  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  const dt = 0.25;
  world.timestep = dt;
  const ship = new ShipPhysics(linerSpec('RMS Titanic', true), world, { renderMeshes: false });
  ship.reset(120);
  const lock = ship as unknown as { hung: Set<number> };
  const b = ship.main.body;
  b.setEnabledTranslations(false, true, false, true);
  b.setEnabledRotations(true, false, true, true);
  lock.hung.add(b.handle);
  ship.reset(120);
  ship.propulsion.setImmediate('STOP');
  ship.setForwardSpeed(12);
  let t = 0;
  for (let k = 0; k < 120; k++, t += dt) { ship.preStep(dt, stillWater, t); world.step(ship.events); ship.postStep(dt, t); }
  const v = ship.main.body.linvel();
  expect(Math.hypot(v.x, v.z) / 0.514444).toBeLessThan(11.9);   // the water has slowed her
  ship.events.free(); world.free();
}, 60000);

it('keeps a grounded hull locked until the seabed actually moves', async () => {
  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  const ship = new ShipPhysics(linerSpec('RMS Titanic', true), world, { renderMeshes: false });
  ship.reset(120);
  const lock = ship as unknown as { hung: Set<number> };
  const b = ship.main.body;
  b.setEnabledTranslations(false, true, false, true);
  lock.hung.add(b.handle);
  ship.seabedY = -120;
  expect(lock.hung.has(b.handle)).toBe(true);
  ship.seabedY = -300;
  expect(lock.hung.has(b.handle)).toBe(false);
  ship.events.free(); world.free();
});
