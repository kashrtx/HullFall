import { Quaternion, Vector3 } from 'three/webgpu';
import { SCREW_KEYS, type HullSegment, type ShipPhysics } from '../ship/ShipPhysics';
import { DEFAULT_ICE_ENERGY_PER_M } from './HullDamage';

// Each physics host owns its own world. Exchange impulses at a common world
// point so the player's worker and the other ships see the same collision.
/**
 * The hull as spheres along her centreline, in three rows up her side: the hull below the water, the hull up to her
 * main deck, and her upper decks and houses. (One row at the waterline left everything higher free to pass through
 * another ship: a bow's forecastle slid over a side, untouched, before anything met at all.)
 */
const ROWS = [5, 15, 25], COUNTER_ROWS = [17, 26];
interface Station { x: number; y: number; p: Vector3; r: number }
const samples = new WeakMap<HullSegment, Station[]>();
const stationRotation = new Quaternion();
function stations(ship: ShipPhysics, piece: HullSegment) {
  // A fracture creates new pieces. Until then only the rigid pose changes.
  let out = samples.get(piece);
  if (!out) {
    const low = Math.max(-ship.hull.counterLength, piece.xa), high = Math.min(ship.p.lengthBP, piece.xb);
    const n = Math.max(1, Math.ceil((high - low) / 4));
    out = [];
    for (let i = 0; i < n; i++) {
      const x = low + (high - low) * (i + 0.5) / n;
      for (const y of x < 0 ? COUNTER_ROWS : ROWS) {
        const r = Math.min(x - low, high - x, Math.max(1.8, ship.hull.halfBreadth(x, Math.min(y, 18))));
        out.push({ x, y, p: new Vector3(), r });
      }
    }
    samples.set(piece, out);
  }
  const rot = stationRotation.copy(piece.body.rotation()), pos = piece.body.translation();
  for (const u of out) u.p.set(u.x, u.y, 0).applyQuaternion(rot).add(pos);
  return out;
}

function local(piece: HullSegment, at: Vector3) {
  return at.clone().sub(piece.body.translation()).applyQuaternion(new Quaternion().copy(piece.body.rotation()).invert());
}

// Include the lever arm. A glancing blow far from midships turns the ship
// much more readily than a blow through her centre of mass.
function inverseMass(s: HullSegment, at: Vector3, n: Vector3) {
  const m = s.massProps, rot = new Quaternion().copy(s.body.rotation()).invert();
  const a = local(s, at).sub(m.com).cross(n.clone().applyQuaternion(rot));
  return 1 / m.mass + a.x ** 2 / m.inertia.x + a.y ** 2 / m.inertia.y + a.z ** 2 / m.inertia.z;
}

/** A piece's footprint on the sea: centre, its fore-and-aft axis, half its length and half its breadth (plus a margin), in x–z. */
interface Footprint { cx: number; cz: number; ax: number; az: number; hl: number; hb: number; y0: number; y1: number }
const _fq = new Quaternion(), _fv = new Vector3();
function footprint(ship: ShipPhysics, s: HullSegment): Footprint {
  const r = s.body.rotation(), t = s.body.translation();
  _fq.set(r.x, r.y, r.z, r.w);
  const mid = _fv.set((s.xa + s.xb) / 2, 10, 0).applyQuaternion(_fq).add(t);
  const cx = mid.x, cz = mid.z, cy = mid.y;
  const ax = _fv.set(1, 0, 0).applyQuaternion(_fq);
  const flat = Math.hypot(ax.x, ax.z), axisX = flat > 1e-3 ? ax.x / flat : 1, axisZ = flat > 1e-3 ? ax.z / flat : 0;
  // A piece standing on end covers little of the sea but reaches far up and down: its height range is kept for that.
  const half = (Math.min(s.xb, ship.p.lengthBP) - Math.max(s.xa, -ship.hull.counterLength)) / 2;
  return { cx, cz, ax: axisX, az: axisZ, hl: half * flat + 4, hb: 26 + half * Math.abs(ax.y), y0: cy - half * Math.abs(ax.y) - 25, y1: cy + half * Math.abs(ax.y) + 25 };
}
/** Do two footprints overlap? (Separating axes: each one's own two.) */
function overlaps(p: Footprint, q: Footprint): boolean {
  if (p.y1 < q.y0 || q.y1 < p.y0) return false;
  const dx = q.cx - p.cx, dz = q.cz - p.cz;
  const dot = Math.abs(p.ax * q.ax + p.az * q.az), cross = Math.abs(p.ax * q.az - p.az * q.ax);
  return Math.abs(dx * p.ax + dz * p.az) <= p.hl + q.hl * dot + q.hb * cross
    && Math.abs(dz * p.ax - dx * p.az) <= p.hb + q.hl * cross + q.hb * dot
    && Math.abs(dx * q.ax + dz * q.az) <= q.hl + p.hl * dot + p.hb * cross
    && Math.abs(dz * q.ax - dx * q.az) <= q.hb + p.hl * cross + p.hb * dot;
}

