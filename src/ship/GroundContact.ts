import { G, rotate, rotateInv, v3, type Quat, type Vec3 } from '../core/math';
import type { CrumpleField, Crush } from '../sim/CrumpleField';
import type { Ground } from '../world/Terrain';
import type { HullSegment } from './ShipPhysics';

/** Spacing of the points of her skin that can touch the ground (m along her). */
const STEP = 6;
/**
 * What the ground bears before it gives way, over one point's share (some 30 m² of her skin): at the surface (N), for each
 * metre in (N/m), and for the speed she is driven into it at (N per (m/s)²). Shores and hills of sand and rock bear much
 * however slowly she comes; the soft clay of the deep-sea plain bears a wreck laid on it gently only a little (it settles in
 * a metre or two, and tips down flat), but a hull driven into it at speed has to push it aside, and buries itself metres
 * deep (the bow of 1912 went in some 18 m at the forefoot). Her own weight beds her some 2 m into it over her whole
 * bottom, and deeper where a crest has all of it to bear.
 */
const ROCK = [6e7, 5e7, 0], MUD = [3e5, 8e5, 3.5e5];
/** Under this much water (m) the bottom is sediment, whatever its shape; rock and packed sand are for shores and shoals. */
const SEDIMENT_DEPTH = 120;
export function isSediment(flat: boolean, y: number, normalY: number) {
  return flat || y < -SEDIMENT_DEPTH || (normalY > 0.98 && y < 2);
}
/**
 * What her structure bears at one point before it is crushed (N): the floors and frames of her bottom and sides, which get
 * stiffer as they fold up solid (per metre already crushed); her deckhouses, far less.
 */
const STEEL = 8e7, STEEL_FOLDED = 0.5, HOUSE = 6e6;
/** Friction on rock and packed sand, and on clay, which shears before it grips (a hull sliding down a slope of it isn't tripped onto her back). */
const MU = 0.7, MU_CLAY = 0.35, SLOP = 0.15, OUT = 0.25;
/** Slowest she can be driven into clay (m/s) and have it crush her rather than give way. */
const CLAY_CRUSH_SPEED = 1;
/** Structure crushed by less than this (m) in one go waits for more before it is drawn. */
const CRUSH_MIN = 0.2;

export interface Touch {
  pts: Vec3[]; x: number[]; f: number[]; J: number; up: Vec3;
  /** Work done by the ground on her this step (J), and the part of it that went into crushing her structure. */
  work: number; crushWork: number;
}

/**
 * Hull against the sea floor, slopes and shores. Her skin is known at points and the ground at every place, so how deep
 * she is in it is never in doubt (the engine's own triangles are a skin without thickness: a ship driven into them at
 * speed goes through, and is thrown out again). Contacts are taken a step ahead (speculative), so however fast she falls
 * she does not pass into it unnoticed.
 *
 * Where she presses harder than it bears, something gives: the ground, which stays dug, or her structure, whichever is the
 * weaker there. Her structure is crushed into the crumple field (sim/CrumpleField.ts), which moves the points of her skin
 * with it: what is drawn crushed is what lies on the ground.
 */
export class GroundContact {
  private readonly p: Float32Array;
  /** Steel each point stands for (N before it is crushed), and how far it may be crushed before it is hull, not house (m). */
  private readonly steel: Float32Array;
  private readonly house: Float32Array;
  /** How far each point has dug itself in (m). */
  private readonly dug: Float32Array;
  private readonly rest = new WeakMap<HullSegment, number>();
  /** Crushing found this step, not yet drawn (per piece: where, which way, how far, over how long a stretch). */
  private readonly owed = new WeakMap<HullSegment, { x: number; y: number; z: number; dx: number; dy: number; dz: number; depth: number; x0: number; x1: number }>();
  private readonly off = v3();

