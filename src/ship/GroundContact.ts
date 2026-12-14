import { G, rotate, rotateInv, v3, type Quat, type Vec3 } from '../core/math';
import type { Ground } from '../world/Terrain';
import type { HullSegment } from './ShipPhysics';

/** Spacing of the points of her skin that can touch rough ground (m along her). */
const STEP = 6;
/** What ground and bottom plating bear before they give way, over one point's share (N, at the surface and for each metre in). */
const BEARS = 6e7, BEARS_DEEPER = 5e7;
const MU = 0.7, SLOP = 0.15, OUT = 0.25;

export interface Touch { pts: Vec3[]; x: number[]; f: number[]; J: number; up: Vec3 }

/**
 * Hull against hilly ground, slopes and shores. Her skin is known at points and the ground at every place, so how deep
 * she is in it is never in doubt (the engine's own triangles are a skin without thickness: a ship driven into them at
 * speed goes through, and is thrown out again). The ground gives way when overloaded, and stays dug.
 */
export class GroundContact {
  private readonly p: Float32Array;
  /** How far each point has dug itself in (m). */
  private readonly dug: Float32Array;
  private readonly rest = new WeakMap<HullSegment, number>();

  constructor(hull: { counterLength: number; top(x: number): number; bottom(x: number): number; halfBreadth(x: number, y: number): number }, private ground: Ground, L: number) {
    const out: number[] = [];
    for (let x = -hull.counterLength + 0.5; x < L + STEP - 0.5; x += STEP) {
      const q = Math.min(x, L - 0.3), b = hull.bottom(q), t = hull.top(q), at = (y: number) => { const h = hull.halfBreadth(q, y); if (h > 0.4) out.push(q, y, h, q, y, -h); else out.push(q, y, 0); };
      out.push(q, b, 0);
      for (const y of [b + 0.5, b + 2.5, b + 0.45 * (t - b), t]) at(y);
    }
    this.p = Float32Array.from(out);
    this.dug = new Float32Array(out.length / 3);
  }
  reset() { this.dug.fill(0); }