/**
 * What crushing steel resists with (N), per metre the bow has come in: the structure in the way gives way at about
 * this force at first, more as more decks and frames are reached (after Minorsky: the energy a collision takes is the
 * volume of steel it crushes). A bow at speed drives in metres and stops embedded, as liners did (Empress of Ireland,
 * Andrea Doria); 45,000 tons does not bounce.
 */
const CRUSH_FORCE = 1e8, CRUSH_GROWTH = 0.15;

/**
 * A contact going on between two pieces: which way it pushes (fixed when it began: as a bow goes deep the stations
 * pass one another and the way between them turned round, so hulls passed through each other), where, how far they
 * have driven into one another, how deep the steel has been crushed, the energy taken and the damage drawn so far.
 */
interface Contact {
  n: Vector3; at: Vector3; pen: number; crushed: number; energy: number; drawn: number; done: number; told: boolean; drawnAt: number;
  /** Where on each ship the damage was last drawn (her own frame): a bow shoving a ship along slides down her side, and the gash must follow. */
  seenA: Vector3 | null; seenB: Vector3 | null;
  /** Each ship's riveted seams unzipping either side of the gash: how far fore and aft they have run (her x), and how far that has been drawn. */
  zipA: Zip | null; zipB: Zip | null;
}
interface Zip { lo: number; hi: number; drawnLo: number; drawnHi: number; y: number }

/**
 * Heights the crumpling is pressed in at (m above the keel): from the forefoot to the forecastle head. At one height,
 * near the waterline, the upper bow (and the side it cut) stayed as built, and the forecastle showed through the other ship.
 */
const CRUSH_YS = [3, 10, 17, 24];
/**
 * Riveted plating under the load of a bow pressed into it: the rivets along the lap seams either side of the gash
 * shear one after another and the seam unzips fore and aft (so Olympic opened Hawke's, and Titanic's seams were opened
 * by the berg rather than one great hole). How fast at the crushing force that drives it (m/s), and how far it runs.
 */
const ZIP_RATE = 1.5, ZIP_FORCE = 1.5e8, ZIP_REACH = (depth: number) => Math.min(30, 6 + 1.5 * depth);
const _at = { x: 0, y: 0, z: 0 };
/**
 * How far one ship may crush her way into another (m): most of a liner's beam. Beyond it the hulls are solid to one
 * another: a bow still driven by her engines shoves the other ship bodily through the water rather than pass through.
 */
const MAX_CRUSH = 20;
const contacts = new WeakMap<HullSegment, WeakMap<HullSegment, Contact>>();

/** Near one of its ends (a stem or a stern): the stronger, sharper part of a ship, which cuts in rather than being cut. */
function atEnd(s: HullSegment, x: number) { return x > s.xb - 25 || x < s.xa + 15; }

