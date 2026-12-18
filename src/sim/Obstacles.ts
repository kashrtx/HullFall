import { RHO_SEA, clamp, rng, rotate, rotateInv, v3, type Quat, type Vec3 } from '../core/math';
import type { HullSegment, ShipPhysics } from '../ship/ShipPhysics';
import { CRUSH_FORCE } from './CrumpleField';
import { DEFAULT_ICE_ENERGY_PER_M } from './HullDamage';
import { IceShape, type IceKind } from './IceShape';

/** Something put in the sea, as placed: where on the map (m), and what. This is what is kept between visits. */
export interface BergSpec { id: string; kind: 'berg'; x: number; z: number; ice: IceKind; height: number; yaw: number; seed: number; shelf?: number; auto?: boolean;
  /** The one of 1912: struck a glancing blow, it opens in her what it opened then (see Night1912); rammed, it is ice like any other. */
  historic?: boolean }
export interface MineSpec { id: string; kind: 'mine'; x: number; z: number; depth: number; charge: number; trigger: number; auto?: boolean;
  /** The mine of 1916 (Kea Channel): what it did to her is set down (DAMAGE_1916). */
  historic?: boolean }
export type ObstacleSpec = BergSpec | MineSpec;

/** An iceberg as it is now (world coordinates of its middle). */
export interface Berg {
  spec: BergSpec; shape: IceShape; size: number; mass: number;
  x: number; y: number; z: number; yaw: number;
  vx: number; vz: number; w: number;
  aground: boolean;
  /** Counts the cuts made in it (it has a shape of its own from the first). */
  cuts: number;
  /** Its bulk as it was, 0 until cut. */
  whole: number;
  /** The berg of 1912, hit in earnest (see RAMMED): from then on it is ice like any other. */
  rammed?: boolean;
  /** Just broken off, and still among the plating it came from: it is shouldered aside, no more. */
  fresh: boolean;
}
/** A moored mine as it is now. `fuse`: seconds until it goes off in sympathy with another. */
export interface Mine { spec: MineSpec; x: number; y: number; z: number; fuse: number | null }

export const MAX_BERGS = 60, MAX_MINES = 200;
const ICE = 900;
/** Crushing strength of ice against plating over a few square metres (Pa), and its friction on paint. */
const ICE_PRESSURE = 3.5e6, MU = 0.12;
/** What of the work of driving her in end on tears plating open (the rest folds it up; see Thrown). */
const END_TEAR = 0.25;
const MINE_R = 0.6;
/** Seconds after the first touch at which the berg of 1912 opened each of the six. */
const OPENED_1912 = [0, 1, 2.2, 3.8, 5.6, 7.6];
/**
 * The berg of 1912 took her a glancing blow along the bilge and the shell gave at the seams (the openings are the
 * documented ones), so little of the blow went into turning her: the quartermasters felt hardly a jar. Taken as a
 * rigid wall the ice threw her head a further 17° to port and her whole side scraped down it. Share of the lever
 * arm the contact keeps (its push is the same, applied nearer her centre of mass).
 */
const GRAZE_1912 = 0.25;
/**
 * Closing speed (m/s) at which the berg of 1912 is being rammed rather than grazed: squarely with her stem, and at any
 * angle. (The night's own glancing blow closes at about 2, and never squarely. Steer her into it, or leave the helm
 * alone, and it crushes her as any berg would.)
 */
const RAMMED = [2.5, 4] as const;

/** One spell of contact between a piece of her and a berg. */
interface Contact { E: number; into: number; far: number; J: number; t: number; at: Vec3; from: Vec3; d: Vec3; r: number; told: number; seen: number; harmless: boolean; inAll: number; work: number; calved: number; open: Set<number> }

export interface ObstacleState { ids: string[]; pose: Float64Array; kids: BergSpec[]; mines: string[]; cut: { id: string; n: number; r: Float32Array }[];
  /** How the berg of 1912 was met: the glancing blow of that night (since when, and how much of its wound is open), or run into. */
  met?: { struck: number | null; opened: number; rammed: string[] } }

/**
 * Icebergs and mines. They live with the ship's physics (in the worker): the ice is driven against her plating point
 * by point, with a crushing pressure, so a blow takes as long and goes as deep as the energy in it makes it, and the
 * berg is set moving in turn. All damage goes through HullDamage, like every other blow.
 */
export class Obstacles {
  /** As placed. */
  specs: ObstacleSpec[] = [];
  bergs: Berg[] = [];
  mines: Mine[] = [];
  /** Counts changes of what there is. */
  version = 0;
  /** A mine (or any charge of the kind) went off: world position, kg of TNT. */
  onBlast: ((pos: Vec3, kg: number, id: string) => void)[] = [];
  /** Ice against steel: where (world), the energy since last told (J), how fast it is sliding (m/s). */
  onIce: ((pos: Vec3, energy: number, slide: number, deck: boolean) => void)[] = [];
  /** A berg broke up. */
  onShatter: ((pos: Vec3, size: number) => void)[] = [];

  /** When the berg of 1912 struck her, and how many of her compartments it has opened since. */
  struck1912: number | null = null;
  private opened1912 = 0;
  private pts: Float32Array;
  /** How far each point of her skin has been pushed in by ice (ship frame, m). */
  private given: Float32Array;
  private contacts = new Map<string, Contact>();

