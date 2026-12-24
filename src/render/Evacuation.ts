import { Distress } from '../sim/Distress';
import * as T from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { ShipEntity } from '../ship/ShipEntity';
import type { Slipstream } from './Slipstream';
import { Emitter, type AudioEngine } from '../audio/AudioEngine';
import { lifeboatParts } from './ship/ExteriorBuilder';

type Station = ReturnType<ShipEntity['fittings']['boatStations']>[number];
type Status = 'waiting' | 'lowering' | 'afloat' | 'rescued' | 'lost';
interface Boat {
  station: Station;
  status: Status;
  occupants: number;
  start: number;
  lowered: number;
  launchMinute: number;
  course?: number;
  tier: number;
  electric: boolean;
  position: T.Vector3;
  heading: number;
  distance: number;
  /** The speed the water about the ship carries it at just now (m/s, world; see Slipstream). */
  swept: T.Vector3;
}
export interface EvacuationSave {
  distress?: Partial<Omit<Distress, 'observe'>>;
  incident?: number;
  rockets?: number;
  clock: number;
  deadline?: number;
  nextRocket: number;
  boats: { status: Status; position: number[]; heading: number; distance: number; lowered?: number; course?: number }[];
}

const smooth = (x: number) => T.MathUtils.smoothstep(x, 0, 1);
const up = new T.Vector3(0, 1, 0);
function loadedBoat() {
  const pieces: T.BufferGeometry[] = [];
  function add(g: T.BufferGeometry, hex: number) {
    if (g.index) g = g.toNonIndexed();
    g.deleteAttribute('uv');
    const c = new T.Color(hex),
      n = g.attributes.position.count,
      colors = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.toArray(colors, i * 3);
    g.setAttribute('color', new T.BufferAttribute(colors, 3));
    pieces.push(g);
  }
  const boat = lifeboatParts(9.14, 2.77, 1.22);
  add(boat.hull, 0xece7d9);
  add(boat.gunwale, 0x88512e);
  for (let row = -4; row <= 4; row++) {
    const x = row * 0.81,
      width = Math.sqrt(1 - (x / 4.4) ** 2);
    add(new T.BoxGeometry(0.38, 0.08, width * 2.45).translate(x, -0.32, 0), 0x805234);
    for (const j of [-1, 0, 1]) {
      const z = width * j * 0.72,
        h = 0.05 * Math.sin(row * 5 + j);
      add(new T.CylinderGeometry(0.22, 0.16, 0.59, 6).translate(x, h, z), (row + j) % 3 ? 0xc7b99a : 0x283345);
      add(new T.IcosahedronGeometry(0.145).translate(x, 0.43 + h, z), 0xbc8766);
      add(new T.CylinderGeometry(0.11, 0.16, 0.12, 7).translate(x, 0.54 + h, z), 0x332d29);
    }
  }
  return mergeGeometries(pieces);
}

