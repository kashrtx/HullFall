import { describe, expect, it } from 'vitest';
import { FT, G, quatFromEuler, rotateInv, v3 } from '../core/math';
import { ParametricHull } from '../ship/HullForm';
import { titanic } from '../ship/titanic/particulars';
import { titanicSubdivision } from '../ship/titanic/subdivision';
import { buildCompartments, solveLevel, type LevelSolution } from './Compartments';
import { floodFlows } from './FloodFlows';
import { FloodingSystem } from './Flooding';
import { stillWater, type Pose } from './Hydrostatics';

const hull = ParametricHull.fitted(titanic);
const sub = titanicSubdivision(titanic.lengthBP, -hull.counterLength, titanic.lengthBP);
const geom = buildCompartments(hull, sub.compartments, sub.bulkheads);
const byName = (n: string) => geom.compartments.find((c) => c.name === n)!;
const upright: Pose = { pos: v3(0, -titanic.designDraft, 0), rot: { x: 0, y: 0, z: 0, w: 1 } };
const sol = (): LevelSolution => ({ level: 0, cx: 0, cy: 0, cz: 0, surfaceArea: 0, minY: 0, maxY: 0 });

describe('Titanic subdivision (British inquiry data)', () => {
  it('16 compartments, 15 bulkheads, contiguous from stern to bow', () => {
    expect(geom.compartments).toHaveLength(16);
    expect(geom.bulkheads).toHaveLength(15);
    for (let i = 1; i < 16; i++) expect(geom.compartments[i].xAft).toBeCloseTo(geom.compartments[i - 1].xFwd, 6);
  });

  it('bulkhead D sits ≈192 ft from the stem (Encyclopedia Titanica, frame 78F)', () => {
    const D = geom.bulkheads.find((b) => b.letter === 'D')!;
    expect(Math.abs((titanic.lengthBP - D.x) / FT - 192)).toBeLessThan(2);
  });

  it('bulkhead tops: A to C deck, B and K–P to D, C–J to E', () => {
    const top = (l: string) => geom.bulkheads.find((b) => b.letter === l)!.topY;
    expect(top('A')).toBeGreaterThan(top('B'));
    expect(top('B')).toBeGreaterThan(top('E'));
    expect(top('K')).toBeGreaterThan(top('J'));
    // E-deck bulkheads amidships are only a few metres above the design waterline
    expect(top('F') - titanic.designDraft).toBeGreaterThan(2.5);
    expect(top('F') - titanic.designDraft).toBeLessThan(5);
  });
});

describe('Free-surface level solver', () => {
  const br4 = byName('Boiler room 4');
  const up = (pose: Pose) => rotateInv(pose.rot, v3(0, 1, 0));

  it('upright level matches the exact hull-form volume', () => {
    const u = up(upright);
    for (const V of [100, 800, 3000, 6000]) {
      const s = solveLevel(br4, V, u, upright.pos.y, sol());
      const yTop = s.level - upright.pos.y; // ship-frame water height
      // Exact: ∫∫ 2·hb(x,y)·perm dy dx from the floor to the level
      let exact = 0;
      const nx = 200, ny = 400;
      const dx = (br4.xFwd - br4.xAft) / nx;
      for (let i = 0; i < nx; i++) {
        const x = br4.xAft + (i + 0.5) * dx, y0 = br4.floorY(x);
        const dy = (yTop - y0) / ny;
        for (let j = 0; j < ny; j++) exact += 2 * hull.halfBreadth(x, y0 + (j + 0.5) * dy) * dy * dx * br4.permeability;
      }
      expect(Math.abs(exact - V) / V).toBeLessThan(0.03);
    }
  });

  it('water runs to the low side when the ship heels (free-surface effect)', () => {
    const pose: Pose = { pos: upright.pos, rot: quatFromEuler(0.15, 0, 0) }; // starboard down
    const s = solveLevel(br4, 800, up(pose), pose.pos.y, sol());
    expect(s.cz).toBeGreaterThan(1.0);
  });
});

