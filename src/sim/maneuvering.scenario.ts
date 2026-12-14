/**
 * Headless speed & turning trials (npm run scenario).
 *
 * Targets:
 *  - Speed/rpm: Halpern, "Speed and Revolutions" — 75 rpm ≈ 22.15 kn, 50 rpm ≈ 15.7 kn (Olympic-class trials, +1.45% for Titanic).
 *  - Turn: Halpern, "Two Points in 37 Seconds" — from 21.5 kn, hard over (40°): 22.5° heading change 37 s
 *    after the helm order; advance ≈ 1300 ft at that point; tactical diameter ≈ 3850 ft (1173 m);
 *    speed in the steady turn ≈ 17.4 kn; steady heel a few degrees outward.
 */
import { it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { G } from '../core/math';
import { ShipPhysics } from '../ship/ShipPhysics';
import { titanic } from '../ship/titanic/particulars';
import { stillWater } from './Hydrostatics';
import type { OrderKey } from '../ship/titanic/machinery';

const KN = 0.514444;

async function make() {
  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  const dt = 1 / 30;
  world.timestep = dt;
  const ship = new ShipPhysics(titanic, world, { renderMeshes: false });
  let t = 0;
  const run = (secs: number, each?: (t: number) => void) => {
    const end = t + secs;
    for (; t < end; t += dt) { ship.preStep(dt, stillWater, t); world.step(); each?.(t); }
  };
  return { world, ship, run, get t() { return t; } };
}

const speedKn = (ship: ShipPhysics) => { const v = ship.body.linvel(); return Math.hypot(v.x, v.z) / KN; };

it('speed trials', async () => {
  for (const order of ['HALF_AHEAD', 'FULL_AHEAD'] as OrderKey[]) {
    const s = await make();
    s.ship.propulsion.setImmediate(order);
    // Give the ship a head start near the expected speed so it converges quickly.
    s.ship.body.setLinvel({ x: 9, y: 0, z: 0 }, true);
    s.run(900);
    const p = s.ship.propulsion;
    console.log(`${order}: ${p.engines.port.rpm} rpm, turbine ${p.turbineRpm.toFixed(0)} → ${speedKn(s.ship).toFixed(2)} kn  (thrust ${(p.thrust.port / 1e3).toFixed(0)}/${(p.thrust.centre / 1e3).toFixed(0)} kN)`);
  }
});

it('turning circle', async () => {
  const s = await make();
  const { ship } = s;
  ship.propulsion.setImmediate('FULL_AHEAD');
  ship.body.setLinvel({ x: 21.5 * KN, y: 0, z: 0 }, true);
  ship.propulsion.kt0 *= 1; // keep full power
  s.run(240);
  // Trim speed to 21.5 kn at the order: scale velocity
  const u = speedKn(ship);
  console.log(`approach speed ${u.toFixed(2)} kn`);
  const p0 = ship.body.translation();
  const head0 = ship.telemetry(s.t).headingDeg;
  const t0 = s.t;
  ship.propulsion.helmCommand = 40; // hard a-starboard (modern sense: bow to starboard)
  let printed37 = false, maxHeel = 0, minHeel = 0;
  let tactical: number | null = null, minZ = 0, maxZ = 0;
  let turned = 0, lastH = head0;
  s.run(600, (t) => {
    const tel = ship.telemetry(t);
    let dh = tel.headingDeg - lastH; if (dh > 180) dh -= 360; if (dh < -180) dh += 360;
    turned += dh; lastH = tel.headingDeg;
    const p = ship.body.translation();
    const dx = p.x - p0.x, dz = p.z - p0.z;
    minZ = Math.min(minZ, dz); maxZ = Math.max(maxZ, dz);
    maxHeel = Math.max(maxHeel, tel.heelDeg); minHeel = Math.min(minHeel, tel.heelDeg);
    if (!printed37 && t - t0 >= 37) {
      printed37 = true;
      console.log(`37 s: turned ${turned.toFixed(1)}°, advance ${(dx / 0.3048).toFixed(0)} ft, transfer ${(dz / 0.3048).toFixed(0)} ft, ${tel.speedKn.toFixed(1)} kn, rudder ${ship.propulsion.rudderAngle.toFixed(0)}°`);
    }
    if (tactical === null && Math.abs(turned) >= 180) {
      tactical = Math.abs(dz);
      console.log(`180° at ${(t - t0).toFixed(0)} s: tactical diameter ${tactical.toFixed(0)} m (${(tactical / 0.3048).toFixed(0)} ft), ${tel.speedKn.toFixed(1)} kn, heel ${tel.heelDeg.toFixed(1)}°`);
    }
  });
  const tel = ship.telemetry(s.t);
  console.log(`after 600 s: turned ${turned.toFixed(0)}°, ${tel.speedKn.toFixed(1)} kn, heel ${tel.heelDeg.toFixed(1)}° (range ${minHeel.toFixed(1)}..${maxHeel.toFixed(1)}), z span ${(maxZ - minZ).toFixed(0)} m`);
});