/** Launch the upper boat first. Boats sharing a set of falls wait for the preceding lift. */
function schedule(stations: Station[]): Boat[] {
  // At the cutters, deck collapsibles C/D go before roof boats A/B.
  const rank = (s: Station) => s.label !== 'Collapsible boat' ? 0 : Math.abs(s.at.z) > 8 ? 1 : 2;
  const order = [...stations].sort((a, b) => rank(a) - rank(b) || b.at.y - a.at.y);
  // Approximate minutes after 23:40, indexed by boat number. Odd to
  // starboard, even to port, numbered from the forward cutters aft.
  const minutes = [0, 85, 125, 75, 135, 75, 75, 65, 80, 100, 130, 105, 110, 120, 110, 120, 115];
  const boats = stations.map<Boat>((station) => {
    const { x, z } = station.at;
    const stack = order.filter((s) => Math.sign(s.at.z) === Math.sign(z) && Math.abs(s.at.x - x) < 1);
    const tier = stack.indexOf(station);
    const electric = stack.some((s) => s.label === 'Gantry boat');
    const side = order.filter(s => Math.sign(s.at.z) === Math.sign(z));
    const standard = side.filter(s => s.label !== 'Collapsible boat').sort((a,b) => b.at.x - a.at.x);
    const number = 2 * standard.indexOf(station) + (z > 0 ? 1 : 2);
    const launchMinute = station.label === 'Collapsible boat'
      ? (Math.abs(z) < 8 ? -1 : z > 0 ? 140 : 145)
      : minutes[number] ?? 0;
    // Parallel teams on each rail. Reserve time for the upper boat to
    // clear the falls before a shared davit can handle the next one.
    const start = side.indexOf(station) * 18 + tier * (electric ? 70 : 95);
    return {
      station,
      start, launchMinute, lowered: 0,
      tier,
      electric,
      position: new T.Vector3(),
      heading: 0,
      distance: 0,
      swept: new T.Vector3(),
      occupants: 27,
      status: 'waiting',
    };
  });
  const last = Math.max(1, ...boats.map(b => b.start));
  for (const b of boats) b.start /= last;
  return boats;
}

export class Evacuation {
  readonly group = new T.Group();
  private boats: Boat[] = [];
  private clock = 0;
  private deadline = 1200;
  private nextRocket = 0;
  private assessment = new Distress();
  get evacuationOrdered() {
    return this.assessment.ordered;
  }
  private incident = -1;
  private rockets = 0;
  onOrder?: (ordered: boolean) => void;
  onImpact?: (at: T.Vector3) => void;
  private fragments = new T.InstancedMesh(
    new T.BoxGeometry(0.95, 0.13, 0.21),
    new T.MeshStandardMaterial({ color: 0x936142 }),
    32,
  );
  private impacts: { at: T.Vector3; time: number }[] = [];
  prematureLaunch() {
    if (this.ship.p.name !== 'HMHS Britannic' || this.incident >= 0 || this.evacuationOrdered) return;
    this.incident = 0;
    if (!this.boats.length) this.boats = schedule(this.stations);
  }
  private readonly crowd: Emitter;
  private readonly motor: Emitter;
  private readonly tackle: Emitter;
  private readonly rowing: Emitter;
  private readonly report: Emitter;
  private readonly hulls: T.InstancedMesh;
  private readonly oars: T.InstancedMesh;
  private readonly arms: T.InstancedMesh;
  private readonly falls: T.InstancedMesh;
  private readonly rocket = new T.Mesh(
    new T.SphereGeometry(0.52, 10, 8),
    new T.MeshBasicMaterial({ color: new T.Color(14, 9, 5), toneMapped: false }),
  );
  private readonly sparks = new T.InstancedMesh(new T.IcosahedronGeometry(0.21), this.rocket.material, 32);
  private origin = new T.Vector3();
  private launchTime = -Infinity;
  private scratch = new T.Object3D();
  private readonly stations: Station[];

