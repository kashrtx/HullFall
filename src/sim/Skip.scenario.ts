import { expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { G } from '../core/math';
import { ShipPhysics } from '../ship/ShipPhysics';
import { linerSpec } from '../ship/titanic/particulars';
import { stillWater } from './Hydrostatics';
import { captureState, applyState } from './ShipState';
it('agrees on survival and reaches the last ten minutes from the bridge forecast in both scenarios', async () => {
  await RAPIER.init();
  for (const open of [false, true, null]) {
    const world = new RAPIER.World({x:0,y:-G,z:0});
    const ship = new ShipPhysics(linerSpec(open === null ? 'RMS Titanic' : 'HMHS Britannic', false), world,{renderMeshes:false});
    world.timestep = .25;
    ship.reset(open === null ? 3800 : 120);
    ship.setWardPorts(open === true);
    ship.flooding.setDoors(false);
    if (open === null) ship.applyIcebergDamage1912(0);
    else ship.applyMineDamage1916(0);
    for(let t=0;t<180;t+=.25) {
      ship.preStep(.25,stillWater,t); world.step(ship.events); ship.postStep(.25,t);
    }
    const v = ship.lookAhead(180).advance(4000)!;
    expect(v.floats).toBe(open === false);
    const mirror = new ShipPhysics(ship.p,world,{renderMeshes:false});
    applyState(mirror, {
      ...captureState(ship, true, true), type: 'state', ack: 0, simTime: 180, stepMs: 0,
      events: { visuals: [], impacts: [], tears: [], blasts: [], ice: [], shatters: [] },
    });
    expect(mirror.lookAhead(180).advance(4000)).toEqual(v);
    if (open !== false) {
      const jump = mirror.lookAhead(180).toward(v.secs - 600, 4000);
      if (!jump || jump === 'lost') throw Error('Failed to reach the final ten minutes');
      ship.jumpAhead(jump);
      const remaining = ship.lookAhead(180).advance(4000)!;
      expect(remaining.secs).toBeGreaterThan(540);
      expect(remaining.secs).toBeLessThan(660);
    }
    ship.events.free();
    mirror.events.free();
    world.free();
  }
});
