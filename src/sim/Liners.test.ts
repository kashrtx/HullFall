import { beforeAll, expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { G } from '../core/math';
import { ShipPhysics } from '../ship/ShipPhysics';
import { linerSpec, titanic } from '../ship/titanic/particulars';
import { stillWater } from './Hydrostatics';

beforeAll(async () => { await RAPIER.init(); });

it('keeps the sister profiles separate and tests six forward breaches with doors shut', () => {
  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  const p = linerSpec('HMHS Britannic');
  expect(p.beam).toBeGreaterThan(titanic.beam);
  expect(linerSpec('RMS Olympic').exterior.bridgeDeck.bPromOpen).toBe(7);
  expect(p.lengthOverall).toBeGreaterThan(titanic.lengthOverall);
  expect(titanic.exterior.bridgeDeck.bPromOpen).toBe(7);
  const ship = new ShipPhysics(p, world, { renderMeshes: false });
  const port = ship.flooding.openings.find(o => o.label.startsWith('E deck sidelights'))!;
  const area = port.area;
  ship.setWardPorts(true);
  expect(port.area).toBeGreaterThan(100 * area);
  ship.setWardPorts(false);
  expect(port.area).toBe(area);
  ship.flooding.setDoors(false);
  // (Through her inner skin too: this tests the subdivision alone. The ice of 1912 itself leaves her machinery spaces
  // dry; see sisters1912.scenario.ts.)
  ship.applyIcebergDamage1912(0, undefined, true);
  world.timestep = 0.25;
  for (let t = 0; t < 3 * 3600; t += 0.25) {
    ship.preStep(0.25, stillWater, t);
    world.step(ship.events);
    ship.postStep(0.25, t);
  }
  expect(ship.flooding.state.slice(-6).every(c => c.volume > 1)).toBe(true);
  expect(ship.founderedAt).toBeNull();
  ship.events.free();
  world.free();
}, 120000);
