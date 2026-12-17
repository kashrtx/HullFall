import { beforeAll, expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { G } from '../core/math';
import { ShipPhysics } from '../ship/ShipPhysics';
import { titanic } from '../ship/titanic/particulars';
import { stillWater } from './Hydrostatics';
import { ACROSS } from './DeckWash';

beforeAll(async () => { await RAPIER.init(); });

function setup() {
  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  const ship = new ShipPhysics(titanic, world, { renderMeshes: false });
  function step(n: number) {
    for (let i = 0; i < n; i++) {
      ship.preStep(1/60, stillWater, i/60);
      world.step(ship.events);
      ship.postStep(1/60, i/60);
    }
  }
  return { ship, step, free() { ship.events.free(); world.free(); } };
}

it('ships water at the bow, spreads it inward and drains through deck openings', () => {
  const { ship, free } = setup();
  const w = ship.wash;
  for (let i = 0; i < 60; i++) w.step(ship, { head: (x, y) => x > 90 ? 16 - y : -y }, 0.1);
  expect(w.depth(w.center(247))).toBeGreaterThan(0);
  expect(w.volume.slice(0, 5 * ACROSS).every(v => v === 0)).toBe(true);
  const pose = { pos: ship.body.translation(), rot: ship.body.rotation() };
  const before = w.volume.reduce((a,b) => a+b);
  ship.flooding.step(0.1, pose, stillWater, 1);
  expect(ship.flooding.totalWater).toBeGreaterThan(0);
  expect(before - w.volume.reduce((a,b) => a+b)).toBeCloseTo(ship.flooding.totalWater, 4);
  ship.reset();
  expect(w.volume.some(v => v > 0)).toBe(false);
  free();
});

it('slows more in shallow water and preserves the anchor through an origin shift', () => {
  const shallow = setup(), deep = setup();
  shallow.ship.seabedDepth = 20;
  for (const s of [shallow, deep]) {
    s.ship.setForwardSpeed(18);
    s.ship.anchor.deployed = true;
    s.step(1200);
  }
  expect(shallow.ship.anchor.status).toBe('Dragging');
  expect(shallow.ship.body.linvel().x).toBeLessThan(deep.ship.body.linvel().x);
  expect(deep.ship.anchor.status).toBe('Lowering');
  shallow.ship.shiftOrigin(500, 400);
  shallow.step(1);
  expect(shallow.ship.anchor.status).toBe('Dragging');
  shallow.ship.reset();
  expect(shallow.ship.anchor.status).toBe('Stowed');
  shallow.free(); deep.free();
});

it('pays out the two bow cables independently and weighs both', () => {
  const {ship,step,free}=setup();
  ship.reset(40);
  ship.anchor.deployed=true;
  step(240);
  expect(ship.anchor.length).toBeCloseTo(24);
  expect(ship.starboardAnchor.length).toBe(0);
  ship.starboardAnchor.deployed=true;
  step(720);
  expect(ship.anchor.bed).toBeTruthy();
  expect(ship.starboardAnchor.bed).toBeTruthy();
  expect(ship.starboardAnchor.bed!.z).toBeGreaterThan(ship.anchor.bed!.z);
  ship.anchor.deployed=false;
  ship.starboardAnchor.deployed=false;
  step(3000);
  expect(ship.anchor.status).toBe('Stowed');
  expect(ship.starboardAnchor.status).toBe('Stowed');
  free();
});
