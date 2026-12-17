/**
 * Headless run of the 1912 iceberg damage on each of the three sisters, as they were: calm sea, the same starboard
 * damage to the outer plating, watertight doors closed. Run with:  npm run scenario
 *
 * Titanic founders in about 2 h 40 min (see titanic1912.scenario.ts). Olympic as built in 1911 was her twin below the
 * waterline and should go the same way. Britannic, built after the disaster with an inner skin along her machinery
 * spaces and higher bulkheads, keeps boiler rooms 5 and 6 dry and should stay afloat with four forward spaces flooded.
 */
import { expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { G, RHO_SEA } from '../core/math';
import { ShipPhysics } from '../ship/ShipPhysics';
import { linerSpec, type Liner } from '../ship/titanic/particulars';
import { stillWater } from './Hydrostatics';

const fate = async (name: Liner) => {
  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  const dt = 0.25;
  world.timestep = dt;
  const ship = new ShipPhysics(linerSpec(name), world, { renderMeshes: false });
  let t = 0;
  for (; t < 60; t += dt) { ship.preStep(dt, stillWater, t); world.step(); }
  const t0 = t;
  ship.flooding.setDoors(false);
  ship.applyIcebergDamage1912(t);
  const rows: string[] = [];
  let next = 0;
  for (; t - t0 < 5 * 3600 && ship.telemetry(t).sinceDamage !== null && !ship.telemetry(t).foundered; t += dt) {
    ship.preStep(dt, stillWater, t);
    world.step();
    if (t - t0 >= next) {
      const tm = ship.telemetry(t);
      rows.push(`${name.padEnd(15)} +${String(Math.round((t - t0) / 60)).padStart(3)} min  water ${tm.floodT.toFixed(0).padStart(6)} t  trim ${tm.trimDeg.toFixed(1).padStart(5)}°  draft fwd ${tm.draftFwd.toFixed(1)} m  ${tm.broken ? 'BROKEN' : ''}`);
      next += 1800;
    }
  }
  const tm = ship.telemetry(t);
  const flooded = ship.compartments.filter((c, i) => ship.flooding.state[i].volume > 0.05 * c.capacity).map((c) => c.name);
  console.log(rows.join('\n') + `\n${name}: ${tm.foundered ? `FOUNDERED ${Math.floor((tm.founderedAt ?? 0) / 3600)} h ${Math.round(((tm.founderedAt ?? 0) % 3600) / 60)} min after the collision` : 'AFLOAT after 5 h'}; water ${(ship.flooding.totalWater * RHO_SEA / 1000).toFixed(0)} t in ${flooded.join(', ')}`);
  return { foundered: tm.foundered, at: tm.founderedAt ?? Infinity, opened: ship.opened1912() };
};

it('the same iceberg, the three sisters', async () => {
  const t = await fate('RMS Titanic'), o = await fate('RMS Olympic'), b = await fate('HMHS Britannic');
  expect(t.foundered).toBe(true);
  expect(o.foundered).toBe(true);
  expect(Math.abs(o.at - t.at)).toBeLessThan(20 * 60);
  expect(b.opened).not.toContain('Boiler room 6');
  expect(b.foundered).toBe(false);
});