  constructor(private ship: ShipPhysics) {
    const hull = ship.hull, L = ship.p.lengthBP, out: number[] = [];
    for (let x = -hull.counterLength + 0.5; x <= L + 0.01; x += x > L - 12 ? 1 : 3) {
      const top = hull.top(x);
      for (let y = Math.max(0.2, hull.bottom(x) + 0.2); y < top; y += 1.5) {
        const z = hull.halfBreadth(x, y);
        out.push(x, y, z, x, y, -z);
      }
    }
    this.pts = Float32Array.from(out);
    this.given = new Float32Array(this.pts.length);
  }

  private get origin() { return this.ship.ground.origin; }

  // ---------- What there is (all of these are commands: they run here and in the worker) ----------
  private wake(s: BergSpec): Berg {
    const shape = IceShape.get(s.ice, s.seed, s.shelf), size = shape.scale(s.height);
    const b: Berg = { spec: s, shape, size, mass: shape.volume * size ** 3 * ICE, x: s.x - this.origin.x, y: shape.middle * size, z: s.z - this.origin.z, yaw: s.yaw, vx: 0, vz: 0, w: 0, aground: false, cuts: 0, whole: 0, fresh: false };
    b.aground = this.touchesGround(b);
    return b;
  }
  private arm(s: MineSpec): Mine { return { spec: s, x: s.x - this.origin.x, y: -s.depth, z: s.z - this.origin.z, fuse: null }; }

  set(specs: ObstacleSpec[]) { this.specs = specs.map((s) => ({ ...s })); this.reset(); }
  add(specs: ObstacleSpec[]) {
    for (const s0 of specs) {
      const s = { ...s0 };
      if (this.specs.filter((o) => o.kind === s.kind).length >= (s.kind === 'berg' ? MAX_BERGS : MAX_MINES)) continue;
      this.specs.push(s);
      if (s.kind === 'berg') this.bergs.push(this.wake(s)); else this.mines.push(this.arm(s));
    }
    this.version++;
  }
  remove(ids: string[]) {
    const gone = new Set(ids), own = (id: string) => gone.has(id) || gone.has(id.split('/')[0]);
    this.specs = this.specs.filter((s) => !gone.has(s.id));
    this.bergs = this.bergs.filter((b) => !own(b.spec.id));
    this.mines = this.mines.filter((m) => !gone.has(m.spec.id));
    this.version++;
  }
  /** Put one somewhere else (map position): it stays there. */
  move(id: string, x: number, z: number) {
    const s = this.specs.find((o) => o.id === id);
    if (s) { s.x = x; s.z = z; }
    const b = this.bergs.find((o) => o.spec.id === id), m = this.mines.find((o) => o.spec.id === id);
    if (b) { b.x = x - this.origin.x; b.z = z - this.origin.z; b.vx = b.vz = b.w = 0; b.aground = this.touchesGround(b); }
    if (m) { m.x = x - this.origin.x; m.z = z - this.origin.z; }
  }
  /**
   * A voyage saved before it was kept how the berg of 1912 was met: that night's wound is all open if any of it is.
   * Holed otherwise she ran into it. (Forgotten, the next touch gave a ship that had rammed it that night's wound too.)
   */
  remember(grazed: boolean, holed: boolean, simTime: number) {
    if (grazed) { this.struck1912 = simTime; this.opened1912 = OPENED_1912.length; }
    else if (holed) for (const b of this.bergs) if (b.spec.historic) b.rammed = true;
  }
  /** Everything back as it was placed: bergs whole, mines armed. */
  reset() {
    this.bergs = []; this.mines = [];
    for (const s of this.specs) if (s.kind === 'berg') this.bergs.push(this.wake(s)); else this.mines.push(this.arm(s));
    this.mend();
    this.version++;
  }
  /** Her plating is as built again. */
  mend() { for (const b of this.bergs) b.rammed = false; this.ship.folded = [0, 0]; this.struck1912 = null; this.opened1912 = 0; this.given.fill(0); this.contacts.clear(); }

  shiftOrigin(dx: number, dz: number) {
    for (const b of this.bergs) { b.x -= dx; b.z -= dz; }
    for (const m of this.mines) { m.x -= dx; m.z -= dz; }
  }

  /** A blow on a berg from outside (a thrown weight): N·s at a world position. */
  push(id: string, at: Vec3, jx: number, jz: number) {
    const b = this.bergs.find((o) => o.spec.id === id);
    if (b) this.shove(b, at, jx, jz);
  }
  private shove(b: Berg, at: Vec3, jx: number, jz: number) {
    if (b.aground) return;
    const m = b.mass * 1.4;
    b.vx += jx / m; b.vz += jz / m;
    b.w += ((at.z - b.z) * jx - (at.x - b.x) * jz) / (0.5 * m * (b.shape.waist * b.size) ** 2);
  }

