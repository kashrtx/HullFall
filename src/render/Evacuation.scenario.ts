import { it, expect, vi } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { Vector3 } from 'three/webgpu';
import { Morning1916 } from '../sim/Morning1916';
import { stillWater } from '../sim/Hydrostatics';
import { ShipEntity } from '../ship/ShipEntity';
import { linerSpec } from '../ship/titanic/particulars';
import { Evacuation } from './Evacuation';
import type { AudioEngine } from '../audio/AudioEngine';

vi.mock('../audio/AudioEngine', () => ({
  Emitter: class {
    setLevel() {}
    setPosition() {}
  },
}));

it('launches the actual fittings, floats, saves and collects each party once', async () => {
  await RAPIER.init();
  vi.stubGlobal('document', {
    createElement: () => ({
      getContext: () => ({
        fillRect() {},
        fillText() {},
        measureText: () => ({ width: 10 }),
      }),
    }),
  });
  const audio = { ctx: { currentTime: 0 }, recordings: { bed() {}, hit: vi.fn() } } as unknown as AudioEngine;
  for (const name of ['RMS Titanic', 'RMS Olympic', 'HMHS Britannic'] as const) {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    const ship = new ShipEntity(linerSpec(name, false), world);
    ship.syncVisual(0);
    const count = name === 'HMHS Britannic' ? 38 : 20;
    expect(ship.fittings.boatStations()).toHaveLength(count);
    const splash = vi.fn();
    const evacuation = new Evacuation(ship, audio, splash);
    const tel = ship.phys.telemetry(0);
    const tick = (t: number, paused = false) => evacuation.update(1, t, tel, () => 0, new Vector3(), paused, 1);
    tick(0);
    expect(evacuation.save().boats).toHaveLength(0);
    expect(ship.fittings.bowerAnchors()).toHaveLength(2);
    tel.floodT = 2400;
    for (let i = 0; i < 600; i++) tick(i);
    expect(evacuation.save().boats).toHaveLength(0);
    expect(evacuation.save().rockets).toBe(0);
    tel.speedKn = 15;
    tel.inflowTps = 25;
    tel.draftFwd = 16;
    for (let i = 0; i < 90; i++) {
      tel.floodT += 25;
      tick(i);
    }
    expect(evacuation.evacuationOrdered).toBe(true);
    expect(evacuation.save().boats.every((b) => b.status === 'waiting')).toBe(true);
    tel.speedKn = 0;
    tel.inflowTps = 5;
    for (let t = 1; t <= 20; t++) {
      tel.floodT += 5;
      tick(t);
    }
    expect(evacuation.save().boats.some((b) => b.status === 'lowering')).toBe(true);
    const paused = evacuation.save();
    tick(20, true);
    expect(evacuation.save()).toEqual(paused);
    for (let t = 21; t <= 1800; t++) {
      tel.floodT += 5;
      tick(t);
    }
    expect(splash).toHaveBeenCalledTimes(count);
    expect(evacuation.survivors).toHaveLength(count);
    expect(audio.recordings.hit).toHaveBeenCalled();
    const saved = evacuation.save();
    const board = vi.fn(() => true);
    const target = evacuation.survivors[0].position.clone();
    evacuation.rescuePoint = id => id === 0 ? { x: target.x + 25, z: target.z, board } : undefined;
    for (let i = 0; i < 50; i++) tick(1800 + i);
    expect(board).toHaveBeenCalledTimes(1);
    expect(evacuation.collect(0)).toBe(0);
    evacuation.rescuePoint = undefined;
    ship.reset();
    expect(evacuation.survivors).toHaveLength(0);
    evacuation.reset(saved);
    expect(evacuation.save()).toEqual(saved);
    evacuation.shiftOrigin(100, 20);
    for (const party of evacuation.survivors) {
      expect(party.position.x).toBeCloseTo(saved.boats[party.id].position[0] - 100);
      expect(evacuation.collect(party.id)).toBe(party.count);
      expect(evacuation.collect(party.id)).toBe(0);
    }
    ship.reset();
    tel.trimDeg = 15;
    tel.draftFwd = 26;
    tick(201);
    expect(evacuation.survivors).toHaveLength(0);
    for (let i = 0; i < 420; i++) tick(202+i);
    expect(evacuation.survivors).toHaveLength(count);
    ship.phys.repairHull();
    expect(evacuation.survivors).toHaveLength(0);
    // Cut away before the order to abandon ship. It cannot be used twice.
    ship.fittings.boatStations()[0].launch();
    for (let i = 0; i < 420; i++) tick(202+i);
    expect(evacuation.survivors).toHaveLength(count - 1);
    if (name === 'RMS Titanic') {
      ship.reset();
      const phys = ship.phys, dt = 0.25;
      world.timestep = dt;
      phys.applyIcebergDamage1912(0);
      const launches: number[] = [], falls: string[] = [];
      ship.funnels.onFall = label => falls.push(label);
      let firstDark = -1, fracture = -1;
      for (let t = 0; t < 11000; t += dt) {
        phys.preStep(dt, stillWater, t);
        world.step(phys.events);
        phys.postStep(dt, t);
        if (t % 2 !== 0 && t < 9400) continue;
        ship.snapshot(t);
        ship.syncVisual(t);
        const step = t < 9400 ? 2 : dt;
        const tel = phys.telemetry(t);
        ship.funnels.update(step, ship.pieceRefs(), phys.breaks.map(b => b.x), () => -3800,
          phys.breaks.filter(b => b.separated).map(b => b.x));
        evacuation.update(step, t, tel, () => 0, new Vector3(), false, 1, '1912');
        if (phys.lampLevel(t) < .01 && firstDark < 0) firstDark = t;
        if (phys.broken && fracture < 0) fracture = t;
        while (launches.length < evacuation.survivors.length) launches.push(t);
        if (phys.founderedAt !== null && t > phys.founderedAt + 10) break;
      }
      console.log({ launches, falls, firstDark, fracture });
      expect(launches[0]).toBeGreaterThanOrEqual(65*60);
      expect(launches[0]).toBeLessThan(67*60);
      expect(launches).toHaveLength(20);
      expect(launches[17]).toBeLessThan(147*60);
      expect(launches[18]).toBeGreaterThan(150*60);
      expect(falls.filter(s=>s.startsWith('Funnel'))).toHaveLength(4);
      expect(firstDark).toBeGreaterThan(0);
      expect(firstDark).toBeLessThanOrEqual(fracture);
    }
    if (name === 'HMHS Britannic') {
      ship.phys.seabedDepth = 120;
      ship.reset();
      const phys = ship.phys,
        morning = new Morning1916(phys);
      const impacts = vi.fn();
      evacuation.onImpact = impacts;
      morning.onEvent = (e) => {
        if (e === 'boats') evacuation.prematureLaunch();
      };
      morning.start();
      const dt = 0.25;
      world.timestep = dt;
      let firstClear = -1;
      for (let t = 0; t < 3900; t += dt) {
        if (t === 30) phys.applyMineDamage1916(t);
        phys.preStep(dt, stillWater, t);
        world.step(phys.events);
        phys.postStep(dt, t);
        morning.update(t);
        if (t >= 1450) {
          ship.snapshot(t);
          ship.syncVisual(t);
        }
        evacuation.update(dt, t, phys.telemetry(t), () => 0, new Vector3(), false, 0);
        if (evacuation.survivors.length === 36 && firstClear < 0) firstClear = t;
        if (phys.founderedAt !== null) break;
      }
      expect(firstClear).toBeGreaterThan(0);
      expect(firstClear).toBeLessThan(phys.founderedAt!);
      expect(impacts).toHaveBeenCalledTimes(2);
      ship.reset();
      phys.propulsion.setImmediate('STOP');
      evacuation.prematureLaunch();
      const stopped = phys.telemetry(0);
      for (let i = 0; i < 90; i++) evacuation.update(1, i, stopped, () => 0, new Vector3(), false, 0);
      expect(impacts).toHaveBeenCalledTimes(2);
      expect(evacuation.survivors).toHaveLength(2);
    }
    ship.phys.events.free();
    world.free();
  }
  vi.unstubAllGlobals();
});
