import { Vector3 } from 'three/webgpu';
import { steer, type Agent } from '../sim/TrafficAI';
import type { Fleet } from './Fleet';
import type { Traffic } from './Traffic';
import type { ShipEntity } from '../ship/ShipEntity';
import type { Evacuation } from '../render/Evacuation';

function pose(ship: ShipEntity) {
  const s = ship.phys.main, q = s.body.rotation();
  const mid = new Vector3((s.xa + s.xb) / 2, 0, 0).applyQuaternion(q).add(s.body.translation()).setY(0);
  const f = new Vector3(1, 0, 0).applyQuaternion(q).setY(0);
  if (f.lengthSq() < 0.01) f.set(1, 0, 0);
  f.normalize();
  return { mid, f, side: new Vector3(-f.z, 0, f.x) };
}

/** One outstanding distress call. Navigation and braking use the same plant as other traffic. */
export class Rescue {
  responder?: ShipEntity;
  private phase: 'inbound' | 'boarding' | 'watch' | 'outbound' = 'inbound';
  private aboard = 0;
  private braking = false;
  private elapsed = 0;
  private think = 0;
  private station = new Vector3();
  private pilot?: Agent;
  private heading = 0;
  private berth?: ReturnType<typeof pose>;
  private casualty?: ReturnType<typeof pose>;
  private offset = new Vector3();
  private end = new Vector3();
  private start = new Vector3();
  private finish = new Vector3();
  private last = 'Wireless ready';
  get status() {
    return this.responder ? `${this.responder.p.name} · ${this.phase} · ${this.aboard} rescued` : this.last;
  }
  constructor(private fleet: Fleet, private traffic: Traffic, private player: ShipEntity, private boats: Evacuation) {
    fleet.manual = ship => {
      const responding = this.responder === ship;
      const navigating = responding || traffic.behaviorOf(ship) !== 'hold';
      if (responding) {
        this.responder = this.berth = undefined;
        this.last = 'Rescue interrupted by manual order';
      }
      traffic.forget(ship);
      if (navigating) traffic.command(ship, 'hold');
    };
    boats.rescuePoint = (id, p) => {
      if (!this.berth || !this.casualty || !this.responder || this.phase === 'outbound') return;
      const { mid, f, side } = this.berth;
      const offset = this.offset.set(p.x - mid.x, 0, p.z - mid.z);
      const sign = offset.dot(side) < 0 ? -1 : 1;
      const end = this.end.copy(mid).addScaledVector(side, sign * (this.responder.p.beam / 2 + 4))
        .addScaledVector(f, (id % 11 - 5) * 10);
      // Take the long way around a still-floating casualty instead of rowing through her.
      const own = this.casualty;
      const start = this.start.set(p.x, 0, p.z).sub(own.mid);
      const finish = this.finish.copy(end).sub(own.mid);
      const across = start.dot(own.side);
      if (this.player.phys.founderedAt === null && across * finish.dot(own.side) < 0) {
        const clear = Math.abs(start.dot(own.f)) > this.player.p.lengthBP / 2 + 22;
        end.copy(own.mid).addScaledVector(own.f, (start.dot(own.f) < 0 ? -1 : 1) * (this.player.p.lengthBP / 2 + 40))
          .addScaledVector(own.side, Math.sign(across) * (clear ? -46 : 46));
        return { x: end.x, z: end.z, board: () => false };
      }
      return { x: end.x, z: end.z, board: (n: number) => {
        if (this.phase !== 'boarding') return false;
        this.aboard += n;
        return true;
      }};
    };
  }

