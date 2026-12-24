import { it, expect, vi } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { Group, Vector3 } from 'three/webgpu';

import { stillWater } from '../sim/Hydrostatics';
import { ShipEntity } from '../ship/ShipEntity';
import { linerSpec } from '../ship/titanic/particulars';
import { Evacuation } from '../render/Evacuation';
import type { AudioEngine } from '../audio/AudioEngine';

import { Fleet } from './Fleet';
import { Traffic } from './Traffic';
import { Rescue } from './Rescue';
import { WaveField } from './Waves';


vi.mock('../audio/AudioEngine', () => ({
  Emitter: class {
    setLevel() {}
    setPosition() {}
  },
}));

vi.mock('../render/Effects', () => ({ Effects: class { group = new Group(); reset() {} } }));

it.each(['RMS Titanic', 'RMS Olympic', 'HMHS Britannic'] as const)(
  '%s dispatches one liner, picks up all lifeboats, watches the wreck and departs', async name => {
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

  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const ship = new ShipEntity(linerSpec(name), world);
  ship.syncVisual(0);
  const evacuation = new Evacuation(ship, audio, () => {});
  const fleet = new Fleet(ship, new WaveField());
  await fleet.prepare();
  const traffic = new Traffic(fleet, ship.phys);
  const rescue = new Rescue(fleet, traffic, ship, evacuation);
  expect(rescue.request()).toBe(true);
  expect(rescue.request()).toBe(false);
  const responder = rescue.responder!;
  const p = responder.phys;
  const tel = ship.phys.telemetry(0);
  tel.trimDeg = 15;
  tel.draftFwd = 26;
  tel.speedKn = 0;
  tel.floodT = 9500;
  tel.inflowTps = 20;
  const dt = 0.25;
  p['world'].timestep = dt;
  for (let t = 0; t < 1100; t += dt) {
    rescue.update(dt);
    p.preStep(dt, stillWater, t);
    p['world'].step(p.events);
    p.postStep(dt, t);
    evacuation.update(dt, t, tel, () => 0, new Vector3(), false, 1);
    if (t >= 600 && !evacuation.awaitingPickup) break;
  }
  expect(evacuation.save().boats.filter(b => b.status === 'rescued')).toHaveLength(name === 'HMHS Britannic' ? 38 : 20);
  expect(rescue.status).toContain('boarding');
  ship.phys.founderedAt = 1200;
  rescue.update(1);
  expect(rescue.status).toContain('watch');
  rescue.update(46);
  expect(rescue.status).toContain('outbound');
  expect(traffic.behaviorOf(responder)).toBe('business');
  fleet.manual(responder);
  expect(traffic.behaviorOf(responder)).toBe('hold');
  expect(rescue.responder).toBeUndefined();
  fleet.removeShip(responder);
  expect(fleet.ships).toHaveLength(0);
  const other = fleet.available[1];
  expect(fleet.place(other, 20, 500, 0, 12)).toBeNull();
  const placed = fleet.ships[0];
  expect(placed.p.name).toBe(other);
  expect(fleet.course(placed)?.knots).toBeCloseTo(12, 1);
  traffic.command(placed, 'ram');
  fleet.manual(placed);
  fleet.order(placed, { knots: -9 });
  traffic.update(1, { busy: 'off', enabled: true });
  expect(traffic.behaviorOf(placed)).toBe('hold');
  expect(placed.phys.propulsion.engines.port.order).toBe('SLOW_ASTERN');
  fleet.options.liner = other;
  fleet.remove();
  expect(fleet.ships).toHaveLength(0);
  rescue.update(1);
  expect(rescue.responder).toBeUndefined();
  expect(rescue.request()).toBe(true);
  rescue.cancel();
  expect(rescue.responder).toBeUndefined();
  expect(evacuation.rescuePoint?.(0, new Vector3())).toBeUndefined();
  fleet.remove(true);
  world.free();
  for (const entry of fleet['pool'].values()) entry.world.free();
  vi.unstubAllGlobals();
});
