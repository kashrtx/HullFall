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

export function floodFlows(f: FloodingSystem, levels: readonly Level[]): Inlet[] {
  const out: Inlet[] = [], per = new Int16Array(f.comps.length);
  const at = (c: number) => levels[Math.min(f.segOf?.[c] ?? 0, levels.length - 1)];
  const height = (c: number, x: number, y: number, z: number) => { const l = at(c); return l.up.x * x + l.up.y * y + l.up.z * z + l.y; };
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

  for (const o of f.flows) {
    if (f.state[o.into].volume <= 0) continue;
    const nx = o.from < 0 ? 0 : Math.sign(o.into - o.from);
    const nz = o.kind === 'sea' && !o.vertical ? -Math.sign(o.z) : 0;
    add(o.into, o.from, o.kind, o.x, o.y, o.z, nx, o.vertical, nz, o.q, o.speed, o.width);
  }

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
