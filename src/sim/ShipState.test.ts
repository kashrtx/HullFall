import { beforeAll, describe, expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { G, v3 } from '../core/math';
import { ShipPhysics } from '../ship/ShipPhysics';
import { titanic } from '../ship/titanic/particulars';
import { WaveField } from '../world/Waves';
import { applyControls, applyState, captureState, readControls, type ShipStateMsg } from './ShipState';

beforeAll(async () => { await RAPIER.init(); });

const make = () => {
  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  return { world, phys: new ShipPhysics(titanic, world, { renderMeshes: false }) };
};

const snap = (phys: ShipPhysics, simTime: number): ShipStateMsg => ({
  type: 'state', ack: 0, simTime, stepMs: 0, ...structuredClone(captureState(phys, true)),
  events: { visuals: [], impacts: [], tears: [], blasts: [], ice: [], shatters: [] },
});

describe('worker state mirror', () => {
  it('keeps a jammed door open across snapshots and releases it after repair', () => {
    const { phys } = make(), mirror = make().phys;
    const door = phys.flooding.doors[0];
    door.open = door.jammed = true;
    applyState(mirror, snap(phys, 1));
    mirror.flooding.setDoors(false);
    expect(mirror.flooding.doors[0].open).toBe(true);
    phys.repairHull();
    applyState(mirror, snap(phys, 2));
    mirror.flooding.setDoors(false);
    expect(mirror.flooding.doors[0].open).toBe(false);
  });

  it('a mirror reads the same as the simulation, through damage and a break', () => {
    const sim = make(), mirror = make();
    const waves = new WaveField();
    waves.set({ significantHeight: 0 });
    let t = 0;
    const field = { head: (x: number, y: number, z: number) => waves.pressureHead(x, y, z, t) };
    sim.phys.applyIcebergDamage1912(0);
    sim.phys.damage.impact(v3(150, 4, sim.phys.hull.halfBreadth(150, 4)), 5e7, 3, 0);
    sim.phys.flooding.setDoors(true);
    for (let i = 0; i < 120; i++) {
      sim.phys.preStep(0.25, field, t);
      sim.world.step(sim.phys.events);
      sim.phys.postStep(0.25, t);
      t += 0.25;
    }
    sim.phys.breakHull(t, 120);
    sim.phys.preStep(0.25, field, t);
    sim.world.step(sim.phys.events);

    const breaks: string[] = [];
    mirror.phys.onBreak.push((_b, stage) => breaks.push(stage));
    applyState(mirror.phys, snap(sim.phys, t));

    const a = sim.phys.telemetry(t), b = mirror.phys.telemetry(t);
    for (const k of Object.keys(a) as (keyof typeof a)[]) {
      if (typeof a[k] === 'number') expect(b[k] as number, k).toBeCloseTo(a[k] as number, 5);
      else expect(b[k], k).toEqual(a[k]);
    }
    expect(mirror.phys.broken).toBe(true);
    expect(mirror.phys.hullBreak!.x).toBe(sim.phys.hullBreak!.x);
    expect(breaks).toEqual(['hinge']);
    expect(mirror.phys.flooding.openings.map((o) => [o.id, o.area])).toEqual(sim.phys.flooding.openings.map((o) => [o.id, o.area]));
    expect(mirror.phys.damage.totalLeakArea()).toBeCloseTo(sim.phys.damage.totalLeakArea(), 6);
    const cellOpen = mirror.phys.damage.cells.find((c) => c.opening);
    if (cellOpen) expect(mirror.phys.flooding.openings).toContain(cellOpen.opening);
    expect(Array.from(mirror.phys.girder.deflection)).toEqual(Array.from(sim.phys.girder.deflection));

    // Reset on the simulation side mends the mirror.
    sim.phys.reset();
    applyState(mirror.phys, snap(sim.phys, t));
    expect(mirror.phys.broken).toBe(false);
    expect(mirror.phys.telemetry(t).floodT).toBe(0);
  });

  it('a mirror breaks once, where the simulation broke, when she is cut through beside a bulkhead', () => {
    const sim = make(), mirror = make();
    const d = sim.phys.damage, bh = sim.phys.flooding.bulkheads[8].x, x = bh + 1.5, top = sim.phys.hull.top(x), hb = sim.phys.hull.halfBreadth(x, top - 0.1);
    for (const side of [1, -1]) d.cut(d.surfacePoint(x, 0.3, side), d.surfacePoint(x, top - 0.2, side), 0.02, 0);
    d.cutDeck(v3(x, top, -hb), v3(x, top, hb), 0.02, 0);
    if (!sim.phys.broken) sim.phys.breakHull(0, x);
    let mends = 0;
    const mend = mirror.phys.mend.bind(mirror.phys);
    mirror.phys.mend = () => { mends++; mend(); };
    for (let i = 0; i < 3; i++) applyState(mirror.phys, snap(sim.phys, 0));
    expect(mirror.phys.breaks.map((b) => b.x)).toEqual(sim.phys.breaks.map((b) => b.x));
    expect(mends).toBe(0);
  });

  it('controls carry the helm, tools and pulls to the simulation', () => {
    const main = make(), work = make();
    main.phys.propulsion.helmCommand = 12;
    main.phys.flooding.state[3].source = 2;
    main.phys.breakable = false;
    const p = main.phys.addPull(v3(100, 10, 14), v3(100, 10, 80), 5e6);
    const torn = new Set<number>();
    applyControls(work.phys, structuredClone(readControls(main.phys, 1, false, new WaveField().state, { x: 0, z: 0 })), torn);
    expect(work.phys.propulsion.helmCommand).toBe(12);
    expect(work.phys.flooding.state[3].source).toBe(2);
    expect(work.phys.breakable).toBe(false);
    expect(work.phys.pulls.map((q) => q.id)).toEqual([p.id]);
    torn.add(p.id);
    applyControls(work.phys, structuredClone(readControls(main.phys, 1, false, new WaveField().state, { x: 0, z: 0 })), torn);
    expect(work.phys.pulls).toEqual([]);
  });
});