  request() {
    if (this.responder) return false;
    const { mid, f, side } = pose(this.player);
    const name = this.fleet.available.find(n => !this.fleet.ships.some(s => s.p.name === n));
    const h = Math.atan2(f.z, f.x);
    // Approach parallel to the casualty. Check the whole run-in for shoals and traffic.
    if (name) for (const d of [280, -280, 410, -410]) {
      const target = mid.clone().addScaledVector(side, d);
      const from = target.clone().addScaledVector(f, -530);
      if ([0, 0.33, 0.66, 1].some(t => {
        const a = from.clone().lerp(target, t);
        return this.fleet.blocked(name, a.x, a.z, h);
      })) continue;
      if (!this.fleet.place(name, from.x, from.z, h, 8, null)) break;
    }
    const ships = this.fleet.ships.filter(s => !s.broken && s.phys.founderedAt === null && s.phys.beachedAt === null);
    const ship = ships.find(s => s.p.name === name) ?? ships.sort((a,b) =>
      pose(a).mid.distanceToSquared(mid) - pose(b).mid.distanceToSquared(mid))[0];
    if (!ship) { this.last = 'No vessel can reach this position'; return false; }
    this.traffic.forget(ship);
    this.traffic.command(ship, 'hold');
    this.responder = ship;
    const at = pose(ship).mid.sub(mid);
    const d = Math.sign(at.dot(side)) || 1;
    this.station.copy(mid).addScaledVector(side, d * Math.max(260, Math.min(410, Math.abs(at.dot(side)))));
    this.pilot = { route: [this.station], leg: 0, hold: 0, mode: 'cruise', clearHeading: h, cruise: 14 };
    this.braking = false;
    this.aboard = this.elapsed = this.think = 0;
    this.phase = 'inbound';
    this.heading = h;
    return true;
  }

  shiftOrigin(x: number, z: number) {
    this.station.x -= x; this.station.z -= z;
    for (const p of [this.berth, this.casualty]) if (p) { p.mid.x -= x; p.mid.z -= z; }
  }

  cancel(message = 'Wireless ready') {
    const s = this.responder;
    this.responder = this.berth = undefined;
    this.last = message;
    if (s && this.fleet.ships.includes(s) && !s.broken) this.traffic.command(s, 'business');
  }

  update(dt: number) {
    const s = this.responder;
    if (!s || dt <= 0) return;
    if (!this.fleet.ships.includes(s) || s.broken || s.phys.verdict?.floats === false || s.phys.founderedAt !== null || s.phys.beachedAt !== null) {
      this.cancel('Rescue vessel unavailable · transmit again');
      return;
    }
    this.elapsed += dt;
    this.think -= dt;
    if (this.think > 0) return;
    this.think = 0.5;
    const here = pose(s), v = s.phys.main.body.linvel();
    const speed = v.x * here.f.x + v.z * here.f.z;
    const delta = this.station.clone().sub(here.mid), range = delta.length();
    if (this.phase === 'outbound') {
      if (range > 1800) {
        this.responder = undefined;
        this.last = `Rescue complete · ${this.aboard} aboard`;
        this.fleet.removeShip(s, false);
      }
      return;
    }
    if (this.phase === 'inbound') {
      // A diverted ship may be several miles away. Use the traffic navigator
      // for shoals and crossing traffic before taking the final approach.
      if (!this.braking && range > 650 && this.pilot) {
        const others = this.fleet.ships.filter(v => v !== s).map(v => this.traffic.mover(v.phys));
        const decision = steer(this.pilot, this.traffic.mover(s.phys), others,
          (x, z) => this.player.phys.groundY(x, z) < -18, 0.5);
        this.fleet.order(s, { heading: decision.heading, knots: decision.knots, sharp: true });
        return;
      }
      const stop = Math.max(85, speed * speed / 0.052 + 85);
      if (!this.braking && range > stop && !(range < 200 && delta.dot(here.f) < 0)) {
        this.heading = Math.atan2(delta.z, delta.x);
        this.fleet.order(s, { heading: this.heading, knots: 8, sharp: true });
        return;
      }
      this.braking = true;
      if (Math.abs(speed) > 0.55) {
        this.fleet.order(s, { knots: speed > 0 ? -18 : 9 });
        return;
      }
      this.fleet.order(s, { knots: 0 });
      this.phase = 'boarding';
      this.station.copy(here.mid);
      this.fleet.note(`${s.p.name} standing by for lifeboats`);
    }
    this.berth = here;
    this.casualty = pose(this.player);
    if (this.player.phys.founderedAt === null || this.boats.awaitingPickup) {
      this.phase = 'boarding';
      this.elapsed = 0;
    } else if (this.phase !== 'watch') {
      this.phase = 'watch';
      this.elapsed = 0;
    } else if (this.elapsed >= 45) {
      this.phase = 'outbound';
      this.berth = undefined;
      this.traffic.command(s, 'business');
      this.fleet.order(s, { heading: this.heading, knots: 14 });
      this.fleet.note(`${s.p.name} departing · ${this.aboard} rescued`);
    }
  }
}
