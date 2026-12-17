import { clamp, lerp, rng, smoothstep } from '../core/math';

/**
 * The shape of the sea floor and the land, as one function of map position. The physics worker, the drawing and
 * the tools all ask this same function (no three.js here), so what she strikes is what you see. It depends on the
 * settings alone: the same seed is the same place, every visit.
 */
export type TerrainKind = 'flat' | 'dunes' | 'hills' | 'ridges' | 'canyon' | 'seamounts';
export type LandKind = 'off' | 'islands' | 'coast' | 'strait';

export interface TerrainSettings {
  kind: TerrainKind;
  /** Height of the relief, 0 … 1 (1: hills 60 % as high as the water is deep, up to 350 m). */
  relief: number;
  /** Smooth 0 … 1 rugged: how much of the relief is rock edges and crags. */
  roughness: number;
  /** How strongly the detail persists from each scale to the next smaller one, 0 … 1. */
  detail: number;
  /** Size of the hills (m). */
  scale: number;
  land: LandKind;
  /** Where the land lies from where she starts (° clockwise from dead ahead), and how far off (m). */
  landBearing: number;
  landDistance: number;
  /** Height of the tops inland (m). */
  landHeight: number;
  seed: number;
}

export const DEFAULT_TERRAIN: TerrainSettings = {
  kind: 'hills', relief: 0.45, roughness: 0.45, detail: 0.5, scale: 900,
  land: 'islands', landBearing: 40, landDistance: 2200, landHeight: 180, seed: 1912,
};
export const FLAT_TERRAIN: TerrainSettings = { ...DEFAULT_TERRAIN, kind: 'flat', land: 'off' };

/** Within this far of where she starts nothing rises near her keel (m). */
const HARBOUR = 450;
/** Side of the squares the endless islands lie in (m). */
const SQUARE = 4200;
interface Island { x: number; z: number; r: number; h: number }
/** Her draught and something to spare: hills stay below this unless they are land (m). */
const CLEAR = 15;

// ---------- Noise: gradients on a lattice of permuted hashes ----------
const GX = Float64Array.from({ length: 256 }, (_, i) => Math.cos((i / 256) * Math.PI * 2 * 7));
const GY = Float64Array.from({ length: 256 }, (_, i) => Math.sin((i / 256) * Math.PI * 2 * 7));

class Noise {
  private readonly p = new Uint8Array(512);
  constructor(seed: number) {
    const r = rng(seed), a = Array.from({ length: 256 }, (_, i) => i);
    for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    for (let i = 0; i < 512; i++) this.p[i] = a[i & 255];
  }
  /** Gradient noise, about −1 … 1. */
  at(x: number, y: number): number {
    const p = this.p, xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, X = xi & 255, Y = yi & 255;
    const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10), v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const a = p[X] + Y, b = p[X + 1] + Y, h00 = p[a], h10 = p[b], h01 = p[a + 1], h11 = p[b + 1];
    const n00 = GX[h00] * fx + GY[h00] * fy, n10 = GX[h10] * (fx - 1) + GY[h10] * fy;
    const n01 = GX[h01] * fx + GY[h01] * (fy - 1), n11 = GX[h11] * (fx - 1) + GY[h11] * (fy - 1);
    return 1.5 * (n00 + (n10 - n00) * u + (n01 - n00 + (n11 - n10 - n01 + n00) * u) * v);
  }
}

interface Island { x: number; z: number; r: number; h: number }

/** Local +z points inland, +x along the quay. All dimensions in metres. */
export interface Port { x: number; z: number; nx: number; nz: number; seed: number }
export const MOLES = [-252, 252];
export const quayHeight = (z: number) => 4 + Math.max(0, z - 60) * 0.065;

export class Terrain {
  readonly ports: Port[] = [];
  readonly s: TerrainSettings;
  readonly flat: boolean;
  private readonly n: Noise;
  private readonly islands: Island[] = [];
  private readonly bx: number; private readonly bz: number;
  /** No ground is higher than this (m). */
  readonly top: number;

