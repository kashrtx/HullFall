import * as THREE from 'three/webgpu';
import type { Fleet } from './Fleet';
import type { ShipEntity } from '../ship/ShipEntity';
import type { ShipPhysics } from '../ship/ShipPhysics';
import type { Liner } from '../ship/titanic/particulars';
import { followStation, FORMATIONS, KNOT, nextWaypoint, pickSpawn, steer, steerRam, type Agent, type Formation, type Mover, type Self, type Slot } from '../sim/TrafficAI';

/**
 * How many other ships the sea is allowed, or: 'convoy', where the sisters sail with the player, keeping station on him and following his
 * course and speed.
 */
export type Busy = 'off' | 'few' | 'busy' | 'convoy';
export interface TrafficTerms {
  busy: Busy;
  /** Normal voyages only, with the game running: not a scenario, not the designer, not behind the menu. */
  enabled: boolean;
}

/**
 * What a ship is doing, for the ships the player has given orders to as for those sent out on their own:
 *  - hold: the fleet's plain autopilot, the course and speed she was put on;
 *  - business: she sails herself, bound from mark to mark, keeping off the land and giving way to other ships;
 *  - follow: she keeps station on the player's ship, in the formation chosen;
 *  - ram: she makes for where the player's ship will be, at her best speed, and does not give way to him.
 */
export type Behavior = 'hold' | 'business' | 'follow' | 'ram';
export type { Formation };

interface Manned {
  agent: Agent;
  behavior: Exclude<Behavior, 'hold'>;
  /** Sent out by the sea's own traffic (and so taken away again when far off or stuck), not told what to do by the player. */
  auto: boolean;
  /** Sim seconds she has been out, until the next look at her course, and how long she has made no way when she should. */
  age: number; thinkIn: number; stuck: number; beached: number;
  /** Ramming: whether she is running in or backing off to line up (see steerRam). */
  ram: { phase: 'run' | 'reposition' };
}


/** Farther than this from the player (m) a ship sent out by the traffic is taken out of the sea: nobody sees her, and her physics costs a core. A ship in company is let fall further behind. */
const DESPAWN = 11000, DESPAWN_CONVOY = 25000;
/** The longest she may lie stopped without cause (s) before she is taken out: it is a ship that cannot get on, not one that waits. */
const STUCK = 600;
/** Her best speed when she is sent to ram (knots). */
const RAM_KNOTS = 22;

/**
 * Ships that sail on their own. The sea's traffic sends out, from the sister liners the player does not command, as many as the sea is
 * allowed, at a distance, bound to pass him, or on his quarters in convoy; they steer themselves by the navigator (sim/TrafficAI) through
 * the fleet's helm and telegraph, and are taken away again when they are far off or cannot get on. And any ship at sea, placed by the
 * player, can be given orders (`command`): to go about her business, to follow him in a formation, to ram him, or to hold her course
 * as she was set. Ships under orders are never taken away by the traffic: only the player takes them off the sea.
 */
export class Traffic {
  private readonly manned = new Map<ShipEntity, Manned>();
  private readonly pending = new Map<Liner, { route: Agent['route']; cruise: number; behavior: 'business' | 'follow'; since: number }>();
  private spawnIn = 5;
  readonly excluded = new Set<Liner>();
  private previous?: Busy;
  /** The formation the ships that follow keep. */
  formation: Formation = 'vee';

  constructor(private readonly fleet: Fleet, private readonly player: ShipPhysics, private readonly rng: () => number = Math.random) {}

  /** The sea's floor is far enough below her. (She draws 10.5 m: a margin for the swell and for turning.) */
  private readonly deep = (x: number, z: number) => this.player.groundY(x, z) < -30;

  /** Floating origin: the marks she makes for are on the map, which has moved. */
  shiftOrigin(dx: number, dz: number) {
    for (const m of this.manned.values()) for (const p of m.agent.route) { p.x -= dx; p.z -= dz; }
    for (const p of this.pending.values()) for (const q of p.route) { q.x -= dx; q.z -= dz; }
  }

