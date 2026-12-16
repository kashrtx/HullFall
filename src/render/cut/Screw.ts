/**
 * What is left of a screw, blade by blade: what it still pushes, how far out of balance it is, and whether
 * running it like that will shake it to pieces.
 *
 * Olympic dropped one blade of her port screw on 24 February 1912 and came home shaking [D], so one blade
 * cleanly gone holds. A torn blade does not: the crack runs on from the cut under the once-a-turn load
 * (fatigue), and two bad blades take the third with them. The times are compressed to seconds [E].
 */

export interface ScrewSpec {
  radius: number; blades: number;
  /** Angular velocity now (rad/s, about the shaft's +x). */
  omega: () => number;
  /** The same at Full Ahead. */
  full: number;
}

/** Nothing of a blade is nearer the shaft than this share of the radius; the boss reaches in to the axis. */
export const BOSS = 0.14;
/** Cut in this far (share of the radius) and the whole blade comes off at its root. */
export const ROOT = 0.3;
/** Load under which nothing gets worse (Slow Ahead with a blade off is 0.16). */
const HOLDS = 0.22;
/** Seconds at unit load for a cracked blade to let go, and for a sound one beside two bad ones. */
const CRACKED = 4, SOUND = 9;

/** One blade: first and second moments of its area about the shaft, and its outermost point. */
export interface Blade { m1: number; m2: number; tip: { x: number; y: number; z: number } | null }

/** Sum a screw's blades from its soups (the boss is left out). */
export function measure(soups: readonly Float32Array[], stride: number, R: number, n: number): Blade[] {
  const out: Blade[] = Array.from({ length: n }, () => ({ m1: 0, m2: 0, tip: null }));
  const far = new Array<number>(n).fill(0);
  for (const d of soups) {
    if (reach(d, stride).min < BOSS * R) continue;
    let sy = 0, sz = 0;
    for (let i = 0; i < d.length; i += stride) { sy += d[i + 1]; sz += d[i + 2]; }
    // Blades are set out from +y, each swept a little toward +z at the tip.
    const k = ((Math.round((Math.atan2(sz, sy) / (2 * Math.PI)) * n) % n) + n) % n, b = out[k];
    for (let i = 0; i < d.length; i += 3 * stride) {
      const j = i + stride, l = i + 2 * stride;
      const ux = d[j] - d[i], uy = d[j + 1] - d[i + 1], uz = d[j + 2] - d[i + 2];
      const wx = d[l] - d[i], wy = d[l + 1] - d[i + 1], wz = d[l + 2] - d[i + 2];
      const A = 0.5 * Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx);
      const r = Math.hypot(d[i + 1] + d[j + 1] + d[l + 1], d[i + 2] + d[j + 2] + d[l + 2]) / 3;
      b.m1 += A * r; b.m2 += A * r * r;
    }
    for (let i = 0; i < d.length; i += stride) {
      const r = Math.hypot(d[i + 1], d[i + 2]);
      if (r > far[k]) { far[k] = r; b.tip = { x: d[i], y: d[i + 1], z: d[i + 2] }; }
    }
  }
  return out;
}

/** Nearest and furthest a soup comes to the shaft's axis. */
export function reach(d: Float32Array, stride: number): { min: number; max: number } {
  let min = Infinity, max = 0;
  for (let i = 0; i < d.length; i += stride) { const r = Math.hypot(d[i + 1], d[i + 2]); min = Math.min(min, r); max = Math.max(max, r); }
  return { min, max };
}

export class ScrewState {
  /** Share of its thrust left: a blade's outer sections do most of the pushing (dT ∝ chord · r²). */
  share = 1;
  /** 0 balanced … 1 a whole blade out of it. */
  imbalance = 0;
  /** Each blade's share of its moment left. */
  left: number[];
  tips: ({ x: number; y: number; z: number } | null)[];
  /** Shaking badly enough to be felt. */
  shaking = false;
  private dose = 0;
  private built: Blade[];

  constructor(readonly spec: ScrewSpec, whole: Blade[]) {
    this.built = whole;
    this.left = whole.map(() => 1);
    this.tips = whole.map((b) => b.tip);
  }

  set(now: Blade[]) {
    const n = now.length;
    let m2 = 0, was = 0, y = 0, z = 0, bad = 0;
    now.forEach((b, i) => {
      m2 += b.m2; was += this.built[i].m2;
      const f = Math.min(1, b.m1 / this.built[i].m1), a = (i / n) * 2 * Math.PI;
      this.left[i] = f; this.tips[i] = b.tip;
      y += f * Math.cos(a); z += f * Math.sin(a);
      if (f < 0.985) bad++;
    });
    const share = Math.min(1, m2 / was);
    this.share = share > 0.999 ? 1 : share < 0.03 ? 0 : share;
    // (Torn blades that happen to balance still pull unevenly on the shaft.)
    this.imbalance = !this.share ? 0 : Math.max(Math.hypot(y, z), bad >= 2 ? 0.5 : 0);
    if (!bad) { this.dose = 0; this.shaking = false; }
  }

  /** Run on for `dt` seconds: the blade that lets go now, or −1. */
  run(dt: number): number {
    const load = this.imbalance * (this.spec.omega() / this.spec.full) ** 2;
    this.shaking = load >= HOLDS;
    if (!this.shaking) return -1;
    let worst = -1, bad = 0, sound = -1;
    this.left.forEach((f, i) => {
      if (f < 0.985) bad++; else sound = i;
      if (f > 0.02 && f < 0.985 && (worst < 0 || f < this.left[worst])) worst = i;
    });
    const cracked = worst >= 0;
    if (!cracked) {
      if (bad < 2 || sound < 0) { this.dose = 0; return -1; }   // one clean gone: she shakes, and it holds
      worst = sound;
    }
    this.dose += load * dt;
    if (this.dose < (cracked ? CRACKED : SOUND)) return -1;
    this.dose = 0;
    return worst;
  }
}