  /** @param depth of the sea floor the relief stands on (m) */
  constructor(settings: TerrainSettings, readonly depth: number) {
    const s = (this.s = { ...settings });
    this.flat = s.kind === 'flat' && s.land === 'off';
    this.n = new Noise(s.seed * 7 + 3);
    const a = (s.landBearing * Math.PI) / 180;
    this.bx = Math.cos(a); this.bz = Math.sin(a);
    if (s.land === 'islands') {
      // One island where asked for, others scattered about it and on round.
      const r = rng(s.seed * 13 + 5), first = 420 + 260 * r();
      this.islands.push({ x: this.bx * (s.landDistance + first), z: this.bz * (s.landDistance + first), r: first, h: 1 });
      for (let i = 0; i < 40 && this.islands.length < 13; i++) {
        const ang = a + (r() - 0.5) * 5.2, d = s.landDistance * (1 + 2.6 * r()) + 500, R = 130 + 620 * r() ** 2;
        const x = Math.cos(ang) * d, z = Math.sin(ang) * d;
        // Room for her to pass between any two.
        if (this.islands.some((o) => Math.hypot(o.x - x, o.z - z) < o.r + R + 450)) continue;
        this.islands.push({ x, z, r: R, h: clamp(R / 520, 0.3, 1) * (0.7 + 0.5 * r()) });
      }
    }
    this.outer = s.land === 'islands' ? 3.6 * s.landDistance + 1600 : 5000;
    this.top = s.land === 'off' ? -CLEAR : s.landHeight * 1.7 + 20;

    // Follow the actual coastline from a point on land out towards the
    // channel. Keep the harbour works outside the protected starting water.
    const port = (x: number, z: number, nx: number, nz: number) => {
      let d = 0;
      while (d < 3000 && this.inland(x - nx*d, z - nz*d).d > 0) d += 10;
      if (!d || d >= 3000) return;
      x -= nx*d; z -= nz*d;
      const move = Math.max(0, 1050 - (x*nx + z*nz));
      if (s.land !== 'strait') { x += nx*move; z += nz*move; }
      if (Math.hypot(x,z) < 1000 || this.ports.some(p => Math.hypot(p.x-x,p.z-z) < 1300)) return;
      this.ports.push({ x, z, nx, nz, seed: s.seed + 7937 * this.ports.length });
    };
    const { bx, bz } = this;
    if (s.land === 'islands') {
      for (const i of this.islands) {
        if (i.r < 415 || this.ports.length >= 4) continue;
        const r = Math.hypot(i.x, i.z);
        port(i.x, i.z, i.x/r, i.z/r);
      }
    } else if (s.land === 'coast') {
      const d = s.landDistance + 1450;
      for (const a of [0, -4600, 4300, 9500]) port(bx*d-bz*a, bz*d+bx*a, bx, bz);
    } else if (s.land === 'strait') {
      for (const a of [1650, -2150, 5900, -6700]) {
        const side = Math.sign(a), d = side * (s.landDistance/2 + 850);
        port(bx*a-bz*d, bz*a+bx*d, -bz*side, bx*side);
      }
    }
  }

  /** How high the hills of the sea floor may stand over it (m). */
  get amplitude() { return this.s.kind === 'flat' ? 0 : this.s.relief * Math.min(0.6 * this.depth, 350); }

  /** Squares of open sea further out, each with an island or none: there is no end to them. Found as they are asked for. */
  private readonly squares = new Map<number, Island | null>();
  private square(i: number, j: number): Island | null {
    const key = (i + 32768) * 65536 + j + 32768;
    let o = this.squares.get(key);
    if (o !== undefined) return o;
    const r = rng((i * 73856093) ^ (j * 19349663) ^ (this.s.seed * 83492791)), thick = 0.5 + 0.5 * this.n.at(i * 0.37 + 11.3, j * 0.37 + 4.7);
    o = null;
    // Islands come in groups, with emptier water between.
    if (r() < 0.25 + 0.6 * thick) {
      const R = 140 + 960 * r() ** 2.2, room = SQUARE - 2 * (R + 260), x = i * SQUARE + R + 260 + room * r(), z = j * SQUARE + R + 260 + room * r();
      if (Math.hypot(x, z) > this.outer + R) o = { x, z, r: R, h: clamp(R / 520, 0.3, 1.1) * (0.65 + 0.6 * r()) };
    }
    if (this.squares.size > 4000) this.squares.clear();
    this.squares.set(key, o);
    return o;
  }
  private readonly outer: number;

