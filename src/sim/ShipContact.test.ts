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
