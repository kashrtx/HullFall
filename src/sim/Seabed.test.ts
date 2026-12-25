import { beforeAll, expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { G } from '../core/math';
import { ShipPhysics } from '../ship/ShipPhysics';
import { titanic } from '../ship/titanic/particulars';
import { stillWater } from './Hydrostatics';

beforeAll(async () => { await RAPIER.init(); });

it('a sinking hull comes to rest on a shallow seabed and is damaged by the strike', async () => {
  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  const dt = 1 / 20;
  world.timestep = dt;
  const ship = new ShipPhysics(titanic, world, { renderMeshes: false });
  ship.seabedDepth = 40;
  ship.breakable = false;
  let impacts = 0;
  ship.onSeabedImpact.push(() => impacts++);
  // Open the hull wide in every compartment so she goes straight down.
  ship.compartments.forEach((c, i) => ship.flooding.addBreach(i, { x: (c.xAft + c.xFwd) / 2, y: 1, z: 0 }, 80, 'test', 0));
  let t = 0;
  for (; t < 400; t += dt) {
    ship.preStep(dt, stillWater, t);
    world.step(ship.events);
    ship.postStep(dt, t);
  }
  const y = ship.body.translation().y;
  expect(y).toBeGreaterThan(-44.5);     // bedded into the clay by her own weight, not through it
  expect(y).toBeLessThan(-40.5);        // and not perched on top of it
  expect(impacts).toBeGreaterThan(0);
  expect(ship.damage.totalEnergy).toBeGreaterThan(1e6);
  expect(Math.abs(ship.body.linvel().y)).toBeLessThan(0.5);
  // Resting on the bottom, the seabed carries what buoyancy does not, and that load reaches the girder.
  expect(ship.girder.supportTotal).toBeGreaterThan(1e7);
  expect(Number.isFinite(ship.girder.utilisation)).toBe(true);
}, 240_000);

it('making the seabed shallower under a wreck that is already deeper does not fling it up', async () => {
  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  const dt = 1 / 20;
  world.timestep = dt;
  const ship = new ShipPhysics(titanic, world, { renderMeshes: false });
  ship.breakable = false;
  ship.compartments.forEach((c, i) => ship.flooding.addBreach(i, { x: (c.xAft + c.xFwd) / 2, y: 1, z: 0 }, 80, 'test', 0));
  let t = 0;
  const step = () => { ship.preStep(dt, stillWater, t); world.step(ship.events); ship.postStep(dt, t); t += dt; };
  while (ship.body.translation().y > -150 && t < 600) step();
  expect(ship.body.translation().y).toBeLessThan(-150);
  const energy = ship.damage.totalEnergy;
  ship.seabedDepth = 40; // the user picks "40 m" while she is already at 150 m
  let maxUp = 0;
  for (let i = 0; i < 40; i++) { step(); maxUp = Math.max(maxUp, ship.body.linvel().y); }
  expect(maxUp).toBeLessThan(5);
  expect(ship.damage.totalEnergy - energy).toBeLessThan(1e6);
  expect(ship.seabedY).toBeLessThan(-150); // the floor stays below the wreck
}, 240_000);

it('a wreck lying on the bottom is not "struck" every step at high time scales', async () => {
  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  let dt = 1 / 20;
  world.timestep = dt;
  const ship = new ShipPhysics(titanic, world, { renderMeshes: false });
  ship.seabedDepth = 40;
  ship.breakable = false;
  ship.compartments.forEach((c, i) => ship.flooding.addBreach(i, { x: (c.xAft + c.xFwd) / 2, y: 1, z: 0 }, 80, 'test', 0));
  let t = 0;
  const step = () => { ship.preStep(dt, stillWater, t); world.step(ship.events); ship.postStep(dt, t); t += dt; };
  while (t < 400) step();
  expect(Math.abs(ship.body.linvel().y)).toBeLessThan(0.5); // at rest on the bottom
  // Now run at the largest step the app uses (60× time scale).
  dt = 0.25;
  world.timestep = dt;
  for (let i = 0; i < 20; i++) step(); // let the solver settle at the new step
  const energy = ship.damage.totalEnergy;
  let strikes = 0;
  ship.onSeabedImpact.push(() => strikes++);
  let previous = ship.girder.utilisation, largestJump = 0;
  for (let i = 0; i < 400; i++) {
    step();
    largestJump = Math.max(largestJump, Math.abs(previous - ship.girder.utilisation));
    previous = ship.girder.utilisation;
  }
  expect(largestJump).toBeLessThan(0.02);
  expect(strikes).toBeLessThan(5);
  expect(ship.damage.totalEnergy - energy).toBeLessThan(5e6);
}, 240_000);

it('registers keel drag in both directions and clears it when the ship floats free', () => {
  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  const dt = world.timestep = 0.05;
  const ship = new ShipPhysics(titanic, world, { renderMeshes: false });
  ship.seabedDepth = 10;
  ship.seabedY = -10;
  for (const speed of [2, -2, 0]) {
    ship.body.setTranslation({ x: 0, y: speed ? -10.2 : -8, z: 0 }, true);
    ship.body.setLinvel({ x: speed, y: -0.5, z: 0 }, true);
    ship.preStep(dt, stillWater, 0);
    world.step(ship.events);
    ship.postStep(dt, 0);
    if (speed) {
      expect(ship.groundDrag?.load).toBeGreaterThan(0);
      expect(Math.cos(ship.groundDrag!.yaw)).toBeCloseTo(Math.sign(speed));
      expect(Math.abs(ship.body.linvel().x)).toBeLessThan(Math.abs(speed));
    } else expect(ship.groundDrag).toBeNull();
  }
  world.free();
});

it.each([0.05, 0.25])('a loaded end buckles progressively while the opposite end is above water (dt %s)', dt => {
  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  const s = new ShipPhysics(titanic, world, { renderMeshes: false });
  const sg = s.main, b = sg.body;
  b.setRotation({ x: 0, y: 0, z: Math.sin(-0.25), w: Math.cos(-0.25) }, true);
  b.setTranslation({ x: 0, y: 4, z: 0 }, true);
  const load = sg.massProps.mass * G * 0.4;
  const touch = { x: [sg.xb - 8], f: [load], up: { x: 0, y: 1, z: 0 }, pts: [], J: load * dt, work: 0, crushWork: 0 };
  const press = () => s['bendLoadedEnd'](sg, touch, dt);
  press();
  expect(s.damage.field.crumpled).toBe(false);
  for (let i = 1; i < 4 / dt; i++) press();
  expect(s.damage.field.crumpled).toBe(true);
  const version = s.damage.field.version;
  b.setTranslation({ x: 0, y: -80, z: 0 }, true);
  for (let i = 0; i < 10 / dt; i++) press();
  expect(s.damage.field.version).toBe(version);
  world.free();
});