/**
 * Two ships touching: looked at about 60 times a second (`dt`). Their closing speed is taken out no faster than the
 * steel in the way can be crushed, so a bow ploughs in and stops there; the crumpling and the hole grow with how
 * deep it has gone (both ships, the bow less than the side it cuts), so what is drawn keeps up with where the hulls
 * are; and they are pushed apart only where they overlap more than has been crushed (embedded, they stay so).
 */
export function contactShips(a: ShipPhysics, b: ShipPhysics, time: number, impact: (at: Vector3, energy: number) => void, dt = 1 / 60) {
  const bounds = b.segments.map(sb => footprint(b, sb));
  for (const sa of a.segments) {
    const leftBounds = footprint(a, sa);
    for (let j = 0; j < b.segments.length; j++) {
      const sb = b.segments[j];
      let pairs = contacts.get(sa);
      // Broad phase: ships passing even close abeam are nowhere near touching, and the stations below (four metres
      // apart along each) cost thousands of tests a step. Only footprints that overlap go on.
      if (!overlaps(leftBounds, bounds[j])) { pairs?.delete(sb); continue; }
      const left = stations(a, sa), right = stations(b, sb);
      let depth = 0;
      const normal = new Vector3(), at = new Vector3();
      // Project onto the second piece's longitudinal axis. Its rows are sorted
      // by x, so only a narrow interval can touch, even when rolled or vertical.
      const axis = new Vector3(1, 0, 0).applyQuaternion(new Quaternion().copy(sb.body.rotation())).normalize();
      const origin = sb.body.translation();
      let maxRadius = 0;
      for (const v of right) maxRadius = Math.max(maxRadius, v.r);
      for (const u of left) {
        const x = (u.p.x - origin.x) * axis.x + (u.p.y - origin.y) * axis.y + (u.p.z - origin.z) * axis.z;
        const reach = u.r + maxRadius + 0.001;
        if (x + reach < right[0].x || x - reach > right[right.length - 1].x) continue;
        let lo = 0, hi = right.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (right[mid].x < x - reach) lo = mid + 1;
          else hi = mid;
        }
        for (let i = lo; i < right.length && right[i].x <= x + reach; i++) {
          const v = right[i];
          const d2 = u.p.distanceToSquared(v.p);
          if (d2 >= (u.r + v.r) ** 2 || d2 < 1e-10) continue;
          const d = Math.sqrt(d2), overlap = u.r + v.r - d;
          if (overlap <= depth) continue;
          depth = overlap;
          normal.subVectors(v.p, u.p).divideScalar(d);
          at.copy(u.p).addScaledVector(normal, u.r - depth / 2);
        }
      }
      // And each one's stations against the other's own hull, section by section: at their ends both are narrow, and
      // spheres there (small, four metres apart) let a bow slip in under a stern between them and pass through her.
      const inHull = (ship: ShipPhysics, s: HullSegment, mine: HullSegment, list: { p: Vector3; r: number }[], sign: number) => {
        const rot = new Quaternion().copy(s.body.rotation()), inv = rot.clone().invert(), t = s.body.translation() as Vector3;
        const side = new Vector3(0, 0, 1).applyQuaternion(rot), mineSide = new Vector3(0, 0, 1).applyQuaternion(new Quaternion().copy(mine.body.rotation()));
        const lo = Math.max(s.xa, -ship.hull.counterLength), hi = Math.min(s.xb, ship.p.lengthBP), across = Math.abs(side.dot(mineSide));
        const q = new Vector3();
        for (const u of list) {
          q.copy(u.p).sub(t).applyQuaternion(inv);
          if (q.x < lo || q.x > hi) continue;
          const top = ship.hull.top(q.x), bot = ship.hull.bottom(q.x);
          if (q.y < bot || q.y > top + 2) continue;
          const hb = ship.hull.halfBreadth(q.x, Math.min(q.y, top)), pen = hb + u.r * across - Math.abs(q.z);
          if (pen <= depth) continue;
          depth = pen;
          const out = Math.sign(q.z) || 1;
          // (From the first ship toward the second.)
          normal.copy(side).multiplyScalar(-out * sign);
          at.set(q.x, q.y, out * hb).applyQuaternion(rot).add(t);
        }
      };
      inHull(b, sb, sa, left, 1);
      inHull(a, sa, sb, right, -1);
      let c = pairs?.get(sb);
      // (Driven in so far that no stations overlap any more: still in contact, where and as it was.)
      if (!depth && !(c && c.pen > 0.5)) { pairs?.delete(sb); continue; }
      if (!pairs) contacts.set(sa, (pairs = new WeakMap()));
      // (Kept in the first ship's own frame, so that as she is shoved round or heels, the way it pushes turns with her.)
      const qa = new Quaternion().copy(sa.body.rotation()), qaInv = qa.clone().invert(), ta = sa.body.translation();
      if (!c) pairs.set(sb, (c = { n: normal.clone().applyQuaternion(qaInv), at: local(sa, at), pen: 0, crushed: 0, energy: 0, drawn: 0, done: 0, told: false, drawnAt: -Infinity, seenA: null, seenB: null, zipA: null, zipB: null }));
      else if (depth) c.at.copy(local(sa, at));
      normal.copy(c.n).applyQuaternion(qa);
      at.copy(c.at).applyQuaternion(qa).add(ta);
      const closing = new Vector3().copy(sa.body.velocityAtPoint(at)).sub(sb.body.velocityAtPoint(at)).dot(normal);
      // How far they have driven into one another since they touched.
      c.pen = Math.min(MAX_CRUSH, Math.max(0, c.pen + closing * dt));
      depth = Math.max(depth, c.pen);
      const mu = 1 / (inverseMass(sa, at, normal) + inverseMass(sb, at, normal));
      // Steel already crushed is out of the way: only overlap beyond it pushes them apart, gently.
      const push = Math.min(0.5, Math.max(0, depth - c.crushed - 0.5));
      const want = mu * (Math.max(0, closing) + push);
      if (!(want > 0)) { c.crushed = Math.max(c.crushed, depth); continue; }
      // Crushing up to MAX_CRUSH; past it, solid: all of the closing speed is taken out at once.
      const impulse = c.pen >= MAX_CRUSH ? want : Math.min(want, CRUSH_FORCE * (1 + CRUSH_GROWTH * c.pen) * dt);
      // The work done crushing (force × the way gone while it acts).
      const energy = Math.max(0, impulse * (Math.max(0, closing) - (0.5 * impulse) / mu));
      c.energy += energy;
      c.crushed = Math.max(c.crushed, depth);
      const pa = local(sa, at), pb = local(sb, at);
      // Of the crushing, a stem or stern (sharp and stiff) takes the lesser share; the side it drives into, the greater.
      const endA = atEnd(sa, pa.x), endB = atEnd(sb, pb.x), shareA = endA === endB ? 0.5 : endA ? 0.35 : 0.65;
      // Damage keeps up with the hulls: a metre deeper, or the bow slid a couple of metres along the side (the struck ship
      // shoved along by it), or a fresh contact with some force in it, and the dent, the crumpling and the hole grow to it.
      // (At most about seven times a second: each redraws both ships' crumpling and holes; done more often it made the crunch stutter.)
      const slid = (seen: Vector3 | null, p: Vector3) => !!seen && Math.hypot(seen.x - p.x, seen.y - p.y) > 2.5;
      const deeper = time - c.drawnAt > 0.15 && (depth > c.drawn + 1 || (c.told && (slid(c.seenA, pa) || slid(c.seenB, pb))) || (!c.told && c.energy >= 2e6));
      const force = impulse / dt;
      const strike = (ship: ShipPhysics, s: HullSegment, p: Vector3, sign: number, share: number, cut: boolean, key: 'A' | 'B') => {
        const d = normal.clone().multiplyScalar(sign).applyQuaternion(new Quaternion().copy(s.body.rotation()).invert());
        p.x = Math.max(s.xa + 0.01, Math.min(s.xb - 0.01, p.x));
        ship.applyImpulseAt(p, d, impulse);
        ship.contactImpulse.x += normal.x * sign * impulse; ship.contactImpulse.z += normal.z * sign * impulse;
        const side = Math.sign(p.z || -d.z || 1);
        // The side being cut into: its seams unzip while the bow bears on it.
        if (cut && depth > 2 && c.energy >= 2e6) {
          const zk = key === 'A' ? 'zipA' : 'zipB';
          const z = (c[zk] ??= { lo: p.x, hi: p.x, drawnLo: p.x, drawnHi: p.x, y: Math.max(2, Math.min(9, p.y - 4)) });
          const run = ZIP_RATE * Math.min(1, Math.max(0, force / ZIP_FORCE - 0.3)) * dt, reach = ZIP_REACH(depth);
          z.lo = Math.max(s.xa + 0.5, p.x - reach, Math.min(z.lo, p.x) - run);
          z.hi = Math.min(s.xb - 0.5, p.x + reach, Math.max(z.hi, p.x) + run);
        }
        if (!deeper || c.energy < 2e6) return;
        const hy = Math.max(1, Math.min(18, p.y));
        const radius = Math.min(12, 2 + Math.sqrt(c.energy / 5e7));
        ship.damage.impact(new Vector3(p.x, hy, side * ship.hull.halfBreadth(p.x, hy)), ((c.energy - c.done) * share), radius, time);
        // Pressed in over the whole height the bow stands, each height only by what it is not in already (so a second
        // look at the same place adds nothing, and a bow that has slid on opens the side where it now is).
        const want = Math.min(14, Math.max(depth * share + 0.6, Math.sqrt(c.energy / 4e7) * share));
        const top = ship.hull.top(p.x);
        for (const y of CRUSH_YS) {
          if (y > top + 8) continue;
          const q = { x: p.x, y, z: side * ship.hull.halfBreadth(p.x, Math.min(y, top)) };
          ship.damage.field.at(q, _at);
          const more = want - (_at.x * d.x + _at.y * d.y + _at.z * d.z);
          if (more < 0.3) continue;
          ship.damage.crush({ x: q.x + _at.x, y: q.y + _at.y, z: q.z + _at.z, dx: d.x, dy: d.y, dz: d.z, depth: more, reach: want, radius, xa: s.xa, xb: s.xb });
        }
        if (key === 'A') c.seenA = p.clone(); else c.seenB = p.clone();
        const z = key === 'A' ? c.zipA : c.zipB;
        if (z) {
          // The seams above and below the gash: one under water (which floods), one at about her main deck.
          const along = (a: number, b: number) => {
            if (b - a < 0.5) return;
            for (const y of [z.y, Math.min(top - 2, z.y + 8)])
              ship.damage.rub(new Vector3(a, y, side * ship.hull.halfBreadth(a, y)), new Vector3(b, y, side * ship.hull.halfBreadth(b, y)), DEFAULT_ICE_ENERGY_PER_M * 3, 0.8, time);
          };
          along(z.lo, z.drawnLo); along(z.drawnHi, z.hi);
          z.drawnLo = z.lo; z.drawnHi = z.hi;
        }
      };
      strike(a, sa, pa, -1, shareA, !endA || endA === endB, 'A');
      strike(b, sb, pb, 1, 1 - shareA, !endB || endA === endB, 'B');
      if (deeper && c.energy >= 2e6) { c.drawn = depth; c.done = c.energy; c.drawnAt = time; }
      if (!c.told && c.energy >= 2e6) { c.told = true; impact(at, 0.5 * mu * Math.max(0, closing) ** 2); }
    }
  }
}

