import { beforeAll, describe, expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { G, rng, v3 } from '../core/math';
import { ShipPhysics } from '../ship/ShipPhysics';
import { titanic } from '../ship/titanic/particulars';
import { WaveField, defaultSeaState } from '../world/Waves';

beforeAll(async () => { await RAPIER.init(); });

/**
 * Random sequences of every destruction tool, at the real-time step and at the longest one the
 * simulation uses: whatever the player does, the state must stay finite and physically bounded.
 */
describe.each([1 / 60, 0.25])('random destruction, dt = %f s', (dt) => {
  it.each([1, 2, 3, 4, 5, 6])('seed %i stays finite and bounded', (seed) => {
    const r = rng(seed * 7919), world = new RAPIER.World({ x: 0, y: -G, z: 0 });
    world.timestep = dt;
    const ship = new ShipPhysics(titanic, world, { renderMeshes: false });
    ship.seabedDepth = seed % 2 ? 200 : 3800;
    const waves = new WaveField({ ...defaultSeaState, significantHeight: (seed % 3) * 3 });
    let t = 0, worstV = 0, worstW = 0;
    const field = { head: (x: number, y: number, z: number) => waves.pressureHead(x, y, z, t) };
    const d = ship.damage;
    for (let i = 0; i < 24; i++) {
      const x = -8 + r() * 274, side = r() < 0.5 ? 1 : -1, top = ship.hull.top(x), y = 0.5 + r() * (top - 1);
      switch (Math.floor(r() * 8)) {
        case 0: d.impact(d.surfacePoint(x, y, side), 10 ** (6 + 3 * r()), 2, t); break;
        case 1: {   // as Tools.explode: up to 2 t of TNT, with its impulse
            const e = d.explode(d.surfacePoint(x, y, side), 10 ** (1 + 2.3 * r()), 0, y < 10, t);
            ship.applyImpulseAt(v3(x, y, side * ship.hull.halfBreadth(x, y)), v3(0, 0, -side), e.impulse);
            break;
          }
        case 2: case 3: {
          for (const s of [1, -1]) d.cut(d.surfacePoint(x, 0.3, s), d.surfacePoint(x, top - 0.2, s), 0.02, t);
          const hb = ship.hull.halfBreadth(x, top - 0.1);
          d.cutDeck(v3(x, top, -hb), v3(x, top, hb), 0.02, t);
          break;
        }
        case 4: ship.flooding.state[Math.floor(r() * ship.compartments.length)].source = r() * 40; break;
        case 5: {
          const sg = ship.segmentAt(x), p = sg.body.translation();
          ship.addPull(v3(x, top, 0), v3(p.x + (r() - 0.5) * 400, p.y + r() * 300, p.z + (r() - 0.5) * 400), 10 ** (7 + 1.8 * r()));
          break;
        }
        case 6: ship.pulls = []; ship.applyImpulseAt(v3(x, y, 0), v3(0, 0, -side), Math.sqrt(2 * 5e4 * 1e8)); break;   // heaviest hammer blow
        default: ship.applyIcebergDamage1912(t);
      }
      for (let k = 0, n = Math.round((dt > 0.1 ? 8 : 2) / dt); k < n; k++) {
        ship.preStep(dt, field, t); world.step(ship.events); ship.postStep(dt, t); t += dt;
        for (const sg of ship.segments) {
          const p = sg.body.translation(), v = sg.body.linvel(), w = sg.body.angvel();
          const speed = Math.hypot(v.x, v.y, v.z), spin = Math.hypot(w.x, w.y, w.z);
          if (!Number.isFinite(speed + spin + p.x + p.y + p.z)) throw new Error(`not finite at t = ${t.toFixed(2)}, piece [${sg.xa.toFixed(0)}, ${sg.xb.toFixed(0)}]`);
          worstV = Math.max(worstV, speed); worstW = Math.max(worstW, spin);
        }
      }
      for (const s of ship.flooding.state) expect(Number.isFinite(s.volume) && s.volume >= 0).toBe(true);
    }
    console.log(`dt ${dt.toFixed(3)} seed ${seed}: ${ship.segments.length} pieces, fastest ${worstV.toFixed(1)} m/s, spin ${worstW.toFixed(2)} rad/s, openings ${ship.flooding.openings.length}`);
    expect(worstV).toBeLessThan(80);
    expect(worstW).toBeLessThan(4);
  }, 300_000);
});
