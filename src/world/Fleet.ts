import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three/webgpu';
import { G } from '../core/math';
import { ShipEntity } from '../ship/ShipEntity';
import { titanic } from '../ship/titanic/particulars';
import { contactShips } from '../sim/ShipContact';
import { Effects } from '../render/Effects';
import type { WaveField } from './Waves';
import type { Terrain } from './Terrain';

const KEY = 'hullfall.traffic.v1';
const liners = ['RMS Olympic', 'HMHS Britannic'] as const;
type Liner = typeof liners[number];
const routes = ['Starboard', 'Port', 'Head-on', 'Crossing'] as const;
const speeds = ['Stopped', 'Slow', 'Full'] as const;
type Order = { route: typeof routes[number]; speed: typeof speeds[number]; distance: number };
type Entry = {
  ship: ShipEntity; world: RAPIER.World; root: THREE.Group; effects: Effects;
  heading: number; terrain?: Terrain; version: number;
};

function order(o?: Partial<Order>): Order {
  return {
    route: o?.route && routes.includes(o.route) ? o.route : 'Starboard',
    speed: o?.speed && speeds.includes(o.speed) ? o.speed : 'Slow',
    distance: typeof o?.distance === 'number' && Number.isFinite(o.distance) ? THREE.MathUtils.clamp(o.distance, 80, 1500) : 160,
  };
}

/** A bounded pool. Removing a ship detaches its entire view and stops its
 * simulation. Repeated spawns reuse the GPU objects and Rapier world. */
export class Fleet {
  readonly group = new THREE.Group();
  readonly options: Order & { liner: Liner; remember: boolean } = { liner: liners[0], remember: true, ...order() };
  readonly ships: ShipEntity[] = [];
  private pool = new Map<Liner, Entry>();
  private saved: Partial<Record<Liner, Order>> = {};
  private time = 0;
  private historic = false;
  note = (_text: string) => {};
  impact = (_p: THREE.Vector3, _energy: number) => {};
  splash = (_p: THREE.Vector3, _strength: number) => {};
  onRemove = (_ship: ShipEntity) => {};

  constructor(private player: ShipEntity, private waves: WaveField) {
    try {
      const data = JSON.parse(localStorage.getItem(KEY) ?? '{}');
      Object.assign(this.options, order(data.options));
      if (liners.includes(data.options?.liner)) this.options.liner = data.options.liner;
      this.options.remember = data.options?.remember !== false;
      if (this.options.remember) for (const name of liners) if (data.saved?.[name]) this.saved[name] = order(data.saved[name]);
    } catch { /* storage unavailable */ }
  }

  save() {
    try { localStorage.setItem(KEY, JSON.stringify({ options: this.options, saved: this.options.remember ? this.saved : {} })); } catch { /* optional */ }
  }

  private build(name: Liner): Entry {
    const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
    // Olympic before the 1912–13 refit. Lower the actual shell edge as
    // well as changing its paint, leaving a walk behind the B-deck bays.
    const base = titanic.exterior;
    const exterior = name === 'RMS Olympic'
      ? { ...base, bridgeDeck: { ...base.bridgeDeck, bPromOpen: base.bridgeDeck.xFwd - 91 } }
      : base;
    const ship = new ShipEntity({ ...titanic, name, exterior }, world);
    const root = new THREE.Group(), effects = new Effects(this.waves);
    root.name = name;
    root.add(ship.group, ship.pieceRoot, ship.funnels.debris, ship.fittings.debris.group, effects.group);
    effects.funnelGone = ship.funnels.down;
    effects.screws = () => ship.screws();
    effects.particleScale = 0.5;
    ship.funnels.surface = ship.fittings.debris.waterY = (x, z) => this.waves.height(x, z, this.time);
    ship.funnels.onDeckHit = (at, speed) => this.impact(at, 30000 * speed ** 2);
    ship.funnels.onSplash = ship.fittings.debris.onSplash = (at, k) => { effects.splash(at, k); this.splash(at, k / 4); };
    ship.phys.obstacles.onBlast.push((p, kg, id) => {
      ship.fittings.blast(new THREE.Vector3().copy(p), kg, ship.pieceRefs());
      this.player.phys.obstacles.detonate(id, this.time);
    });
    ship.phys.onBreak.push((b, stage) => {
      if (stage === 'hinge') this.impact(ship.groupAt(b.x).localToWorld(new THREE.Vector3(b.x, 16, 0)), 2e9);
    });
    const e = { ship, world, root, effects, heading: 0, version: -1 };
    this.pool.set(name, e);
    return e;
  }