// ---------- Screws against another ship's plating ----------

const screwTimes = new WeakMap<ShipPhysics, Record<string, number>>();
/**
 * `a`'s screws, turning, against `b`'s hull: a screw that bites into her plating slices it open in gashes across its
 * sweep (bronze blades at tip speeds of 25 m/s go through 1 in plating), and loses its own blade tips doing it.
 */
export function screwsAgainst(a: ShipPhysics, b: ShipPhysics, time: number) {
  const pr = a.propulsion;
  let last = screwTimes.get(a);
  if (!last) screwTimes.set(a, (last = {}));
  for (const key of SCREW_KEYS) {
    const rpm = key === 'centre' ? pr.turbineRpm : pr.engines[key].rpm;
    if (Math.abs(rpm) < 5 || pr.intact[key] <= 0 || (time >= (last[key] ?? -Infinity) && time - (last[key] ?? -Infinity) < 0.3)) continue;
    const s = a.mounts[key], radius = s.diameter / 2, sg = a.segmentAt(s.x);
    const w = new Vector3(s.x, s.y, s.z).applyQuaternion(new Quaternion().copy(sg.body.rotation())).add(sg.body.translation() as Vector3);
    for (const sb of b.segments) {
      const q = local(sb, w), x = q.x;
      if (x < Math.max(sb.xa, -b.hull.counterLength) || x > Math.min(sb.xb, b.p.lengthBP)) continue;
      const bot = b.hull.bottom(x), top = b.hull.top(x);
      if (q.y < bot - radius || q.y > top) continue;
      const y = Math.max(bot + 0.3, Math.min(top - 0.3, q.y)), hb = b.hull.halfBreadth(x, y);
      const into = Math.min(radius, hb + radius - Math.abs(q.z), q.y - (bot - radius));
      if (into < 0.1) continue;
      last[key] = time;
      const side = Math.sign(q.z) || 1, reach = Math.min(radius, Math.sqrt(Math.max(0, radius * radius - Math.max(0, Math.abs(q.z) - hb) ** 2)));
      const y0 = Math.max(bot + 0.2, y - reach), y1 = Math.min(top - 0.2, y + reach);
      const at = (yy: number) => new Vector3(x, yy, side * b.hull.halfBreadth(x, yy));
      // Each blade through the plating in turn: a gash across the sweep, and the blows of it.
      if (y1 - y0 > 0.3) b.damage.cut(at(y0), at(y1), 0.06 + 0.05 * Math.min(1, into / 1.5), time);
      b.damage.impact(at(y), 4e6 * Math.min(1, Math.abs(rpm) / 77), 1.2, time);
      a.damage.screwStrike(key, Math.min(radius, 0.3 + 0.5 * into));
      break;
    }
  }
}

