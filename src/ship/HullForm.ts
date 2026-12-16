import { clamp, smoothstep } from '../core/math';
import type { ShipParticulars } from './titanic/particulars';

/**
 * A table of offsets: the classic naval-architecture description of a hull.
 * Each station (x) holds row-aligned samples up the section: (y, half-breadth).
 * Row 0 is the lowest point of the section; the last row is the deck edge.
 * Any real lines-plan digitisation can be dropped in here in place of the fitted form.
 */
export interface OffsetTable {
  sections: { x: number; y: Float64Array; hb: Float64Array }[];
}

export interface FormHydrostatics {
  volume: number;   // m³ displaced
  lcb: number;      // longitudinal centre of buoyancy, m from AP
  kb: number;       // vertical centre of buoyancy above keel
  awp: number;      // waterplane area m²
  lcf: number;      // longitudinal centre of flotation
  it: number;       // transverse 2nd moment of waterplane m⁴
  il: number;       // longitudinal 2nd moment about LCF m⁴
  bmt: number;      // transverse metacentric radius
  bml: number;      // longitudinal metacentric radius
  cb: number;       // block coefficient
}

/**
 * Parametric Olympic-class hull form: straight stem with rounded forefoot, long parallel midbody,
 * fine run to the rudder post, elliptical counter stern above the waterline, near-vertical sides,
 * round bilge and flat bottom. A single "fullness" factor is solved so the published displacement
 * is reproduced exactly at the published draft.
 */
/**
 * Bow and stern traced off the full scale elevation and the stern elevation [D] (keel level, no skew).
 * FOREFOOT: the keel leaves the baseline ≈23 m abaft the FP and rises in a long, nearly straight run
 * (≈1 in 4), rounding up into the stem by ≈9.7 m; points are (x relative to the FP, y), both increasing.
 * Above it the stem rakes forward in a straight line (≈1 in 11) to the FP at the forecastle head (STEM_HEAD).
 */
const FOREFOOT: readonly (readonly [number, number])[] = [
  [-22.6, 0], [-21.4, 0.08], [-20.3, 0.26], [-18.0, 0.72], [-15.7, 1.14], [-13.5, 1.57], [-11.2, 2.14],
  [-8.9, 2.71], [-6.6, 3.29], [-4.9, 3.88], [-3.58, 4.71], [-2.88, 5.42], [-2.44, 6.14], [-2.16, 6.85],
  [-1.87, 7.56], [-1.59, 9.71],
];
const STEM_HEAD = 26.7, STEM_RAKE = 1.59 / (STEM_HEAD - 9.71);
/**
 * The stern post's after face (the rudder hangs on it; the screw aperture is just forward) and the
 * counter: (y, x) points up the post's top and the counter's underside, a straight ≈25° incline
 * from the knuckle at ≈18.1 m to ≈21 m, steepening into the short counter face under the poop.
 */
export const STERN_POST_X = -1.0;
/** The screw aperture in the deadwood just forward of the post: centre, half sizes, end radii and shaft recess (m) [D]. */
export const APERTURE = { x: 1.45, y: 3.9, hx: 2.05, hy: 3.05, crown: 1.95, heel: 1.23, shaft: 3.7, inset: 0.73, spread: 1.44 };
const COUNTER: readonly (readonly [number, number])[] = [
  [18.1, -1.0], [18.47, -1.85], [18.89, -2.71], [19.51, -4.15], [20.14, -5.56], [20.76, -6.93],
  [21.18, -7.71], [21.59, -8.13], [22.01, -8.54], [22.42, -8.96], [22.84, -9.37], [23.26, -9.75],
];

/** Flare of the bow: most extra half-breadth at the deck (m), the height it starts at, and how far aft of the stem it runs. */
const FLARE = 1.7, FLARE_FROM = 12.5, FLARE_LENGTH = 62;

export class ParametricHull {
  readonly LBP: number;
  readonly B: number;
  readonly xf0: number;
  readonly xa0: number;
  readonly counterLength: number;