  constructor(
    private ship: ShipEntity,
    private audio: AudioEngine,
    private splash: (p: T.Vector3) => void,
  ) {
    this.stations = ship.fittings.boatStations();
    const n = this.stations.length;
    this.hulls = new T.InstancedMesh(
      loadedBoat(),
      new T.MeshStandardMaterial({ vertexColors: true, side: T.DoubleSide }),
      n,
    );
    this.oars = new T.InstancedMesh(
      new T.BoxGeometry(0.09, 0.07, 3.3),
      new T.MeshStandardMaterial({ color: 0x805534 }),
      n * 4,
    );
    this.arms = new T.InstancedMesh(
      new T.CylinderGeometry(0.075, 0.11, 1, 8),
      new T.MeshStandardMaterial({ color: 0xe6e0d1 }),
      n * 2,
    );
    this.falls = new T.InstancedMesh(
      new T.CylinderGeometry(0.029, 0.029, 1, 5),
      new T.MeshStandardMaterial({ color: 0x493929 }),
      n * 2,
    );
    for (const mesh of [this.hulls, this.oars, this.arms, this.falls, this.sparks, this.rocket, this.fragments]) {
      mesh.frustumCulled = false;
      this.group.add(mesh);
    }
    const speaker = () => new Emitter(audio, 'people', { refDistance: 65, maxDistance: 1500 });
    this.crowd = speaker();
    this.motor = speaker();
    this.tackle = speaker();
    this.report = speaker();
    this.rowing = new Emitter(audio, 'water', { refDistance: 12, maxDistance: 180 });
    audio.recordings.bed('foam', this.rowing.input, 0.13, 1.14);
    audio.recordings.bed('alarmCrowd', this.crowd.input, 0.58);
    audio.recordings.bed('grind', this.motor.input, 0.17, 1.75);
    audio.recordings.bed('timber', this.tackle.input, 0.17, 0.91);
    // Repair restores the attached fittings too, even without a full voyage reset.
    ship.phys.damage.onVisual.push((event) => {
      if (event.type === 'reset') this.reset();
    });
    this.reset();
  }

  /** Floating-origin coordinates. Future rescue craft may claim each party once. */
  get awaitingPickup() {
    return this.boats.some(b => b.status === 'afloat' || b.status === 'lowering');
  }
  get survivors() {
    return this.boats.flatMap((b, id) =>
      b.status === 'afloat' ? [{ id, position: b.position.clone(), count: b.occupants }] : [],
    );
  }
  /** A rescue vessel supplies a safe boarding point alongside, in current
   * floating-origin coordinates. It can withdraw or move it every frame. */
  rescuePoint?: (id: number, position: Readonly<T.Vector3>) => {
    x: number; z: number; board: (occupants: number) => boolean;
  } | undefined;

  collect(id: number) {
    const b = this.boats[id];
    if (b?.status !== 'afloat') return 0;
    b.status = 'rescued';
    return b.occupants;
  }
  shiftOrigin(x: number, z: number) {
    for (const p of [this.origin, ...this.impacts.map((i) => i.at), ...this.boats.map((b) => b.position)]) {
      p.x -= x;
      p.z -= z;
    }
  }
  save(): EvacuationSave {
    return {
      distress: { ...this.assessment },
      incident: this.incident,
      rockets: this.rockets,
      clock: this.clock, deadline: this.deadline,
      nextRocket: this.nextRocket,
      boats: this.boats.map((b) => ({
        status: b.status,
        position: b.position.toArray(),
        heading: b.heading,
        distance: b.distance, lowered: b.lowered, course: b.course,
      })),
    };
  }
  reset(saved?: EvacuationSave) {
    this.boats = [];
    this.clock = saved?.clock ?? 0;
    this.deadline = saved?.deadline ?? 1200;
    this.nextRocket = saved?.nextRocket ?? 0;
    this.assessment = Object.assign(new Distress(), saved?.distress);
    this.incident = saved?.incident ?? -1;
    this.rockets = saved?.rockets ?? 0;
    this.impacts = [];
    this.launchTime = -Infinity;
    this.group.visible = false;
    for (const e of [this.crowd, this.tackle, this.motor, this.rowing, this.report]) e.setLevel(0);
    if (saved?.boats.length === this.stations.length) {
      this.boats = schedule(this.stations);
      this.boats.forEach((b, i) => {
        const s = saved.boats[i];
        b.status = s.status;
        b.position.fromArray(s.position);
        b.heading = s.heading;
        b.distance = s.distance;
        b.lowered = s.lowered ?? 0;
        b.course = s.course;
        if (s.status !== 'waiting') b.station.launch();
      });
    }
  }

