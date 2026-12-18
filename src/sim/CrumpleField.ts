import type { Vec3 } from '../core/math';

/**
 * How far every part of the ship has been pushed out of shape (plastic crushing): one displacement field
 * over her whole volume, in the ship's frame. It is the single place that knows about crumpling. Whatever
 * drives it (seabed strikes now; ramming, or a full soft-body solver, later) writes to these nodes, and
 * everything drawn in the ship's frame follows: plating, decks, houses, rails, cabins (render/ship/ShipBend.ts).
 *
 * A lattice rather than soft-body vertices, so plating and what stands on it cannot come apart, and the cost
 * does not depend on how detailed the ship is.
 */
export const CRUMPLE = { x0: -24, y0: -4, z0: -20, dx: 4, dy: 4, dz: 5, nx: 76, ny: 16, nz: 9 } as const;

/**
 * Mean force to crush her, N. Calibrated to the estimate of her designers' man at the British inquiry:
 * driven head-on into ice at full speed (≈ 3.5 GJ) she would have crushed some 80–100 ft of bow.
 */
export const CRUSH_FORCE = 1.3e8;
/** No part is pushed further than this (m). */
const MAX_PUSH = 45;

export interface Crush {
  /** Where, and the direction she was pushed in (unit vector into the ship), ship frame. */
  x: number; y: number; z: number; dx: number; dy: number; dz: number;
  /** How far the point of contact went in (m), and how wide the contact is (radius, m). */
  depth: number; radius: number;
  /** For a push given bit by bit: how deep it will go in all (the shape of the dent follows from that). */
  reach?: number;
  /** How far behind the contact the structure is pushed along, less and less (m; 2.3 × the depth and 4 m more, if not given). */
  back?: number;
  /**
   * Pressed flat against something (the ground): everything of her that is past the surface it stands at, `depth` beyond
   * the point of contact along the push, is laid on that surface, and nothing behind it moves. However often it is given,
   * nothing is pushed through her.
   */
  flat?: boolean;
  /** Bent, not crushed: it is moved and keeps its plating smooth, and as strong. */
  bend?: boolean;
  /**
   * The piece of her it was done to, by the ship-frame x it was built over: the field is the whole ship's, and a blow to one
   * piece of a broken hull must not reach into the next.
   */
  xa?: number; xb?: number;
}

/** How deep a blow of `energy` J goes in over a contact `length` m long (a whole bottom resists more than a stem). */
export const crushDepth = (energy: number, length: number) => energy / (CRUSH_FORCE * (1 + length / 12));

export class CrumpleField {
  /** x, y, z displacement (m) and how buckled it is (0 … 1) for each node; x runs fastest, then y, then z. */
  readonly data = new Float32Array(CRUMPLE.nx * CRUMPLE.ny * CRUMPLE.nz * 4);
  /** Counts changes; 0 only while she is as built. */
  version = 0;
  get crumpled() { return this.any; }
  private any = false;

  /** The nodes that have moved, to the centimetre: which, and their four values (for a saved voyage). */
  save(): { at: number[]; by: number[] } {
    const at: number[] = [], by: number[] = [], d = this.data;
    if (this.any) for (let o = 0; o < d.length; o += 4) {
      if (Math.abs(d[o]) + Math.abs(d[o + 1]) + Math.abs(d[o + 2]) + d[o + 3] < 0.005) continue;
      at.push(o);
      for (let k = 0; k < 4; k++) by.push(Math.round(d[o + k] * 100) / 100);
    }
    return { at, by };
  }
  load(s: { at: number[]; by: number[] }) {
    this.data.fill(0);
    s.at.forEach((o, i) => { for (let k = 0; k < 4; k++) this.data[o + k] = s.by[i * 4 + k]; });
    this.any = s.at.length > 0;
    this.version++;
  }
  reset() { if (!this.any) return; this.data.fill(0); this.any = false; this.version++; }

