import { beforeAll, describe, expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { G, quatFromEuler, v3 } from '../core/math';
import { ParametricHull } from '../ship/HullForm';
import { buildSegmentMesh, signedVolume } from '../ship/HullMesh';
import { ShipPhysics } from '../ship/ShipPhysics';
import { titanic } from '../ship/titanic/particulars';
import { HydrostaticSolver, stillWater } from './Hydrostatics';

beforeAll(async () => { await RAPIER.init(); });

function make(dt = 1 / 20) {
  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  world.timestep = dt;
  const ship = new ShipPhysics(titanic, world, { renderMeshes: false });
  const s = { world, ship, t: 0, run(secs: number) { for (const end = s.t + secs; s.t < end; s.t += dt) { ship.preStep(dt, stillWater, s.t); world.step(ship.events); ship.postStep(dt, s.t); } } };
  return s;
}

describe('buoyancy hull of a piece', () => {
  it('is closed wherever she is cut: buoyancy does not depend on depth', () => {
    const h = ParametricHull.fitted(titanic), x0 = -h.counterLength, x1 = titanic.lengthBP;
    for (const [a, b] of [[x0, 7], [x0, -2], [-2, 7], [0, 20], [3, 10], [10, 30], [100, 116], [116, x1], [251, x1]]) {
      const mesh = buildSegmentMesh(h.toOffsets(12, 22, undefined, [], [a, b]));
      const V = signedVolume(mesh), solver = new HydrostaticSolver(mesh), rot = quatFromEuler(0.7, 1.1, 0.3);
      expect(V).toBeGreaterThan(0);
      for (const depth of [100, 3000]) {
        const r = solver.compute({ pos: v3(0, -depth - 300, 0), rot }, stillWater, v3());
        expect(Math.abs(r.volume / V - 1)).toBeLessThan(0.01);
        expect(Math.hypot(r.force.x, r.force.z) / r.force.y).toBeLessThan(0.01);
      }
    }
  });
});

describe('slices and repeated cuts', () => {
  it('sawn clean through one boiler room, both halves float on their bulkheads', () => {
    const s = make(), { ship } = s, x = 125, h = ship.hull, top = h.top(x), room = ship.damage.compartmentAt(x);
    s.run(1);
    for (const side of [1, -1]) for (let y = top - 0.05; y > 0.2; y -= 1) {
      const b = Math.max(0.2, y - 1);
      ship.damage.cut(v3(x, y, side * h.halfBreadth(x, y)), v3(x, b, side * h.halfBreadth(x, b)), 0.05, s.t);
    }
    s.run(400);
    expect(ship.segments.length).toBe(2);
    expect(Math.abs(ship.breaks[0].x - x)).toBeLessThan(0.5);
    // Only the room she was cut through is open to the sea; its neighbours stay dry.
    for (let i = 0; i < ship.compartments.length; i++) if (i !== room) expect(ship.flooding.state[i].volume / ship.compartments[i].capacity).toBeLessThan(0.05);
    for (const g of ship.segments) expect(ship.worldCom(g).y).toBeGreaterThan(-6);
  }, 240_000);

  it('a slice cut out of one compartment floods through its open ends and sinks', () => {
    const s = make();
    const c = s.ship.compartments.reduce((a, b) => (b.xFwd - b.xAft > a.xFwd - a.xAft ? b : a));
    // Two cuts well inside the same compartment.
    const xm = (c.xAft + c.xFwd) / 2 + (c.xFwd - c.xAft) / 4;
    s.ship.breakHull(0, xm - 3.5, true, 1);
    s.ship.breakHull(0, xm + 3.5, true, 1);
    s.run(1);
    const slice = s.ship.segmentAt(xm);
    expect(s.ship.flooding.segOf!.includes(s.ship.segments.indexOf(slice))).toBe(false);
    s.run(60);
    expect(s.ship.worldCom(s.ship.segmentAt(xm)).y).toBeLessThan(-30);
  }, 240_000);

  it('slicing the same line again severs nothing twice', () => {
    const { ship } = make();
    const d = ship.damage, x = 150, top = ship.hull.top(x);
    for (let i = 0; i < 12; i++) d.cut(d.surfacePoint(x, 4, 1), d.surfacePoint(x, 8, 1), 0.02, 0);
    expect(d.sectionCuts.reduce((a, c) => a + c.dy, 0)).toBeCloseTo(4, 3);
    const n0 = ship.flooding.openings.length;
    for (let i = 0; i < 40; i++) d.cutDeck(v3(x, top, -5 + i * 0.05), v3(x, top, -5 + (i + 1) * 0.05), 0.02, 0);
    expect(ship.flooding.openings.length - n0).toBeLessThanOrEqual(1);
    ship.preStep(0.05, stillWater, 0);
    expect(ship.broken).toBe(false);
  });

  it('a cut made in many short strokes severs as much as one long one', () => {
    const { ship } = make();
    const d = ship.damage, x = 150, top = ship.hull.top(x) - 0.2;
    for (let y = 0.3; y < top - 0.01; y += 0.11) d.cut(d.surfacePoint(x, y, 1), d.surfacePoint(x, Math.min(top, y + 0.11), 1), 0.02, 0);
    expect(d.sectionCuts.reduce((a, c) => a + c.dy, 0)).toBeCloseTo(top - 0.3, 1);
  });
});

describe('steam and shafts', () => {
  it('losing the forepeak leaves her steaming; losing the stern stops only the screws; a break amidships ends both', () => {
    const at = (x: number) => { const s = make(); s.ship.propulsion.setImmediate('FULL_AHEAD'); s.ship.breakHull(0, x, true, 1); s.run(40); return s.ship; };
    const bow = at(240), stern = at(8), mid = at(130);
    expect(bow.boilerPressure).toBeGreaterThan(0.95);
    expect(bow.lights).toBeGreaterThan(0.95);
    expect(stern.boilerPressure).toBeGreaterThan(0.95);
    expect(mid.boilerPressure).toBeLessThan(0.2);
    expect(mid.lights).toBeLessThan(0.1);
  }, 300_000);
});

describe('reset and repair', () => {
  it('leave no crack, fatigue or tool damage behind on a hull that never parted', () => {
    for (const fix of ['reset', 'repairHull'] as const) {
      const s = make();
      s.run(0.2);
      s.ship.crack = { x: 130, hog: true, depth: 6, torn: 5.4, startedAt: 0 };
      s.ship.girder.fatigue.fill(0.05);
      s.run(0.2);
      expect(Math.min(...s.ship.girder.strength)).toBeLessThan(0.9);
      s.ship[fix]();
      s.run(0.2);
      expect(s.ship.crack).toBeNull();
      expect(Math.min(...s.ship.girder.strength)).toBeGreaterThan(0.999);
    }
  });
});

describe('foundering', () => {
  it('a capsized hull still afloat has not foundered', () => {
    const s = make();
    s.ship.flooding.damageTime = 0;
    // Bottom up, keel well clear of the water.
    s.ship.body.setRotation(quatFromEuler(Math.PI, 0, 0), true);
    s.ship.body.setTranslation({ x: 0, y: 8, z: 0 }, true);
    s.run(25);
    const keel = s.ship.hull.bottom(130), r = s.ship.body.translation();
    expect(Number.isFinite(keel + r.y)).toBe(true);
    expect(s.ship.founderedAt).toBeNull();
  }, 240_000);
});

describe('winch', () => {
  it.each([1 / 60, 0.25])('hauls a light slice no faster than its line speed (dt %f)', (dt) => {
    const s = make(dt);
    s.ship.breakHull(0, 250, true, 1);
    s.run(1);
    const p = s.ship.body.translation(), top = s.ship.hull.top(255);
    s.ship.addPull(v3(255, top, 0), v3(p.x + 255, p.y + 200, p.z), 600e6);
    let fastest = 0;
    for (let i = 0; i < 20 / dt; i++) { s.run(dt * 0.5); const v = s.ship.body.linvel(); fastest = Math.max(fastest, Math.hypot(v.x, v.y, v.z)); }
    expect(fastest).toBeGreaterThan(3);
    expect(fastest).toBeLessThan(35);
  }, 240_000);
});