  /** Set a mine off. */
  detonate(id: string, simTime: number) {
    const m = this.mines.find((o) => o.spec.id === id);
    if (m) this.blow(m, simTime);
  }
  private blow(m: Mine, simTime: number) {
    const kg = m.spec.charge;
    this.mines = this.mines.filter((o) => o !== m);
    this.version++;
    const near = this.nearest(m);
    // (What that of 1916 did is set down for where it struck her. Anywhere else it is a mine like any other.)
    if (near && m.spec.historic && near.d < 3 * Math.cbrt(kg) && this.ship.takesMineAsIn1916(near.p)) this.ship.applyMineDamage1916(simTime);
    else if (near && near.d < 3 * Math.cbrt(kg)) {
      const { sg, p, d, n } = near, hit = this.ship.damage.explode(p, kg, Math.max(0, d - MINE_R), true, simTime);
      this.ship.applyImpulseAt(v3(clamp(p.x, sg.xa + 0.1, sg.xb - 0.1), p.y, p.z), n, hit.impulse);
    }
    const at = v3(m.x, m.y, m.z);
    for (const f of this.onBlast) f(at, kg, m.spec.id);
    this.blast(at, kg);
  }

  /** What a charge going off does to the ice and the other mines about it. */
  blast(at: Vec3, kg: number) {
    const W3 = Math.cbrt(Math.max(kg, 0.01));
    this.mines.forEach((m) => {
      const d = Math.hypot(m.x - at.x, m.y - at.y, m.z - at.z);
      if (d < 4.5 * W3 && m.fuse === null) m.fuse = 0.05 + d / 120;
    });
    for (const b of [...this.bergs]) {
      const dx = b.x - at.x, dy = b.y - at.y, dz = b.z - at.z, l = Math.hypot(dx, dy, dz) || 1;
      const out = -this.depthIn(b, at);
      if (out > 2.5 * W3) continue;
      const near = clamp(1 - out / (2.5 * W3), 0, 1), J = 4e4 * Math.pow(kg, 0.8) * near;
      this.shove(b, at, (J * dx) / l, (J * dz) / l);
      if (6 * W3 * near > b.shape.waist * b.size) this.shatter(b, at);
      else if (near > 0.2) this.gouge(b, at, 1.1 * W3, 1.3 * W3 * near);
    }
  }

  /** Ice knocked out of a berg round a world point: so wide and so deep (m). With a third of it gone it falls apart. */
  private gouge(b: Berg, at: Vec3, wide: number, deep: number) {
    this.own(b);
    const q = this.local(b, at, this.q), cell = 4.5 / 57;
    // (No finer than its shape is known; a small blow still takes as much ice.)
    const w = Math.max(cell, wide / b.size);
    b.shape.hollow(q.x, q.y, q.z, w, (deep / b.size) * Math.min(1, (wide / b.size / w) ** 2));
    b.cuts++;
    if (b.shape.bulk() < 0.68 * b.whole) this.shatter(b, at);
  }
  private own(b: Berg) { if (!b.cuts) { b.shape = b.shape.clone(); b.whole = b.shape.bulk(); } }
  /** A tool at work on a berg (a command, like the rest). */
  chip(id: string, at: Vec3, wide: number, deep: number) {
    const b = this.bergs.find((o) => o.spec.id === id);
    if (b) this.gouge(b, at, wide, deep);
  }

  /** Cut right through: it falls in pieces. */
  split(id: string, at: Vec3) {
    const b = this.bergs.find((o) => o.spec.id === id);
    if (b) this.shatter(b, at);
  }

  /** A berg breaks into a few smaller ones. The same on both sides: nothing here is left to chance. */
  shatter(b: Berg, from: Vec3) {
    this.bergs = this.bergs.filter((o) => o !== b);
    this.version++;
    const R = b.shape.waist * b.size;
    for (const f of this.onShatter) f(v3(b.x, 0, b.z), R);
    if (b.spec.height < 2.5 || this.bergs.length > MAX_BERGS) return;
    const n = 3 + (b.spec.seed % 3), a0 = Math.atan2(b.z - from.z, b.x - from.x);
    for (let i = 0; i < n; i++) {
      const a = a0 + ((i + 0.5) / n) * Math.PI * 2, d = 0.62 * R, k = 0.34 + 0.2 * ((b.spec.seed * (i + 3) * 7919) % 100) / 100;
      const kid = this.wake({ ...b.spec, id: `${b.spec.id}/${i}`, ...IceShape.lump(b.spec.seed + i), height: b.spec.height * k, yaw: a * 3,
        x: b.x + this.origin.x + Math.cos(a) * d, z: b.z + this.origin.z + Math.sin(a) * d });
      kid.fresh = true;
      kid.vx = b.vx + 2.2 * Math.cos(a); kid.vz = b.vz + 2.2 * Math.sin(a); kid.w = (i % 2 ? 1 : -1) * 0.08;
      this.bergs.push(kid);
    }
  }