  /** Detail at ever smaller scales: rounded (0) or crested (1). About −1 … 1. */
  private fractal(x: number, z: number, octaves: number, gain: number, crest: number): number {
    let v = 0, a = 1, sum = 0;
    for (let i = 0; i < octaves; i++) {
      const n = this.n.at(x, z);
      v += a * (crest > 0 ? lerp(n, 1 - 2.4 * Math.abs(n), crest) : n);
      sum += a;
      a *= gain;
      const t = x * 1.62 - z * 1.22 + 17.3; z = x * 1.22 + z * 1.62 - 9.1; x = t;   // turned and doubled: no lattice shows
    }
    return v / sum;
  }

  /** Relief over the plain, 0 … 1 and a little below 0. */
  private reliefAt(x: number, z: number): number {
    const s = this.s, k = 1 / s.scale, rough = s.roughness, gain = 0.28 + 0.36 * s.detail, oct = 7;
    // Bent by a broad swirl, so nothing runs straight.
    const wx = x * k + 0.35 * this.n.at(x * k * 0.6 + 31, z * k * 0.6), wz = z * k + 0.35 * this.n.at(x * k * 0.6, z * k * 0.6 + 57);
    const crags = () => 0.22 * rough * rough * this.fractal(x * 0.011, z * 0.011, 4, gain, 0.8) * Math.min(1, 70 / Math.max(20, this.amplitude));
    switch (s.kind) {
      case 'dunes': {
        // Sand waves: long crests across the current, steep on the lee side.
        const q = (x * 0.94 + z * 0.34) * k * 3.2 + 1.3 * this.n.at(x * k * 0.7, z * k * 0.7), f = q - Math.floor(q);
        const wave = f < 0.72 ? smoothstep(0, 0.72, f) : 1 - smoothstep(0.72, 1, f);
        return 0.22 * wave * (0.6 + 0.4 * this.n.at(x * k * 0.4 + 9, z * k * 0.4)) + 0.2 * (this.fractal(wx * 0.5, wz * 0.5, 3, 0.4, 0) + 0.5) + 0.25 * crags();
      }
      case 'hills': return 0.5 + 0.62 * this.fractal(wx, wz, oct, gain * (0.65 + 0.35 * rough), 0.35 * rough) + crags();
      case 'ridges': {
        const r = this.fractal(wx * 0.8, wz * 0.8, oct, gain, 0.55 + 0.45 * rough);
        return clamp(0.42 + 0.6 * r, -0.2, 1.1) + crags();
      }
      case 'canyon': {
        // A plateau cut by a winding gorge (it passes under where she starts) and its side gullies.
        const c = Math.abs(z * k + 0.55 * this.n.at(x * k * 0.55, 3.7) + 0.12 * this.n.at(x * k * 2.1, 8.2));
        const wall = smoothstep(0.1, 0.1 + lerp(0.55, 0.16, rough), c + 0.07 * this.fractal(x * k * 3, z * k * 3, 4, gain, 0.4));
        const gully = 1 - smoothstep(0, 0.22, Math.abs(this.n.at(wx * 1.4 + 40, wz * 1.4)));
        return wall * (0.86 - 0.38 * gully) + 0.12 * this.fractal(wx * 1.5, wz * 1.5, 5, gain, rough) + crags();
      }
      case 'seamounts': {
        // Old volcanoes standing singly on a plain: one to a square of the map.
        let h = 0.05 + 0.07 * this.fractal(wx * 1.6, wz * 1.6, 5, gain, rough);
        const cell = 1.5, cx = Math.floor(x * k / cell), cz = Math.floor(z * k / cell);
        for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
          const hx = this.n.at((cx + i) * 7.31 + 0.5, (cz + j) * 3.17 + 0.5), hz = this.n.at((cx + i) * 2.71 + 80.5, (cz + j) * 9.53 + 0.5);
          const dx = x * k - (cx + i + 0.5 + 0.45 * hx) * cell, dz = z * k - (cz + j + 0.5 + 0.45 * hz) * cell;
          const R = 0.5 + 0.22 * hz, ang = Math.atan2(dz, dx), d = Math.hypot(dx, dz) / (R * (1 + 0.16 * Math.sin(ang * 5 + hx * 20) + 0.1 * Math.sin(ang * 9 + hz * 30)));
          if (d < 1) h = Math.max(h, h * d + (0.7 + 0.35 * hx) * (1 - d) ** lerp(1.15, 1.6, rough) * (1 - 0.35 * smoothstep(0.12, 0, d)));
        }
        return h + crags();
      }
      default: return 0;
    }
  }

  /** Metres inland (+) or off the shore (−), and how high the land is there against the settings. */
  private inland(x: number, z: number): { d: number; h: number } {
    const s = this.s, wob = (f: number) => this.fractal(x / f, z / f, 4, 0.5, 0);
    let d = -1e9, h = 1;
    const isle = (i: Island) => {
      const e = i.r - Math.hypot(x - i.x, z - i.z);
      if (e < -5000 || e + 0.8 * i.r < d) return;
      const e2 = e + 0.75 * i.r * wob(Math.max(260, i.r * 1.1));
      if (e2 > d) { d = e2; h = i.h; }
    };
    if (s.land !== 'strait' && Math.hypot(x, z) > this.outer - SQUARE) {
      const i = Math.floor(x / SQUARE), j = Math.floor(z / SQUARE);
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const o = this.square(i + a, j + b); if (o) isle(o); }
    }
    if (s.land === 'islands') {
      for (const i of this.islands) isle(i);
      return { d, h };
    }
    const along = -x * this.bz + z * this.bx, off = x * this.bx + z * this.bz;
    const bays = 900 * this.n.at(along / 2600, 5.5) + 260 * wob(700);
    if (s.land === 'coast') { const c = off - s.landDistance - Math.max(bays, -0.6 * s.landDistance); return c > d ? { d: c, h: 1 } : { d, h }; }
    // A strait: land on both hands, running the way the bearing points.
    const bank = Math.abs(along) - Math.max(350, 0.5 * s.landDistance);
    return { d: bank + 0.45 * Math.max(bays, -600), h: 1 };
  }

  /** Height of the ground at a map position (m; the sea's mean level is 0). */
  height(x: number, z: number): number {
    const s = this.s, D = this.depth, A = this.amplitude;
    let h = -D;
    const home = Math.hypot(x, z);
    if (A > 0) {
      h += A * this.reliefAt(x, z);
      // Never so high that she would run on it unawares (the tops are planed off, softly).
      const lid = -CLEAR - Math.min(12, 0.2 * D), over = h - (lid - 12);
      if (over > 0) h = lid - 12 + 12 * (1 - Math.exp(-over / 12));
    }
    if (s.land !== 'off') {
      const { d, h: high } = this.inland(x, z), H = s.landHeight * high;
      // Down from the shore: a shelf, then the slope to the bottom, as long as there is room for.
      const run = clamp(5 * D, 350, clamp(0.8 * s.landDistance, 350, 3400));
      let l: number;
      if (d <= 0) {
        const q = -d / run;
        if (q < 1) {
          const shelf = Math.min(18, 0.4 * D), t = smoothstep(0.1, 1, q);
          l = -shelf * Math.min(1, q / 0.12) - (D - shelf) * t;
          l += Math.min(1, q * 6) * (1 - t) * Math.min(14, 0.2 * D) * (0.3 + s.roughness) * this.fractal(x / 190, z / 190, 5, 0.5, 0.5);
          h = l + Math.max(0, h + D) * t;
        }
      } else {
        // Beach, then cliffs or slopes by how rugged it is, then hills.
        const rise = smoothstep(0, lerp(620, 260, s.roughness), d), beach = Math.min(3, d * 0.09);
        const hills = 0.5 + 0.75 * this.fractal(x / 620, z / 620, 7, 0.34 + 0.22 * s.detail, 0.25 + 0.5 * s.roughness);
        const cliff = smoothstep(0.1, 0.55, this.n.at(x / 480 + 70, z / 480) + s.roughness - 0.4);
        l = beach + H * rise * Math.max(0.06, hills) + cliff * Math.min(32, 0.3 * H) * smoothstep(8, 34, d);
        h = Math.max(l, 0.3 * Math.min(1, d / 4));
      }
    }
    // Grade the waterfront and dredge the basin. Solid stone moles are
    // part of the same collision grid as the coast, including in the worker.
    for (const p of this.ports) {
      const dx = x-p.x, dz = z-p.z;
      if (Math.abs(dx) > 680 || Math.abs(dz) > 680) continue;
      const u = Math.abs(dx*p.nz - dz*p.nx), v = dx*p.nx + dz*p.nz;
      const edge = Math.max(u-304, v-250, -v-235);
      if (edge >= 150) continue;
      const wall = Math.max(v, Math.min(16 - Math.abs(u-252), v+175));
      const grade = lerp(-19, quayHeight(v), smoothstep(-9, 5, wall));
      h = lerp(grade, h, smoothstep(0, 150, edge));
    }
    // Where she starts there is always water under her.
    if (home < 2 * HARBOUR) {
      const keep = -Math.min(0.75 * D, Math.max(26, 0.3 * D)), t = smoothstep(2 * HARBOUR, HARBOUR, home);
      if (h > keep) h = lerp(h, keep, t);
    }
    return h;
  }
}