  constructor(
    hull: { counterLength: number; top(x: number): number; bottom(x: number): number; halfBreadth(x: number, y: number): number },
    private ground: Ground, L: number,
    /** Her structure as crushed so far (null: she does not crumple). */
    private field: CrumpleField | null = null,
    /** Top of her upper works over x (m over the keel; at or under her hull top where there are none). */
    upperTop: (x: number) => number = () => 0,
    /** Pushes her structure in (ship frame). */
    private crush: (c: Crush) => void = () => {},
  ) {
    const out: number[] = [], steel: number[] = [], house: number[] = [];
    const add = (x: number, y: number, z: number, s: number, h = 0) => { out.push(x, y, z); steel.push(s); house.push(h); };
    for (let x = -hull.counterLength + 0.5; x < L + STEP - 0.5; x += STEP) {
      const q = Math.min(x, L - 0.3), b = hull.bottom(q), t = hull.top(q), at = (y: number) => { const h = hull.halfBreadth(q, y); if (h > 0.4) { add(q, y, h, STEEL); add(q, y, -h, STEEL); } else add(q, y, 0, STEEL); };
      add(q, b, 0, STEEL);
      for (const y of [b + 0.5, b + 2.5, b + 0.45 * (t - b), t]) at(y);
      // Her deckhouses, should she come down on her side or her back: they fold under her.
      const u = upperTop(q);
      if (u > t + 2) {
        const h = hull.halfBreadth(q, t - 1);
        add(q, u, 0.5 * h, HOUSE, u - t); add(q, u, -0.5 * h, HOUSE, u - t);
        add(q, (t + u) / 2, 0.85 * h, HOUSE, 0.6 * (u - t)); add(q, (t + u) / 2, -0.85 * h, HOUSE, 0.6 * (u - t));
      }
    }
    this.p = Float32Array.from(out);
    this.steel = Float32Array.from(steel);
    this.house = Float32Array.from(house);
    this.dug = new Float32Array(out.length / 3);
  }
  reset() { this.dug.fill(0); }

  /** Where point i of her skin is now, ship frame (as built, moved by the crushing). */
  private skin(i: number, out: Vec3): Vec3 {
    const p = this.p;
    out.x = p[i]; out.y = p[i + 1]; out.z = p[i + 2];
    if (this.field?.crumpled) { const d = this.field.at(out, this.off); out.x += d.x; out.y += d.y; out.z += d.z; }
    return out;
  }

  /** What point i's structure bears (N), crushed `c` m already. */
  private bears(i: number, c: number) {
    const k = i / 3, h = this.house[k];
    if (h > 0 && c < h) return this.steel[k];
    return STEEL * (1 + STEEL_FOLDED * Math.max(0, c - h));
  }