  /**
   * Lumps come off it where it was struck. Off the berg of 1912 only growlers, a metre or so, falling clear of her: the
   * night's damage stays the night's (ice did come down on her well deck, as the deck burst shows).
   */
  private calve(b: Berg, at: Vec3, n: Vec3) {
    const l = Math.hypot(n.x, n.z) || 1, nx = n.x / l, nz = n.z / l, R = rng(b.spec.seed * 31 + this.bergs.length), small = !!b.spec.historic && !b.rammed;
    for (const f of this.onShatter) f(v3(at.x, 0, at.z), 9);
    if (this.bergs.length + 4 > MAX_BERGS) return;
    for (let i = 0; i < 4; i++) {
      const s = i % 2 ? 1 : -1, off = s * (17 + 9 * R()), out = 2 + 8 * R();
      const kid = this.wake({ ...b.spec, historic: false, id: `${b.spec.id}/c${this.version}-${i}`, ...IceShape.lump(b.spec.seed + i),
        height: small ? 0.6 + 0.9 * R() : Math.min(0.22 * b.spec.height, 1.2 + 4 * R() ** 1.5), yaw: 7 * R(),
        x: at.x + this.origin.x - nz * off + nx * out, z: at.z + this.origin.z + nx * off + nz * out });
      kid.fresh = true;
      // (n points from the berg to her: growlers drift off the other way.)
      const away = small ? -(1.5 + R()) : 0;
      kid.vx = -nz * s * (1 + 2 * R()) + nx * away; kid.vz = nx * s * (1 + 2 * R()) + nz * away; kid.w = 0.2 * (R() - 0.5);
      this.bergs.push(kid);
    }
    this.version++;
  }

  // ---------- Worker to main thread ----------
  state(): ObstacleState | null {
    if (!this.specs.length && !this.bergs.length) return null;
    const pose = new Float64Array(this.bergs.length * 4);
    this.bergs.forEach((b, i) => { pose[i * 4] = b.x; pose[i * 4 + 1] = b.z; pose[i * 4 + 2] = b.yaw; pose[i * 4 + 3] = b.aground ? 1 : 0; });
    return { ids: this.bergs.map((b) => b.spec.id), pose, kids: this.bergs.filter((b) => b.spec.id.includes('/')).map((b) => b.spec), mines: this.mines.map((m) => m.spec.id), cut: this.freshCuts(),
      met: { struck: this.struck1912, opened: this.opened1912, rammed: this.bergs.filter((b) => b.rammed).map((b) => b.spec.id) } };
  }
  /** Shapes that have changed, each a few times a second at most. */
  private told = new WeakMap<Berg, { n: number; at: number }>();
  private states = 0;
  private freshCuts() {
    const out: ObstacleState['cut'] = [];
    this.states++;
    for (const b of this.bergs) {
      if (!b.cuts) continue;
      const t = this.told.get(b);
      if (t && (t.n === b.cuts || this.states - t.at < 8)) continue;
      this.told.set(b, { n: b.cuts, at: this.states });
      out.push({ id: b.spec.id, n: b.cuts, r: b.shape.r.slice() });
    }
    return out;
  }
  /** @param settled nothing told to the worker is still on its way: what it has is all there is. */
  apply(s: ObstacleState | null, settled: boolean) {
    if (!s) { if (settled && (this.bergs.length || this.mines.length) && !this.specs.length) { this.bergs = []; this.mines = []; this.version++; } return; }
    if (settled) {
      const have = new Map(this.bergs.map((b) => [b.spec.id, b]));
      if (s.ids.length !== this.bergs.length || s.ids.some((id) => !have.has(id))) {
        this.bergs = s.ids.flatMap((id) => {
          const spec = have.get(id)?.spec ?? s.kids.find((k) => k.id === id) ?? this.specs.find((o): o is BergSpec => o.id === id && o.kind === 'berg');
          return have.get(id) ?? (spec ? [this.wake(spec)] : []);
        });
        this.version++;
      }
      if (s.mines.length !== this.mines.length) { const left = new Set(s.mines); this.mines = this.mines.filter((m) => left.has(m.spec.id)); this.version++; }
    }
    for (const c of s.cut) {
      const b = this.bergs.find((o) => o.spec.id === c.id);
      if (b) { this.own(b); b.shape.r.set(c.r); b.cuts = Math.max(b.cuts + 1, c.n); }
    }
    if (s.met && settled) {
      this.struck1912 = s.met.struck;
      this.opened1912 = s.met.opened;
      for (const b of this.bergs) b.rammed = s.met.rammed.includes(b.spec.id);
    }
    const at = new Map(s.ids.map((id, i) => [id, i * 4]));
    for (const b of this.bergs) {
      const i = at.get(b.spec.id);
      if (i !== undefined) { b.x = s.pose[i]; b.z = s.pose[i + 1]; b.yaw = s.pose[i + 2]; b.aground = s.pose[i + 3] > 0; }
    }
  }