  /** Impulses on one piece for the coming step, so that it does not go further into the ground than it must. */
  solve(sg: HullSegment, dt: number): Touch | null {
    const b = sg.body, left = this.rest.get(sg) ?? 0, lv = b.linvel(), av = b.angvel(), m = sg.massProps.mass, I = sg.massProps.inertia;
    // Far from any ground: not looked at again before she can have come near it.
    if (left > 0) { this.rest.set(sg, left - dt * (Math.hypot(lv.x, lv.y, lv.z) + 150 * Math.hypot(av.x, av.y, av.z) + 0.5)); return null; }
    const t = b.translation(), r = b.rotation() as Quat, p = this.p, P = v3(), q = v3(), g = this.ground, cl = rotate(r, sg.massProps.com), c = v3(cl.x + t.x, cl.y + t.y, cl.z + t.z);
    interface C { i: number; w: Vec3; rx: number; ry: number; rz: number; n: Vec3; d: number; k: number; most: number; Jn: number; tx: number; ty: number; tz: number; kt: number; out: number }
    const cs: C[] = [];
    let gap = 1e9;
    for (let i = 0; i < p.length; i += 3) {
      if (p[i] < sg.xa - 0.01 || p[i] > sg.xb + 0.01) continue;
      q.x = p[i]; q.y = p[i + 1]; q.z = p[i + 2];
      rotate(r, q, P);
      const x = P.x + t.x, y = P.y + t.y, z = P.z + t.z, over = y - g.at(x, z);
      gap = Math.min(gap, over);
      if (over > 0) { this.dug[i / 3] = 0; continue; }
      const n = g.normal(x, z, v3()), d = -over * n.y;
      cs.push({ i: i / 3, w: v3(x, y, z), rx: x - c.x, ry: y - c.y, rz: z - c.z, n, d, k: 0, most: (BEARS + BEARS_DEEPER * d) * dt, Jn: 0, tx: 0, ty: 0, tz: 0, kt: 0, out: 0 });
    }
    // (Ground is seldom steeper than 2 in 1.)
    if (!cs.length) { if (gap > 12) this.rest.set(sg, (gap - 8) / 3); return null; }
    // As she would move without the ground.
    const F = b.userForce(), T = b.userTorque();
    let vx = lv.x + (F.x / m) * dt, vy = lv.y + (F.y / m - G) * dt, vz = lv.z + (F.z / m) * dt;
    const turn = (x: number, y: number, z: number) => { const l = rotateInv(r, v3(x, y, z), q); l.x /= I.x; l.y /= I.y; l.z /= I.z; return rotate(r, l, P); };
    let a = turn(T.x, T.y, T.z), wx = av.x + a.x * dt, wy = av.y + a.y * dt, wz = av.z + a.z * dt;
    const inv = (o: C, x: number, y: number, z: number) => { const l = rotateInv(r, v3(o.ry * z - o.rz * y, o.rz * x - o.rx * z, o.rx * y - o.ry * x), q); return 1 / m + (l.x * l.x) / I.x + (l.y * l.y) / I.y + (l.z * l.z) / I.z; };
    for (const o of cs) {
      o.k = inv(o, o.n.x, o.n.y, o.n.z);
      o.kt = (inv(o, 1, 0, 0) + inv(o, 0, 0, 1)) / 2;
      const dug = this.dug[o.i];
      o.out = Math.min(OUT, (0.1 * Math.max(0, o.d - dug - SLOP)) / dt);
    }
    const give = (o: C, x: number, y: number, z: number) => {
      vx += x / m; vy += y / m; vz += z / m;
      a = turn(o.ry * z - o.rz * y, o.rz * x - o.rx * z, o.rx * y - o.ry * x);
      wx += a.x; wy += a.y; wz += a.z;
    };
    for (let it = 0; it < 12; it++) for (const o of cs) {
      let ux = vx + wy * o.rz - wz * o.ry, uy = vy + wz * o.rx - wx * o.rz, uz = vz + wx * o.ry - wy * o.rx;
      const n = o.n, un = ux * n.x + uy * n.y + uz * n.z, was = o.Jn;
      o.Jn = Math.min(o.most, Math.max(0, was + (o.out - un) / o.k));
      const j = o.Jn - was;
      if (j) give(o, n.x * j, n.y * j, n.z * j);
      ux = vx + wy * o.rz - wz * o.ry; uy = vy + wz * o.rx - wx * o.rz; uz = vz + wx * o.ry - wy * o.rx;
      const s = ux * n.x + uy * n.y + uz * n.z, ox = o.tx, oy = o.ty, oz = o.tz;
      let x = ox - (ux - s * n.x) / o.kt, y = oy - (uy - s * n.y) / o.kt, z = oz - (uz - s * n.z) / o.kt;
      const l = Math.hypot(x, y, z), lim = MU * o.Jn;
      if (l > lim) { x *= lim / l; y *= lim / l; z *= lim / l; }
      o.tx = x; o.ty = y; o.tz = z;
      give(o, x - ox, y - oy, z - oz);
    }
    const out: Touch = { pts: [], x: [], f: [], J: 0, up: v3() };
    for (const o of cs) {
      // Where it had to give way it is dug; sliding on, she comes to ground that is not.
      const ux = vx + wy * o.rz - wz * o.ry, uz = vz + wx * o.ry - wy * o.rx;
      this.dug[o.i] = Math.max(0, (o.Jn > 0.98 * o.most ? Math.max(this.dug[o.i], o.d) : this.dug[o.i]) - 0.15 * Math.hypot(ux, uz) * dt);
      if (o.Jn <= 0) continue;
      out.pts.push(o.w); out.x.push(p[o.i * 3]); out.f.push((o.Jn * o.n.y) / dt); out.J += o.Jn;
      out.up.x += o.Jn * o.n.x; out.up.y += o.Jn * o.n.y; out.up.z += o.Jn * o.n.z;
      b.applyImpulseAtPoint({ x: o.n.x * o.Jn + o.tx, y: o.n.y * o.Jn + o.ty, z: o.n.z * o.Jn + o.tz }, o.w, true);
    }
    if (!out.pts.length) return null;
    const l = Math.hypot(out.up.x, out.up.y, out.up.z) || 1;
    out.up.x /= l; out.up.y /= l; out.up.z /= l;
    return out;
  }
}
