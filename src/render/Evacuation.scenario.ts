import { it, expect, vi } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { Vector3 } from 'three/webgpu';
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
    tel.floodT = 2400;
    for (let t = 1; t <= 20; t++) tick(t);
    expect(evacuation.save().boats.some((b) => b.status === 'lowering')).toBe(true);
    const paused = evacuation.save();
    tick(20, true);
    expect(evacuation.save()).toEqual(paused);
    for (let t = 21; t <= 200; t++) tick(t);
    expect(splash).toHaveBeenCalledTimes(count);
    expect(evacuation.survivors).toHaveLength(count);
    expect(audio.recordings.hit).toHaveBeenCalled();
    const saved = evacuation.save();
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
    tick(201);
    expect(evacuation.survivors).toHaveLength(count);
    ship.phys.repairHull();
    expect(evacuation.survivors).toHaveLength(0);
    // Cut away before the order to abandon ship. It cannot be used twice.
    ship.fittings.boatStations()[0].launch();
    tick(202);
    expect(evacuation.survivors).toHaveLength(count - 1);
    ship.phys.events.free();
    world.free();
  }
  vi.unstubAllGlobals();
});