  // ---------- Geometry ----------
  /** A world point in a berg's own frame, unit size. */
  private local(b: Berg, p: Vec3, out: Vec3) {
    const c = Math.cos(b.yaw), s = Math.sin(b.yaw), x = (p.x - b.x) / b.size, z = (p.z - b.z) / b.size;
    out.x = c * x - s * z; out.y = (p.y - b.y) / b.size; out.z = s * x + c * z;
    return out;
  }
  /**
   * A screw of `radius` m turning at world point `p`: how far its blades reach into any ice (m; 0 clear). A mine its
   * blades touch goes off.
   */
  screwIn(p: Vec3, radius: number, simTime: number): number {
    let most = 0;
    for (const b of this.bergs) {
      // The berg of 1912, met as it was: what it did is set down (DAMAGE_1912), and her screws came by it unharmed.
      if (b.spec.historic && !b.rammed) continue;
      const reach = b.shape.reach * b.size + radius;
      if (Math.abs(p.x - b.x) > reach || Math.abs(p.z - b.z) > reach) continue;
      // (The disc as its middle and the rim on the side nearest the berg's middle.)
      const dx = b.x - p.x, dy = b.y - p.y, dz = b.z - p.z, l = Math.hypot(dx, dy, dz) || 1;
      most = Math.max(most, this.depthIn(b, p) + radius, this.depthIn(b, v3(p.x + dx / l * radius, p.y + dy / l * radius, p.z + dz / l * radius)));
    }
    for (const m of [...this.mines]) if (Math.hypot(m.x - p.x, m.y - p.y, m.z - p.z) < radius + MINE_R + 0.3) this.blow(m, simTime);
    return Math.min(radius, Math.max(0, most));
  }

  /** How deep a world point is inside a berg (m; negative outside). */
  depthIn(b: Berg, p: Vec3) { const q = this.local(b, p, this.q); return b.shape.at(q.x, q.y, q.z) * b.size; }
  normalAt(b: Berg, p: Vec3, out: Vec3) {
    const q = this.local(b, p, this.q), n = b.shape.normal(q.x, q.y, q.z, this.n), c = Math.cos(b.yaw), s = Math.sin(b.yaw);
    out.x = c * n.x + s * n.z; out.y = n.y; out.z = -s * n.x + c * n.z;
    return out;
  }
  private readonly q = v3(); private readonly n = v3();

  private touchesGround(b: Berg) {
    const g = this.ship.ground, foot = -b.shape.draught * b.size;
    if (g.at(b.x, b.z) > foot * 0.96) return true;
    const R = 0.55 * b.shape.waist * b.size;
    for (let i = 0; i < 6; i++) if (g.at(b.x + R * Math.cos(i), b.z + R * Math.sin(i)) > foot * 0.7) return true;
    return false;
  }

  /** The plating nearest a mine: piece, point (ship frame), distance, and which way a blast there pushes her. */
  private nearest(m: Mine) {
    const hull = this.ship.hull;
    let best: { sg: HullSegment; p: Vec3; d: number; n: Vec3 } | null = null;
    for (const sg of this.ship.segments) {
      const t = sg.body.translation(), q = rotateInv(sg.body.rotation() as Quat, v3(m.x - t.x, m.y - t.y, m.z - t.z), this.q);
      const x = clamp(q.x, Math.max(sg.xa, -hull.counterLength + 0.3), Math.min(sg.xb, this.ship.p.lengthBP - 0.3)), bot = hull.bottom(x), y = clamp(q.y, bot + 0.3, hull.top(x) - 0.3);
      const side = q.z >= 0 ? 1 : -1, hb = hull.halfBreadth(x, y), dz = Math.max(0, Math.abs(q.z) - hb), dy = Math.max(0, bot - q.y, q.y - hull.top(x)), d = Math.hypot(q.x - x, dy, dz);
      if (best && d >= best.d) continue;
      const under = q.y < bot + 0.4 && dz < dy + 0.1;
      best = { sg, p: v3(x, y, side * hb), d, n: under ? v3(0, 1, 0) : v3(0, 0.15, -side) };
    }
    return best;
  }

  // ---------- Each step ----------
  private lumps = 0;
  step(dt: number, simTime: number) {
    if (this.bergs.length && this.lumps < IceShape.LUMPS) { const l = IceShape.lump(this.lumps++); IceShape.get(l.ice, l.seed, l.shelf); }
    if (this.mines.length) {
      const segs = this.ship.segments;
      for (const m of [...this.mines]) {
        if (m.fuse !== null && (m.fuse -= dt) <= 0) { this.blow(m, simTime); continue; }
        const reach = 150 + m.spec.trigger;
        if (!segs.some((s) => { const c = this.ship.worldCom(s); return Math.abs(c.x - m.x) < reach && Math.abs(c.z - m.z) < reach; })) continue;
        const near = this.nearest(m);
        if (near && near.d < MINE_R + m.spec.trigger) this.blow(m, simTime);
      }
    }
    for (const b of this.bergs) {
      for (const sg of this.ship.segments) this.meet(b, sg, dt, simTime);
      this.drift(b, dt);
    }
    // Forepeak to boiler room 5 in some eight seconds, as it went down her side.
    if (this.struck1912 !== null) while (this.opened1912 < OPENED_1912.length && simTime - this.struck1912 >= OPENED_1912[this.opened1912]) this.ship.applyIcebergDamage1912(simTime, this.opened1912++);
    for (const [k, c] of this.contacts) if (simTime - c.seen > 0.6 || simTime < c.seen) { this.settle(c, simTime, c.at, c.harmless); this.contacts.delete(k); }
  }

