import { G, clamp, type Vec3 } from '../core/math';
import type { CompartmentGeom } from './Compartments';
import type { Inlet } from './FloodFlows';

/**
 * Where the water lies within each flooded space: columns in her own frame, each pushing on the next by the
 * difference of their surfaces' true heights (the virtual-pipe method of shallow water). So it runs to the low
 * side and the low end, piles up, and surges back as she moves. Columns across follow the hull's breadth.
 *
 * Only where the water is. How much there is in each space is the flooding network's, put right after every
 * step where the water really comes in, so nothing here can move the calibrated sinking.
 */

/** Columns across; entries in a station's table of height against volume. */
const ACROSS = 9, TABLE = 24;
/** Longest step that is stable (s); the most taken in one update. */
const STEP = 0.05, MOST_STEPS = 8;
/** How much fuller (share of a column) than the whole space the stream may heap a column where it lands. */
const HEAP = 0.02;
/** Tilt (up·y) under which a surface over the floor stops meaning anything, and above which it is all of it. */
const TIPPED = 0.5, STANDING = 0.75;

interface Space {
  nx: number;
  x: Float32Array; dx: number;
  /** Of one column at each station. */
  cap: Float32Array;
  /** Height and half-breadth at TABLE + 1 even shares of a station's volume. */
  y: Float32Array; hb: Float32Array;
  vol: Float32Array;
  head: Float32Array; high: Float32Array; half: Float32Array;
  /** Flow (m³/s) across the face fore of, and to starboard of, each column. */
  along: Float32Array; across: Float32Array;
  out: Float32Array; inn: Float32Array;
  total: number;
  awake: boolean;
  /** Water lately gone out again as the sea fell at the hole (m³): as much may come back the way it went, evenly. */
  breath: number;
}

export class FloodSurface {
  readonly across = ACROSS;
  private readonly spaces: Space[];

  constructor(private readonly comps: readonly CompartmentGeom[]) {
    this.spaces = comps.map((c) => build(c));
  }

  stations(c: number): Float32Array { return this.spaces[c].x; }
  volume(c: number): number { return this.spaces[c].total; }

  reset() { for (const s of this.spaces) { for (const a of [s.vol, s.along, s.across]) a.fill(0); s.total = 0; s.awake = false; s.breath = 0; } }

  /**
   * @param want the network's volume in each space (m³)
   * @param up world up in the frame of each space's piece
   * @param inlets where water is coming in (FloodFlows)
   */
  update(dt: number, want: (c: number) => number, up: (c: number) => Vec3, inlets: readonly Inlet[]) {
    if (dt <= 0) return;
    for (let c = 0; c < this.spaces.length; c++) {
      const s = this.spaces[c], v = Math.min(want(c), this.comps[c].capacity);
      if (v < 0.01) {
        if (s.awake) { s.vol.fill(0); s.along.fill(0); s.across.fill(0); s.total = 0; s.awake = false; s.breath = 0; }
        continue;
      }
      const u = up(c);
      // Come upon half full (a repair undone, a jump in time): lay it level.
      if (!s.awake) { s.awake = true; if (v > 40) this.lay(s, v, u); }
      this.match(c, s, v, u, inlets);
      if (u.y < TIPPED || v > 0.998 * this.comps[c].capacity) { s.along.fill(0); s.across.fill(0); continue; }
      const n = Math.min(MOST_STEPS, Math.ceil(dt / STEP)), h = Math.min(STEP, dt / n);
      for (let i = 0; i < n; i++) flow(s, h, u);
    }
  }

  /** Surface height (ship frame) and half-breadth there, of column (station, across). */
  column(c: number, i: number, j: number, out: { y: number; hb: number }) {
    const s = this.spaces[c], cap = s.cap[i], f = cap > 0 ? clamp(s.vol[i * ACROSS + j] / cap, 0, 1) * TABLE : 0;
    const k = Math.min(TABLE - 1, Math.floor(f)), o = i * (TABLE + 1) + k;
    out.y = s.y[o] + (s.y[o + 1] - s.y[o]) * (f - k);
    out.hb = s.hb[o] + (s.hb[o + 1] - s.hb[o]) * (f - k);
  }

  /** How far the columns' surface is to be believed over the level plane (1 wholly). */
  trust(c: number, up: Vec3): number {
    const f = this.spaces[c].total / this.comps[c].capacity;
    return clamp((up.y - TIPPED) / (STANDING - TIPPED), 0, 1) * clamp((0.985 - f) / 0.06, 0, 1);
  }

