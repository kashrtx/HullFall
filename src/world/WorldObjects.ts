import type { ShipPhysics } from '../ship/ShipPhysics';
import { clamp, rotate, rotateInv, v3, type Quat } from '../core/math';
import { IceShape, type IceKind } from '../sim/IceShape';
import { MAX_BERGS, MAX_MINES, type ObstacleSpec } from '../sim/Obstacles';

/** What the next iceberg or mine will be like, and how they come about. Kept between visits. */
export interface ObjectParams {
  what: 'berg' | 'mine';
  ice: IceKind | 'any';
  /** Height over the water (m). */
  height: number;
  /** How far ledges reach out under water, 0 … 1. */
  shelf: number;
  charge: number; depth: number; trigger: number;
  /** "Ahead": this far in front of her stem, and this far to starboard (m). */
  ahead: number; offset: number;
  /** "Scatter": how many, within how far (m). */
  bergs: number; mines: number; radius: number;
  /** When the page opens, or she is reset: everything back where it was put, a new scatter, or nothing. */
  start: 'keep' | 'scatter' | 'clear';
  /** Ice and mines keep turning up ahead while she is under way. */
  field: 'off' | 'ice' | 'mines' | 'both';
}
export const DEFAULT_OBJECTS: ObjectParams = {
  what: 'berg', ice: 'any', height: 30, shelf: 0.5, charge: 250, depth: 3, trigger: 0,
  ahead: 700, offset: 0, bergs: 12, mines: 20, radius: 2500, start: 'keep', field: 'off',
};

const KEY = 'titanic-sim.obstacles.v1';
const KINDS: IceKind[] = ['pinnacle', 'dome', 'tabular'];
/** Space between two things dropped ahead of her under way (m of her track). */
const FIELD_EVERY = 260;

const good = (s: unknown): s is ObstacleSpec => {
  const o = s as Record<string, unknown>, num = (...k: string[]) => k.every((n) => typeof o[n] === 'number' && Number.isFinite(o[n]));
  if (!o || typeof o.id !== 'string' || !num('x', 'z')) return false;
  return o.kind === 'berg' ? num('height', 'yaw', 'seed') && (o.height as number) > 0.5 && (o.height as number) <= 120 && KINDS.includes(o.ice as IceKind)
    : o.kind === 'mine' && num('depth', 'charge', 'trigger') && (o.charge as number) > 0;
};

/** Puts icebergs and mines in the sea, for the tools and the panel, and remembers them. */
export class WorldObjects {
  readonly params: ObjectParams = { ...DEFAULT_OBJECTS };
  private stored: ObstacleSpec[] = [];
  private next = 1;
  private sailed = 0;
  private dice = 0;
  onNote: ((text: string) => void) | null = null;

  constructor(private phys: ShipPhysics) {
    try {
      const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { params?: Record<string, unknown>; specs?: unknown[] } | null;
      for (const k of Object.keys(this.params) as (keyof ObjectParams)[]) {
        const v = s?.params?.[k];
        if (typeof v === typeof this.params[k] && (typeof v !== 'number' || Number.isFinite(v))) (this.params as unknown as Record<string, unknown>)[k] = v;
      }
      this.stored = (s?.specs ?? []).filter(good);
    } catch { /* storage unavailable */ }
    const p = this.params, pick = <K extends keyof ObjectParams>(k: K, all: ObjectParams[K][]) => { if (!all.includes(p[k])) p[k] = DEFAULT_OBJECTS[k]; };
    pick('what', ['berg', 'mine']); pick('ice', ['any', ...KINDS]); pick('start', ['keep', 'scatter', 'clear']); pick('field', ['off', 'ice', 'mines', 'both']);
    for (const s of this.stored) this.next = Math.max(this.next, (parseInt(s.id.slice(1), 10) || 0) + 1);
  }