  private drift(b: Berg, dt: number) {
    const v = Math.hypot(b.vx, b.vz);
    if (b.aground) { b.vx = b.vz = b.w = 0; return; }
    if (v < 1e-4 && Math.abs(b.w) < 1e-6) { b.vx = b.vz = b.w = 0; return; }
    const R = b.shape.waist * b.size, T = b.shape.draught * b.size;
    const k = 1 / (1 + ((0.5 * RHO_SEA * 0.9 * 1.5 * R * T * v) / (1.4 * b.mass)) * dt + 0.002 * dt);
    b.vx *= k; b.vz *= k; b.w = clamp(b.w / (1 + 0.05 * dt), -0.3, 0.3);
    b.x += b.vx * dt; b.z += b.vz * dt; b.yaw += b.w * dt;
    for (const o of this.bergs) {
      if (o === b) continue;
      const dx = b.x - o.x, dz = b.z - o.z, d = Math.hypot(dx, dz) || 1, gap = 0.9 * (R + o.shape.waist * o.size) - d;
      if (gap <= 0) continue;
      const nx = dx / d, nz = dz / d, vn = (b.vx - o.vx) * nx + (b.vz - o.vz) * nz;
      if (vn < 0) {
        const mo = o.aground ? 1e15 : o.mass, J = (-1.1 * vn * b.mass * mo) / (b.mass + mo);
        b.vx += (J / b.mass) * nx; b.vz += (J / b.mass) * nz;
        if (!o.aground) { o.vx -= (J / o.mass) * nx; o.vz -= (J / o.mass) * nz; }
      }
      const push = Math.min(gap, 0.5 * dt);
      b.x += nx * push; b.z += nz * push;
    }
    if (this.touchesGround(b)) { b.aground = true; b.vx = b.vz = b.w = 0; }
  }