  /** The ships this sails (for the map, and for what comes next). */
  get ships(): readonly ShipEntity[] { return [...this.manned.keys()]; }

  /** What a ship is doing. */
  behaviorOf(ship: ShipEntity): Behavior { return this.manned.get(ship)?.behavior ?? 'hold'; }

  /** What a ship is doing, in words. */
  describe(ship: ShipEntity | undefined): string {
    if (!ship) return 'not at sea yet: place her first';
    const m = this.manned.get(ship);
    if (!m) return 'holding her course';
    const how = { business: 'minding her own business', follow: `following you (${FORMATIONS[this.formation].label.toLowerCase()})`, ram: 'making to ram you' }[m.behavior];
    return m.auto ? `${how} (on her own)` : how;
  }

  /** Tell a ship at sea what to do. 'hold' sets her back to the plain autopilot, on the course and speed she has. */
  command(ship: ShipEntity, behavior: Behavior) {
    if (!this.fleet.ships.includes(ship)) return;
    if (behavior === 'hold') {
      this.manned.delete(ship);
      this.fleet.order(ship, { heading: this.mover(ship.phys).heading, sharp: false });
      return;
    }
    const self = this.mover(ship.phys), kn = Math.hypot(self.vx, self.vz) / KNOT;
    const cruise = behavior === 'ram' ? RAM_KNOTS : Math.min(22, Math.max(10, kn > 5 ? kn : 14));
    const m = this.manned.get(ship);
    if (m) { m.behavior = behavior; m.auto = false; m.ram.phase = 'run'; m.agent.route = []; m.agent.leg = 0; m.agent.hold = 0; m.agent.cruise = cruise; m.thinkIn = 0; m.stuck = 0; }
    else this.manned.set(ship, { agent: { route: [], leg: 0, cruise, hold: 0, clearHeading: self.heading, mode: 'cruise' }, behavior, auto: false, age: 0, thinkIn: 0, stuck: 0, beached: 0, ram: { phase: 'run' } });
  }

  /** A pooled liner may return before the next update with new orders. */
  forget(ship: ShipEntity) {
    this.manned.delete(ship);
    this.pending.delete(ship.p.name);
  }

  /** Take them all away. */
  clear() {
    for (const ship of this.manned.keys()) this.fleet.removeShip(ship, false);
    this.manned.clear();
    this.pending.clear();
  }

  mover(p: ShipPhysics): Self {
    const main = p.main, r = main.body.rotation(), q = new THREE.Quaternion(r.x, r.y, r.z, r.w), t = main.body.translation(), v = main.body.linvel();
    const mid = new THREE.Vector3((main.xa + main.xb) / 2, 0, 0).applyQuaternion(q).add(new THREE.Vector3(t.x, t.y, t.z));
    const f = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
    // (Her heading runs the other way to her turn about the vertical: it is the angle toward +z.)
    return { x: mid.x, z: mid.z, vx: v.x, vz: v.z, length: p.p.lengthBP, heading: Math.atan2(f.z, f.x), rate: -main.body.angvel().y };
  }

  /** The place in the formation for the ship that is nth to keep station. */
  private slotFor(n: number): Slot {
    const slots = FORMATIONS[this.formation].slots;
    return slots[n % slots.length];
  }