  /** Impulses on one piece for the coming step, so that it does not go further into the ground than it must. */
  solve(sg: HullSegment, dt: number): Touch | null {
    const b = sg.body, left = this.rest.get(sg) ?? 0, lv = b.linvel(), av = b.angvel(), m = sg.massProps.mass + sg.mass.added, I = sg.massProps.inertia; // (the water it carries along moves with it)
    // Far from any ground: not looked at again before she can have come near it.
    if (left > 0) { this.rest.set(sg, left - dt * (Math.hypot(lv.x, lv.y, lv.z) + 150 * Math.hypot(av.x, av.y, av.z) + 0.5)); this.flush(sg); return null; }
    const t = b.translation(), r = b.rotation() as Quat, p = this.p, P = v3(), q = v3(), g = this.ground, cl = rotate(r, sg.massProps.com), c = v3(cl.x + t.x, cl.y + t.y, cl.z + t.z);
    // Gently shelving beaches carry sediment too. Steep faces remain hard.
    const bed = (y: number, ny: number) => isSediment(g.flat, y, ny) ? MUD : ROCK;
    interface C { i: number; w: Vec3; l: Vec3; rx: number; ry: number; rz: number; n: Vec3; d: number; k: number; most: number; ground: number; steel: number; Jn: number; tx: number; ty: number; tz: number; kt: number; out: number; un0: number; bv: number; friction: number; mud: boolean; crushed: number }
    const cs: C[] = [];
    let gap = 1e9;
    for (let i = 0; i < p.length; i += 3) {
      if (p[i] < sg.xa - 0.01 || p[i] > sg.xb + 0.01) continue;
      const l = this.skin(i, v3());
      rotate(r, l, P);
      const x = P.x + t.x, y = P.y + t.y, z = P.z + t.z, over = y - g.at(x, z);
      gap = Math.min(gap, over);
      // How fast the point comes down on the ground: a contact taken a step early if it will be there by then.
      const rx = x - c.x, ry = y - c.y, rz = z - c.z, vy = lv.y + av.z * rx - av.x * rz - G * dt;
      if (over > Math.max(0, -vy * dt) + 0.05) { if (over > 0.5) this.dug[i / 3] = 0; continue; }
      const n = g.normal(x, z, v3()), d = Math.max(0, -over * n.y);
      const crushed = this.field?.crumpled ? Math.hypot(l.x - p[i], l.y - p[i + 1], l.z - p[i + 2]) : 0;
      const [B0, B1, BV] = bed(y - over, n.y);
      cs.push({ i: i / 3, w: v3(x, y, z), l, rx, ry, rz, n, d, k: 0, most: 0, ground: B0 + B1 * d, steel: this.bears(i, crushed), Jn: 0, tx: 0, ty: 0, tz: 0, kt: 0, out: 0, un0: 0, bv: BV, friction: BV ? MU_CLAY : MU, mud: true, crushed });
      if (over > 0) cs[cs.length - 1].out = -over / dt;
    }
    // (Ground is seldom steeper than 2 in 1.)
    if (!cs.length) { if (gap > 12) this.rest.set(sg, (gap - 8) / 3); this.flush(sg); return null; }
    // As she would move without the ground.
    const F = b.userForce(), T = b.userTorque();
    let vx = lv.x + (F.x / m) * dt, vy = lv.y + (F.y / m - G) * dt, vz = lv.z + (F.z / m) * dt;
    const turn = (x: number, y: number, z: number) => { const l = rotateInv(r, v3(x, y, z), q); l.x /= I.x; l.y /= I.y; l.z /= I.z; return rotate(r, l, P); };
    let a = turn(T.x, T.y, T.z), wx = av.x + a.x * dt, wy = av.y + a.y * dt, wz = av.z + a.z * dt;
    const inv = (o: C, x: number, y: number, z: number) => { const l = rotateInv(r, v3(o.ry * z - o.rz * y, o.rz * x - o.rx * z, o.rx * y - o.ry * x), q); return 1 / m + (l.x * l.x) / I.x + (l.y * l.y) / I.y + (l.z * l.z) / I.z; };
    const normalVel = (o: C) => (vx + wy * o.rz - wz * o.ry) * o.n.x + (vy + wz * o.rx - wx * o.rz) * o.n.y + (vz + wx * o.ry - wy * o.rx) * o.n.z;
    for (const o of cs) {
      o.k = inv(o, o.n.x, o.n.y, o.n.z);
      o.kt = (inv(o, 1, 0, 0) + inv(o, 0, 0, 1)) / 2;
      if (o.d > 0) o.out = Math.min(OUT, (0.1 * Math.max(0, o.d - this.dug[o.i] - SLOP)) / dt);
      o.un0 = normalVel(o);
      // Pulling downslope through disturbed sediment costs less than cutting a fresh furrow.
      // Use the free velocity so a small astern thrust can overcome static friction.
      if (o.bv && vx * o.n.x + vz * o.n.z > 0) {
        o.friction *= 1 - 0.55 * Math.min(1, 20 * Math.hypot(o.n.x, o.n.z));
      }
      const ground = o.ground + o.bv * Math.min(o.un0, 0) ** 2;
      // (Clay crushes her only as she is driven into it: a wreck settling slowly in it sinks in instead, however deep.)
      o.mud = ground <= o.steel || (o.bv > 0 && o.un0 > -CLAY_CRUSH_SPEED);
      o.most = Math.min(ground, o.steel) * dt;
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
      const l = Math.hypot(x, y, z), lim = o.friction * o.Jn;
      if (l > lim) { x *= lim / l; y *= lim / l; z *= lim / l; }
      o.tx = x; o.ty = y; o.tz = z;
      give(o, x - ox, y - oy, z - oz);
    }
    const out: Touch = { pts: [], x: [], f: [], J: 0, up: v3(), work: 0, crushWork: 0 };
    const owe = this.owed.get(sg);
    let fresh = owe ?? null;
    for (const o of cs) {
      const ux = vx + wy * o.rz - wz * o.ry, uz = vz + wx * o.ry - wy * o.rx, un1 = normalVel(o);
      const yielding = o.Jn > 0.98 * o.most;
      // Where it had to give way something is dug or crushed; sliding on, she comes to ground that is not.
      if (yielding && o.d > this.dug[o.i]) {
        if (o.mud) this.dug[o.i] = o.d;
        else {
          // Her structure gives: pushed in along the ground's push, as far as it is in (and on as far as she still comes).
          const by = o.d - this.dug[o.i] + Math.max(0, -un1) * dt, dir = rotateInv(r, o.n);
          if (by > 0.005) {
            // (Laid flat on the ground through the deepest point: the rest of her there is pressed to the same surface.)
            fresh ??= { x: 0, y: 0, z: 0, dx: 0, dy: 1, dz: 0, depth: 0, x0: Infinity, x1: -Infinity };
            if (by > fresh.depth) Object.assign(fresh, { x: o.l.x, y: o.l.y, z: o.l.z, dx: dir.x, dy: dir.y, dz: dir.z, depth: by });
            fresh.x0 = Math.min(fresh.x0, o.l.x); fresh.x1 = Math.max(fresh.x1, o.l.x);
          }
        }
      }
      this.dug[o.i] = Math.max(0, this.dug[o.i] - 0.15 * Math.hypot(ux, uz) * dt);
      if (o.Jn <= 0) continue;
      const work = o.Jn * Math.max(0, -(o.un0 + un1) / 2);
      out.work += work;
      if (!o.mud && yielding) out.crushWork += work;
      out.pts.push(o.w); out.x.push(p[o.i * 3]); out.f.push((o.Jn * o.n.y) / dt); out.J += o.Jn;
      out.up.x += o.Jn * o.n.x; out.up.y += o.Jn * o.n.y; out.up.z += o.Jn * o.n.z;
      b.applyImpulseAtPoint({ x: o.n.x * o.Jn + o.tx, y: o.n.y * o.Jn + o.ty, z: o.n.z * o.Jn + o.tz }, o.w, true);
    }
    if (fresh) this.owed.set(sg, fresh);
    if (fresh && fresh.depth >= CRUSH_MIN) this.flush(sg);
    if (!out.pts.length) return null;
    const l = Math.hypot(out.up.x, out.up.y, out.up.z) || 1;
    out.up.x /= l; out.up.y /= l; out.up.z /= l;
    return out;
  }

  /** Draw what crushing is owed on a piece. */
  private flush(sg: HullSegment) {
    const o = this.owed.get(sg);
    if (!o) return;
    this.owed.delete(sg);
    if (o.depth < 0.02) return;
    const l = Math.hypot(o.dx, o.dy, o.dz) || 1;
    this.crush({ x: o.x, y: o.y, z: o.z, dx: o.dx / l, dy: o.dy / l, dz: o.dz / l, depth: o.depth, radius: 3 + (o.x1 - o.x0) / 2, flat: true, xa: sg.xa, xb: sg.xb });
  }
}