// ---------- Suction between hulls (interaction) ----------

/** Hydrodynamic interaction: how strongly (share of ½ρU²·L·T) and over what gap it falls away (m). */
const SUCK = 0.025, SUCK_GAP = 28, SUCK_STATIONS = 6;
const suckDue = new WeakMap<ShipPhysics, Map<ShipPhysics, number>>();

/** A pooled hull can be placed back alongside the same ship immediately. */
export function forgetContacts(ship: ShipPhysics, others: readonly ShipPhysics[]) {
  screwTimes.delete(ship);
  suckDue.delete(ship);
  for (const piece of ship.segments) contacts.delete(piece);
  for (const other of others) {
    suckDue.get(other)?.delete(ship);
    for (const base of other.segments) for (const piece of ship.segments) contacts.get(base)?.delete(piece);
  }
}
/**
 * The water `a` drives aside, on `b` near her. Along her middle body it runs fast and its pressure falls (Bernoulli),
 * and a ship close abeam is drawn in; ahead of her bow it is heaped up and pushes off; at her stern her screws draw it
 * in, and anything there with it. So Olympic drew in HMS Hawke in 1911, bow first into her starboard quarter. Each ship
 * draws the other the same way; a small one alongside a great one is carried in. Applied every tenth of a second or so.
 */
