/**
 * Headless run of the mine of 21 November 1916 (Kea Channel, 120 m deep) on each of the three sisters: calm sea, the
 * same damage to her starboard bow, the door between boiler rooms 6 and 5 jammed open. Run with:  npm run scenario
 *
 * Britannic, her ward ports open as her nurses had them, should founder in about 55 minutes, listing to starboard, and
 * go down whole: her stem strikes the bottom while she is still afloat aft, bending her bow, and she settles on her
 * starboard side. With her ports shut she should float. Titanic and Olympic, with the same ports open, are tried too.
 */
import { expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { Distress } from './Distress';
import { G } from '../core/math';
import { ShipPhysics } from '../ship/ShipPhysics';
import { linerSpec, type Liner } from '../ship/titanic/particulars';
import { stillWater } from './Hydrostatics';

const fate = async (name: Liner, ports: boolean) => {
  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  const dt = 0.25;
  world.timestep = dt;
  const ship = new ShipPhysics(linerSpec(name, ports), world, { renderMeshes: false });
  ship.reset(120);
  expect(ship.groundY(0, 0)).toBe(-120);
  ship.setWardPorts(ports);
  let t = 0;
  for (; t < 30; t += dt) { ship.preStep(dt, stillWater, t); world.step(ship.events); ship.postStep(dt, t); }
  const t0 = t;
  ship.flooding.setDoors(false);
  ship.applyMineDamage1916(t);
  const alarm=new Distress(); let first=-1;
  let maxHeel = 0, bentAt: number | null = null;
  const rows: string[] = [];
  let next = 0;
  for (; t - t0 < 3 * 3600; t += dt) {
    ship.preStep(dt, stillWater, t); world.step(ship.events); ship.postStep(dt, t);
    const tm = ship.telemetry(t);
    if(alarm.observe(tm,ship.broken,ship.flooding.state.some(c=>c.overtopping),dt) && first<0)first=t-t0;
    maxHeel = Math.max(maxHeel, tm.heelDeg);
    if (bentAt === null && !ship.bowStrike1916) bentAt = (t - t0) / 60;
    if (t - t0 >= next) { rows.push(`${name.padEnd(15)} ports ${ports ? 'open' : 'shut'} +${String(Math.round((t - t0) / 60)).padStart(3)} min  water ${tm.floodT.toFixed(0).padStart(6)} t  heel ${tm.heelDeg.toFixed(1).padStart(5)}°  trim ${tm.trimDeg.toFixed(1).padStart(5)}°`); next += 600; }
    if (tm.foundered) break;
  }
  const tm = ship.telemetry(t);
  console.log(rows.join('\n') + `\n${name} ports ${ports ? 'open' : 'shut'}: ${tm.foundered ? `FOUNDERED ${Math.round((tm.founderedAt ?? 0) / 60)} min after the blast` : 'AFLOAT after 3 h'}, ${ship.segments.length} piece(s), heel ${tm.heelDeg.toFixed(0)}° at the end (most ${maxHeel.toFixed(0)}°)${bentAt !== null ? `, bow bent on the bottom at ${bentAt.toFixed(0)} min` : ''}`);
  console.log(name,ports,'abandon ship at',first);
  if(ports){expect(first).toBeGreaterThan(0);expect(first).toBeLessThan(t-t0-100);}
  else expect(first).toBe(-1);
  const r = { foundered: tm.foundered, at: (tm.founderedAt ?? Infinity) / 60, pieces: ship.segments.length, heel: tm.heelDeg, bent: bentAt !== null };
  ship.events.free(); world.free();
  return r;
};

it('the mine of 1916, the three sisters', async () => {
  const b = await fate('HMHS Britannic', true);
  expect(b.foundered).toBe(true);
  expect(b.at).toBeGreaterThan(45); expect(b.at).toBeLessThan(65);
  expect(b.pieces).toBe(1);           // she went down whole
  expect(b.heel).toBeGreaterThan(30); // on her starboard side
  expect(b.bent).toBe(true);          // her bow struck the bottom
  const shut = await fate('HMHS Britannic', false);
  expect(shut.foundered).toBe(false);
  for (const name of ['RMS Olympic', 'RMS Titanic'] as const) {
    expect(await fate(name, true)).toMatchObject({ foundered: true, bent: true });
  }
});