  /** Put the space's total right: what is missing comes in at the inlets, what is over leaves evenly. */
  private match(c: number, s: Space, want: number, up: Vec3, inlets: readonly Inlet[]) {
    let d = want - s.total;
    if (Math.abs(d) < 1e-4) return;
    if (d < 0) {
      const k = want / Math.max(s.total, 1e-6);
      for (let i = 0; i < s.vol.length; i++) s.vol[i] *= k;
      s.breath = Math.min(s.breath + s.total - want, 0.05 * this.comps[c].capacity);
      s.total = want;
      return;
    }
    // A space level with the sea breathes with every wave. Poured in at the hole each time, that little heaped
    // up there and ran off again without end: a surface that never lay still, worst in the narrow peaks.
    if (s.breath > 0 && s.total > 1e-6) {
      const back = Math.min(d, s.breath), k = (s.total + back) / s.total;
      let sum = 0;
      for (let i = 0; i < s.nx; i++) for (let j = 0; j < ACROSS; j++) { const n = i * ACROSS + j; sum += s.vol[n] = Math.min(s.vol[n] * k, s.cap[i]); }
      s.breath -= back;
      s.total = sum;
      d = want - sum;
      if (d < 1e-4) { s.total = want; return; }
    }
    // All at once (a jump): laid level rather than heaped at the hole.
    if (d > 0.25 * this.comps[c].capacity) { this.lay(s, want, up); return; }
    let q = 0;
    for (const o of inlets) if (o.into === c) q += o.q;
    if (q > 0) {
      // (It is driven in by the sea's head: it can't stand in a pile above the sea it came from.)
      const all = d, brim = want / this.comps[c].capacity + HEAP;
      for (const o of inlets) {
        if (o.into !== c) continue;
        const i = clamp(Math.round((o.landX - s.x[0]) / s.dx), 0, s.nx - 1), hb = Math.max(1, s.hb[i * (TABLE + 1) + 3]);
        d -= this.pour(s, i, clamp(Math.floor(((o.landZ / hb + 1) / 2) * ACROSS), 0, ACROSS - 1), (all * o.q) / q, brim);
      }
    }
    // What found no room there, or had no hole to come by: spread over what is free.
    if (d > 1e-5) {
      let free = 0;
      for (let i = 0; i < s.nx; i++) for (let j = 0; j < ACROSS; j++) free += Math.max(0, s.cap[i] - s.vol[i * ACROSS + j]);
      const share = free > 0 ? Math.min(1, d / free) : 0;
      for (let i = 0; i < s.nx; i++) for (let j = 0; j < ACROSS; j++) { const k = i * ACROSS + j; s.vol[k] += Math.max(0, s.cap[i] - s.vol[k]) * share; }
    }
    s.total = want;
  }

  private pour(s: Space, i: number, j: number, amount: number, brim: number): number {
    let left = amount;
    for (let r = 0; r <= 1 && left > 0; r++) {
      for (let a = Math.max(0, i - r); a <= Math.min(s.nx - 1, i + r); a++) for (let b = Math.max(0, j - r); b <= Math.min(ACROSS - 1, j + r); b++) {
        const k = a * ACROSS + b, take = Math.min(left, Math.max(0, Math.min(1, brim) * s.cap[a] - s.vol[k]) * 0.5);
        s.vol[k] += take; left -= take;
      }
    }
    return amount - left;
  }

  /** The level surface that holds this much. */
  private lay(s: Space, want: number, up: Vec3) {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < s.nx; i++) {
      const o = i * (TABLE + 1), r = Math.abs(up.z) * 15;
      const a = up.x * s.x[i] + up.y * s.y[o], b = up.x * s.x[i] + up.y * s.y[o + TABLE];
      lo = Math.min(lo, a - r, b - r); hi = Math.max(hi, a + r, b + r);
    }
    for (let it = 0; it < 24; it++) {
      const L = (lo + hi) / 2;
      let sum = 0;
      for (let i = 0; i < s.nx; i++) for (let j = 0; j < ACROSS; j++) {
        const t = ((j + 0.5) / ACROSS) * 2 - 1, o = i * (TABLE + 1);
        let under = 0;
        for (let k = 0; k < TABLE; k++) {
          const a = up.x * s.x[i] + up.y * s.y[o + k] + up.z * t * s.hb[o + k];
          const b = up.x * s.x[i] + up.y * s.y[o + k + 1] + up.z * t * s.hb[o + k + 1];
          under += a <= L && b <= L ? 1 : a >= L && b >= L ? 0 : a < b ? (L - a) / (b - a) : (L - b) / (a - b);
        }
        sum += s.vol[i * ACROSS + j] = (under / TABLE) * s.cap[i];
      }
      if (sum > want) hi = L; else lo = L;
    }
    let sum = 0;
    for (const v of s.vol) sum += v;
    if (sum > 0) for (let i = 0; i < s.vol.length; i++) s.vol[i] *= want / sum;
    s.along.fill(0); s.across.fill(0);
    s.total = want;
    s.breath = 0;
  }
}