  /** Put back what there was (once the ground is there). */
  begin() {
    if (this.params.start === 'scatter') this.scatter(true);
    else if (this.params.start === 'keep' && this.stored.length) this.phys.obstacles.set(this.stored);
  }
  /** Put by while a scene of its own is played (the berg of 1912). */
  private aside: ObstacleSpec[] | null = null;
  scene(specs: ObstacleSpec[]) {
    this.aside ??= this.specs.filter((s) => !s.auto);
    this.phys.obstacles.set(specs);
  }
  /** The ship has been reset (what was placed is back already). */
  again() {
    if (this.aside) { this.phys.obstacles.set(this.aside); this.aside = null; }
    if (this.params.start === 'scatter') { this.scatter(true); return; }
    if (this.params.start === 'clear') { this.clear(); return; }
    const auto = this.specs.filter((s) => s.auto).map((s) => s.id);
    if (auto.length) this.phys.obstacles.remove(auto);
  }

  get specs() { return this.phys.obstacles.specs; }
  count(kind: ObstacleSpec['kind']) { return this.specs.filter((s) => s.kind === kind).length; }

  save() {
    try { localStorage.setItem(KEY, JSON.stringify({ params: this.params, specs: this.params.start === 'keep' ? [...(this.aside ?? []), ...this.specs.filter((s) => !s.auto)] : [] })); } catch { /* storage unavailable */ }
  }

  private reseed() { this.dice = 1 + Math.floor(Math.random() * 1e6); }
  /** The one that would be put down at a world position now (the same one until it is). */
  draft(x: number, z: number, what = this.params.what, vary = false): ObstacleSpec {
    if (!this.dice) this.reseed();
    const p = this.params, o = this.phys.ground.origin, d = this.dice, at = { id: '', x: x + o.x, z: z + o.z }, k = vary ? 0.35 + 1.1 * Math.random() ** 1.6 : 1;
    return what === 'berg'
      ? { ...at, kind: 'berg', ice: p.ice === 'any' ? KINDS[d % 3] : p.ice, height: clamp(p.height * k, 1.5, 90), yaw: (d % 628) / 100, seed: d % 97, shelf: p.shelf }
      : { ...at, kind: 'mine', depth: p.depth, charge: p.charge, trigger: p.trigger };
  }

  /** Why it can't go there, if it can't. */
  blocked(s: ObstacleSpec): string | null {
    const o = this.phys.ground.origin, x = s.x - o.x, z = s.z - o.z, g = this.phys.groundY(x, z);
    if (g > -4) return 'on land';
    if (s.kind === 'mine' && g > -s.depth - 1) return 'too shallow for that depth';
    const R = s.kind === 'berg' ? this.size(s) : 4 + s.trigger;
    if (s.kind === 'berg' && g > -0.35 * s.height) return 'too shallow';
    for (const sg of this.phys.segments) {
      const t = sg.body.translation(), q = rotateInv(sg.body.rotation() as Quat, v3(x - t.x, -t.y, z - t.z));
      if (q.x > sg.xa - R && q.x < sg.xb + R && Math.abs(q.z) < 15 + R && q.y > -60 && q.y < 90) return 'too close to her';
    }
    return null;
  }
  private size(s: ObstacleSpec) {
    if (s.kind !== 'berg') return 1;
    const i = IceShape.get(s.ice, s.seed, s.shelf);
    return i.reach * i.scale(s.height);
  }

  private put(s: ObstacleSpec, auto = false): boolean {
    if (this.count(s.kind) >= (s.kind === 'berg' ? MAX_BERGS : MAX_MINES)) { if (!auto) this.onNote?.(`No room for more ${s.kind === 'berg' ? 'icebergs' : 'mines'} (${s.kind === 'berg' ? MAX_BERGS : MAX_MINES} at most)`); return false; }
    this.phys.obstacles.add([{ ...s, id: `${s.kind === 'berg' ? 'b' : 'm'}${this.next++}`, ...(auto ? { auto: true } : {}) }]);
    this.reseed();
    return true;
  }

  placeAt(x: number, z: number): boolean {
    const s = this.draft(x, z), no = this.blocked(s);
    if (no) { this.onNote?.(`Can't put it there: ${no}`); return false; }
    const ok = this.put(s);
    this.save();
    return ok;
  }

