/**
 * The navigation of a ship that sails on her own: where she is bound, how she keeps off the land and the shoals, and how she
 * keeps clear of other ships by the rule of the road. Pure: it is told where everything is and answers with a course and a
 * speed; the traffic controller (world/Traffic.ts) carries the answer out through the fleet's helm and telegraph.
 *
 * Plane of the map: x north, z east; a heading is in radians from +x toward +z (so turning to starboard raises it).
 */

export interface Vec { x: number; z: number }
/** A ship as the navigator sees her: where, how fast (m/s) and how long. */
export interface Mover { x: number; z: number; vx: number; vz: number; length: number }
export interface Self extends Mover {
  heading: number;
  /** How fast she is turning, rad/s (+ to starboard), if known. */
  rate?: number;
}

export type Mode = 'cruise' | 'shoal' | 'avoid' | 'stop' | 'astern';
export interface Agent {
  /** Where she is bound, in order, and which she is making for. */
  route: Vec[];
  leg: number;
  /** The speed she keeps when nothing is in the way (knots). */
  cruise: number;
  /** Seconds the care taken about another ship goes on after the danger has passed (so she does not dither). */
  hold: number;
  /** The course she is keeping to clear it. */
  clearHeading: number;
  mode: Mode;
}
export interface Decision { heading: number; knots: number; mode: Mode }
/** Whether a place has water enough for her. */
export type Deep = (x: number, z: number) => boolean;

export const KNOT = 0.514444;
/** What a liner loses of her speed under the water's drag with the engines stopped (m/s²: about half a mile from 22 knots). */
const DECEL = 0.06;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const bearing = (from: Vec, to: Vec) => Math.atan2(to.z - from.z, to.x - from.x);
const deg = Math.PI / 180;

/** Closest point of approach of `b` to `a`: how far (m) and when (s), on the courses and speeds they have. */
export function cpa(a: Mover, b: Mover): { range: number; dcpa: number; tcpa: number } {
  const rx = b.x - a.x, rz = b.z - a.z, vx = b.vx - a.vx, vz = b.vz - a.vz, v2 = vx * vx + vz * vz;
  const tcpa = v2 < 1e-6 ? 0 : -(rx * vx + rz * vz) / v2, t = Math.max(0, tcpa);
  return { range: Math.hypot(rx, rz), dcpa: Math.hypot(rx + vx * t, rz + vz * t), tcpa };
}

/**
 * How far she can go from (x, z) on a heading before there is not water for her, to `max` m: along the line, and along each side of
 * it a half-beam-and-more off (she is not a point).
 */
export function freeDistance(deep: Deep, x: number, z: number, heading: number, max: number, step = 60, halfWidth = 40): number {
  const fx = Math.cos(heading), fz = Math.sin(heading), sx = -fz, sz = fx;
  for (let d = step; d <= max; d += step) {
    for (const off of [0, halfWidth, -halfWidth]) {
      if (!deep(x + fx * d + sx * off, z + fz * d + sz * off)) return d - step;
    }
  }
  return max;
}

/** Her place in a formation: this far astern of the leader, and this far to his starboard (negative: to port), in metres. */
export interface Slot { back: number; side: number }

/**
 * Keeping station on a leader: the course and speed that bring her to her slot and hold her there. Her course is his, turned toward
 * the slot by how far she is off the line; her speed is his, quickened when she is astern of the slot and eased when she is ahead of
 * it. (Land, shoals and other ships are still the navigator's business: this only says where she would like to be.)
 */
