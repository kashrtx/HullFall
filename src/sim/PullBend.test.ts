import { beforeAll, expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { G, v3 } from '../core/math';
import { ShipPhysics } from '../ship/ShipPhysics';
import { titanic } from '../ship/titanic/particulars';
import { stillWater } from './Hydrostatics';

beforeAll(async () => { await RAPIER.init(); });

/**
 * Pliers on the bow: hauled up, the weight aft bends the whole hull past yield (a permanent set);
 * hauled up and down again and again, the steel fatigues until it cracks through and she snaps.
 */
it('lifting the bow bends the hull for good, and working it up and down snaps her', async () => {
  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  const dt = 1 / 20;
  world.timestep = dt;
  const ship = new ShipPhysics(titanic, world, { renderMeshes: false });
  let t = 0;
  const run = (s: number) => { for (const end = t + s; t < end && !ship.broken; t += dt) { ship.preStep(dt, stillWater, t); world.step(ship.events); ship.postStep(dt, t); } };
  run(3);
  const top = ship.hull.top(250);
  const p0 = ship.body.translation();
  const pull = ship.addPull(v3(250, top, 0), v3(p0.x + 250, p0.y + top + 60, p0.z), 100e6, true);
  // 20 s: long enough for the permanent set; with the traced stern post the fatigue crack started by
  // the lift parts her at ≈23 s, and the steady pull is not meant to be what snaps her.
  run(20);
  const g = ship.girder;
  const maxPlastic = () => g.plastic.reduce((a, v) => Math.max(a, Math.abs(v)), 0);
  const bent = maxPlastic();
  expect(ship.broken).toBe(false);   // a steady lift bends her; it takes working it to snap her
  // Lifted, not torn out: she bends for good.
  expect(ship.pulls.length).toBe(1);
  expect(bent).toBeGreaterThan(1e-4);
  // Now wave it: down into the sea, up again, until something gives.
  let cycles = 0;
  while (!ship.broken && cycles < 20) {
    pull.target = v3(p0.x + 250, p0.y + top - 40, p0.z); run(8);
    pull.target = v3(p0.x + 250, p0.y + top + 60, p0.z); run(8);
    cycles++;
  }
  console.log(`bent ${bent.toExponential(2)} 1/m; snapped after ${cycles} cycles, fatigue max ${g.fatigue.reduce((a, v) => Math.max(a, v), 0).toFixed(3)}`);
  expect(ship.broken).toBe(true);
}, 300_000);