// ---------- The ground as laid out: triangles of 10 m ----------
/** Spacing of the ground's grid (m), and points along a side of one tile of it. */
export const CELL = 10, TILE = 32;

/**
 * The ground in world coordinates, about a floating origin, as the triangles the hull rests on. Heights are worked
 * out a tile at a time, when first asked for.
 */
export class Ground {
  terrain: Terrain;
  private tiles = new Map<string, Float32Array>();
  private last: { i: number; j: number; t: Float32Array } | null = null;
  /** Counts changes of shape. */
  version = 0;
  constructor(settings: TerrainSettings, depth: number, readonly origin: { x: number; z: number } = { x: 0, z: 0 }) { this.terrain = new Terrain(settings, depth); }

  private given: TerrainSettings | null = null;
  set(settings: TerrainSettings, depth: number): boolean {
    if (depth === this.terrain.depth && (settings === this.given || JSON.stringify(settings) === JSON.stringify(this.terrain.s))) { this.given = settings; return false; }
    this.given = settings;
    this.terrain = new Terrain(settings, depth);
    this.tiles.clear(); this.last = null; this.version++;
    return true;
  }
  get flat() { return this.terrain.flat; }

  private tile(i: number, j: number): Float32Array {
    if (this.last && this.last.i === i && this.last.j === j) return this.last.t;
    const key = `${i},${j}`;
    let t = this.tiles.get(key);
    if (!t) {
      if (this.tiles.size > 900) for (const k of this.tiles.keys()) { this.tiles.delete(k); if (this.tiles.size < 600) break; }
      const n = TILE + 1;
      t = new Float32Array(n * n);
      for (let b = 0; b < n; b++) for (let a = 0; a < n; a++) t[b * n + a] = this.terrain.height((i * TILE + a) * CELL, (j * TILE + b) * CELL);
      this.tiles.set(key, t);
    }
    this.last = { i, j, t };
    return t;
  }