export function followStation(leader: Self, self: Self, slot: Slot, top = 22): { heading: number; knots: number; slot: Vec } {
  const fx = Math.cos(leader.heading), fz = Math.sin(leader.heading), sx = -fz, sz = fx;
  const px = leader.x - fx * slot.back + sx * slot.side, pz = leader.z - fz * slot.back + sz * slot.side;
  const ex = px - self.x, ez = pz - self.z, along = ex * fx + ez * fz, cross = ex * sx + ez * sz, dist = Math.hypot(ex, ez);
  const lead = Math.max(0, leader.vx * fx + leader.vz * fz) / KNOT;
  const cap = 25 * deg;
  // (Far from her place, she heads for it itself: the leader's course would take her nowhere near.)
  // (And turned as he is turning, a little ahead of it: a ship on his quarter answers her helm slowly, and in his turn every ship is
  // thrown to one side of her place by the turn itself: the correction for that must be gentle, or it undoes the turn she is making.)
  const anticipate = Math.max(-20 * deg, Math.min(20 * deg, (leader.rate ?? 0) * 25));
  // (Firm on a steady course, so that she comes back to her place; gentle while he turns, when the turn itself throws her off it.)
  const turning = Math.min(1, Math.abs(leader.rate ?? 0) / 0.006), look = 600 + 600 * turning;
  const heading = dist > 1500 ? Math.atan2(ez, ex) : leader.heading + anticipate + Math.max(-cap, Math.min(cap, Math.atan2(cross, look)));
  let knots = lead + Math.max(-lead, Math.min(8, along * 0.015));
  if (lead < 0.5 && dist < 300) knots = 0;
  return { heading, knots: Math.max(0, Math.min(top, knots)), slot: { x: px, z: pz } };
}

/** The formations a ship can keep: the places in each, by the order the ships took station (see Slot). */
export type Formation = 'vee' | 'astern' | 'abreast' | 'echelonStarboard' | 'echelonPort';
export const FORMATIONS: Record<Formation, { label: string; slots: Slot[] }> = {
  vee: { label: 'Vee, on the quarters', slots: [{ back: 800, side: 500 }, { back: 800, side: -500 }] },
  astern: { label: 'Line astern', slots: [{ back: 900, side: 0 }, { back: 1800, side: 0 }] },
  abreast: { label: 'Line abreast', slots: [{ back: 0, side: 700 }, { back: 0, side: -700 }] },
  echelonStarboard: { label: 'Echelon to starboard', slots: [{ back: 700, side: 450 }, { back: 1400, side: 900 }] },
  echelonPort: { label: 'Echelon to port', slots: [{ back: 700, side: -450 }, { back: 1400, side: -900 }] },
};

/**
 * Where to head to meet a ship that is moving, at a speed (m/s) she can make: the place the two would be at the same moment, on the
 * courses and speeds they have now (the first moment that is possible; where it is not, his place now).
 */
export function interceptPoint(self: Mover, target: Mover, speed: number): Vec {
  const rx = target.x - self.x, rz = target.z - self.z;
  const a = target.vx * target.vx + target.vz * target.vz - speed * speed, b = 2 * (rx * target.vx + rz * target.vz), c = rx * rx + rz * rz;
  let t = 0;
  if (Math.abs(a) < 1e-6) { if (b < 0) t = -c / b; }
  else {
    const d = b * b - 4 * a * c;
    if (d >= 0) {
      const s = Math.sqrt(d), roots = [(-b - s) / (2 * a), (-b + s) / (2 * a)].filter((r) => r > 0);
      if (roots.length) t = Math.min(...roots);
    }
  }
  t = Math.min(t, 900);
  return { x: target.x + target.vx * t, z: target.z + target.vz * t };
}

/** The radius she turns in at speed with the helm hard over (m): a liner at 22 knots comes round in about 1,200. */
export const TURN_RADIUS = 1200;

/**
 * Whether she can steer onto a place from where she is, with her helm hard over: it must lie outside both circles she would turn
 * in (one each side of her, `radius` m from her), or she would circle it for ever. `margin` > 1 asks for a little room to spare.
 */
export function canReach(self: Self, p: Vec, radius = TURN_RADIUS, margin = 1): boolean {
  const sx = -Math.sin(self.heading), sz = Math.cos(self.heading);
  for (const side of [1, -1]) {
    if (Math.hypot(p.x - (self.x + sx * radius * side), p.z - (self.z + sz * radius * side)) < radius * margin) return false;
  }
  return true;
}

/** Ramming is a run in (`run`), or backing off to come at him straight (`reposition`). */
export interface RamState { phase: 'run' | 'reposition' }

/**
 * How a ship goes about ramming another: run in at his intercept at her best speed while she can steer onto him; where he lies inside
 * her turning circles (abeam and close, as it usually is after a miss), stop circling: draw away from him, astern if he is close
 * ahead, until she has room to turn and line up, then run in again. Changes of phase have a margin, so she does not flip between them.
 */
