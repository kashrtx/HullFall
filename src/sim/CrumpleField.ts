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

  reset() { if (!this.any) return; this.data.fill(0); this.any = false; this.version++; }

  /**
   * Push her in at a point. Everything at the contact goes in by `depth`; behind it the structure concertinas,
   * less and less, over a little more than twice that length. The slope stays below 1, so nothing folds
   * through itself however hard she is hit.
   */
  crush(c: Crush) {
    if (!(c.depth > 1e-4)) return;
    const g = CRUMPLE, d = this.data, D = Math.min(c.depth, MAX_PUSH), all = Math.max(D, Math.min(c.reach ?? 0, MAX_PUSH)), back = 2.3 * all + 4, wide = Math.max(c.radius, 4) + 0.8 * all;
    let i = 0;
    for (let k = 0; k < g.nz; k++) for (let j = 0; j < g.ny; j++) for (let n = 0; n < g.nx; n++, i += 4) {
      // From where the node is now, so a second blow goes on from what the first one left.
      const rx = g.x0 + n * g.dx + d[i] - c.x, ry = g.y0 + j * g.dy + d[i + 1] - c.y, rz = g.z0 + k * g.dz + d[i + 2] - c.z;
      const s = rx * c.dx + ry * c.dy + rz * c.dz;
      if (s >= back) continue;
      const t = 1 - Math.max(0, s) / back;
      const ax = rx - s * c.dx, ay = ry - s * c.dy, az = rz - s * c.dz, side = Math.exp(-(ax * ax + ay * ay + az * az) / (wide * wide));
      if (side < 0.01) continue;
      const u = D * t * t * side;
      let x = d[i] + c.dx * u, y = d[i + 1] + c.dy * u, z = d[i + 2] + c.dz * u;
      const len = Math.hypot(x, y, z);
      if (len > MAX_PUSH) { const f = MAX_PUSH / len; x *= f; y *= f; z *= f; }
      d[i] = x; d[i + 1] = y; d[i + 2] = z;
      d[i + 3] = Math.min(1, d[i + 3] + Math.min(1, D / 3) * t * side);
    }
    this.any = true;
    this.version++;
  }

  /** Displacement (m) of the material built at p, with linear interpolation as the shaders do it. */
  at(p: Vec3, out: Vec3): Vec3 {
    out.x = out.y = out.z = 0;
    if (!this.any) return out;
    const g = CRUMPLE, c = (v: number, n: number) => Math.min(Math.max(v, 0), n - 1.000001);
    const fx = c((p.x - g.x0) / g.dx, g.nx), fy = c((p.y - g.y0) / g.dy, g.ny), fz = c((p.z - g.z0) / g.dz, g.nz);
    const ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz), tx = fx - ix, ty = fy - iy, tz = fz - iz;
    for (let k = 0; k < 2; k++) for (let j = 0; j < 2; j++) for (let n = 0; n < 2; n++) {
      const w = (n ? tx : 1 - tx) * (j ? ty : 1 - ty) * (k ? tz : 1 - tz), o = (((iz + k) * g.ny + iy + j) * g.nx + ix + n) * 4;
      out.x += this.data[o] * w; out.y += this.data[o + 1] * w; out.z += this.data[o + 2] * w;
    }
    return out;
  }
}