  /** @param dt simulated seconds since the last frame (0 while the game is paused) */
  update(dt: number, terms: TrafficTerms) {
    if (dt <= 0) return;
    if (this.previous !== terms.busy) this.excluded.clear();
    this.previous = terms.busy;
    const convoy = terms.busy === 'convoy';
    const want = !terms.enabled || terms.busy === 'off' ? 0 : terms.busy === 'few' ? 1 : 2;
    const me = this.mover(this.player);
    // He is sinking, broken or ashore: nobody is left to chase or to keep company with, and they go about their business.
    const pl = this.player, lost = pl.founderedAt !== null || pl.broken || pl.beachedAt !== null || (pl.flooding.damageTime !== null && pl.verdict?.floats === false);

    // ---- Those sent out that have now arrived ----
    for (const [name, sent] of this.pending) {
      const ship = this.fleet.ships.find((s) => s.p.name === name && !this.manned.has(s));
      if (ship) {
        this.manned.set(ship, { agent: { route: sent.route, leg: 0, cruise: sent.cruise, hold: 0, clearHeading: 0, mode: 'cruise' }, behavior: sent.behavior, auto: true, age: 0, thinkIn: 0, stuck: 0, beached: 0, ram: { phase: 'run' } });
        this.pending.delete(name);
      } else if ((sent.since += dt) > 60) this.pending.delete(name);    // (She was never put out.)
    }

    // ---- Those at sea ----
    const others = (except: ShipEntity, withPlayer: boolean): Mover[] => [...(withPlayer ? [me] : []), ...this.fleet.ships.filter((s) => s !== except).map((s) => this.mover(s.phys))];
    let followers = 0, automatic = 0;
    for (const [ship, m] of [...this.manned]) {
      if (!this.fleet.ships.includes(ship)) { this.manned.delete(ship); continue; }       // (Taken away by a reset or by the player.)
      if (m.auto && ++automatic > want && (terms.enabled || terms.busy === 'off')) {
        this.fleet.removeShip(ship, false);
        this.manned.delete(ship);
        continue;
      }
      m.age += dt;
      // The sea's own ships do as the setting says; the player's do as he told them.
      if (m.auto) {
        const next = convoy && !lost ? 'follow' : 'business';
        if (next !== m.behavior) {
          m.behavior = next;
          m.agent.route = []; m.agent.leg = m.agent.hold = m.thinkIn = 0;
          m.agent.cruise = Math.min(16, Math.max(10, m.agent.cruise));
        }
      }
      else if (lost && (m.behavior === 'ram' || m.behavior === 'follow')) {
        m.behavior = 'business'; m.agent.route = []; m.agent.leg = 0; m.agent.cruise = Math.min(16, Math.max(10, m.agent.cruise)); m.thinkIn = 0;
        this.fleet.note(`${ship.p.name} gives up and goes about her business`);
      }
      const self = this.mover(ship.phys), far = Math.hypot(self.x - me.x, self.z - me.z);
      const p = ship.phys;
      const mine = m.behavior === 'follow' ? followers++ : 0;
      // Hurt (a collision, the ice, a mine), or grounded: no longer under her own navigation. She stops, and is left where she is until
      // (if the sea sent her) she is far off, or ashore too long.
      if (ship.broken || p.flooding.damageTime !== null || p.beachedAt !== null) {
        if (p.beachedAt !== null) m.beached += dt;
        this.fleet.order(ship, { knots: 0 });
        if (m.auto && (far > DESPAWN || m.beached > 90)) { this.fleet.removeShip(ship, false); this.manned.delete(ship); }
        continue;
      }
      if (m.auto && (want === 0 || far > (convoy ? DESPAWN_CONVOY : DESPAWN) || m.stuck > STUCK)) { this.fleet.removeShip(ship, false); this.manned.delete(ship); continue; }
      if ((m.thinkIn -= dt) > 0) continue;
      m.thinkIn = 1;
      const speed = Math.hypot(self.vx, self.vz);
      // (A ship that is stopped on purpose for another waits; one that is stopped with nothing in her way is stuck.)
      m.stuck = speed < 0.3 && m.agent.mode !== 'stop' && m.agent.mode !== 'astern' && m.age > 60 ? m.stuck + 1 : speed < 0.3 ? m.stuck + 0.25 : 0;
      let avoidPlayer = true, astern = false;
      if (m.behavior === 'follow') {
        // In company: her mark is where her station lies, her speed the leader's mended by how far off it she is. The navigator still
        // keeps her off the land and the other ships.
        const f = followStation(me, self, this.slotFor(mine));
        // A ship that has fallen far behind her station cannot get up to a leader at her own best speed: if the sea sent her, she is let
        // go and another is formed up; one of the player's is left to do her best.
        if (m.auto && m.age > 30 && Math.hypot(f.slot.x - self.x, f.slot.z - self.z) > 4000) { this.fleet.removeShip(ship, false); this.manned.delete(ship); continue; }
        m.agent.route = [{ x: self.x + Math.cos(f.heading) * 4000, z: self.z + Math.sin(f.heading) * 4000 }];
        m.agent.leg = 0;
        m.agent.cruise = f.knots;
        // (A leader at rest that she has come up to is no ship that is stuck.)
        if (f.knots === 0) m.stuck = 0;
      } else if (m.behavior === 'ram') {
        // For where he will be, at her best, and not giving way to him (she gives way to the land and to other ships all the same).
        // When it is abeam and close she backs off and lines up before she runs in, instead of circling him.
        const r = steerRam(m.ram, self, me, RAM_KNOTS);
        m.agent.route = [{ x: self.x + Math.cos(r.heading) * 4000, z: self.z + Math.sin(r.heading) * 4000 }];
        m.agent.leg = 0;
        m.agent.cruise = Math.max(0, r.knots);
        astern = r.knots < 0;
        avoidPlayer = false;
        m.stuck = 0;
      } else {
        if (m.agent.leg >= m.agent.route.length) {
          m.agent.route = [nextWaypoint(self, self.heading, this.deep, this.rng)];
          m.agent.leg = 0;
        }
      }
      const d = steer(m.agent, self, others(ship, avoidPlayer), this.deep, 1);
      // (Sharp for every ship that navigates herself: the gentle autopilot that holds a course takes over a minute to turn her through the
      // thirty-odd degrees that keeping clear of another ship asks, and by then it is too late.)
      this.fleet.order(ship, { heading: d.heading, knots: astern ? -5 : d.knots, sharp: true });
    }

    // ---- A new one, from the sea's own traffic (ships the player placed do not count) ----
    const own = [...this.manned.values()].filter((m) => m.auto).length + this.pending.size;
    this.spawnIn -= dt;
    if (own >= want || this.spawnIn > 0) return;
    this.spawnIn = convoy ? 3 : 10 + this.rng() * 25;
    const free = this.fleet.available.filter((n) => !this.excluded.has(n) && !this.fleet.ships.some((s) => s.p.name === n) && !this.pending.has(n));
    if (!free.length) return;
    const name = free[Math.floor(this.rng() * free.length)];
    if (convoy) {
      // On the player's quarters, on his course and at his speed; further back if the first place is taken by something.
      const slot = this.slotFor([...this.manned.values()].filter((m) => m.behavior === 'follow').length + this.pending.size);
      const fx = Math.cos(me.heading), fz = Math.sin(me.heading), knots = Math.min(22, Math.max(0, Math.hypot(me.vx, me.vz) / KNOT));
      for (const extra of [0, 500, 1000, 1500]) {
        const back = slot.back + extra, x = me.x - fx * back + -fz * slot.side, z = me.z - fz * back + fx * slot.side;
        if (this.fleet.place(name, x, z, me.heading, knots, null) === null) {
          this.pending.set(name, { route: [], cruise: knots, behavior: 'follow', since: 0 });
          return;
        }
      }
      return;
    }
    const at = pickSpawn(me, this.deep, this.rng);
    if (!at) return;
    // Quietly: no toast for a ship that is only a ship at sea.
    if (this.fleet.place(name, at.x, at.z, at.heading, at.knots, null) !== null) return;
    const route = [nextWaypoint({ x: at.x, z: at.z }, at.heading, this.deep, this.rng)];
    this.pending.set(name, { route, cruise: at.knots, behavior: 'business', since: 0 });
  }
}