  private span(mesh: T.InstancedMesh, a: T.Vector3, b: T.Vector3) {
    const o = this.scratch;
    o.position.lerpVectors(a, b, 0.5);
    o.scale.set(1, a.distanceTo(b), 1);
    o.quaternion.setFromUnitVectors(up, b.sub(a).normalize());
    o.updateMatrix();
    mesh.setMatrixAt(mesh.count++, o.matrix);
  }

  /** The water the ship moves about her (see Slipstream): lifeboats afloat are carried by it, and drawn into her screws. */
  slipstream: Slipstream | null = null;
  private readonly washed = new T.Vector3();

  update(
    dt: number,
    time: number,
    tel: ReturnType<ShipEntity['phys']['telemetry']>,
    surface: (x: number, z: number) => number,
    listener: T.Vector3,
    paused: boolean,
    night: number,
    mode: 'sandbox' | '1912' | '1916' = 'sandbox',
  ) {
    const before = this.evacuationOrdered;
    const danger = paused
      ? before
      : this.assessment.observe(
          tel,
          this.ship.phys.broken,
          this.ship.phys.flooding.state.some((c) => c.overtopping),
          dt,
        );
    if (before !== danger) {
      if (!danger) { this.clock = 0; this.deadline = 1200; }
      this.onOrder?.(danger);
    }
    if (!this.boats.length) {
      if (!danger) return;
      this.boats = schedule(this.stations);
    }
    this.group.visible = true;
    // The bridge may muster while making way. Lower only when nearly stopped.
    const clear = danger && tel.speedKn < 0.6 && !paused;
    const since = tel.sinceDamage ?? 0;
    const historical = mode === '1912' && this.ship.p.name === 'RMS Titanic' &&
      this.ship.phys.flooding.openings.some(o => o.open && o.label.startsWith('Iceberg damage'));
    if (!paused && this.incident >= 0) this.incident += dt;
    if (danger && !paused) this.nextRocket -= dt;

    // Compress preparation only. Hoists still have to travel the full distance.
    if (clear) {
      this.clock += dt;
      const horizon = Math.min(this.assessment.secondsLeft, tel.draftFwd > 24 || tel.draftAft > 24 ? 180 : 1800);
      this.deadline = Math.min(this.deadline, Math.max(90, this.clock + horizon * 0.65));
    }

    const world = (x: number, y: number, z: number) => this.ship.groupAt(x).localToWorld(new T.Vector3(x, y, z));
    const bridge = world(190, 29, 0);
    const audible = !paused && bridge.y > 0;
    this.crowd.setPosition(bridge, listener);

    this.crowd.setLevel(
      audible && danger ? (this.clock < 180 || (danger && tel.floodT > 12000) ? 0.8 : danger ? 0.12 : 0) : 0,
      0.6,
    );
    this.signals(time, bridge, listener, night, paused || !danger || tel.foundered);
    this.hulls.count = this.arms.count = this.falls.count = this.oars.count = 0;
    const o = this.scratch;
    let nearest: Boat | undefined;
    let motor: T.Vector3 | undefined, tackle: T.Vector3 | undefined;
    for (const [id, b] of this.boats.entries()) {
      const { at, label } = b.station,
        side = Math.sign(at.z),
        p = b.position;
      // The two port boats lowered without orders during the run for Kea.
      const premature =
        this.incident >= 0 && side < 0 && b.tier === 0 && (Math.abs(at.x - 62.1) < 0.2 || Math.abs(at.x - 81.7) < 0.2);
      if (b.status === 'waiting') {
        if (paused) continue;

        const ready = premature ? this.incident >= (at.x > 70 ? 3 : 0)
          : historical ? b.launchMinute > 0 && since >= b.launchMinute * 60
          : this.clock >= b.start * this.deadline;
        const canLower = ready && (premature || clear);
        if (!canLower && !(danger && label === 'Collapsible boat')) continue;
        const atDeck = world(at.x, at.y, at.z);
        const washed = atDeck.y <= surface(atDeck.x, atDeck.z);
        const loose = label === 'Collapsible boat' && washed && danger;
        if (!loose && !canLower) continue;
        if (!loose && b.tier > 0 && this.boats.some(other => other.tier < b.tier &&
            Math.sign(other.station.at.z) === side && Math.abs(other.station.at.x - at.x) < 1 &&
            (other.status === 'waiting' || other.status === 'lowering'))) continue;
        b.status = b.station.launch() ? 'lowering' : 'lost';
        if (washed && !loose) b.status = 'lost';
        if (loose && b.status === 'lowering') {
          // The last collapsibles float off without a working tackle.
          b.status = 'afloat';
          p.copy(atDeck);
          const fwd = world(at.x + 1, at.y, at.z).sub(p);
          b.heading = Math.atan2(-fwd.z, fwd.x);
          this.splash(p.clone());
        }
      }
      // Once swung out, hold the falls if way comes back on the ship.
      if (b.status === 'lowering' && !paused && (premature || tel.speedKn < 0.6)) b.lowered += dt;
      const age = b.lowered;
      if (b.status !== 'lowering' && b.status !== 'afloat') continue;
      const size = label === 'Emergency cutter' ? 0.81 : label === 'Collapsible boat' ? 0.89 : 1;
      const freeboard = 0.68 * size;
      const q = new T.Quaternion();
      if (b.status === 'lowering') {
        const swing = b.electric ? 5 : 10,
          out = smooth(age / swing);
        const z = T.MathUtils.lerp(at.z, side * 18, out);
        const hook = world(at.x, at.y + Math.sin(out * Math.PI) * (b.electric ? 1.2 : 0.65), z);
        const rail = world(at.x, at.y, side * 18);
        const axis = world(at.x + 1, at.y, z).sub(world(at.x, at.y, z));
        b.heading = Math.atan2(-axis.z, axis.x);
        // A plumb fall on the high side would lower straight into the listing hull.
        const mid = world(at.x, 10, 0);
        const clearance = 18;
        const lateral = (hook.x - mid.x) * Math.sin(b.heading) + (hook.z - mid.z) * Math.cos(b.heading);
        const reach = side * out * Math.max(0, clearance - side * lateral);
        hook.x += reach * Math.sin(b.heading);
        hook.z += reach * Math.cos(b.heading);
        p.copy(hook);
        p.y -= Math.max(0, age - swing) * (premature ? 1.5 : b.electric ? 0.85 : 0.52);
        const sea = surface(p.x, p.z) + freeboard;
        if (!paused && out === 1 && p.y <= sea) {
          b.status = 'afloat';
          p.y = sea;
          this.splash(p.clone());
        } else {
          if (b.electric) motor ??= rail;
          else tackle ??= rail;
          q.copy(this.ship.groupAt(at.x).quaternion).slerp(new T.Quaternion().setFromAxisAngle(up, b.heading), out);
          for (const d of [-1, 1]) {
            const hand = label === 'Collapsible boat';
            const height = at.y + (b.electric ? 2.85 + b.tier * 1.6 : 2.6);
            const x = at.x + d * (b.electric ? 4.8 : 3.8 * size);
            const tip = world(x, height, b.electric ? at.z + side * 2.5 : hand ? side * 13 : at.z + side * 0.6);
            const block = world(x, height, z);
            block.x += reach * Math.sin(b.heading);
            block.z += reach * Math.cos(b.heading);
            this.span(this.arms, tip, block.clone());
            this.span(this.falls, block, new T.Vector3(d * 3.6 * size, 0, 0).applyQuaternion(q).add(p));
          }
        }
      }
      let rowing = false;
      if (b.status === 'afloat') {
        if (premature && b.distance === 0 && this.incident < 85 && !paused) {
          const screw = this.ship.screws().find((s) => s.key === 'port')!;
          const target = world(screw.at.x, screw.at.y, screw.at.z);
          const driven = screw.share > 0.1 && Math.abs(screw.rpm) > 8 && tel.speedKn > 1;
          if (driven) {
            const delta = target.clone().sub(p);
            delta.y = 0;
            p.add(delta.clampLength(0, dt * tel.speedKn * 0.5144));
            p.y = surface(p.x, p.z) + freeboard;
            if (Math.hypot(p.x - target.x, p.z - target.z) < 3 && target.y + screw.at.diameter / 2 > p.y - 1.4) {
              b.status = 'lost';
              this.impacts.push({ at: p.clone(), time });
              this.splash(p.clone());
              this.onImpact?.(p.clone());
              continue;
            }
          } else b.distance = 0.01;
        }
        const turn = side * (Math.PI / 2 - (at.x - 125) * 0.003 + b.tier * 0.06);
        let course = b.course ?? b.heading - turn;
        const destination = b.distance > 45 ? this.rescuePoint?.(id, p) : undefined;
        let remaining = Math.max(0, 420 - b.distance);
        if (destination) {
          const x = destination.x - p.x, z = destination.z - p.z;
          remaining = Math.hypot(x, z);
          if (remaining < 5 && !paused && destination.board(b.occupants)) {
            this.collect(id);
            continue;
          }
          if (remaining < 5) remaining = 0;
          if (!paused) {
            const delta = Math.atan2(-z, x) - course;
            course += T.MathUtils.clamp(Math.atan2(Math.sin(delta), Math.cos(delta)), -dt * 0.35, dt * 0.35);
            b.course = course;
          }
        }
        // The water she moves: her screws draw a boat in and throw it astern, the pull along her side holds it to her. A
        // boat that is drawn into the blades is struck as one was in the Kea Channel; one that is pulled can pull away by oar.
        if (!paused && dt > 0 && this.slipstream) {
          if (this.slipstream.at(p.x, p.y, p.z, this.washed.set(0, 0, 0))) {
            const k = Math.min(1, dt * 1.5);
            b.swept.x += (this.washed.x - b.swept.x) * k; b.swept.z += (this.washed.z - b.swept.z) * k;
          } else { const k = Math.min(1, dt * 1.5); b.swept.x -= b.swept.x * k; b.swept.z -= b.swept.z * k; }
          p.x += b.swept.x * dt; p.z += b.swept.z * dt;
          if (!premature && this.slipstream.strikes(p.x, p.y, p.z)) {
            b.status = 'lost';
            this.impacts.push({ at: p.clone(), time });
            this.splash(p.clone());
            this.onImpact?.(p.clone());
            continue;
          }
        }
        const stride = paused || (premature && b.distance === 0 && this.incident < 85)
          ? 0 : Math.min(dt * 1.65, remaining);
        const dx = Math.cos(course),
          dz = -Math.sin(course);
        if (stride && this.ship.phys.groundY(p.x + dx * (stride + 4), p.z + dz * (stride + 4)) < -1) {
          p.x += dx * stride;
          p.z += dz * stride;
          b.distance += stride;
          rowing = true;
          if (!nearest || p.distanceToSquared(listener) < nearest.position.distanceToSquared(listener)) nearest = b;
        }
        p.y = surface(p.x, p.z) + freeboard;
        const pitch = Math.atan2(surface(p.x + dx * 3, p.z + dz * 3) - surface(p.x - dx * 3, p.z - dz * 3), 6);
        q.setFromEuler(
          new T.Euler(0.035 * Math.sin(time * 1.7 + at.x), b.course ?? b.heading - turn * smooth(b.distance / 9), pitch, 'YXZ'),
        );
      }
      o.position.copy(p);
      o.quaternion.copy(q);
      o.scale.setScalar(size);
      o.updateMatrix();
      this.hulls.setMatrixAt(this.hulls.count++, o.matrix);
      if (b.status === 'afloat') {
        const base = o.matrix.clone(),
          stroke = rowing ? time * 2.6 + at.x : 0;
        for (const d of [-1, 1])
          for (const x of [-1.6, 1.6]) {
            o.position.set(x, -0.14, d * 1.98);
            o.rotation.set(d * (0.23 + 0.2 * Math.sin(stroke)), d * 0.42 * Math.cos(stroke), 0);
            o.scale.setScalar(1);
            o.updateMatrix();
            this.oars.setMatrixAt(this.oars.count++, o.matrix.premultiply(base));
          }
      }
    }
    this.fragments.count = 0;
    this.impacts = this.impacts.filter((hit) => time - hit.time < 9);
    for (const hit of this.impacts) {
      const age = time - hit.time;
      for (let i = 0; i < 16; i++) {
        const angle = i * 2.4,
          r = age * (0.45 + (i % 4) * 0.2);
        o.position.copy(hit.at);
        o.position.x += r * Math.cos(angle);
        o.position.z += r * Math.sin(angle);
        o.position.y =
          surface(o.position.x, o.position.z) +
          Math.max(0, age * (3 + (i % 5) - 4.9 * age)) -
          0.2 * Math.max(0, age - 5);
        o.rotation.set(Math.min(age, 1) * i, angle, age * 0.3);
        o.scale.setScalar(1);
        o.updateMatrix();
        this.fragments.setMatrixAt(this.fragments.count++, o.matrix);
      }
    }
    this.fragments.instanceMatrix.needsUpdate = true;
    for (const mesh of [this.hulls, this.oars, this.arms, this.falls]) mesh.instanceMatrix.needsUpdate = true;
    if (nearest) this.rowing.setPosition(nearest.position, listener);
    this.rowing.setLevel(nearest ? 0.5 + 0.45 * Math.sin(time * 2.6 + nearest.station.at.x) : 0, 0.14);
    for (const [em, p] of [
      [this.motor, motor],
      [this.tackle, tackle],
    ] as const) {
      if (p) em.setPosition(p, listener);
      em.setLevel(p && !paused ? 1 : 0);
    }
  }

