import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three/webgpu';
import { G } from '../core/math';
import { ShipEntity } from '../ship/ShipEntity';
import { titanic, liners, linerSpec, type Liner } from '../ship/titanic/particulars';
import { contactShips, forgetContacts, interactShips, screwsAgainst } from '../sim/ShipContact';
import { PhysicsHost } from '../sim/PhysicsHost';
import { machinery } from '../ship/titanic/machinery';
import { Effects } from '../render/Effects';
import type { WaveField } from './Waves';
import type { Terrain } from './Terrain';

const KEY = 'hullfall.traffic.v1';
const routes = ['Starboard', 'Port', 'Head-on', 'Crossing'] as const;
const speeds = ['Stopped', 'Slow', 'Full'] as const;
type Order = { route: typeof routes[number]; speed: typeof speeds[number]; distance: number };
type Entry = {
  ship: ShipEntity; world: RAPIER.World; root: THREE.Group; effects: Effects;
  heading: number; terrain?: Terrain; version: number;
  /** A sharper helm for her course (a ship keeping station on another, whose turns she must keep up with): see order. */
  sharp: boolean;
  /**
   * Her physics, on a CPU core of its own (a Web Worker, as the player's): `ship.phys` here is its mirror, kept
   * current from it; what changes her (placing her, engine orders, blows) is sent to it. Main-thread fallback inside.
   */
  host: PhysicsHost;
  /** Resolves once her worker is up (until then she cannot be sent out: see spawn). */
  ready: Promise<void>; started: boolean;
  /** Sim time gathered towards the next look at whether she touches another ship (≈ 60 a second, see update). */
  contactDue: number;
  launchId?: number;
};

/** The clock of the player's voyage, which every other ship keeps to. */
export interface FleetClock { timeScale: number; paused: boolean; simTime: number }

/** How often ships are looked at for touching (sim seconds): the impulses exchanged were tuned at this rate. */
const CONTACT_DT = 1 / 60;