function flow(s: Space, dt: number, up: Vec3) {
  const { nx, vol, head, high, half, along, across, out, inn, dx } = s, ux = up.x, uy = up.y, uz = up.z;
  for (let i = 0; i < nx; i++) {
    const cap = s.cap[i], o = i * (TABLE + 1);
    for (let j = 0; j < ACROSS; j++) {
      const c = i * ACROSS + j, f = cap > 0 ? Math.min(1, Math.max(0, vol[c] / cap)) * TABLE : 0, k = Math.min(TABLE - 1, f | 0), a = f - k;
      const y = s.y[o + k] + (s.y[o + k + 1] - s.y[o + k]) * a, hb = s.hb[o + k] + (s.hb[o + k + 1] - s.hb[o + k]) * a;
      high[c] = y; half[c] = hb;
      head[c] = ux * s.x[i] + uy * y + uz * (((j + 0.5) / ACROSS) * 2 - 1) * hb;
      out[c] = inn[c] = 0;
    }
  }
  const keep = Math.exp(-0.28 * dt);
  const pipe = (q: Float32Array, e: number, a: number, b: number, gap: number, wide: number, ia: number, ib: number) => {
    const from = head[a] > head[b] ? a : b, floor = s.y[(from === a ? ia : ib) * (TABLE + 1)];
    const deep = high[from] - floor;
    if (deep < 1e-4 && !q[e]) return;
    const face = Math.max(deep, 0) * wide;
    let v = q[e] * keep + (dt * G * face * (head[a] - head[b])) / gap;
    // Thin water drags on the floor and cannot run faster than a dam let go.
    v *= 1 / (1 + (dt * 0.12) / Math.max(deep * deep, 0.02));
    const top = face * Math.min(16, 2 * Math.sqrt(G * Math.max(deep, 0)) + 0.3);
    v = Math.min(top, Math.max(-top, v));
    q[e] = v;
    if (v > 0) { out[a] += v * dt; inn[b] += v * dt; } else { out[b] -= v * dt; inn[a] -= v * dt; }
  };
  for (let i = 0; i < nx; i++) for (let j = 0; j < ACROSS; j++) {
    const a = i * ACROSS + j, wide = (2 * half[a]) / ACROSS;
    if (i + 1 < nx) pipe(along, a, a, a + ACROSS, dx, wide, i, i + 1);
    if (j + 1 < ACROSS) pipe(across, a, a, a + 1, Math.max(1.4, wide), dx, i, i);
  }
  // Never more out of a column than it holds, nor into one than it has room for.
  for (let i = 0; i < nx; i++) for (let j = 0; j < ACROSS; j++) {
    const c = i * ACROSS + j, room = s.cap[i] - vol[c];
    out[c] = out[c] > vol[c] ? vol[c] / out[c] : 1;
    inn[c] = inn[c] > room ? Math.max(0, room) / inn[c] : 1;
  }
  const move = (q: Float32Array, e: number, a: number, b: number) => {
    let v = q[e];
    if (!v) return;
    v *= v > 0 ? Math.min(out[a], inn[b]) : Math.min(out[b], inn[a]);
    q[e] = v; vol[a] -= v * dt; vol[b] += v * dt;
  };
  for (let i = 0; i < nx; i++) for (let j = 0; j < ACROSS; j++) {
    const a = i * ACROSS + j;
    if (i + 1 < nx) move(along, a, a, a + ACROSS);
    if (j + 1 < ACROSS) move(across, a, a, a + 1);
  }
}

function build(c: CompartmentGeom): Space {
  const R = c.rows, xs: number[] = [];
  for (let o = 0; o < R.length; o += 7) if (!xs.length || R[o] !== xs[xs.length - 1]) xs.push(R[o]);
  const nx = xs.length, cap = new Float32Array(nx), y = new Float32Array(nx * (TABLE + 1)), hb = new Float32Array(nx * (TABLE + 1));
  let o = 0;
  for (let i = 0; i < nx; i++) {
    const start = o;
    let sum = 0;
    for (; o < R.length && R[o] === xs[i]; o += 7) sum += R[o + 2] * R[o + 5];
    cap[i] = sum / ACROSS;
    let at = start, below = 0;
    for (let k = 0; k <= TABLE; k++) {
      const want = (sum * k) / TABLE;
      while (at + 7 < o && below + R[at + 2] * R[at + 5] < want) { below += R[at + 2] * R[at + 5]; at += 7; }
      const f = clamp((want - below) / (R[at + 2] * R[at + 5]), 0, 1), here = 0.5 * R[at + 4] * R[at + 5];
      const next = f > 0.5 && at + 7 < o ? at + 7 : f <= 0.5 && at > start ? at - 7 : at;
      y[i * (TABLE + 1) + k] = R[at + 1] + (f - 0.5) * R[at + 3];
      hb[i * (TABLE + 1) + k] = here + (0.5 * R[next + 4] * R[next + 5] - here) * Math.abs(f - 0.5);
    }
  }
  const n = nx * ACROSS, f = () => new Float32Array(n);
  return { nx, x: new Float32Array(xs), dx: c.cellDx, cap, y, hb, vol: f(), head: f(), high: f(), half: f(), along: f(), across: f(), out: f(), inn: f(), total: 0, awake: false, breath: 0 };
}