  private signals(time: number, bridge: T.Vector3, listener: T.Vector3, night: number, paused: boolean) {
    if (
      !paused &&
      this.evacuationOrdered &&
      this.rockets < 8 &&
      this.nextRocket <= 0 &&
      bridge.y > 2 &&
      time - this.launchTime > 24
    ) {
      this.rockets++;
      this.launchTime = time;
      this.origin.copy(bridge);
      this.nextRocket = night > 0.4 ? 300 : 600;
      this.report.setPosition(bridge, listener);
      this.audio.recordings.hit('blast', this.report.input, this.audio.ctx.currentTime, 0.26, 2.3);
    }
    this.report.setLevel(paused ? 0 : 1);
    const age = time - this.launchTime;
    this.rocket.visible = age >= 0 && age < 4;
    this.sparks.visible = age >= 0 && age < 8;
    if (!this.sparks.visible) return;
    const o = this.scratch;
    const path = (t: number, p: T.Vector3) =>
      p.copy(this.origin).add(new T.Vector3(4 * t, 45 * t - 4.9 * t * t, 6 * t));
    path(Math.min(age, 4), this.rocket.position);
    for (let i = 0; i < 32; i++) {
      const t = Math.max(0, age - 4),
        angle = i * 2.4;
      path(Math.min(4, Math.max(0, age - i * 0.025)), o.position);
      o.position.x += Math.cos(angle) * t * 6;
      o.position.z += Math.sin(angle) * t * 6;
      o.position.y += t * ((i % 11) - 3) - 2 * t * t;
      o.scale.setScalar(age < 4 ? 1 - i / 32 : (1 - t / 4) * 2);
      o.updateMatrix();
      this.sparks.setMatrixAt(i, o.matrix);
    }
    this.sparks.instanceMatrix.needsUpdate = true;
  }
}