  constructor(readonly p: ShipParticulars, public fullness = 1) {
    this.LBP = p.lengthBP;
    this.B = p.beam;
    this.xf0 = p.parallelMidbodyFwd * p.lengthBP;
    this.xa0 = p.parallelMidbodyAft * p.lengthBP;
    this.counterLength = p.lengthOverall - p.lengthBP; // straight stem ⇒ the overhang is all aft
  }

  /** Deck-edge height (top of hull side) with sheer. */
  top(x: number): number {
    const mid = this.LBP * 0.45;
    const base = this.p.hullSideTop;
    if (x >= mid) return base + this.p.sheerForward * ((x - mid) / (this.LBP - mid)) ** 2;
    return base + this.p.sheerAft * (clamp((mid - x) / mid, 0, 1.2)) ** 2;
  }

  /** Forward extremity at height y (straight stem above the forefoot, the keel rising into it below). */
  xFwdEnd(y: number): number {
    const F = FOREFOOT, [xl, top] = F[F.length - 1];
    if (y >= top) return this.LBP + Math.min(0, xl + STEM_RAKE * (y - top));
    if (y <= 0) return this.LBP + F[0][0];
    let i = 1; while (F[i][1] < y) i++;
    const t = (y - F[i - 1][1]) / (F[i][1] - F[i - 1][1]);
    return this.LBP + F[i - 1][0] + t * (F[i][0] - F[i - 1][0]);
  }