export function steerRam(state: RamState, self: Self, target: Mover, top = 22): { heading: number; knots: number; phase: RamState['phase'] } {
  const aim = interceptPoint(self, target, top * KNOT);
  const range = Math.hypot(aim.x - self.x, aim.z - self.z), toAim = bearing(self, aim);
  if (state.phase === 'run' && range > 350 && !canReach(self, aim, TURN_RADIUS, 0.9)) state.phase = 'reposition';
  else if (state.phase === 'reposition' && (range > 2.6 * TURN_RADIUS || canReach(self, aim, TURN_RADIUS, 1.25))) state.phase = 'run';
  if (state.phase === 'run') return { heading: toAim, knots: top, phase: 'run' };
  const away = toAim + Math.PI;
  // (Close, with him anywhere ahead: there is no room to turn away, so she backs.)
  const ahead = Math.abs(wrap(toAim - self.heading)) < 100 * deg;
  return { heading: wrap(away), knots: ahead && range < 450 ? -5 : 10, phase: 'reposition' };
}

/** The distance she needs to stop from a speed (m/s), with the engines put astern: a little under the way she carries. */
export function stoppingDistance(speed: number): number { return (speed * speed) / (2 * DECEL); }

/** A new mark to make for from where she is: ahead, or off to one side, as far as the water lets her. */
export function nextWaypoint(from: Vec, heading: number, deep: Deep, rng: () => number): Vec {
  for (let i = 0; i < 10; i++) {
    const h = heading + (rng() - 0.5) * 100 * deg, d = 4000 + rng() * 4000;
    if (freeDistance(deep, from.x, from.z, h, d, 100) >= d * 0.9) return { x: from.x + Math.cos(h) * d, z: from.z + Math.sin(h) * d };
  }
  const d = Math.max(1500, freeDistance(deep, from.x, from.z, heading, 6000, 100));
  return { x: from.x + Math.cos(heading) * d, z: from.z + Math.sin(heading) * d };
}

/**
 * Where to put a new ship, out of sight but near enough to come by: from a ring round the player, in water that is deep, with a
 * clear run, her course to pass at some distance off him. Null if nothing fitted.
 */
export function pickSpawn(player: Vec, deep: Deep, rng: () => number, ring: [number, number] = [4000, 7000]): { x: number; z: number; heading: number; knots: number } | null {
  for (let i = 0; i < 24; i++) {
    const a = rng() * Math.PI * 2, r = ring[0] + rng() * (ring[1] - ring[0]);
    const x = player.x + Math.cos(a) * r, z = player.z + Math.sin(a) * r;
    if (!deep(x, z)) continue;
    // Bound to pass him at 700–2500 m, to either side.
    const side = rng() < 0.5 ? -1 : 1, off = 700 + rng() * 1800, across = a + Math.PI / 2 * side;
    const aim = { x: player.x + Math.cos(across) * off, z: player.z + Math.sin(across) * off };
    const heading = bearing({ x, z }, aim);
    if (freeDistance(deep, x, z, heading, 2500, 100) < 2500) continue;
    return { x, z, heading, knots: 10 + Math.round(rng() * 2) * 5 };
  }
  return null;
}

/**
 * One decision: the course to steer and the speed to make. Land and shoals first (she looks a minute ahead, and further if it takes her
 * further to stop), then the other ships (the rule of the road: give way to what is on her starboard, both turn to starboard head-on,
 * stand on to what is on her port unless it comes too close), and slow, stop or go astern as the room runs out.
 */