describe('Flooding flows', () => {
  it('initial inflow through a breach matches Torricelli: Q = Cd·A·√(2gh)', () => {
    const f = new FloodingSystem(geom.compartments, geom.bulkheads);
    const c = byName('Boiler room 4');
    const y = 3, A = 0.2;
    f.addBreach(c.index, v3((c.xAft + c.xFwd) / 2, y, hull.halfBreadth((c.xAft + c.xFwd) / 2, y)), A, 't', 0);
    const dt = 0.05;
    f.step(dt, upright, stillWater, 0);
    const h = titanic.designDraft - y;
    const expected = 0.6 * A * Math.sqrt(2 * G * h);
    expect(f.state[c.index].volume / dt).toBeCloseTo(expected, 2);
  });

  it('open watertight door equalises two compartments and conserves water', () => {
    const f = new FloodingSystem(geom.compartments, geom.bulkheads);
    const a = byName('Boiler room 3'), b = byName('Boiler room 4');
    f.state[a.index].volume = 3000;
    const door = f.doors.find((d) => [d.aft, d.fwd].includes(a.index) && [d.aft, d.fwd].includes(b.index))!;
    door.open = true;
    for (let i = 0; i < 3000; i++) f.step(0.1, upright, stillWater, i * 0.1);
    const va = f.state[a.index].volume, vb = f.state[b.index].volume;
    expect(va + vb).toBeCloseTo(3000, 3);
    // And with every door open, the water spreads but is still all there
    f.setDoors(true);
    for (let i = 0; i < 3000; i++) f.step(0.1, upright, stillWater, i * 0.1);
    expect(f.totalWater).toBeCloseTo(3000, 3);
    expect(Math.abs(f.state[a.index].sol.level - f.state[b.index].sol.level)).toBeLessThan(0.1);
  });

  it('water above a bulkhead top spills into the next compartment (conserving volume)', () => {
    const f = new FloodingSystem(geom.compartments, geom.bulkheads);
    const a = byName('Boiler room 6'), b = byName('Boiler room 5');
    const V0 = a.watertightCapacity * 1.15; // above the top of bulkhead E
    f.state[a.index].volume = V0;
    for (let i = 0; i < 3000; i++) f.step(0.1, upright, stillWater, i * 0.1);
    expect(f.state[b.index].volume).toBeGreaterThan(50);
    const total = f.state.reduce((s, x) => s + x.volume, 0);
    expect(total).toBeCloseTo(V0, 3);
  });

  it('closed doors keep neighbours dry below the bulkhead top', () => {
    const f = new FloodingSystem(geom.compartments, geom.bulkheads);
    const a = byName('Boiler room 3');
    f.state[a.index].volume = a.watertightCapacity * 0.5;
    for (let i = 0; i < 1000; i++) f.step(0.1, upright, stillWater, i * 0.1);
    expect(f.state[a.index].volume).toBeCloseTo(a.watertightCapacity * 0.5, 3);
  });
});

it('only draws the volume delivered to the isolated turbine room and clears it on repair', () => {
  const f = new FloodingSystem(geom.compartments, geom.bulkheads);
  const i = byName('Turbine room').index;
  const streams = () => floodFlows(f, [{ up: v3(0, 1, 0), y: upright.pos.y }]);
  f.setDoors(false);
  f.state[i].source = 30;
  f.step(0.25, upright, stillWater, 0);
  expect(streams()).toMatchObject([{ into: i, kind: 'tool', q: 30 }]);
  expect(f.state[i].volume).toBeCloseTo(7.5);
  expect(f.totalWater).toBeCloseTo(7.5);
  f.state[i].source = 0;
  f.step(0.25, upright, stillWater, 0.25);
  expect(streams()).toEqual([]);
  expect(f.state[i].volume).toBeCloseTo(7.5);
  f.reset();
  expect(streams()).toEqual([]);
  expect(f.totalWater).toBe(0);
});