  /**
   * Push her in at a point. Everything at the contact goes in by `depth`; behind it the structure concertinas,
   * less and less, over a little more than twice that length. The slope stays below 1, so nothing folds
   * through itself however hard she is hit.
   */
  crush(c: Crush) {
    if (!(c.depth > 1e-4)) return;
    const g = CRUMPLE, d = this.data, D = Math.min(c.depth, MAX_PUSH), all = Math.max(D, Math.min(c.reach ?? 0, MAX_PUSH)), back = c.back ?? 2.3 * all + 4, wide = Math.max(c.radius, 4) + 0.8 * all;
    // (Up to the lattice node either side of the piece's ends, which the drawing of its end reads.)
    const lo = (c.xa ?? -Infinity) - g.dx, hi = (c.xb ?? Infinity) + g.dx;
    let i = 0;
    for (let k = 0; k < g.nz; k++) for (let j = 0; j < g.ny; j++) for (let n = 0; n < g.nx; n++, i += 4) {
      const bx = g.x0 + n * g.dx;
      if (bx < lo || bx > hi) continue;
      // From where the node is now, so a second blow goes on from what the first one left.
      const rx = g.x0 + n * g.dx + d[i] - c.x, ry = g.y0 + j * g.dy + d[i + 1] - c.y, rz = g.z0 + k * g.dz + d[i + 2] - c.z;
      const s = rx * c.dx + ry * c.dy + rz * c.dz;
      if (c.flat) {
        if (s >= D) continue;
        const ax = rx - s * c.dx, ay = ry - s * c.dy, az = rz - s * c.dz, r = Math.max(c.radius, 4), side = Math.exp(-(ax * ax + ay * ay + az * az) / (r * r));
        if (side < 0.01) continue;
        const u = (D - s) * side;
        let x = d[i] + c.dx * u, y = d[i + 1] + c.dy * u, z = d[i + 2] + c.dz * u;
        const len = Math.hypot(x, y, z);
        if (len > MAX_PUSH) { const f = MAX_PUSH / len; x *= f; y *= f; z *= f; }
        d[i] = x; d[i + 1] = y; d[i + 2] = z;
        d[i + 3] = Math.min(1, d[i + 3] + Math.min(1, u / 3));
        continue;
      }
      if (s >= back) continue;
      const t = 1 - Math.max(0, s) / back;
      const ax = rx - s * c.dx, ay = ry - s * c.dy, az = rz - s * c.dz, side = Math.exp(-(ax * ax + ay * ay + az * az) / (wide * wide));
      if (side < 0.01) continue;
      const u = D * t * t * side;
      let x = d[i] + c.dx * u, y = d[i + 1] + c.dy * u, z = d[i + 2] + c.dz * u;
      const len = Math.hypot(x, y, z);
      if (len > MAX_PUSH) { const f = MAX_PUSH / len; x *= f; y *= f; z *= f; }
      d[i] = x; d[i + 1] = y; d[i + 2] = z;
      if (!c.bend) d[i + 3] = Math.min(1, d[i + 3] + Math.min(1, D / 3) * t * side);
    }
    this.any = true;
    this.version++;
  }

  /** Along which stretch of her (built x) anything has been moved or buckled, and the furthest any of it went fore or aft. */
  extent(): { from: number; to: number; shift: number } {
    const g = CRUMPLE, d = this.data;
    let from = Infinity, to = -Infinity, shift = 0;
    for (let k = 0; k < g.ny * g.nz; k++) {
      for (let n = 0; n < g.nx; n++) {
        const o = (k * g.nx + n) * 4;
        if (Math.abs(d[o]) + Math.abs(d[o + 1]) + Math.abs(d[o + 2]) + d[o + 3] < 0.01) continue;
        if (n < from) from = n;
        if (n > to) to = n;
        shift = Math.max(shift, Math.abs(d[o]) + 0.15);
      }
    }
    return { from: g.x0 + (from - 1) * g.dx, to: g.x0 + (to + 1) * g.dx, shift };
  }

  /** How buckled her structure is across the section built at x (0 … 1: the most of any part of it). */
  buckledAt(x: number): number {
    if (!this.any) return 0;
    const g = CRUMPLE, n = Math.round((x - g.x0) / g.dx);
    if (n < 0 || n >= g.nx) return 0;
    let most = 0;
    for (let k = 0; k < g.nz; k++) for (let j = 0; j < g.ny; j++) most = Math.max(most, this.data[((k * g.ny + j) * g.nx + n) * 4 + 3]);
    return most;
  }

  /** Displacement of the material built at p with the folds it is drawn with (ShipBend's `pushed`: keep them the same). */
  folded(p: Vec3, out: Vec3): Vec3 {
    this.at(p, out);
    const a = this.buckle;
    if (a) {
      out.x += 0.15 * a * Math.sin(p.y * 1.3 + p.z); out.y += 0.1 * a * Math.sin(p.x * 1.1 + p.z * 0.8); out.z += 0.5 * a * Math.sin(p.x * 1.6 + p.y * 0.7);
    }
    return out;
  }
  /** How buckled it is at the point `at` last looked at. */
  private buckle = 0;

  /** Displacement (m) of the material built at p, with linear interpolation as the shaders do it. */
  at(p: Vec3, out: Vec3): Vec3 {
    out.x = out.y = out.z = this.buckle = 0;
    if (!this.any) return out;
    const g = CRUMPLE, c = (v: number, n: number) => Math.min(Math.max(v, 0), n - 1.000001);
    const fx = c((p.x - g.x0) / g.dx, g.nx), fy = c((p.y - g.y0) / g.dy, g.ny), fz = c((p.z - g.z0) / g.dz, g.nz);
    const ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz), tx = fx - ix, ty = fy - iy, tz = fz - iz;
    for (let k = 0; k < 2; k++) for (let j = 0; j < 2; j++) for (let n = 0; n < 2; n++) {
      const w = (n ? tx : 1 - tx) * (j ? ty : 1 - ty) * (k ? tz : 1 - tz), o = (((iz + k) * g.ny + iy + j) * g.nx + ix + n) * 4;
      out.x += this.data[o] * w; out.y += this.data[o + 1] * w; out.z += this.data[o + 2] * w; this.buckle += this.data[o + 3] * w;
    }
    return out;
  }
}