export function interactShips(a: ShipPhysics, b: ShipPhysics, dt: number) {
  let due = suckDue.get(a);
  if (!due) suckDue.set(a, (due = new Map()));
  const t = (due.get(b) ?? 0) + dt;
  if (t < 0.1) { due.set(b, t); return; }
  due.set(b, 0);
  const ma = a.main, va = ma.body.linvel(), U2 = va.x * va.x + va.z * va.z;
  if (U2 < 0.25) return;
  const ra = new Quaternion().copy(ma.body.rotation()), ta = ma.body.translation(), raInv = ra.clone().invert();
  const L = a.p.lengthBP, Lb = b.p.lengthBP, T = Math.max(4, b.p.designDraft);
  const thrust = Math.min(1.5, (Math.abs(a.propulsion.engines.port.rpm) + Math.abs(a.propulsion.engines.starboard.rpm)) / 2 / 77);
  // Fore half and after half of her, each one pull at its middle (two, so it turns her as well as drawing her).
  const halves = [{ f: new Vector3(), x: 0, w: 0 }, { f: new Vector3(), x: 0, w: 0 }];
  for (let i = 0; i < SUCK_STATIONS; i++) {
    const xb = Lb * (i + 0.5) / SUCK_STATIONS, sb = b.segmentAt(xb);
    const w = new Vector3(xb, 6, 0).applyQuaternion(new Quaternion().copy(sb.body.rotation())).add(sb.body.translation() as Vector3);
    const q = w.clone().sub(ta as Vector3).applyQuaternion(raInv);
    if (q.x < -30 || q.x > L + 40) continue;
    const xa = Math.max(-a.hull.counterLength, Math.min(L, q.x));
    const gap = Math.max(0.5, Math.abs(q.z) - a.hull.halfBreadth(xa, 8) - b.hull.halfBreadth(xb, 8));
    if (gap > 3 * SUCK_GAP) continue;
    const u = q.x / L;
    const shape = u > 0.88 ? -0.6 : u < 0.2 ? 1 + 1.5 * thrust * Math.max(0, 1 - Math.max(0, -q.x) / 30) : 1;
    const F = 0.5 * 1025 * U2 * (Lb / SUCK_STATIONS) * T * SUCK * Math.exp(-gap / SUCK_GAP) * shape;
    // Toward her centreline (level: the sea draws them together, not up or down).
    const n = new Vector3(0, 0, -Math.sign(q.z) || 1).applyQuaternion(ra);
    n.y = 0; n.normalize();
    const h = halves[i < SUCK_STATIONS / 2 ? 1 : 0];
    h.f.addScaledVector(n, F * t); h.x += xb * Math.abs(F); h.w += Math.abs(F);
  }
  for (const h of halves) {
    const J = h.f.length();
    if (J < 1e3) continue;
    const xb = h.x / h.w, sb = b.segmentAt(xb), rb = new Quaternion().copy(sb.body.rotation()).invert();
    b.applyImpulseAt({ x: xb, y: 6, z: 0 }, h.f.clone().divideScalar(J).applyQuaternion(rb), J);
    // The equal and opposite on her, abeam of it.
    const w = new Vector3(xb, 6, 0).applyQuaternion(new Quaternion().copy(sb.body.rotation())).add(sb.body.translation() as Vector3);
    const xa = Math.max(-a.hull.counterLength + 1, Math.min(L - 1, w.sub(ta as Vector3).applyQuaternion(raInv).x));
    a.applyImpulseAt({ x: xa, y: 6, z: 0 }, h.f.clone().divideScalar(-J).applyQuaternion(new Quaternion().copy(a.segmentAt(xa).body.rotation()).invert()), J);
  }
}
