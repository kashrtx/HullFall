import { beforeAll, describe, expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { G } from '../core/math';
import { HullGirder, TITANIC_GIRDER } from './HullGirder';
import { ShipPhysics } from '../ship/ShipPhysics';
import { titanic } from '../ship/titanic/particulars';
import { stillWater } from './Hydrostatics';
import { signedVolume } from '../ship/HullMesh';

beforeAll(async () => { await RAPIER.init(); });

describe('HullGirder', () => {
  it('weight curve keeps total mass and LCG', () => {
    const xs = new Float64Array(50).map((_, i) => i + 0.5);
    const w = HullGirder.weightCurve(xs, 1000, 22, (x) => Math.sin((Math.PI * x) / 50));
    const m = w.reduce((a, b) => a + b, 0);
    const mx = w.reduce((a, b, i) => a + b * xs[i], 0);
    expect(m).toBeCloseTo(1000, 6);
    expect(mx / m).toBeCloseTo(22, 3);
  });

  it('weight matching buoyancy everywhere gives no bending; end loads hog', () => {
    const g = new HullGirder({ ...TITANIC_GIRDER, stations: 40, x0: 0, x1: 100 }, 4e6, 50, () => 1);
    // Buoyancy exactly under each station's weight.
    for (let i = 0; i < g.n; i++) g.buoyancy[i] = g.baseMass[i] * G;
    g.update(G, [], [], []);
    expect(Math.max(...g.moment.map(Math.abs))).toBeLessThan(1);
    // Two weights at the ends, support unchanged + their weight spread amidships → hogging.
    for (let i = 0; i < g.n; i++) g.buoyancy[i] = g.baseMass[i] * G + (i >= 15 && i < 25 ? 2e6 * G / 10 : 0);
    g.update(G, [
      { id: 'a', label: '', massKg: 1e6, pos: { x: 1, y: 0, z: 0 } },
      { id: 'b', label: '', massKg: 1e6, pos: { x: 99, y: 0, z: 0 } },
    ], [], []);
    const mMid = g.moment[20];
    expect(mMid).toBeGreaterThan(0);
    // Simple statics: 1e6·g at each end, reaction spread over 37.5..62.5 → M(50) = 1e6 g (49) − 1e6 g·(6.25)
    expect(mMid / (1e6 * G)).toBeCloseTo(49 - 6.25, 0);
    expect(Math.abs(g.moment[0])).toBe(0);
    expect(Math.abs(g.moment[g.n])).toBeLessThan(1e-6 * Math.abs(mMid));
    // Elastic deflection: hogging lifts the middle relative to the ends.
    expect(g.deflection[20]).toBeGreaterThan(g.deflection[0]);
  });
});

describe('HullGirder on the seabed', () => {
  it('a hull held up only at its ends by the seabed sags like a simply supported beam', () => {
    const g = new HullGirder({ ...TITANIC_GIRDER, stations: 50, x0: 0, x1: 100 }, 4e6, 50, () => 1);
    const W = 4e6 * G;
    // No buoyancy (dry dock / ebb tide): all the weight goes into two seabed contacts near the ends.
    for (let k = 0; k < 40; k++) g.setSupport([{ x: 1, f: W / 2 }, { x: 99, f: W / 2 }], 1);
    g.update(G, [], [], []);
    expect(g.supportTotal / W).toBeCloseTo(1, 2);
    const mMid = g.moment[25];
    // Sagging (negative), ≈ W/2·49 − W/2·25 = 12 W about the middle.
    expect(mMid).toBeLessThan(0);
    expect(-mMid / W).toBeGreaterThan(11);
    expect(-mMid / W).toBeLessThan(13);
    expect(g.hogging).toBe(false);
    // The middle droops below the ends.
    expect(g.deflection[25]).toBeLessThan(g.deflection[0]);
  });

  it('overload leaves a permanent bend where the moment peaks, and it stays after the load goes', () => {
    const g = new HullGirder({ ...TITANIC_GIRDER, stations: 50, x0: 0, x1: 100 }, 4e6, 50, () => 1);
    const W = 4e6 * G;
    const cap = g.p.yieldStress * g.p.zDeck * g.p.ultimateHog;
    // Supported amidships only, with end weights sized to load the middle to ≈ 95 % of capacity.
    const P = (0.95 * cap) / 50;
    const items = [
      { id: 'a', label: '', massKg: P / G, pos: { x: 0.5, y: 0, z: 0 } },
      { id: 'b', label: '', massKg: P / G, pos: { x: 99.5, y: 0, z: 0 } },
    ];
    for (let k = 0; k < 40; k++) g.setSupport([{ x: 50, f: W + 2 * P }], 2);
    for (let t = 0; t < 20; t += 0.25) { g.update(G, items, [], []); g.yieldStep(0.25); }
    expect(g.utilisationAt(25)).toBeGreaterThan(0.85);
    // Hogging: plastic curvature of the w'' < 0 sign, largest amidships, none near the ends.
    expect(g.plastic[25]).toBeLessThan(0);
    expect(Math.abs(g.plastic[25])).toBeGreaterThan(Math.abs(g.plastic[5]));
    expect(g.plastic[2]).toBe(0);
    // Unload: the elastic part goes, the permanent hog stays (middle above the ends).
    g.support.fill(0);
    for (let i = 0; i < g.n; i++) g.buoyancy[i] = g.baseMass[i] * G;
    g.update(G, [], [], []);
    expect(g.deflection[25] - g.deflection[0]).toBeGreaterThan(0.05);
  });

  it('a hull touching down amidships with the ends unsupported hogs', () => {
    const g = new HullGirder({ ...TITANIC_GIRDER, stations: 50, x0: 0, x1: 100 }, 4e6, 50, () => 1);
    const W = 4e6 * G;
    for (let k = 0; k < 40; k++) g.setSupport([{ x: 50, f: W }], 4);
    g.update(G, [], [], []);
    expect(g.moment[25]).toBeGreaterThan(0);
    expect(g.deflection[25]).toBeGreaterThan(g.deflection[0]);
  });
});

describe('Titanic hull girder', () => {
  it('floating intact in still water: buoyancy bins add up and the girder is well within strength', () => {
    const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
    world.timestep = 1 / 30;
    const ship = new ShipPhysics(titanic, world, { renderMeshes: false });
    for (let t = 0; t < 60; t += 1 / 30) { ship.preStep(1 / 30, stillWater, t); world.step(); }
    const g = ship.girder;
    const sumB = g.buoyancy.reduce((a, b) => a + b, 0);
    expect(sumB / (ship.last!.force.y)).toBeCloseTo(1, 2);
    console.log(`intact: util ${g.utilisation.toFixed(3)} at x=${g.criticalX.toFixed(1)} hog=${g.hogging} deck ${(g.deckStress / 1e6).toFixed(1)} MPa, max defl ${Math.max(...g.deflection).toFixed(3)} m`);
    expect(g.utilisation).toBeLessThan(0.6);
    expect(g.utilisation).toBeGreaterThan(0.05);
    expect(ship.broken).toBe(false);
  });

  it('breaks into two floating pieces that conserve mass and keep a closed hull each', () => {
    const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
    const dt = 1 / 20;
    world.timestep = dt;
    const ship = new ShipPhysics(titanic, world, { renderMeshes: false });
    for (let t = 0; t < 10; t += dt) { ship.preStep(dt, stillWater, t); world.step(); }
    const m0 = ship.massProps.mass;
    // At a bulkhead: two whole sets of compartments, one either side.
    const bh = ship.flooding.bulkheads.reduce((a, b) => (Math.abs(b.x - 100) < Math.abs(a.x - 100) ? b : a));
    ship.breakHull(10, bh.x);
    expect(ship.segments.length).toBe(2);
    const [bow, stern] = ship.segments;
    expect(bow.massProps.mass + stern.massProps.mass).toBeCloseTo(m0, -3);
    expect(signedVolume(bow.mesh)).toBeGreaterThan(0);
    expect(signedVolume(stern.mesh)).toBeGreaterThan(0);
    expect(signedVolume(bow.mesh) + signedVolume(stern.mesh)).toBeCloseTo(signedVolume(ship.closedMesh), -2);
    for (let t = 10; t < 70; t += dt) { ship.preStep(dt, stillWater, t); world.step(); }
    for (const sg of ship.segments) {
      const p = sg.body.translation();
      expect(Number.isFinite(p.y)).toBe(true);
      expect(Math.abs(p.y)).toBeLessThan(30);
    }
    // The tear is open to the sea on both sides of the break, and the wrecked structure either side
    // of it has started opening from the moment she broke.
    expect(ship.hullBreak!.openings.length).toBeGreaterThan(2);
    expect(ship.hullBreak!.openings.slice(2).every((o) => o.area > 0)).toBe(true);
    expect(Math.abs(ship.hullBreak!.angle)).toBeLessThan(16);
    ship.reset();
    expect(ship.segments.length).toBe(1);
  });

  it('breaks between bulkheads where the load peaks, without leaving a sealed sliver of torn hull', () => {
    const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
    const dt = 1 / 20;
    world.timestep = dt;
    const ship = new ShipPhysics(titanic, world, { renderMeshes: false });
    for (let t = 0; t < 5; t += dt) { ship.preStep(dt, stillWater, t); world.step(); }
    const m0 = ship.massProps.mass;
    const split = ship.compartments.find((c) => c.xFwd - c.xAft > 12 && c.xAft > 80 && c.xFwd < 180)!;
    const x = split.xAft + (split.xFwd - split.xAft) * 0.6;   // the bow keeps the compartment
    ship.breakHull(5, x);
    expect(ship.hullBreak!.x).toBeCloseTo(x, 3);
    const [bow, stern] = ship.segments;
    expect(bow.massProps.mass + stern.massProps.mass).toBeCloseTo(m0, -3);
    // The stern's buoyancy hull ends at the compartment's after bulkhead (the torn part floods).
    const vClosed = signedVolume(ship.closedMesh);
    const vSum = signedVolume(bow.mesh) + signedVolume(stern.mesh);
    expect(vSum).toBeLessThan(vClosed);
    expect(stern.xb).toBeCloseTo(x, 3);
    // The torn compartment is open to the sea.
    const i = ship.compartments.indexOf(split);
    expect(ship.hullBreak!.openings.some((o) => o.compartment === i)).toBe(true);
    ship.reset();
  });
});