  private detach(e: Entry) {
    const index = this.ships.indexOf(e.ship);
    if (index < 0) return;
    this.onRemove(e.ship);
    this.ships.splice(index, 1);
    e.root.removeFromParent();
    e.effects.reset();
    e.ship.reset();
    e.version = -1;
  }

  remove(all = false) {
    for (const name of liners) if (all || name === this.options.liner) {
      const e = this.pool.get(name);
      if (e) this.detach(e);
      delete this.saved[name];
    }
    this.save();
  }

  reset(historic = false) {
    this.historic = historic;
    for (const e of this.pool.values()) this.detach(e);
    if (!historic) for (const name of liners) {
      const o = this.saved[name];
      if (o) this.spawn(name, o);
    }
  }

  spawn(name = this.options.liner, o: Order = order(this.options)) {
    if (this.historic) return this.note('Reset the 1912 voyage to add traffic');
    const main = this.player.phys.main, mid = titanic.lengthBP / 2;
    const forward = new THREE.Vector3(1, 0, 0).applyQuaternion(main.body.rotation()).setY(0).normalize();
    const side = new THREE.Vector3(-forward.z, 0, forward.x);
    const center = new THREE.Vector3((main.xa + main.xb) / 2, 0, 0).applyQuaternion(main.body.rotation()).add(main.body.translation()).setY(0);
    if (o.route === 'Head-on') {
      center.addScaledVector(forward, 2 * mid + o.distance);
      forward.negate();
    } else if (o.route === 'Crossing') {
      center.addScaledVector(forward, mid + o.distance).addScaledVector(side, mid + o.distance);
      forward.copy(side).negate();
    } else center.addScaledVector(side, o.route === 'Port' ? -o.distance : o.distance);
    const e = this.pool.get(name);
    for (let x = -mid; x <= mid; x += 8) {
      const p = center.clone().addScaledVector(forward, x);
      if (this.player.phys.groundY(p.x, p.z) > -12) return this.note('Too shallow here. Try another course or distance.');
      for (const other of [this.player, ...this.ships]) if (other !== e?.ship) for (const s of other.phys.segments) {
        const q = p.clone().sub(s.body.translation()).applyQuaternion(new THREE.Quaternion().copy(s.body.rotation()).invert());
        if (q.x > s.xa - 22 && q.x < s.xb + 22 && Math.abs(q.z) < 35 && Math.abs(q.y) < 35)
          return this.note('Another hull is in the way. Change the course or distance.');
      }
    }
    if (e) this.detach(e);
    const entry = e ?? this.build(name), ship = entry.ship, phys = ship.phys;
    Object.assign(phys.ground.origin, this.player.phys.ground.origin);
    phys.seabedDepth = this.player.phys.seabedDepth;
    phys.seabedY = -phys.seabedDepth;
    entry.heading = Math.atan2(forward.z, forward.x);
    phys.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -entry.heading), true);
    phys.body.setTranslation(center.addScaledVector(forward, -mid).setY(-titanic.designDraft), true);
    phys.propulsion.setImmediate(o.speed === 'Full' ? 'FULL_AHEAD' : o.speed === 'Slow' ? 'SLOW_AHEAD' : 'STOP');
    phys.setForwardSpeed(o.speed === 'Full' ? 22 : o.speed === 'Slow' ? 10 : 0);
    ship.snapshot(this.time);
    ship.syncVisual(this.time);
    this.group.add(entry.root);
    this.ships.push(ship);
    this.saved[name] = order(o);
    this.save();
    this.note(name + ' · ' + o.route + ' · ' + o.speed);
  }

  shiftOrigin(dx: number, dz: number) {
    for (const e of this.pool.values()) if (e.root.parent) {
      e.ship.phys.shiftOrigin(dx, dz);
      e.ship.shiftOrigin(dx, dz);
      e.effects.shiftOrigin(dx, dz);
    }
  }

  update(dt: number, time: number, camera: THREE.PerspectiveCamera, night: number, clarity: number, frameDt: number) {
    this.time = time;
    if (!this.ships.length) return;
    const player = this.player.phys, ground = (x: number, z: number) => player.groundY(x, z);
    const state = player.obstacles.state();
    const others = [player];
    for (const e of this.pool.values()) if (e.root.parent) {
      const { ship, world, effects } = e, p = ship.phys;
      Object.assign(p.wind, player.wind);
      p.seabedDepth = player.seabedDepth;
      if (e.terrain !== player.ground.terrain) {
        e.terrain = player.ground.terrain;
        p.setTerrain(e.terrain.s);
      }
      if (e.version !== player.obstacles.version) {
        p.obstacles.set(player.obstacles.specs);
        e.version = player.obstacles.version;
      }
      p.obstacles.apply(state, true);
      for (const m of player.obstacles.mines) {
        const copy = p.obstacles.mines.find(other => other.spec.id === m.spec.id);
        if (copy) { copy.x = m.x; copy.z = m.z; }
      }
      const f = new THREE.Vector3(1, 0, 0).applyQuaternion(p.main.body.rotation());
      const error = e.heading - Math.atan2(f.z, f.x);
      p.propulsion.helmCommand = ship.broken ? 0 : THREE.MathUtils.clamp(65 * Math.sin(error) + 600 * p.main.body.angvel().y, -22, 22);
      if (dt > 0) {
        for (const other of others) contactShips(other, p, time, this.impact);
        // Bound catch-up work after a stall. Sample the very same wave clock as the player.
        const steps = Math.min(8, Math.ceil(dt * 60)), h = Math.min(0.25, dt / steps);
        world.timestep = h;
        for (let i = steps; i > 0; i--) {
          const t = time - i * h;
          p.preStep(h, { head: (x, y, z) => this.waves.pressureHead(x, y, z, t) }, t);
          world.step(p.events);
          p.postStep(h, t);
        }
      }
      others.push(p);
      ship.snapshot(time);
      ship.syncVisual(time);
      ship.animate(dt);
      const pieces = ship.pieceRefs(), breaks = p.breaks.map(b => b.x);
      ship.funnels.update(dt, pieces, breaks, ground, p.breaks.filter(b => b.separated && b.hog && b.sev < 0.85).map(b => b.x));
      ship.fittings.debris.drift.copy(this.player.fittings.debris.drift);
      ship.fittings.update(dt, pieces, breaks, ground);
      ship.fittings.debris.cull(camera.position, camera.position.y < 0);
      ship.damageView.update();
      ship.cull(camera.position, camera.position.y < 0, camera.far, clarity);
      ship.shader.shipLights.value = p.lights;
      const a = p.wind.fromDeg * Math.PI / 180, v = p.main.body.linvel();
      const wind = new THREE.Vector3(-p.wind.speed * Math.cos(a) - v.x, 0, -p.wind.speed * Math.sin(a) - v.z)
        .applyQuaternion(new THREE.Quaternion().copy(p.main.body.rotation()).invert());
      const u = Math.hypot(wind.x, wind.z);
      ship.shader.flagWind.value.set(wind.x / (u || 1), wind.z / (u || 1), u, time);
      effects.update(dt, time, p, (x, y, z) => ship.groupAt(x).localToWorld(new THREE.Vector3(x, y, z)), camera, p.wind, night, frameDt);
    }
  }
}
