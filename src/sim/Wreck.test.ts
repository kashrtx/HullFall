import { beforeAll, describe, expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { G, rotate, rotateInv, v3 } from '../core/math';
import { ShipPhysics } from '../ship/ShipPhysics';
import { titanic } from '../ship/titanic/particulars';
import { stillWater } from './Hydrostatics';

beforeAll(async () => { await RAPIER.init(); });

describe('the wreck', () => {
  it('goes to the bottom in pieces that neither pass through one another nor stay standing on end', () => {
    const world = new RAPIER.World({ x: 0, y: -G, z: 0 }), dt = 1 / 30;
    world.timestep = dt;
    const s = new ShipPhysics(titanic, world, { renderMeshes: false });
    s.seabedDepth = 250;
    s.applyIcebergDamage1912(0);
    for (let i = 0; i < 7; i++) s.flooding.state[15 - i].source = 160;
    let broke = 0, deepest = 0;
    for (let t = 0, n = 0; t < 400 && (!broke || t < broke + 170); t += dt, n++) {
      s.preStep(dt, stillWater, t); world.step(s.events); s.postStep(dt, t);
      if (s.broken && !broke) broke = t;
      if (!broke || n % 10) continue;
      // How far the skin of one piece is inside another.
      for (const A of s.segments) for (const B of s.segments) {
        if (A === B) continue;
        const pa = A.body.translation(), pb = B.body.translation();
        for (let x = A.xa + 1; x < A.xb; x += 6) for (const y of [2, 10, 18]) for (const side of [-1, 0, 1]) {
          const w = rotate(A.body.rotation(), v3(x, y, side * s.hull.halfBreadth(x, y)));
          const q = rotateInv(B.body.rotation(), v3(w.x + pa.x - pb.x, w.y + pa.y - pb.y, w.z + pa.z - pb.z));
          if (q.x < B.xa || q.x > B.xb) continue;
          deepest = Math.max(deepest, Math.min(q.x - B.xa, B.xb - q.x, s.hull.halfBreadth(q.x, Math.min(Math.max(q.y, 0.5), 18)) - Math.abs(q.z), s.hull.top(q.x) - q.y, q.y));
        }
      }
    }
    expect(broke).toBeGreaterThan(0);
    expect(s.segments.length).toBeGreaterThan(1);
    expect(deepest).toBeLessThan(2);
    for (const A of s.segments) {
      expect(A.body.translation().y).toBeLessThan(-200);                                   // on the bottom
      expect(Math.abs(rotate(A.body.rotation(), v3(1, 0, 0)).y)).toBeLessThan(0.5);         // lying, not standing
    }
    // Continue at the quarter-second step used in fast forward.
    world.timestep = 0.25;
    const resting = s.segments.map(({body}) => ({ p: body.worldCom(), q: body.rotation() }));
    for (let t = broke + 171; t < broke + 291; t += 0.25) {
      s.preStep(0.25, stillWater, t); world.step(s.events); s.postStep(0.25, t);
    }
    expect(s.beachedAt).toBeNull();
    s.segments.forEach(({ body }, i) => {
      const { p, q } = resting[i], end = body.worldCom();
      expect(Math.hypot(end.x - p.x, end.z - p.z)).toBeLessThan(1);
      const a = rotate(q, v3(1, 0, 0)), b = rotate(body.rotation(), v3(1, 0, 0));
      expect(Math.abs(a.x * b.z - a.z * b.x)).toBeLessThan(0.02);
    });
  }, 60000);
});