  /** Ice against one piece of her. */
  private meet(b: Berg, sg: HullSegment, dt: number, simTime: number) {
    const body = sg.body, t = body.translation(), rot = body.rotation() as Quat, reach = b.shape.reach * b.size, hull = this.ship.hull;
    // The berg's middle in her frame: nothing to do unless it is alongside.
    const c = rotateInv(rot, v3(b.x - t.x, b.y - t.y, b.z - t.z));
    if (c.x < sg.xa - reach || c.x > sg.xb + reach || Math.abs(c.z) > reach + 16 || c.y < -reach - 2 || c.y > reach + 32) return;
    // Driven straight at it, her stem cannot slip off up the slope or to one side: she folds up against the ice.
    // How squarely she is meeting it: how far off its middle the way she is going passes.
    const lv0 = body.linvel(), wx = lv0.x - b.vx, wz = lv0.z - b.vz, way = Math.hypot(wx, wz), fwd = rotate(rot, v3(1, 0, 0)), ahead = way > 0.3 ? (wx * fwd.x + wz * fwd.z) / way : 0;
    let square = 0;
    if (Math.abs(ahead) > 0.5) {
      const end = rotate(rot, v3(ahead > 0 ? sg.xb : sg.xa, 8, 0)), off = Math.abs((b.x - end.x - t.x) * wz - (b.z - end.z - t.z) * wx) / way / (b.shape.waist * b.size);
      square = clamp((0.95 - off) / 0.35, 0, 1);
    }
    const face = v3(-wx / (way || 1), 0, -wz / (way || 1)), turn = (n: Vec3, k: number) => {
      n.x += (face.x - n.x) * k; n.y += (face.y - n.y) * k; n.z += (face.z - n.z) * k;
      const l = Math.hypot(n.x, n.y, n.z) || 1;
      n.x /= l; n.y /= l; n.z /= l;
    };
    // How the crushing is shared between the ice and her (a berg is soft against a bow, but there is a great deal of it).
    const ICE_GIVES = 0.3;
    let chipped = false, touching = false;
    const p = this.pts, g = this.given, P = v3(), q = v3(), n = v3(), mean = v3(), nn = v3();
    let area = 0, deep = 0, x0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i];
      if (x < sg.xa || x > sg.xb || x < c.x - reach || x > c.x + reach) continue;
      q.x = x + g[i]; q.y = p[i + 1] + g[i + 1]; q.z = p[i + 2] + g[i + 2];
      if ((q.x - c.x) ** 2 + (q.y - c.y) ** 2 + (q.z - c.z) ** 2 > reach * reach) continue;
      rotate(rot, q, P); P.x += t.x; P.y += t.y; P.z += t.z;
      const d = this.depthIn(b, P);
      if (d <= 0) continue;
      if (b.fresh) { touching = true; break; }
      this.normalAt(b, P, n);
      const l = this.local(b, P, this.q), k = Math.hypot(l.x, l.y, l.z) || 1, cy = Math.cos(b.yaw), sy = Math.sin(b.yaw);
      // Straight out to the surface is less far than out along the radius.
      let out = d * Math.max(0.35, ((cy * l.x + sy * l.z) * n.x + l.y * n.y + (-sy * l.x + cy * l.z) * n.z) / k);
      const at = ahead > 0 ? x > sg.xb - 60 : x < sg.xa + 60;
      if (square > 0 && at) { const c0 = n.x * face.x + n.y * face.y + n.z * face.z, kept = v3(n.x, n.y, n.z); turn(n, square); out /= Math.max(0.4, c0 > 0 ? kept.x * n.x + kept.y * n.y + kept.z * n.z : 1); }
      const a = (x > this.ship.p.lengthBP - 12 ? 1.5 : 4.5), w = a;
      area += a;
      mean.x += w * P.x; mean.y += w * P.y; mean.z += w * P.z;
      nn.x += w * n.x; nn.y += w * n.y; nn.z += w * n.z;
      deep = Math.max(deep, out);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y1 = Math.max(y1, q.y - hull.top(x));
      this.own(b);
      if (b.shape.press(l.x, l.y, l.z, k + ((1 - ICE_GIVES) * d) / b.size)) { chipped = true; b.cuts = Math.max(b.cuts, 1); }
      out *= 1 - ICE_GIVES;
      // It gives way just as far as it must: from now on it is there, not where it was built.
      const into = rotateInv(rot, n, this.n), lim = 40;
      g[i] = clamp(g[i] + into.x * out, -lim, lim); g[i + 1] = clamp(g[i + 1] + into.y * out, -6, 6); g[i + 2] = clamp(g[i + 2] + into.z * out, -lim, lim);
    }
    if (b.fresh) {
      if (touching) { const s = c.z >= 0 ? 1 : -1, o = rotate(rot, v3(0, 0, s)); b.vx += (lv0.x + 4 * o.x - b.vx) * Math.min(1, 3 * dt); b.vz += (lv0.z + 4 * o.z - b.vz) * Math.min(1, 3 * dt); } else b.fresh = false;
      return;
    }
    if (chipped) b.cuts++;
    if (!area) return;
    mean.x /= area; mean.y /= area; mean.z /= area;
    const ln = Math.hypot(nn.x, nn.y, nn.z) || 1;
    nn.x /= ln; nn.y /= ln; nn.z /= ln;
    // How they are moving against each other there.
    const com = this.ship.worldCom(sg), lv = body.linvel(), av = body.angvel(), rx = mean.x - com.x, ry = mean.y - com.y, rz = mean.z - com.z;
    const bx = b.vx + b.w * (mean.z - b.z), bz = b.vz - b.w * (mean.x - b.x);
    const vx = lv.x + av.y * rz - av.z * ry - bx, vy = lv.y + av.z * rx - av.x * rz, vz = lv.z + av.x * ry - av.y * rx - bz;
    const vn = vx * nn.x + vy * nn.y + vz * nn.z;
    if (b.spec.historic && !b.rammed && (-vn > RAMMED[1] || (square > 0.5 && -vn > RAMMED[0]))) b.rammed = true;
    const asItWas = !!b.spec.historic && !b.rammed;
    const mass = sg.massProps.mass, I = sg.massProps.inertia, arm = asItWas ? GRAZE_1912 : 1;
    const inv = (dx: number, dy: number, dz: number) => {
      const l = rotateInv(rot, v3(arm * (ry * dz - rz * dy), arm * (rz * dx - rx * dz), arm * (rx * dy - ry * dx)), this.n);
      return 1 / mass + (l.x * l.x) / I.x + (l.y * l.y) / I.y + (l.z * l.z) / I.z + (b.aground ? 0 : 1 / (1.4 * b.mass));
    };
    const key = `${sg.body.handle}|${b.spec.id}`, at = rotateInv(rot, v3(mean.x - t.x, mean.y - t.y, mean.z - t.z)), d = rotateInv(rot, nn);
    let k = this.contacts.get(key);
    if (!k) this.contacts.set(key, (k = { E: 0, into: 0, far: 0, J: 0, t: 0, at, from: at, d, r: 1, told: -1, seen: simTime, harmless: asItWas, inAll: 0, work: 0, calved: 0, open: new Set() }));
    k.seen = simTime;
    k.harmless = asItWas;
    if (asItWas && this.struck1912 === null) this.struck1912 = simTime;
    const tx = vx - vn * nn.x, ty = vy - vn * nn.y, tz = vz - vn * nn.z, vt = Math.hypot(tx, ty, tz);
    if (vn < 0) {
      const F = Math.min(area * ICE_PRESSURE, CRUSH_FORCE * (1 + (x1 - x0) / (square > 0.5 ? 1e9 : 60)));
      const J = Math.min(F * dt, (-0.98 * vn) / inv(nn.x, nn.y, nn.z));
      const Jt = vt > 1e-3 ? Math.min(MU * J, (0.5 * vt) / inv(tx / vt, ty / vt, tz / vt)) : 0, f = vt > 1e-3 ? Jt / vt : 0;
      const jx = nn.x * J - tx * f, jy = nn.y * J - ty * f, jz = nn.z * J - tz * f;
      body.applyImpulseAtPoint({ x: jx, y: jy, z: jz }, arm === 1 ? mean : { x: com.x + arm * rx, y: com.y + arm * ry, z: com.z + arm * rz }, true);
      this.shove(b, mean, -jx, -jz);
      const went = -vn * dt - (0.5 * J * dt) * inv(nn.x, nn.y, nn.z);
      k.E += J * Math.max(0, -vn - 0.5 * J * inv(nn.x, nn.y, nn.z)); k.into += Math.max(0, went); k.J += J;
      k.work -= J * Math.min(0, vn);
      if (k.work > 2e8 + 6e8 * k.calved && k.calved < (asItWas ? 2 : 4) && b.spec.height > 8) { k.calved++; this.calve(b, mean, nn); }
      // She goes clean through a small one. (Some 25 J for each kg of it.)
      if (k.work > 25 * b.mass && !asItWas) { this.shatter(b, mean); return; }
      k.inAll += Math.max(0, went);
    }
    k.t += dt; k.far += vt * dt;
    k.d = d; k.r = Math.max(k.r, (x1 - x0) / 2);
    // The plating is told of it every metre or two (each telling is a tear or a dent in its own right).
    if (k.E > 4e7 || k.into > 0.8 || k.far > 1.5) {
      const E = k.E, slide = k.far / Math.max(k.t, 1e-3);
      this.settle(k, simTime, at, asItWas);
      if (simTime - k.told > 0.12 || simTime < k.told) { k.told = simTime; for (const f of this.onIce) f(v3(mean.x, mean.y, mean.z), E, slide, y1 > -2); }
    }
    k.at = at;
  }

  /** Book what a contact has done to her since the last time. */
  private settle(k: Contact, simTime: number, now: Vec3 = k.at, harmless = false) {
    const dmg = this.ship.damage, hull = this.ship.hull, L = this.ship.p.lengthBP;
    if (harmless) { k.E = k.into = 0; k.from = now; }
    if (k.E < 1e4) { k.far = k.t = k.J = 0; return; }
    const F = k.t > 0 ? k.J / k.t : 0, skin = (p: Vec3) => {
      const x = clamp(p.x, -hull.counterLength + 0.3, L - 0.2), y = clamp(p.y, 0.3, dmg.yMax - 0.3), s = p.z >= 0 ? 1 : -1;
      return v3(x, y, s * hull.halfBreadth(x, y));
    };
    const end = Math.abs(k.d.x) > 0.6 && (now.x > L - 45 || now.x < 25), p = skin(now);
    // Driven in: she folds up behind the ice.
    const R = rng(Math.round(k.inAll * 1000) + 7), r = (a: number, b: number) => a + (b - a) * R();
    if (k.into > 0.25) dmg.crush({ x: now.x, y: now.y, z: now.z, dx: k.d.x, dy: k.d.y, dz: k.d.z, depth: Math.min(6, 0.8 * k.into), radius: end ? 9 : clamp(k.r, 4, 14), reach: Math.min(30, Math.max(k.inAll, k.into)) });
    if (end) {
      // Compartment by compartment she is laid open: those the ice has reached, and those whose bulkheads its thrust has
      // sprung. (At full speed the first three or four of them, as was reckoned in 1912: enough to flood, not to sink her.)
      const fore = now.x > L / 2, zone = 1.4 * k.inAll + 45;
      this.ship.folded[fore ? 1 : 0] = Math.max(this.ship.folded[fore ? 1 : 0], zone);
      for (const c of this.ship.compartments) {
        const far = fore ? L - c.xFwd : c.xAft + hull.counterLength;
        if (far < 0 - 30 || k.open.has(c.index) || far > 2.1 * k.inAll - 3) continue;
        k.open.add(c.index);
        // Beyond the fourth only seams have sprung: her pumps and time are against it, not the sea all at once.
        const x = fore ? c.xFwd - Math.min(3, 0.3 * (c.xFwd - c.xAft)) : c.xAft + 2, area = k.open.size > 4 ? 0.04 : far < 35 ? 4 : 2;
        for (const side of [-1, 1]) dmg.tear(skin(v3(x, 3 + 3 * R(), side)), area, simTime);
      }
      // Nothing folds up evenly: frames give way here and there, plates are wrung round, and tear.
      const bow = now.x > L / 2, s = Math.sign(k.d.x) || 1;
      for (let i = 0; i < 3; i++) {
        const dy = r(-0.5, 0.5), dz = r(-0.8, 0.8), l = Math.hypot(1, dy, dz);
        dmg.crush({ x: now.x - s * r(0, 3), y: r(4, 20), z: r(-9, 9), dx: s / l, dy: dy / l, dz: dz / l, depth: Math.min(4, r(0.5, 1.5) * k.into), radius: 4 });
      }
      for (const side of [-1, 1]) dmg.impact(skin(v3(bow ? L - r(1, 10 + 1.1 * k.inAll) : r(0, 10 + k.inAll), r(3, 17), side)), (END_TEAR * k.E) / 2, r(1.5, 3.5), simTime);
    } else {
      // Sliding past: seams spring along the track, by how hard it bears on her (the steady 1912 figure at ≈ 12 MN).
      const a = skin(k.from), l = Math.hypot(a.x - p.x, a.y - p.y);
      if (k.far > 0.3 && a.z * p.z > 0 && l > 0.3 && l < 40) dmg.rub(a, p, DEFAULT_ICE_ENERGY_PER_M * clamp(F / 1.2e7, 0.1, 3), 0.6, simTime);
      dmg.impact(p, 0.12 * k.E, clamp(k.r, 1.5, 6), simTime, { visual: k.into > 0.1 });
    }
    k.from = now;
    k.E = k.into = k.far = k.J = k.t = 0; k.r = 1;
  }
}