export function steer(agent: Agent, self: Self, others: Mover[], deep: Deep, dt: number): Decision {
  const speed = Math.hypot(self.vx, self.vz);
  // Her mark.
  while (agent.leg < agent.route.length && Math.hypot(agent.route[agent.leg].x - self.x, agent.route[agent.leg].z - self.z) < 350) agent.leg++;
  const mark = agent.route[agent.leg];
  let plan = mark ? bearing(self, mark) : self.heading;
  let knots = agent.cruise, mode: Mode = 'cruise';
  const stopping = stoppingDistance(speed);
  const look = Math.min(3200, Math.max(500, speed * 70, stopping * 1.3));
  const clear = (h: number) => freeDistance(deep, self.x, self.z, h, look);

  // ---- Land and shoals ----
  let room = clear(plan);
  if (room < look) {
    // The nearest course to hers that is clear (to the side the mark lies, if it is the same either way), or failing that the clearest.
    const toward = Math.sign(wrap(plan - self.heading)) || 1;
    let best = plan, bestRoom = room, found = false;
    for (let k = 10; k <= 90 && !found; k += 10) {
      for (const s of [toward, -toward]) {
        const h = plan + s * k * deg, r = clear(h);
        if (r > bestRoom) { best = h; bestRoom = r; }
        if (r >= look) { best = h; bestRoom = r; found = true; break; }
      }
    }
    // (She is not already pointing that way: looked at along her own heading, the room she has is what matters for speed.)
    plan = best; room = Math.min(bestRoom, clear(self.heading));
    mode = 'shoal';
    knots = Math.min(knots, Math.max(5, (agent.cruise * room) / look));
  }

  // ---- Other ships ----
  let danger = 0, closest = Infinity;
  let turn = 0;
  /** The ships she is keeping clear of by turning, to see which way turning takes her furthest from them. */
  const clearing: Mover[] = [];
  for (const o of others) {
    const c = cpa(self, o);
    if (c.range > 3200) continue;
    const closing = c.tcpa > 0;
    const risky = (closing && c.tcpa < 360 && c.dcpa < 450) || c.range < 500;
    if (!risky) continue;
    // Where she lies from here (+ to starboard), and whether she comes head-on.
    const rel = wrap(Math.atan2(o.z - self.z, o.x - self.x) - self.heading);
    const oh = Math.atan2(o.vz, o.vx), headOn = Math.abs(rel) < 15 * deg && Math.abs(wrap(oh - self.heading)) > 165 * deg && Math.hypot(o.vx, o.vz) > 1;
    const abaft = Math.abs(rel) > 112.5 * deg;
    const close = c.range < 700 && c.tcpa < 90;
    // Give way: she is on the starboard bow or head-on, or anywhere and too close to leave to her. Stand on: she is on the port bow.
    const giveWay = headOn || (rel >= 0 && !abaft) || close;
    if (abaft && !close && c.range > 300) continue;
    if (giveWay) { turn = Math.max(turn, 35 * deg); clearing.push(o); }
    if (!giveWay && !close) continue;
    danger = Math.max(danger, 1);
    closest = Math.min(closest, c.range);
    knots = Math.min(knots, 12);
    if (close) knots = Math.min(knots, 4);
    if (c.range < 450) { knots = Math.min(knots, 0); mode = 'stop'; }
    if (c.range < 250 && closing) { knots = -5; mode = 'astern'; }
    else if (mode === 'cruise' || mode === 'shoal') mode = 'avoid';
  }
  if (danger) {
    agent.hold = 30;
    // To starboard, if the water is there; else to port; else she holds on and slows.
    const sb = plan + turn, pt = plan - turn;
    if (turn === 0) agent.clearHeading = plan;
    else {
      // To starboard, as the rule of the road has it, unless turning that way takes her nearer the other ship (one that is already off
      // to her starboard, however little, and head-on): then to port, where she will be further off. Where the water will not take
      // her one way, the other.
      const miss = (h: number) => Math.min(...clearing.map((o) => cpa({ ...self, vx: Math.cos(h) * Math.max(speed, 3), vz: Math.sin(h) * Math.max(speed, 3) }, o).dcpa));
      const wantStarboard = miss(sb) + 80 >= miss(pt), room = Math.min(look, 800);
      const first = wantStarboard ? sb : pt, second = wantStarboard ? pt : sb;
      agent.clearHeading = clear(first) >= room ? first : clear(second) >= room ? second : plan;
    }
  } else if (agent.hold > 0) {
    agent.hold -= dt;
    plan = agent.clearHeading;
    if (mode === 'cruise') mode = 'avoid';
    knots = Math.min(knots, 12);
  }
  if (agent.hold > 0 || danger) plan = danger ? agent.clearHeading : plan;

  // ---- Out of room ----
  if (mode !== 'astern') {
    const ahead = clear(self.heading);
    if (speed > 0.5 && ahead < stopping * 1.1) { knots = 0; mode = 'stop'; }
    if (speed > 0.5 && ahead < 160) { knots = -5; mode = 'astern'; }
  }
  agent.mode = mode;
  return { heading: plan, knots, mode };
}