/** The engine order nearest a speed (knots; below 0 astern): about 22 knots at full ahead, 75 revolutions. */
function engineOrder(knots: number): typeof machinery.orders[number]["key"] {
  const rpm = knots * (75 / 22.15);
  let best: typeof machinery.orders[number]["key"] = "STOP", d = Infinity;
  for (const o of machinery.orders) {
    if (o.key.startsWith('STAND_BY')) continue;
    const dd = Math.abs(o.rpm - rpm);
    if (dd < d) { d = dd; best = o.key; }
  }
  return best;
}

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
  readonly options: Order & { liner: Liner; remember: boolean; portsOpen: boolean } = { liner: liners[0], remember: true, portsOpen: false, ...order() };
  readonly ships: ShipEntity[] = [];
  private pool = new Map<Liner, Entry>();
  private saved: Partial<Record<Liner, Order>> = {};
  private time = 0;
  private historic = false;
  note = (_text: string) => {};
  impact = (_p: THREE.Vector3, _energy: number) => {};
  splash = (_p: THREE.Vector3, _strength: number) => {};
  selectionChanged = () => {};
  manual = (_ship: ShipEntity) => {};
  onRemove = (_ship: ShipEntity) => {};
  /** The player took ships off the sea (clear traffic, remove, take her away): what sends ships out of its own accord should stop. */
  onUserRemoved = (_name?: Liner) => {};

  /** @param flash the player's explosion flash, shared by every other ship's effects (see Effects.flash). */
  constructor(private player: ShipEntity, private waves: WaveField, private flash?: THREE.PointLight) {
    this.options.liner = this.available[0];
    try {
      const data = JSON.parse(localStorage.getItem(KEY) ?? '{}');
      Object.assign(this.options, order(data.options));
      this.options.portsOpen = data.options?.portsOpen === true;
      if (this.available.includes(data.options?.liner)) this.options.liner = data.options.liner;
      this.options.remember = data.options?.remember !== false;
      if (this.options.remember) for (const name of liners) if (data.saved?.[name]) this.saved[name] = order(data.saved[name]);
    } catch { /* storage unavailable */ }
  }

  get available() { return liners.filter(name => name !== this.player.p.name); }

  save() {
    try { localStorage.setItem(KEY, JSON.stringify({ options: this.options, saved: this.options.remember ? this.saved : {} })); } catch { /* optional */ }
  }

  private build(name: Liner): Entry {
    const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
    const ship = new ShipEntity(linerSpec(name, this.options.portsOpen), world, false);
    const root = new THREE.Group(), effects = new Effects(this.waves, this.flash);
    root.name = name;
    root.add(ship.group, ship.pieceRoot, ship.funnels.debris, ship.fittings.debris.group, effects.group);
    effects.funnelGone = ship.funnels.down;
    effects.screws = () => ship.screws();
    // Her own wake and bow wave, as particles: the sea's drawn ship waves and the water simulation are the player's.
    effects.ownSea = true;
    effects.particleScale = 0.8;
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
    const host = new PhysicsHost(ship.phys, world, this.waves);
    const e: Entry = { ship, world, root, effects, heading: 0, sharp: false, version: -1, host, ready: Promise.resolve(), started: false, contactDue: 0 };
    host.onState = () => ship.snapshot(host.simTime);
    host.onError = (msg) => this.note(`${name}: her physics stopped (${msg})`);
    e.ready = host.start('worker').then(() => { e.started = true; }, () => { e.started = true; });
    this.pool.set(name, e);
    return e;
  }

  /**
   * Build every sister that can be sent out (≈ 0.3 s each), behind the loading screen: a spawn is then only a
   * reuse of the pool. Built at the moment of the spawn it stalled the game for seconds (geometry, physics,
   * and the GPU's first sight of all of it).
   */
  async prepare(between: (name: Liner) => Promise<void> = async () => {}) {
    // (One at a time, with the page given a frame between them: each is ≈ 0.3–0.4 s of work.)
    for (const name of this.available) if (!this.pool.has(name)) { await between(name); this.build(name); }
  }

  private warming: THREE.Object3D[] = [];
  /**
   * Show every pooled ship that is not at sea for the loading screen's warm-up draws (so each pass builds its
   * shaders and uploads its buffers then), or put them away again. Each is drawn wherever it is: culling is off.
   */
  warm(on: boolean) {
    if (on) {
      for (const e of this.pool.values()) {
        if (e.root.parent) continue;
        e.ship.syncVisual(0);
        this.group.add(e.root);
        e.root.traverse((o) => { if (o.frustumCulled) { o.frustumCulled = false; this.warming.push(o); } });
        this.warmed.push(e.root);
      }
    } else {
      for (const o of this.warming) o.frustumCulled = true;
      for (const r of this.warmed) r.removeFromParent();
      this.warming = []; this.warmed = [];
    }
  }
  private warmed: THREE.Object3D[] = [];

  /** The sister shown behind the main menu in the player's place (see preview), or null. */
  private shownAs: Pick<Entry, 'ship' | 'root'> | null = null;
  // Never borrow a live NPC. It may be a wreck, or receive a late worker snapshot.
  private readonly display = new Map<Liner, Pick<Entry, 'ship' | 'root'>>();
  private displayModel(name: Liner) {
    const pooled = this.pool.get(name);
    if (pooled && !this.ships.includes(pooled.ship)) return pooled;
    let model = this.display.get(name);
    if (!model) {
      const ship = new ShipEntity(linerSpec(name), new RAPIER.World({ x: 0, y: -G, z: 0 }), false);
      const root = new THREE.Group();
      root.add(ship.group);
      this.display.set(name, model = { ship, root });
    }
    return model;
  }
  /** Where she is shown as built, upright and afloat: her middle. Null: in the player's place and pose. */
  private afresh: THREE.Vector3 | null = null;
  /**
   * Behind the main menu: one of the pooled sisters drawn exactly where the player's ship is (she is hidden meanwhile),
   * so choosing a ship shows her at once. Drawn only, never simulated: her pose is the player's, every frame (see
   * posePreview). null puts her away. Active NPCs keep their own poses.
   */
  preview(name: Liner | null, afresh: THREE.Vector3 | null = null): boolean {
    this.afresh = afresh;
    if (this.shownAs) {
      const e = this.shownAs;
      e.root.removeFromParent();
      const pooled = this.pool.get(e.ship.p.name as Liner);
      if (pooled === e) pooled.effects.group.visible = true;
      this.shownAs = null;
    }
    // (As built, the player's own liner is another of her: her own is the wreck.)
    if (!name || (name === this.player.p.name && !afresh)) return true;
    const e = this.displayModel(name);
    // (Her own smoke and wake would be made by a ship that is not moving: the player's, from the same funnels, show.)
    const pooled = this.pool.get(name);
    if (pooled === e) pooled.effects.group.visible = false;
    e.ship.syncVisual(-1);
    if (!e.root.parent) this.group.add(e.root);
    this.shownAs = e;
    this.positionPreview();
    return true;
  }
  get previewShip() { return this.shownAs?.ship; }
  get previewing(): boolean { return this.shownAs !== null; }
  /** The one shown as built (see preview): her group, for the sea to make room for. */
  get previewedAfresh(): THREE.Object3D | null { return this.afresh && this.shownAs ? this.shownAs.ship.group : null; }

  /** Each frame while a sister is shown in the player's place: where the player's ship is drawn now, she is. */
  posePreview(camera: THREE.PerspectiveCamera, clarity: number, lodPx: number) {
    const e = this.shownAs;
    if (!e) return;
    e.ship.shader.flagWind.value.copy(this.player.shader.flagWind.value);
    e.ship.shader.shipLights.value = 1;
    this.positionPreview();
    e.ship.cull(camera.position, camera.position.y < 0, camera.far, clarity, lodPx);
  }

  private positionPreview() {
    const e = this.shownAs!;
    const from = this.player.group, to = e.ship.group;
    if (this.afresh) {
      // As a voyage begins: heading along the map, upright at her draught, her middle where asked.
      to.quaternion.identity();
      to.position.set(this.afresh.x - e.ship.phys.p.lengthBP / 2, -e.ship.phys.p.designDraft, this.afresh.z);
    } else {
      to.position.copy(from.position);
      to.quaternion.copy(from.quaternion);
    }
    to.updateMatrixWorld();
  }

  private detach(e: Entry) {
    e.launchId = (e.launchId ?? 0) + 1;
    const index = this.ships.indexOf(e.ship);
    if (index < 0) return;
    this.ships.splice(index, 1);
    this.onRemove(e.ship);
    e.root.removeFromParent();
    forgetContacts(e.ship.phys, [this.player.phys, ...this.ships.map(s => s.phys)]);
    e.sharp = false;
    e.contactDue = 0;
    e.effects.reset();
    e.ship.reset();
    if (e.started) e.host.frame(0, 1, true);
    e.version = -1;
  }

  remove(all = false) {
    for (const name of liners) if (all || name === this.options.liner) {
      const e = this.pool.get(name);
      if (e) this.detach(e);
      delete this.saved[name];
    }
    this.save();
    this.onUserRemoved(all ? undefined : this.options.liner);
  }

  /** Take one ship out of the sea (the placing tool). */
  removeShip(ship: ShipEntity, byUser = true) {
    for (const [name, e] of this.pool) if (e.ship === ship) { this.detach(e); delete this.saved[name]; }
    this.save();
    if (byUser) this.onUserRemoved(ship.p.name);
  }

  reset(historic = false) {
    this.historic = historic;
    for (const e of this.pool.values()) this.detach(e);
    if (!historic) for (const name of liners) {
      const o = this.saved[name];
      if (o) this.spawn(name, o);
    }
  }

  /** Send a ship out by the traffic panel's terms: which side of the player, how far, at what speed. */
  spawn(name = this.options.liner, o: Order = order(this.options)) {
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
    const knots = o.speed === 'Full' ? 22 : o.speed === 'Slow' ? 10 : 0;
    this.launch(name, center, Math.atan2(forward.z, forward.x), knots, `${name} · ${o.route} · ${o.speed}`, () => { this.saved[name] = order(o); this.save(); });
  }

  /**
   * Send a ship out exactly here (the placing tool): her middle at world (x, z), her bow toward `heading` (radians from +x
   * toward +z, as a compass bearing with +x north), making `knots` (below 0: astern). A ship already at sea is moved.
   * Returns why not, or null.
   */
  place(name: Liner, x: number, z: number, heading: number, knots: number, told: string | null = `${name} placed · ${Math.round(knots)} kn`): string | null {
    return this.launch(name, new THREE.Vector3(x, 0, z), heading, knots, told);
  }

  /** Why a ship could not lie with her middle at (x, z) heading so (too shallow, another hull in the way), or null. */
  blocked(name: Liner, x: number, z: number, heading: number): string | null {
    const e = this.pool.get(name), mid = (e?.ship.p ?? linerSpec(name)).lengthBP / 2, f = new THREE.Vector3(Math.cos(heading), 0, Math.sin(heading));
    const p = new THREE.Vector3(), inv = new THREE.Quaternion();
    for (let s = -mid; s <= mid; s += 8) {
      p.set(x, 0, z).addScaledVector(f, s);
      if (this.player.phys.groundY(p.x, p.z) > -12) return 'too shallow here';
      for (const other of [this.player, ...this.ships]) if (other !== e?.ship) for (const sg of other.phys.segments) {
        const q = p.clone().sub(sg.body.translation()).applyQuaternion(inv.copy(sg.body.rotation()).invert());
        if (q.x > sg.xa - 22 && q.x < sg.xb + 22 && Math.abs(q.z) < 35 && Math.abs(q.y) < 35) return `${other === this.player ? 'her own hull' : 'another hull'} is in the way`;
      }
    }
    return null;
  }

  /** A ship at sea: the course she holds (radians, as `place`) and the speed she is making (knots). */
  course(ship: ShipEntity): { heading: number; knots: number } | null {
    const e = [...this.pool.values()].find((q) => q.ship === ship && q.root.parent);
    if (!e) return null;
    const p = ship.phys.main.body, r = p.rotation(), v = p.linvel();
    const f = new THREE.Vector3(1, 0, 0).applyQuaternion(new THREE.Quaternion(r.x, r.y, r.z, r.w));
    return { heading: e.heading, knots: (v.x * f.x + v.z * f.z) / 0.514444 };
  }

  /**
   * Orders for a ship at sea: a new course to steer (her helm takes her round to it, at the rate she turns) and the
   * speed to work up to (her engines are rung to the order nearest it: she gathers or loses way as a ship does).
   */
  order(ship: ShipEntity, o: { heading?: number; knots?: number; sharp?: boolean }) {
    const e = [...this.pool.values()].find((q) => q.ship === ship && q.root.parent);
    if (!e) return;
    if (o.sharp !== undefined) e.sharp = o.sharp;
    if (o.heading !== undefined) e.heading = o.heading;
    if (o.knots !== undefined) {
      const order = engineOrder(o.knots), plant = ship.phys.propulsion;
      for (const side of ['port', 'starboard'] as const) {
        if (plant.engines[side].order !== order) plant.ring(side, order, e.host.simTime);
      }
    }
  }

  /** Put a ship at sea: checked, placed (her worker too), her engines rung and her way on. */
  private launch(name: Liner, center: THREE.Vector3, heading: number, knots: number, told: string | null, done?: () => void): string | null {
    if (name === this.player.p.name) return 'that is the ship in command';
    if (this.historic) { this.note('Return to the sandbox to add traffic'); return 'historical voyage'; }
    const no = this.blocked(name, center.x, center.z, heading);
    if (no) { this.note(`${no[0].toUpperCase()}${no.slice(1)}. Try another place or heading.`); return no; }
    const e = this.pool.get(name);
    if (e) this.detach(e);
    const entry = e ?? this.build(name), ship = entry.ship, phys = ship.phys;
    // (Her worker still starting, the first moments after loading: she goes out as soon as it is up.)
    if (!entry.started) {
      const token = entry.launchId;
      void entry.ready.then(() => {
        if (entry.launchId === token) this.launch(name, center, heading, knots, told, done);
      });
      return null;
    }
    // The map as the player has it (floating origin), then where she is to be: all of it commands her worker carries out too.
    const po = this.player.phys.ground.origin, own = phys.ground.origin;
    if (po.x !== own.x || po.z !== own.z) phys.shiftOrigin(po.x - own.x, po.z - own.z);
    phys.seabedDepth = this.player.phys.seabedDepth;
    phys.seabedY = -phys.seabedDepth;
    entry.heading = heading;
    const mid = ship.p.lengthBP / 2, rot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -heading);
    const at = center.clone().addScaledVector(new THREE.Vector3(Math.cos(heading), 0, Math.sin(heading)), -mid).setY(-ship.p.designDraft);
    phys.placeAt({ x: at.x, y: at.y, z: at.z }, { x: rot.x, y: rot.y, z: rot.z, w: rot.w });
    phys.propulsion.setImmediate(engineOrder(knots));
    phys.setForwardSpeed(knots);
    phys.setWardPorts(this.options.portsOpen);
    ship.forgetMotion();
    ship.snapshot(entry.host.simTime);
    ship.syncVisual(entry.host.simTime);
    this.group.add(entry.root);
    this.ships.push(ship);
    done?.();
    this.selectionChanged();
    if (told) this.note(told);
    return null;
  }

  shiftOrigin(dx: number, dz: number) {
    for (const e of this.pool.values()) if (e.root.parent && e !== this.shownAs) {
      e.ship.phys.shiftOrigin(dx, dz);
      e.ship.shiftOrigin(dx, dz);
      e.effects.shiftOrigin(dx, dz);
    }
  }

  update(dt: number, time: number, camera: THREE.PerspectiveCamera, night: number, clarity: number, frameDt: number, lodPx = 0,
    clock: FleetClock = { timeScale: 1, paused: dt <= 0, simTime: time }) {
    this.time = time;
    if (!this.ships.length) return;
    const player = this.player.phys, ground = (x: number, z: number) => player.groundY(x, z);
    const state = this.ships.some(s => this.pool.get(s.p.name)?.host.mode === 'main') ? player.obstacles.state() : null;
    const others = [player];
    for (const e of this.pool.values()) if (e.root.parent && e !== this.shownAs) {
      const { ship, effects, host } = e, p = ship.phys;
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
      // (On the main thread only: a worker keeps its own ice and mines, sent from the same list.)
      if (host.mode === 'main') {
        p.obstacles.apply(state, true);
        for (const m of player.obstacles.mines) {
          const copy = p.obstacles.mines.find(other => other.spec.id === m.spec.id);
          if (copy) { copy.x = m.x; copy.z = m.z; }
        }
      }
      const f = new THREE.Vector3(1, 0, 0).applyQuaternion(p.main.body.rotation());
      const delta = e.heading - Math.atan2(f.z, f.x);
      // sin alone gives zero helm for a course exactly astern.
      const error = THREE.MathUtils.clamp(Math.atan2(Math.sin(delta), Math.cos(delta)), -Math.PI / 2, Math.PI / 2);
      // (Gently, as a ship holds a course; sharply, as one keeps station in a turn.)
      const gain = e.sharp ? 170 : 65, damp = e.sharp ? 450 : 600;
      // (Going astern, the rudder turns her the other way: the helm is reversed, or her own correction would drive her round faster and
      // faster. With no way on, it has no say at all.)
      const lv = p.main.body.linvel(), way = THREE.MathUtils.clamp((lv.x * f.x + lv.z * f.z) / 0.5, -1, 1);
      p.propulsion.helmCommand = ship.broken ? 0 : THREE.MathUtils.clamp(way * (gain * Math.sin(error) + damp * p.main.body.angvel().y), -22, 22);
      // Touching another ship? Looked at about 60 times a second of sim time, on the mirrors (as they are drawn); the
      // impulses and damage go to each ship's worker as commands. (The impulse was tuned at that rate: every frame, a
      // 200 Hz screen would have pushed three times as hard.)
      e.contactDue += dt;
      if (e.contactDue >= CONTACT_DT) {
        // (Over the time since the last look, whatever the frame rate: the crushing force acts for all of it.)
        const h = Math.min(e.contactDue, 0.25);
        e.contactDue = 0;
        for (const other of others) {
          contactShips(other, p, time, this.impact, h);
          // Each one's screws against the other's plating, and the water between them drawing them together.
          screwsAgainst(other, p, time); screwsAgainst(p, other, time);
          interactShips(other, p, h); interactShips(p, other, h);
        }
      }
      // Her physics, on its own core, kept to the player's clock (the waves under her are the ones drawn).
      host.frame(frameDt, clock.timeScale, clock.paused, clock.simTime);
      others.push(p);
      ship.syncVisual(host.renderTime());
      ship.animate(dt);
      const pieces = ship.pieceRefs(), breaks = p.breaks.map(b => b.x);
      ship.funnels.update(dt, pieces, breaks, ground, p.breaks.filter(b => b.separated && b.hog && b.sev < 0.85).map(b => b.x));
      ship.fittings.debris.drift.copy(this.player.fittings.debris.drift);
      ship.fittings.update(dt, pieces, breaks, ground);
      ship.fittings.debris.cull(camera.position, camera.position.y < 0);
      ship.damageView.update();
      // Her floodwater (a few compartments a frame, as the player's): left alone, the empty water meshes were
      // drawn every frame and the water never showed.
      ship.cutaway.update();
      ship.cull(camera.position, camera.position.y < 0, camera.far, clarity, lodPx);
      ship.shader.shipLights.value = p.lampLevel(time);
      const a = p.wind.fromDeg * Math.PI / 180, v = p.main.body.linvel();
      const wind = new THREE.Vector3(-p.wind.speed * Math.cos(a) - v.x, 0, -p.wind.speed * Math.sin(a) - v.z)
        .applyQuaternion(new THREE.Quaternion().copy(p.main.body.rotation()).invert());
      const u = Math.hypot(wind.x, wind.z);
      ship.shader.flagWind.value.set(wind.x / (u || 1), wind.z / (u || 1), u, time);
      // Level of detail by distance: close to, all of it; far off, only what reads from there (wake, bow crest, smoke).
      {
        const d = camera.position.distanceTo(ship.group.position);
        effects.detail = THREE.MathUtils.clamp(1 - (d - 600) / 1400, 0, 1);
        effects.particleScale = 0.8 * (0.3 + 0.7 * effects.detail);
      }
      // Under water too: without it the screws' churn never aged, and the pool sat full for good.
      effects.updateUnderwater(dt, 0.55 + 0.4 * (1 - night));
      effects.update(dt, time, p, (x, y, z) => ship.groupAt(x).localToWorld(new THREE.Vector3(x, y, z)), camera, p.wind, night, frameDt);
    }
  }
}
