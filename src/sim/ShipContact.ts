import { Quaternion, Vector3 } from 'three/webgpu';
import type { HullSegment, ShipPhysics } from '../ship/ShipPhysics';

// Each physics host owns its own world. Exchange impulses at a common world
// point so the player's worker and the other ships see the same collision.
function stations(ship: ShipPhysics, piece: HullSegment) {
  const rot = new Quaternion().copy(piece.body.rotation()), pos = piece.body.translation();
  const low = Math.max(-ship.hull.counterLength, piece.xa), high = Math.min(ship.p.lengthBP, piece.xb);
  const n = Math.max(1, Math.ceil((high - low) / 4));
  const out = [];
  for (let i = 0; i < n; i++) {
    const x = low + (high - low) * (i + 0.5) / n;
    const y = x < 0 ? 17 : 10;
    const r = Math.min(x - low, high - x, Math.max(1.8, ship.hull.halfBreadth(x, y)));
    out.push({ p: new Vector3(x, y, 0).applyQuaternion(rot).add(pos), r });
  }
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
  for (const [ux, uz] of [[p.ax, p.az], [-p.az, p.ax], [q.ax, q.az], [-q.az, q.ax]]) {
    const reach = (f: Footprint) => f.hl * Math.abs(f.ax * ux + f.az * uz) + f.hb * Math.abs(-f.az * ux + f.ax * uz);
    if (Math.abs(dx * ux + dz * uz) > reach(p) + reach(q)) return false;
  }
  return true;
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
interface Contact { n: Vector3; at: Vector3; pen: number; crushed: number; energy: number; drawn: number; done: number; told: boolean; drawnAt: number }
const contacts = new WeakMap<HullSegment, Map<HullSegment, Contact>>();

/** Near one of its ends (a stem or a stern): the stronger, sharper part of a ship, which cuts in rather than being cut. */
function atEnd(s: HullSegment, x: number) { return x > s.xb - 25 || x < s.xa + 15; }

/**
 * Two ships touching: looked at about 60 times a second (`dt`). Their closing speed is taken out no faster than the
 * steel in the way can be crushed, so a bow ploughs in and stops there; the crumpling and the hole grow with how
 * deep it has gone (both ships, the bow less than the side it cuts), so what is drawn keeps up with where the hulls
 * are; and they are pushed apart only where they overlap more than has been crushed (embedded, they stay so).
 */
export function contactShips(a: ShipPhysics, b: ShipPhysics, time: number, impact: (at: Vector3, energy: number) => void, dt = 1 / 60) {
  for (const sa of a.segments) for (const sb of b.segments) {
    let pairs = contacts.get(sa);
    // Broad phase: ships passing even close abeam are nowhere near touching, and the stations below (four metres
    // apart along each, every pair tested) cost thousands of tests a step. Only footprints that overlap go on.
    if (!overlaps(footprint(a, sa), footprint(b, sb))) { pairs?.delete(sb); continue; }
    const left = stations(a, sa), right = stations(b, sb);
    let depth = 0;
    const normal = new Vector3(), at = new Vector3();
    for (const u of left) for (const v of right) {
      const d2 = u.p.distanceToSquared(v.p);
      if (d2 >= (u.r + v.r) ** 2 || d2 < 1e-10) continue;
      const d = Math.sqrt(d2), overlap = u.r + v.r - d;
      if (overlap <= depth) continue;
      depth = overlap;
      normal.subVectors(v.p, u.p).divideScalar(d);
      at.copy(u.p).addScaledVector(normal, u.r - depth / 2);
    }
    let c = pairs?.get(sb);
    // (Driven in so far that no stations overlap any more: still in contact, where and as it was.)
    if (!depth && !(c && c.pen > 0.5)) { pairs?.delete(sb); continue; }
    if (!pairs) contacts.set(sa, (pairs = new Map()));
    if (!c) pairs.set(sb, (c = { n: normal.clone(), at: at.clone(), pen: 0, crushed: 0, energy: 0, drawn: 0, done: 0, told: false, drawnAt: -Infinity }));
    else if (depth) c.at.copy(at);
    normal.copy(c.n); at.copy(c.at);
    const closing = new Vector3().copy(sa.body.velocityAtPoint(at)).sub(sb.body.velocityAtPoint(at)).dot(normal);
    // How far they have driven into one another since they touched.
    c.pen = Math.max(0, c.pen + closing * dt);
    depth = Math.max(depth, c.pen);
    const mu = 1 / (inverseMass(sa, at, normal) + inverseMass(sb, at, normal));
    // Steel already crushed is out of the way: only overlap beyond it pushes them apart, gently.
    const push = Math.min(0.5, Math.max(0, depth - c.crushed - 0.5));
    const want = mu * (Math.max(0, closing) + push);
    if (!(want > 0)) { c.crushed = Math.max(c.crushed, depth); continue; }
    const impulse = Math.min(want, CRUSH_FORCE * (1 + CRUSH_GROWTH * c.pen) * dt);
    // The work done crushing (force × the way gone while it acts).
    const energy = Math.max(0, impulse * (Math.max(0, closing) - (0.5 * impulse) / mu));
    c.energy += energy;
    c.crushed = Math.max(c.crushed, depth);
    const pa = local(sa, at), pb = local(sb, at);
    // Of the crushing, a stem or stern (sharp and stiff) takes the lesser share; the side it drives into, the greater.
    const endA = atEnd(sa, pa.x), endB = atEnd(sb, pb.x), shareA = endA === endB ? 0.5 : endA ? 0.35 : 0.65;
    // Damage keeps up with the hulls: each half-metre deeper (or a fresh contact with some force in it), the dent, the crumpling and the hole grow to it.
    // (In steps of a metre and a half, at most about seven times a second: each redraws both ships' crumpling and
    // holes, and done every half metre it made the crunch stutter.)
    const deeper = (depth > c.drawn + 1.5 && time - c.drawnAt > 0.15) || (!c.told && c.energy >= 2e6);
    const strike = (ship: ShipPhysics, s: HullSegment, p: Vector3, sign: number, share: number) => {
      const d = normal.clone().multiplyScalar(sign).applyQuaternion(new Quaternion().copy(s.body.rotation()).invert());
      p.x = Math.max(s.xa + 0.01, Math.min(s.xb - 0.01, p.x));
      ship.applyImpulseAt(p, d, impulse);
      if (!deeper || c.energy < 2e6) return;
      p.y = Math.max(1, Math.min(18, p.y));
      p.z = Math.sign(p.z || -d.z || 1) * ship.hull.halfBreadth(p.x, p.y);
      const radius = Math.min(12, 2 + Math.sqrt(c.energy / 5e7));
      ship.damage.impact(p, ((c.energy - c.done) * share), radius, time);
      ship.damage.crush({ x: p.x, y: p.y, z: p.z, dx: d.x, dy: d.y, dz: d.z,
        depth: Math.min(14, Math.max(depth * share + 0.6, Math.sqrt(c.energy / 4e7) * share)), radius, xa: s.xa, xb: s.xb });
    };
    strike(a, sa, pa, -1, shareA);
    strike(b, sb, pb, 1, 1 - shareA);
    if (deeper && c.energy >= 2e6) { c.drawn = depth; c.done = c.energy; c.drawnAt = time; }
    if (!c.told && c.energy >= 2e6) { c.told = true; impact(at, 0.5 * mu * Math.max(0, closing) ** 2); }
  }
}
