import { describe, expect, it } from 'vitest';
import { ParametricHull } from '../ship/HullForm';
import { titanic } from '../ship/titanic/particulars';
import { titanicSubdivision } from '../ship/titanic/subdivision';
import { buildCompartments, solveLevel, type LevelSolution } from './Compartments';
import { FloodSurface } from './FloodSurface';
import type { Inlet } from './FloodFlows';
import { v3, type Vec3 } from '../core/math';

const hull = ParametricHull.fitted(titanic), sub = titanicSubdivision(titanic.lengthBP, -hull.counterLength, titanic.lengthBP);
const { compartments } = buildCompartments(hull, sub.compartments, sub.bulkheads);
const BR6 = compartments.findIndex((c) => c.name === 'Boiler room 6');
const hole = (x: number, z: number): Inlet => ({ into: BR6, from: -1, kind: 'sea', x, y: 3, z, nx: 0, ny: 0, nz: -Math.sign(z), q: 1, speed: 8, width: 0.4, landX: x, landZ: z * 0.7, fall: 1 });

function run(volume: number, up: Vec3, secs: number, inlets: Inlet[] = [], from = new FloodSurface(compartments), dt = 0.05) {
  for (let t = 0; t < secs; t += dt) from.update(dt, (c) => (c === BR6 ? volume : 0), () => up, inlets);
  return from;
}
/** Heights of every column's surface (world, about the ship's origin). */
function heights(s: FloodSurface, up: Vec3) {
  const p = { y: 0, hb: 0 }, out: number[] = [];
  s.stations(BR6).forEach((x, i) => { for (let j = 0; j < s.across; j++) { s.column(BR6, i, j, p); out.push(up.x * x + up.y * p.y + up.z * (((j + 0.5) / s.across) * 2 - 1) * p.hb); } });
  return out;
}
const spread = (a: number[]) => Math.max(...a) - Math.min(...a);

describe('water lying in a flooded space', () => {
  it('keeps to the network\'s volume, rising and falling', () => {
    const c = compartments[BR6], s = new FloodSurface(compartments), up = v3(0.05, 0.998, 0.04);
    for (const v of [5, 90, 800, 0.5 * c.capacity, 0.99 * c.capacity, 300, 2]) {
      run(v, up, 2, [hole(c.xAft + 3, 13)], s);
      expect(s.volume(BR6)).toBeCloseTo(v, 1);
    }
  });

  it('settles level where the flooding network puts the level, upright, heeled and trimmed', () => {
    for (const [ux, uz] of [[0, 0], [0.08, 0], [0, 0.14], [-0.12, -0.2]]) {
      const up = v3(ux, Math.sqrt(1 - ux * ux - uz * uz), uz), c = compartments[BR6], V = 0.4 * c.capacity;
      const h = heights(run(V, up, 150), up);
      expect(spread(h)).toBeLessThan(0.5);
      const sol: LevelSolution = { level: 0, cx: 0, cy: 0, cz: 0, surfaceArea: 0, minY: 0, maxY: 0 };
      solveLevel(c, V, up, 0, sol);
      expect(Math.abs(h.reduce((a, b) => a + b, 0) / h.length - sol.level)).toBeLessThan(0.7);
    }
  });

  it('comes in at the hole and runs out across the floor', () => {
    const c = compartments[BR6], s = new FloodSurface(compartments), up = v3(0, 1, 0), p = { y: 0, hb: 0 }, inlet = [hole(c.xAft + 2, 13)];
    run(30, up, 0.1, inlet, s);
    const nx = s.stations(BR6).length;
    s.column(BR6, 0, s.across - 1, p);
    const atHole = p.y;
    s.column(BR6, nx - 1, 0, p);
    expect(atHole - p.y).toBeGreaterThan(0.05);
    run(30, up, 120, inlet, s);
    expect(spread(heights(s, up))).toBeLessThan(0.3);
  });

  it('surges to the low side as she rolls, and back', () => {
    const c = compartments[BR6], s = run(0.35 * c.capacity, v3(0, 1, 0), 60), port = v3(0, Math.cos(0.17), Math.sin(0.17)), p = { y: 0, hb: 0 };
    const tilt = () => { s.column(BR6, 2, s.across - 1, p); const a = p.y; s.column(BR6, 2, 0, p); return a - p.y; };
    run(0.35 * c.capacity, port, 1, [], s);
    const early = Math.abs(tilt());
    run(0.35 * c.capacity, port, 120, [], s);
    const late = Math.abs(tilt());
    expect(late).toBeGreaterThan(1.5);
    expect(early).toBeLessThan(late);
  });

  it('stays finite at sixty times speed', () => {
    const c = compartments[BR6], up = v3(0.2, 0.975, 0.1);
    for (const h of heights(run(0.6 * c.capacity, up, 600, [], undefined, 1), up)) expect(Number.isFinite(h)).toBe(true);
  });

  it('costs little with every space flooding', () => {
    const s = new FloodSurface(compartments), up = v3(0.04, 0.999, 0.02);
    for (let k = 0; k < 40; k++) s.update(1 / 60, (c) => 0.4 * compartments[c].capacity, () => up, []);
    // The quickest of several short runs: the whole suite shares these cores, and a run can be interrupted.
    let each = Infinity;
    for (let run = 0; run < 30; run++) {
      const t0 = performance.now();
      for (let k = 0; k < 10; k++) s.update(1 / 60, (c) => 0.4 * compartments[c].capacity, () => up, []);
      each = Math.min(each, (performance.now() - t0) / 10);
    }
    console.log(`flood surface, all sixteen wet: ${each.toFixed(3)} ms a frame`);
    expect(each).toBeLessThan(1);
  });
});
