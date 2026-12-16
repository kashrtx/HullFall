import { G, rotateInv, v3, type Quat, type Vec3 } from '../core/math';
import type { FloodingSystem } from './Flooding';

/**
 * Where water is coming into each space right now and how hard, for drawing it and for moving it about inside.
 * The amounts are the flooding network's (Flooding.ts) and stay so: this only reads them.
 */

/** One stream: from the sea through damage, over a bulkhead, or through a door or a tear in a bulkhead. Ship frame. */
export interface Inlet {
  into: number;
  /** The space it comes from (−1: the sea). */
  from: number;
  kind: 'sea' | 'weir' | 'door' | 'tool';
  x: number; y: number; z: number;
  /** Which way it spurts (unit). */
  nx: number; ny: number; nz: number;
  q: number;
  speed: number;
  /** Across how much breadth it falls (m). */
  width: number;
  /** Where it comes down on the water or the floor. */
  landX: number; landZ: number;
  /** How far it falls to get there (m, 0 drowned). */
  fall: number;
}

/** A piece's attitude as the flows need it: world up in its frame, and its origin's height. */
export interface Level { up: Vec3; y: number }

export function levelsOf(bodies: readonly { rotation(): Quat; translation(): Vec3 }[]): Level[] {
  return bodies.map((b) => ({ up: rotateInv(b.rotation(), v3(0, 1, 0)), y: b.translation().y }));
}

/** Streams into one space further apart than this (m) are drawn apart; the most drawn into one space. */
const APART = 5, MOST = 8;
const WEIR_SHARE = 0.35, CD = 0.6;

export function floodFlows(f: FloodingSystem, levels: readonly Level[], sea: (c: number, x: number, y: number, z: number) => number = () => 0): Inlet[] {
  const out: Inlet[] = [], per = new Int16Array(f.comps.length);
  const at = (c: number) => levels[Math.min(f.segOf?.[c] ?? 0, levels.length - 1)];
  const height = (c: number, x: number, y: number, z: number) => { const l = at(c); return l.up.x * x + l.up.y * y + l.up.z * z + l.y; };
  const inside = (c: number, w: number) => (f.state[c].volume > 1e-6 ? Math.max(0, f.state[c].sol.level - w) : 0);
  const add = (into: number, from: number, kind: Inlet['kind'], x: number, y: number, z: number, nx: number, ny: number, nz: number, q: number, speed: number, width: number) => {
    if (q < 1e-4) return;
    for (const o of out) {
      if (o.into !== into || o.from !== from || o.kind !== kind) continue;
      if (per[into] < MOST && Math.abs(o.x - x) + Math.abs(o.y - y) + Math.abs(o.z - z) > APART) continue;
      const a = q / (o.q + q);
      o.x += (x - o.x) * a; o.y += (y - o.y) * a; o.z += (z - o.z) * a; o.speed += (speed - o.speed) * a;
      o.q += q; o.width = Math.max(o.width, width);
      return;
    }
    per[into]++;
    out.push({ into, from, kind, x, y, z, nx, ny, nz, q, speed, width, landX: x, landZ: z, fall: 0 });
  };

  for (const o of f.openings) {
    if (!o.open || o.area <= 0 || (o.kind === 'scuttle' && f.damageTime === null)) continue;
    const c = o.compartment, { x, y, z } = o.pos, w = height(c, x, y, z);
    if (f.state[c].volume >= f.comps[c].capacity * 0.999) continue;
    const head = Math.max(0, sea(c, x, y, z) - w);
    const dh = (!head && o.kind === 'deck' && f.wash ? f.wash.depth(f.wash.center(x)) : head) - inside(c, w);
    if (dh <= 0.002) continue;
    const v = Math.sqrt(2 * G * dh);
    // In from the side it is in; up through the bottom, down through a deck.
    const side = o.kind !== 'deck' && Math.abs(z) > 1.5, flat = !side || (y < 1.6 && Math.abs(z) < 11);
    add(c, -1, 'sea', x, y, z, 0, flat ? (o.kind === 'deck' ? -1 : 1) : 0, flat ? 0 : -Math.sign(z), o.cd * o.area * v, v, Math.sqrt(o.area));
  }

  const joined = (a: number, b: number) => !f.segOf || f.segOf[a] === f.segOf[b];
  for (let k = 0; k < f.bulkheads.length; k++) {
    if (!joined(k, k + 1)) continue;
    const b = f.bulkheads[k];
    let low = Infinity, lowZ = 0;
    for (const z of [0, -b.halfBreadthAtTop, b.halfBreadthAtTop]) { const h = height(k, b.x, b.topY, z); if (h < low - 1e-6) { low = h; lowZ = z; } }
    const a = inside(k, low), fwd = inside(k + 1, low), head = Math.max(a, fwd);
    if (head <= 0.003 || Math.abs(a - fwd) < 0.003) continue;
    const from = a > fwd ? k : k + 1, into = a > fwd ? k + 1 : k;
    if (f.state[into].volume >= f.comps[into].capacity * 0.999) continue;
    const width = 2 * b.halfBreadthAtTop * WEIR_SHARE;
    let q = (2 / 3) * CD * width * Math.sqrt(2 * G) * head ** 1.5;
    const back = Math.min(a, fwd);
    if (back > 0) q *= Math.pow(Math.max(0, 1 - (back / head) ** 1.5), 0.385);
    add(into, from, 'weir', b.x, b.topY, lowZ * 0.5, into > from ? 1 : -1, 0, 0, q, Math.sqrt(G * head), width);
  }
  for (const d of f.doors) {
    if (!d.open || !joined(d.aft, d.fwd)) continue;
    const { x, y, z } = d.pos, w = height(d.aft, x, y, z), a = inside(d.aft, w), b = inside(d.fwd, w), dh = Math.abs(a - b);
    if (dh < 0.003) continue;
    const into = a > b ? d.fwd : d.aft, from = a > b ? d.aft : d.fwd, v = Math.sqrt(2 * G * dh);
    add(into, from, 'door', x, y, z, into > from ? 1 : -1, 0, 0, CD * d.area * v, v, Math.sqrt(d.area));
  }
  f.state.forEach((s, c) => {
    if (s.source <= 0 || s.volume >= f.comps[c].capacity * 0.999) return;
    const g = f.comps[c], x = (g.xAft + g.xFwd) / 2;
    add(c, -1, 'tool', x, g.floorY(x) + 4, 0, 0, -1, 0, s.source, 3, 1);
  });

  // Where each comes down: thrown, under gravity as it lies in the ship.
  for (const o of out) {
    const g = f.comps[o.into], l = at(o.into), w = height(o.into, o.x, o.y, o.z), s = f.state[o.into];
    const floor = height(o.into, o.x, g.floorY(Math.min(g.xFwd, Math.max(g.xAft, o.x))), o.z);
    o.fall = Math.max(0, w - (s.volume > 1e-6 ? Math.max(s.sol.level, floor) : floor));
    const t = Math.min(2.5, Math.sqrt((2 * o.fall) / G)), v = Math.min(o.speed, 14);
    const x = o.x + o.nx * v * t - 0.5 * G * l.up.x * t * t, z = o.z + o.nz * v * t - 0.5 * G * l.up.z * t * t;
    o.landX = Math.min(g.xFwd, Math.max(g.xAft, x));
    o.landZ = o.z < 0 ? Math.min(Math.max(z, o.z), 9) : o.z > 0 ? Math.max(Math.min(z, o.z), -9) : z;
  }
  return out;
}