  /** Height at a grid point of the map (whole cells). */
  node(a: number, b: number): number {
    const i = Math.floor(a / TILE), j = Math.floor(b / TILE);
    return this.tile(i, j)[(b - j * TILE) * (TILE + 1) + a - i * TILE];
  }

  /** Height of the ground at a world position, on the triangles. */
  at(x: number, z: number): number {
    if (this.terrain.flat) return -this.terrain.depth;
    const gx = (x + this.origin.x) / CELL, gz = (z + this.origin.z) / CELL, a = Math.floor(gx), b = Math.floor(gz), u = gx - a, v = gz - b;
    const i = Math.floor(a / TILE), j = Math.floor(b / TILE), t = this.tile(i, j), n = TILE + 1, o = (b - j * TILE) * n + a - i * TILE;
    const h00 = t[o], h10 = t[o + 1], h01 = t[o + n], h11 = t[o + n + 1];
    // Split from (1, 0) to (0, 1), as drawn.
    return u + v < 1 ? h00 + (h10 - h00) * u + (h01 - h00) * v : h11 + (h01 - h11) * (1 - u) + (h10 - h11) * (1 - v);
  }

  /** Upward normal of the ground there. */
  normal(x: number, z: number, out: { x: number; y: number; z: number }) {
    const e = CELL / 2, sx = (this.at(x + e, z) - this.at(x - e, z)) / CELL, sz = (this.at(x, z + e) - this.at(x, z - e)) / CELL, l = Math.hypot(sx, 1, sz);
    out.x = -sx / l; out.y = 1 / l; out.z = -sz / l;
    return out;
  }
}