  /** Her stem (world) and the way she points. */
  private bow() {
    const sg = this.phys.main, t = sg.body.translation(), r = sg.body.rotation() as Quat, f = rotate(r, v3(1, 0, 0)), l = Math.hypot(f.x, f.z) || 1, b = rotate(r, v3(sg.xb, 0, 0));
    return { x: b.x + t.x, z: b.z + t.z, fx: f.x / l, fz: f.z / l };
  }

  placeAhead() {
    const p = this.params, b = this.bow();
    const s0 = this.draft(0, 0), far = p.ahead + (s0.kind === 'berg' ? this.size(s0) * 0.7 : 2);
    const x = b.x + b.fx * far - b.fz * p.offset, z = b.z + b.fz * far + b.fx * p.offset;
    if (this.placeAt(x, z)) this.onNote?.(`${p.what === 'berg' ? 'Iceberg' : 'Mine'} ${Math.round(p.ahead)} m ahead${p.offset ? `, ${Math.abs(Math.round(p.offset))} m to ${p.offset > 0 ? 'starboard' : 'port'}` : ''}`);
  }

  /** Strew icebergs and mines about her. `fresh`: in place of what there is. */
  scatter(fresh = false) {
    const p = this.params, b = this.bow(), taken: [number, number, number][] = [], o = this.phys.ground.origin;
    if (fresh) this.phys.obstacles.set([]);
    else for (const s of this.specs) taken.push([s.x, s.z, this.size(s)]);
    let n = 0;
    for (const [what, many] of [['berg', p.bergs], ['mine', p.mines]] as const) for (let i = 0, left = many; left > 0 && i < many * 25; i++) {
      this.reseed();
      const a = Math.random() * Math.PI * 2, d = Math.sqrt(0.03 + 0.97 * Math.random()) * p.radius, s = this.draft(b.x + Math.cos(a) * d, b.z + Math.sin(a) * d, what, true), R = this.size(s);
      if (Math.hypot(s.x - o.x - b.x, s.z - o.z - b.z) < 180 + R || taken.some(([x, z, r]) => Math.hypot(x - s.x, z - s.z) < 1.3 * (r + R) + 12) || this.blocked(s)) continue;
      if (!this.put(s)) break;
      taken.push([s.x, s.z, R]);
      left--; n++;
    }
    this.save();
    if (n) this.onNote?.(`${this.count('berg')} icebergs and ${this.count('mine')} mines about her`);
  }

  clear(kind?: ObstacleSpec['kind']) {
    if (this.aside) this.aside = kind ? this.aside.filter((s) => s.kind !== kind) : [];
    if (kind) this.phys.obstacles.remove(this.specs.filter((s) => s.kind === kind).map((s) => s.id));
    else this.phys.obstacles.set([]);
    this.save();
  }
  remove(id: string) { this.phys.obstacles.remove([id]); this.save(); }

  /** Under way through a field of them: more turn up ahead, and what is left far astern goes. */
  update(dt: number) {
    const p = this.params;
    if (p.field === 'off' || dt <= 0) return;
    const v = this.phys.main.body.linvel(), b = this.bow(), ahead = v.x * b.fx + v.z * b.fz;
    this.sailed += Math.max(0, ahead) * dt;
    if (this.sailed < FIELD_EVERY) return;
    this.sailed = 0;
    const o = this.phys.ground.origin;
    const gone = this.specs.filter((s) => s.auto && Math.hypot(s.x - o.x - b.x, s.z - o.z - b.z) > 3600).map((s) => s.id);
    if (gone.length) this.phys.obstacles.remove(gone);
    const what = p.field === 'both' ? (Math.random() < 0.5 ? 'berg' : 'mine') : p.field === 'ice' ? 'berg' : 'mine';
    for (let i = 0; i < 6; i++) {
      this.reseed();
      const far = 1300 + 900 * Math.random(), off = (Math.random() - 0.5) * 700, s = this.draft(b.x + b.fx * far - b.fz * off, b.z + b.fz * far + b.fx * off, what, true), R = this.size(s);
      if (this.blocked(s) || this.specs.some((q) => Math.hypot(q.x - s.x, q.z - s.z) < 1.3 * (R + this.size(q)) + 20)) continue;
      this.put(s, true);
      break;
    }
  }
}