  /**
   * Stern profile (x of the aft extremity against height), traced off the Brady scale elevations [D]
   * (COUNTER): the stern post stands upright to ≈18 m, turns aft at a hard knuckle, and the counter's
   * underside shelves up in a straight ≈25° incline before steepening into the short raked counter
   * face under the poop rail: the long, thin Edwardian elliptical counter, not a rounded cruiser stern.
   */
  private sternCurve(): { y: number[]; x: number[] } {
    if (this._stern) return this._stern;
    const ht = this.top(-this.counterLength), L = this.counterLength;
    const ky = [...COUNTER.map((p) => p[0]), Math.max(ht, 23.9)];
    const kx = [...COUNTER.map((p) => p[1]), -L];
    // Monotone cubic (Fritsch–Carlson) through the points, sampled finely so it inverts cleanly.
    const n = ky.length, d: number[] = [], m: number[] = [];
    for (let i = 0; i < n - 1; i++) d.push((kx[i + 1] - kx[i]) / (ky[i + 1] - ky[i]));
    m.push(d[0]);
    for (let i = 1; i < n - 1; i++) m.push(d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2);
    m.push(d[n - 2]);
    for (let i = 0; i < n - 1; i++) {
      if (d[i] === 0) { m[i] = m[i + 1] = 0; continue; }
      const a = m[i] / d[i], b = m[i + 1] / d[i], h = a * a + b * b;
      if (h > 9) { const t = 3 / Math.sqrt(h); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
    }
    const ys: number[] = [], xs: number[] = [];
    for (let i = 0; i < n - 1; i++) {
      const hy = ky[i + 1] - ky[i];
      for (let k = 0; k < 24; k++) {
        const t = k / 24, t2 = t * t, t3 = t2 * t;
        ys.push(ky[i] + t * hy);
        xs.push((2 * t3 - 3 * t2 + 1) * kx[i] + (t3 - 2 * t2 + t) * hy * m[i] + (-2 * t3 + 3 * t2) * kx[i + 1] + (t3 - t2) * hy * m[i + 1]);
      }
    }
    ys.push(ky[n - 1]); xs.push(kx[n - 1]);
    for (let i = 1; i < xs.length; i++) xs[i] = Math.min(xs[i], xs[i - 1] - 1e-6);   // strictly aftward
    return (this._stern = { y: ys, x: xs });
  }
  private _stern?: { y: number[]; x: number[] };

  /** Aft extremity at height y (stern post below the knuckle, counter overhang above). */
  xAftEnd(y: number): number {
    const c = this.sternCurve();
    if (y <= c.y[0]) return STERN_POST_X;
    if (y >= c.y[c.y.length - 1]) return c.x[c.x.length - 1];
    let i = 1; while (c.y[i] < y) i++;
    const t = (y - c.y[i - 1]) / (c.y[i] - c.y[i - 1]);
    return c.x[i - 1] + t * (c.x[i] - c.x[i - 1]);
  }

  /** Lowest point of the hull at station x. */
  bottom(x: number): number {
    const F = FOREFOOT, xr = x - this.LBP;
    if (xr > F[0][0]) {
      const [xl, top] = F[F.length - 1];
      if (xr >= xl) return top + (xr - xl) / STEM_RAKE;
      let i = 1; while (F[i][0] < xr) i++;
      const t = (xr - F[i - 1][0]) / (F[i][0] - F[i - 1][0]);
      return F[i - 1][1] + t * (F[i][1] - F[i - 1][1]);
    }
    if (x < STERN_POST_X) {
      const c = this.sternCurve();
      if (x <= c.x[c.x.length - 1]) return c.y[c.y.length - 1];
      let i = 1; while (c.x[i] > x) i++;
      const t = (x - c.x[i - 1]) / (c.x[i] - c.x[i - 1]);
      return c.y[i - 1] + t * (c.y[i] - c.y[i - 1]);
    }
    return 0;
  }

  /** Midship section half-breadth at height y (round bilge, flat bottom, vertical side). */
  private midHalfBreadth(y: number): number {
    const R = this.p.bilgeRadius, b = this.B / 2;
    if (y >= R) return b;
    const d = R - Math.max(0, y);
    return b - R + Math.sqrt(Math.max(0, R * R - d * d));
  }

  halfBreadth(x: number, y: number): number {
    if (y < this.bottom(x) - 1e-9) return 0;
    const b = this.midHalfBreadth(y);
    const eta = clamp(y / this.p.hullSideTop, 0, 1);
    const f = this.fullness;
    if (x > this.xf0) {
      const xe = this.xFwdEnd(y);
      if (x >= xe) return 0;
      const t = (x - this.xf0) / (xe - this.xf0);
      const pE = f * (1.45 + 1.7 * eta), hb = b * (1 - t ** pE);
      if (y <= FLARE_FROM) return hb;
      // The topsides flare out to the forecastle deck (all above the waterline: her displacement is unchanged).
      const u = (xe - x) / FLARE_LENGTH, up = (Math.min(y, this.p.hullSideTop) - FLARE_FROM) / (this.p.hullSideTop - FLARE_FROM);
      return u < 1 ? Math.min(b, hb + FLARE * 6.75 * u * (1 - u) ** 2 * up * up) : hb;
    }
    if (x < this.xa0) {
      const xe = this.xAftEnd(y);
      if (x <= xe) return 0;
      const s = (this.xa0 - x) / (this.xa0 - xe);
      const pR = f * (1.25 + 1.3 * eta);
      const m = 1 + smoothstep(this.p.counterKnuckleHeight - 3, this.p.counterKnuckleHeight + 5, y);
      const lower = b * Math.pow(Math.max(0, 1 - s ** pR), 1 / m);
      // Above the waterline the run flares out into the broad elliptical counter: in plan the poop
      // ends in a near semi-ellipse ≈14 m long at nearly full beam (photographs, stern plan views),
      // not the pointed run of the underwater body.
      const w = smoothstep(14, 21.5, y);
      if (w <= 0) return lower;
      const d = x - xe, a = 14;
      const E = d >= a ? 1 : Math.sqrt(Math.max(0, 1 - (1 - d / a) ** 2));
      const upper = b * (1 - 0.1 * s * s) * E;
      return Math.max(0, lower + (upper - lower) * w);
    }
    return b;
  }

  /** Numerical hydrostatics of the upright hull floating at draft T (independent of any mesh). */
  hydrostatics(T: number, nx = 600, ny = 120): FormHydrostatics {
    const x0 = -this.counterLength, x1 = this.LBP;
    const dx = (x1 - x0) / nx, dy = T / ny;
    let V = 0, Mx = 0, My = 0, awp = 0, Mwx = 0, it = 0, Iyy0 = 0;
    for (let i = 0; i < nx; i++) {
      const x = x0 + (i + 0.5) * dx;
      let area = 0, my = 0;
      for (let j = 0; j < ny; j++) {
        const y = (j + 0.5) * dy;
        const w = 2 * this.halfBreadth(x, y) * dy;
        area += w; my += w * y;
      }
      V += area * dx; Mx += area * x * dx; My += my * dx;
      const hw = this.halfBreadth(x, T - 1e-6);
      awp += 2 * hw * dx; Mwx += 2 * hw * x * dx;
      it += (2 / 3) * hw ** 3 * dx;
      Iyy0 += 2 * hw * x * x * dx;
    }
    const lcf = Mwx / awp;
    const il = Iyy0 - awp * lcf * lcf;
    return {
      volume: V, lcb: Mx / V, kb: My / V, awp, lcf, it, il,
      bmt: it / V, bml: il / V, cb: V / (this.LBP * this.B * T),
    };
  }

  /** Solve the fullness factor so the displaced volume at `draft` equals `volume`. */
  static fitted(p: ShipParticulars): ParametricHull {
    const target = p.displacementKg / p.waterDensity;
    const hull = new ParametricHull(p, 1);
    let lo = 0.3, hi = 6;
    for (let k = 0; k < 40; k++) {
      hull.fullness = 0.5 * (lo + hi);
      const v = hull.hydrostatics(p.designDraft, 300, 60).volume;
      if (v < target) lo = hull.fullness; else hi = hull.fullness;
    }
    hull.fullness = 0.5 * (lo + hi);
    return hull;
  }

  /**
   * Sample the form into a table of offsets. `topFn` overrides the deck-edge line (the visual
   * model uses a stepped profile with the well decks); `extraX` adds stations, e.g. both sides of
   * each step so it stays sharp.
   */
  toOffsets(stations = 120, rows = 28, topFn: (x: number) => number = (x) => this.top(x), extraX: number[] = [],
    range: [number, number] = [-this.counterLength, this.LBP]): OffsetTable {
    const [x0, x1] = range;
    const xs: number[] = [];
    for (let i = 0; i <= stations; i++) {
      // Cosine-weighted spacing: finer at the bow and stern where the shape changes fastest.
      const u = i / stations;
      const w = 0.55 * u + 0.45 * (0.5 - 0.5 * Math.cos(Math.PI * u));
      xs.push(x0 + (x1 - x0) * w);
    }
    if (x0 < 0 && x1 > 0 && !xs.some((x) => Math.abs(x) < 1e-6)) xs.push(0);
    for (const x of extraX) if (x > x0 && x < x1) xs.push(x);
    xs.sort((a, b) => a - b);
    for (let i = xs.length - 1; i > 0; i--) if (xs[i] - xs[i - 1] < 0.02) xs.splice(i, 1);
    const sections = xs.map((x) => {
      const yb = this.bottom(x), yt = Math.max(yb, topFn(x));
      const y = new Float64Array(rows), hb = new Float64Array(rows);
      for (let k = 0; k < rows; k++) {
        const u = k / (rows - 1);
        // Denser around the bilge. Under the counter every station keeps the same row heights as the
        // hull forward of it (rows below its underside collapse onto the centreline there), so the
        // quads between stations stay level instead of twisting from the post up to the counter.
        y[k] = x < 0 ? Math.max(yb, yt * u ** 1.6) : yb + (yt - yb) * u ** 1.6;
        hb[k] = this.halfBreadth(x, y[k]);
      }
      return { x, y, hb };
    });
    return { sections };
  }
}
