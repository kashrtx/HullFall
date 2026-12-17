/**
 * Headless run of the 1912 sinking: calm sea, starboard iceberg damage, watertight doors closed.
 * Run with:  npm run scenario
 *
 * Historical reference points (British & US inquiries):
 *   23:40  collision
 *   ~23:50 boiler room 6: water ~14 ft above the keel after about 10 minutes (Wilding)
 *   ~00:45 first lifeboat lowered; noticeable bow-down trim
 *   ~01:40 forecastle deck awash / water reaching the forward well deck
 *   02:17–02:18 lights fail, ship breaks up between the 3rd and 4th funnels (≈ bulkhead K) at 10–15° trim
 *               (break angle debated: Hackett & Bedford 1996 ≈ 11–15°; some survivor accounts steeper)
 *   02:20  foundered  →  2 h 40 min after the collision
 */
import { Distress } from './Distress';
import { it, expect } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { G, FT, RHO_SEA } from '../core/math';
import { ShipPhysics } from '../ship/ShipPhysics';
import { titanic } from '../ship/titanic/particulars';
import { stillWater } from './Hydrostatics';

it('1912 iceberg damage — flooding timeline', async () => {
  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  const rows: string[] = [];
  let t = 0, t0 = 0;
  const dt = 0.25;
  world.timestep = dt;
  const ship = new ShipPhysics(titanic, world, { renderMeshes: false });
  ship.onBreak.push((b, stage) => {
    const tm = ship.telemetry(t);
    rows.push(`*** ${clock(t - t0)} ${stage === 'hinge' ? `HULL FAILS (${b.hog ? 'hogging' : 'sagging'}) at bulkhead ${b.bulkhead}, x = ${b.x.toFixed(1)} m` : stage === 'separate' ? `upper hull torn through (hinge ${b.angle.toFixed(1)}°)` : `double bottom parts (hinge ${b.angle.toFixed(1)}°)`}  trim ${tm.trimDeg.toFixed(1)}°`);
  });
  let peakU = 0;

  // Settle for a minute, then strike.
  for (; t < 60; t += dt) { ship.preStep(dt, stillWater, t); world.step(); }
  t0 = t;
  ship.applyIcebergDamage1912(t);

  let peakFall = 0, impactSpeed = 0, bowBend = 0;
  ship.damage.onVisual.push(event => {
    if (event.type === 'crush' && event.c.bend && event.c.x > ship.p.lengthBP - 35 &&
        ship.worldCom().y < -3700 && event.c.dy > 0) bowBend = Math.max(bowBend, event.c.depth);
  });
  const fl = ship.flooding;
  rows.length = 0;
  const br6 = ship.compartments.findIndex((c) => c.name === 'Boiler room 6');
  const clock = (s: number) => {
    const m = Math.round(23 * 60 + 40 + s / 60);
    return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  };
  const waterHeightAboveKeel = (i: number) => {
    const c = ship.compartments[i], s = fl.state[i];
    if (s.volume < 1) return 0;
    const x = (c.xAft + c.xFwd) / 2;
    const r = ship.body.rotation(), p = ship.body.translation();
    // world y of the keel at x (small-angle: use rotation of (x,0,0))
    const q = r;
    const yk = p.y + 2 * (q.x * q.y + q.w * q.z) * x;
    return (s.sol.level - yk) / FT;
  };
  const sternTrim = () => {
    const q = ship.segments[1].body.rotation();
    const xy = 2 * (q.x * q.y + q.w * q.z);
    return (-Math.asin(Math.max(-1, Math.min(1, xy))) * 180) / Math.PI;
  };
  const alarm=new Distress();
  let orderedAt=-1;
  let nextLog = 0;
  let yieldLogged = false, crackLogged = -10;
  const start = Date.now();
  for (; t - t0 < 4 * 3600; t += dt) {
    // Ground contact changes the velocity in preStep. Measure the incoming speed.
    if (ship.broken && !bowBend && ship.worldCom().y < -3700) impactSpeed = -ship.body.linvel().y;
    ship.preStep(dt, stillWater, t);
    world.step(ship.events);
    ship.postStep(dt, t);
    const el = t - t0;
    if (ship.broken) peakFall = Math.max(peakFall, -ship.body.linvel().y);
    if(orderedAt<0 && alarm.observe(ship.telemetry(t),ship.broken,fl.state.some(c=>c.overtopping),dt)) orderedAt=el;
    if (!ship.broken) peakU = Math.max(peakU, ship.girder.utilisation);
    // Progressive failure milestones: permanent bend, crack start, crack depth.
    if (!ship.broken) {
      const pd = ship.plasticDeg();
      if (pd > 0.05 && !yieldLogged) { yieldLogged = true; rows.push(`*** ${clock(el)} hull starts to yield (permanent bend ${pd.toFixed(2)}°)`); }
      if (ship.crack && crackLogged < ship.crack.depth - 4) {
        crackLogged = ship.crack.depth;
        rows.push(`*** ${clock(el)} crack at x = ${ship.crack.x.toFixed(1)} m (${ship.crack.hog ? 'deck down' : 'bottom up'}) ${ship.crack.depth.toFixed(1)} m deep, bend ${pd.toFixed(2)}°, girder ${(ship.girder.utilisation * 100).toFixed(0)}%`);
      }
    }
    if (el >= nextLog) {
      const tm = ship.telemetry(t);
      const full = fl.state.map((s, i) => Math.round((100 * s.volume) / ship.compartments[i].capacity));
      rows.push(
        `${clock(el)} +${String(Math.round(el / 60)).padStart(3)}m  trim ${tm.trimDeg.toFixed(2).padStart(6)}°  heel ${tm.heelDeg.toFixed(2).padStart(6)}°` +
        `  draft F ${tm.draftFwd.toFixed(1).padStart(5)} A ${tm.draftAft.toFixed(1).padStart(5)} m  water ${tm.floodT.toFixed(0).padStart(6)} t` +
        `${tm.broken ? `  stern trim ${sternTrim().toFixed(0)}° y ${ship.segments[1].body.translation().y.toFixed(0)} bow y ${ship.body.translation().y.toFixed(0)} vy ${ship.body.linvel().y.toFixed(1)}` : ''}` +
        `${tm.broken && !tm.freed ? ` pull ${(ship.dbPull / 1e6).toFixed(0)} MN` : ''}` +
        `  girder ${(tm.girderUtil * 100).toFixed(0).padStart(3)}% @${tm.girderX.toFixed(0)}m${tm.broken ? ` hinge ${tm.hingeDeg.toFixed(1)}°` : ''}` +
        `  BR6 ${waterHeightAboveKeel(br6).toFixed(1).padStart(5)} ft  fill% (stern→bow) ${full.join(' ')}`,
      );
      nextLog += el < 600 ? 300 : el < 9200 ? 600 : 10;
    }
    if (ship.founderedAt !== null && t - ship.founderedAt > 540) break;
  }
  const tm = ship.telemetry(t);
  rows.push(tm.founderedAt === null
    ? `Did not founder within 4 h (water ${tm.floodT.toFixed(0)} t)`
    : `FOUNDERED ${Math.floor(tm.founderedAt / 3600)}h ${Math.round((tm.founderedAt % 3600) / 60)}m after the collision (${clock(tm.founderedAt)}). Historical: 2h 40m (02:20).`);
  rows.push(`Peak girder utilisation before failure: ${(peakU * 100).toFixed(0)}%`);
  rows.push(`Water at foundering: ${((fl.totalWater * RHO_SEA) / 1000).toFixed(0)} t · wall time ${((Date.now() - start) / 1000).toFixed(0)} s`);
  console.log({ peakFall, impactSpeed, bowBend });
  expect(bowBend).toBeGreaterThan(0);
  expect(impactSpeed).toBeGreaterThan(13.4);
  expect(peakFall).toBeLessThan(22.4);
  expect(ship.worldCom().y).toBeLessThan(-3750);
  rows.push('Abandon ship at '+clock(orderedAt));
  expect(orderedAt).toBeGreaterThan(0);
  expect(orderedAt).toBeLessThan((tm.founderedAt??0)-200);
  console.log('\n' + rows.join('\n'));
}, 900_000);
