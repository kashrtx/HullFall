import type { WeightItem } from './MassModel';
import type { CompartmentGeom } from './Compartments';
import type { CompartmentState } from './Flooding';

/**
 * Longitudinal strength of the hull treated as a free–free beam (the "hull girder").
 *
 * Every step the ship is cut into stations. On each station act its weight (lightship + cargo +
 * floodwater) and its buoyancy (from the exact pressure integration, binned by station). Any net
 * load that is left over is what accelerates the ship as a rigid body; removing that inertial part
 * (d'Alembert) leaves a self-balanced load q(x). Integrating once gives the shear force, twice the
 * bending moment M(x); the stress in the strength deck and keel is σ = M / Z.
 *
 * Sign: M > 0 is HOGGING (middle lifted, ends drooping: deck in tension, bottom in compression).
 * This is what killed Titanic: with the bow flooded and the stern lifting out of the water, the
 * unsupported stern overhung the sinking fore body and the hull failed between the 3rd and 4th
 * funnels at ≈ 02:18 (Hackett & Bedford, "The Sinking of S.S. Titanic — Investigated by Modern
 * Techniques", RINA 1996).
 *
 * Section properties are ESTIMATES from the midship section (C-deck shelter deck as the strength deck,
 * 64′6″ moulded depth, 1″ shell & sheer strake, 5′3″ double bottom): I ≈ 230 m⁴, neutral axis ≈ 8.5 m
 * above the keel → Z_deck ≈ 21 m³, Z_keel ≈ 27 m³. The ultimate moment is calibrated in
 * titanic1912.scenario.ts so the hull fails at about the historical time and trim.
 */
export interface GirderParams {
  x0: number;            // aft end of the girder (ship frame)
  x1: number;            // forward end
  stations: number;
  zDeck: number;         // m³, section modulus to the strength deck
  zKeel: number;         // m³, to the keel
  inertia: number;       // m⁴, second moment of area (for deflection)
  youngs: number;        // Pa
  yieldStress: number;   // Pa
  /** Ultimate hogging moment as a multiple of first yield at the deck (shape factor & rivet slip). */
  ultimateHog: number;
  /** Ultimate sagging moment as a multiple of first yield (deck buckling makes it lower). */
  ultimateSag: number;
}

export const TITANIC_GIRDER: Omit<GirderParams, 'x0' | 'x1'> = {
  stations: 64,
  zDeck: 21,
  zKeel: 27,
  inertia: 230,
  youngs: 207e9,
  yieldStress: 235e6,
  ultimateHog: 1.0,
  ultimateSag: 0.85,
};

/** Fraction of the bending capacity at which plastic flow (rivet slip, yielding, buckling) begins (estimate). */
const PLASTIC_ONSET = 0.8;
/** Plastic curvature rate at full capacity (1/m per s): ≈ 2° over a 4 m station in ≈ 10 s (estimate). */
const PLASTIC_RATE = 8e-4;
/** Largest plastic curvature a station can take before it is a fracture, not a bend (1/m). */
const PLASTIC_MAX = 0.02;
/**
 * Low-cycle fatigue: plastic curvature a station can be worked through (1/m, summed, reversals
 * counted double, bending on the same way a quarter) before its riveted plating cracks right through. about one full swing from hog to sag
 * at the plastic limit, or ≈ 10 hard half-swings into yield (estimate; riveted mild steel worked
 * past yield fails in a few to a few tens of such cycles).
 */
const FATIGUE_LIFE = 0.03;

/**
 * How long (s) an overload must last to count as sustained. Was 10 % per step, so she broke sooner at
 * real time than at high time scale; this is the same smoothing at the 0.25 s step of the 1912 runs.
 */
const SUSTAIN_TIME = 2.37;

export class HullGirder {
  readonly n: number;
  readonly dx: number;
  readonly xs: Float64Array;       // station centres
  /** Lightship + loaded condition weight per station (kg). */
  readonly baseMass: Float64Array;
  /** Buoyancy per station along the ship's up axis (N); filled by HydrostaticSolver.compute. */
  readonly buoyancy: Float64Array;
  /**
   * Support from the seabed per station (N, + up), smoothed over a few steps: a ship resting on the
   * bottom, or touching down at one end, is held there and not by buoyancy, which is what bends her.
   */
  readonly support: Float64Array;
  readonly mass: Float64Array;     // total mass per station this step (kg)
  readonly load: Float64Array;     // self-balanced net load per station (N, + up)
  /** At the n + 1 station boundaries: */
  readonly shear: Float64Array;    // N
  readonly moment: Float64Array;   // N·m, + hogging
  readonly deflection: Float64Array; // m (+ up), elastic, relative to the mass-weighted chord
  /** Remaining strength per boundary (1 = intact). Lowered by holes and tears in the plating. */
  readonly strength: Float64Array;
  /**
   * Permanent (plastic) curvature per boundary (1/m, in the sign of w''): where the bending moment
   * passes ≈ 80 % of the section's capacity, rivets slip and plating yields or buckles, and the hull
   * keeps that bend. It concentrates where the load peaks and is drawn as a visible sag or hog.
   */
  readonly plastic: Float64Array;
  /** Plastic working so far per boundary (1/m, reversals double): low-cycle fatigue. */
  readonly fatigue: Float64Array;
  /** Set when fatigue has grown (the owner recomputes strength), cleared by the owner. */
  fatigueChanged = false;
  /** Peak |M| / M_ultimate over the girder, this step. */
  utilisation = 0;
  /** Station boundary x where the utilisation peaks. */
  criticalX = 0;
  /** Deck stress at the critical section (Pa, + tension). */
  deckStress = 0;
  keelStress = 0;
  hogging = true;
  /** Smoothed utilisation (fracture needs it sustained, not a one-step spike). */
  private uFilt = 0;
  /** Include the elastic part in the deflection (off once broken: only the permanent bend remains). */
  elastic = true;
  private readonly supportRaw: Float64Array;

  constructor(readonly p: GirderParams, baseMassKg: number, baseLcg: number, sectionArea: (x: number) => number) {
    const n = (this.n = p.stations);
    this.dx = (p.x1 - p.x0) / n;
    this.xs = new Float64Array(n);
    for (let i = 0; i < n; i++) this.xs[i] = p.x0 + (i + 0.5) * this.dx;
    this.buoyancy = new Float64Array(n);
    this.support = new Float64Array(n);
    this.supportRaw = new Float64Array(n);
    this.mass = new Float64Array(n);
    this.load = new Float64Array(n);
    this.shear = new Float64Array(n + 1);
    this.moment = new Float64Array(n + 1);
    this.deflection = new Float64Array(n + 1);
    this.strength = new Float64Array(n + 1).fill(1);
    this.plastic = new Float64Array(n + 1);
    this.fatigue = new Float64Array(n + 1);
    this.baseMass = HullGirder.weightCurve(this.xs, baseMassKg, baseLcg, sectionArea);
  }

  /**
   * Lightship + deadweight distribution: 70 % follows the immersed section area (machinery, coal and
   * cargo sit low amidships), 30 % is spread evenly (shell, decks, superstructure run end to end).
   * The curve is then tilted linearly so its centroid sits at the ship's LCG.
   */
  static weightCurve(xs: Float64Array, total: number, lcg: number, area: (x: number) => number): Float64Array {
    const n = xs.length;
    const w = new Float64Array(n);
    let sa = 0;
    for (let i = 0; i < n; i++) sa += Math.max(0, area(xs[i]));
    for (let i = 0; i < n; i++) w[i] = 0.7 * Math.max(0, area(xs[i])) / sa + 0.3 / n;
    let m = 0, mx = 0;
    for (let i = 0; i < n; i++) { m += w[i]; mx += w[i] * xs[i]; }
    const xb = mx / m;
    let v = 0;
    for (let i = 0; i < n; i++) v += w[i] * (xs[i] - xb) ** 2;
    const c = (lcg - xb) / (v / m);
    let s = 0;
    for (let i = 0; i < n; i++) { w[i] = Math.max(0, w[i] * (1 + c * (xs[i] - xb))); s += w[i]; }
    for (let i = 0; i < n; i++) w[i] *= total / s;
    return w;
  }

  /** Bin index of a ship-frame x (clamped). */
  bin(x: number) { return Math.min(this.n - 1, Math.max(0, Math.floor((x - this.p.x0) / this.dx))); }

  /** Spread a mass uniformly over [xa, xb]. */
  private spread(m: number, xa: number, xb: number) {
    if (xb - xa < this.dx) { this.mass[this.bin((xa + xb) / 2)] += m; return; }
    const i0 = this.bin(xa), i1 = this.bin(xb);
    for (let i = i0; i <= i1; i++) {
      const lo = Math.max(xa, this.p.x0 + i * this.dx), hi = Math.min(xb, this.p.x0 + (i + 1) * this.dx);
      if (hi > lo) this.mass[i] += (m * (hi - lo)) / (xb - xa);
    }
  }

  /**
   * Seabed contact this step: point loads (N, along the ship's up axis) at ship-frame x. Each is spread
   * over ±`halfWidth` m (keel blocks into sediment; a sharp point load would only add a spike), and the
   * result is smoothed over a few steps because contact impulses jitter between solver iterations.
   */
  setSupport(points: readonly { x: number; f: number }[], halfWidth = 6, response = 0.3) {
    const raw = this.supportRaw;
    raw.fill(0);
    for (const { x, f } of points) {
      if (!(f > 0)) continue;
      let wsum = 0;
      const i0 = this.bin(x - halfWidth), i1 = this.bin(x + halfWidth);
      for (let i = i0; i <= i1; i++) wsum += Math.max(0, 1 - Math.abs(this.xs[i] - x) / (halfWidth + this.dx));
      if (wsum <= 0) continue;
      for (let i = i0; i <= i1; i++) raw[i] += (f * Math.max(0, 1 - Math.abs(this.xs[i] - x) / (halfWidth + this.dx))) / wsum;
    }
    for (let i = 0; i < this.n; i++) this.support[i] += (raw[i] - this.support[i]) * response;
  }

  /** Total seabed support (N). */
  get supportTotal() { let t = 0; for (let i = 0; i < this.n; i++) t += this.support[i]; return t; }

  /**
   * Recompute loads, shear, moment and stress.
   * @param gUp gravity along the ship's own up axis (g · cos of the tilt), m/s²
   * @param items discrete weights (ship frame)
   */
  /**
   * @param ext outside point loads along the ship's up axis (N, + up) at ship-frame x: ropes, cranes
   */
  update(gUp: number, items: readonly WeightItem[], comps: readonly CompartmentGeom[], flood: readonly CompartmentState[], ext: readonly { x: number; fy: number }[] = [], dt = 0.25) {
    const n = this.n, dx = this.dx, x0 = this.p.x0;
    const m = this.mass, q = this.load;
    m.set(this.baseMass);
    for (const it of items) if (it.massKg > 0) m[this.bin(it.pos.x)] += it.massKg;
    // Floodwater: spread over the part of the compartment around the water's centroid (it runs to the low end).
    for (let i = 0; i < comps.length; i++) {
      const s = flood[i];
      if (s.volume <= 1e-3) continue;
      const c = comps[i];
      const cx = Math.min(c.xFwd, Math.max(c.xAft, s.sol.cx));
      const h = Math.max(0.5, Math.min(cx - c.xAft, c.xFwd - cx));
      this.spread(s.volume * 1025, cx - h, cx + h);
    }

    // Net load and its resultant.
    let R = 0, Rm = 0, M = 0, Mx = 0;
    for (let i = 0; i < n; i++) q[i] = this.buoyancy[i] + this.support[i] - m[i] * gUp;
    for (const e of ext) q[this.bin(e.x)] += e.fy;
    for (let i = 0; i < n; i++) {
      R += q[i]; Rm += q[i] * this.xs[i];
      M += m[i]; Mx += m[i] * this.xs[i];
    }
    // Remove the rigid-body acceleration (heave a, pitch α about the centre of mass).
    const xg = Mx / M;
    let J = 0;
    for (let i = 0; i < n; i++) J += m[i] * (this.xs[i] - xg) ** 2;
    const a = R / M, alpha = (Rm - R * xg) / J;
    for (let i = 0; i < n; i++) q[i] -= m[i] * (a + alpha * (this.xs[i] - xg));

    // Shear and moment at the boundaries, integrating from the stern. With q > 0 = up, a ship
    // supported amidships and loaded at the ends gets M_raw < 0, so hogging = −M_raw.
    const V = this.shear, Mo = this.moment;
    V[0] = 0; Mo[0] = 0;
    for (let k = 1; k <= n; k++) {
      V[k] = V[k - 1] + q[k - 1];
      // moment of the station loads about boundary k
      Mo[k] = Mo[k - 1] + V[k - 1] * dx + q[k - 1] * dx * 0.5;
    }
    for (let k = 0; k <= n; k++) Mo[k] = -Mo[k];

    // Stress and utilisation.
    const p = this.p;
    let best = 0, bk = 0;
    const myHog = p.yieldStress * p.zDeck * p.ultimateHog, mySag = p.yieldStress * p.zDeck * p.ultimateSag;
    for (let k = 1; k < n; k++) {
      const cap = (Mo[k] >= 0 ? myHog : mySag) * this.strength[k];
      const u = Math.abs(Mo[k]) / Math.max(1, cap);
      if (u > best) { best = u; bk = k; }
    }
    this.utilisation = best;
    this.criticalX = x0 + bk * dx;
    this.hogging = Mo[bk] >= 0;
    const s = this.strength[bk] || 1e-3;
    this.deckStress = Mo[bk] / (p.zDeck * s);
    this.keelStress = -Mo[bk] / (p.zKeel * s);
    this.uFilt += (best - this.uFilt) * (1 - Math.exp(-dt / SUSTAIN_TIME));

    this.solveDeflection();
  }

  /** Bending capacity of boundary k for the current sign of its moment (N·m). */
  capacity(k: number) {
    const p = this.p;
    return p.yieldStress * p.zDeck * (this.moment[k] >= 0 ? p.ultimateHog : p.ultimateSag) * this.strength[k];
  }

  /** Utilisation of boundary k (|M| / capacity). */
  utilisationAt(k: number) { return Math.abs(this.moment[k]) / Math.max(1, this.capacity(k)); }

  /**
   * Plastic flow: above PLASTIC_ONSET of capacity, curvature accumulates at a rate that grows with the
   * overload (≈ 2° of hinge rotation over a station after ≈ 10 s at full capacity). Call once per step.
   */
  yieldStep(dt: number) {
    let changed = false;
    for (let k = 1; k < this.n; k++) {
      const u = this.utilisationAt(k);
      if (u <= PLASTIC_ONSET) continue;
      const over = Math.min(1.5, (u - PLASTIC_ONSET) / (1 - PLASTIC_ONSET));
      const sign = this.moment[k] >= 0 ? -1 : 1;   // hogging bends the ends down (w'' < 0)
      const was = this.plastic[k];
      const next = was + sign * PLASTIC_RATE * over * over * dt;
      this.plastic[k] = Math.max(-PLASTIC_MAX, Math.min(PLASTIC_MAX, next));
      // Working the steel: bending it back the other way (a reversal) costs double; bending on the
      // same way, a quarter. At the plastic limit it still works (the joint keeps tearing).
      const d = Math.max(Math.abs(this.plastic[k] - was), Math.abs(next) >= PLASTIC_MAX ? PLASTIC_RATE * over * over * dt * 0.5 : 0);
      if (d > 0) { this.fatigue[k] += d * (was * sign < 0 ? 2 : 0.25); this.fatigueChanged = true; }
      changed = true;
    }
    if (changed) this.solveDeflection();
  }

  /** Remove the plastic bend within ±halfWidth of x (the break takes over there as a hinge). */
  clearPlastic(x: number, halfWidth: number) {
    for (let k = 0; k <= this.n; k++) if (Math.abs(this.p.x0 + k * this.dx - x) < halfWidth) this.plastic[k] = 0;
    this.solveDeflection();
  }

  /** Utilisation smoothed over SUSTAIN_TIME seconds, whatever the step. */
  get sustainedUtilisation() { return this.uFilt; }

  /** w'' = M/EI (+ plastic) integrated twice; the rigid part (mean offset and tilt, mass-weighted) is removed. */
  solveDeflection() {
    const n = this.n, dx = this.dx, EI = this.p.youngs * this.p.inertia;
    const w = this.deflection;
    let slope = 0;
    w[0] = 0;
    for (let k = 1; k <= n; k++) {
      // Hogging bends the ends down: curvature w'' = −M/EI with M > 0 hogging.
      const kap0 = (this.elastic ? -this.moment[k - 1] / (EI * this.strength[k - 1]) : 0) + this.plastic[k - 1];
      const kap1 = (this.elastic ? -this.moment[k] / (EI * this.strength[k]) : 0) + this.plastic[k];
      const sNew = slope + 0.5 * (kap0 + kap1) * dx;
      w[k] = w[k - 1] + 0.5 * (slope + sNew) * dx;
      slope = sNew;
    }
    // Remove the best-fit line (weighted by station mass) so the centre of mass does not move.
    let S = 0, Sx = 0, Sxx = 0, Sw = 0, Sxw = 0;
    for (let k = 0; k <= n; k++) {
      const mk = this.mass[Math.min(n - 1, k)] + 1;
      const x = k * dx;
      S += mk; Sx += mk * x; Sxx += mk * x * x; Sw += mk * w[k]; Sxw += mk * x * w[k];
    }
    const den = S * Sxx - Sx * Sx;
    const b = den !== 0 ? (S * Sxw - Sx * Sw) / den : 0;
    const a0 = (Sw - b * Sx) / S;
    for (let k = 0; k <= n; k++) w[k] -= a0 + b * k * dx;
  }

  /** Mass, centre and longitudinal radius of gyration of the base weight curve over [xa, xb). */
  segmentOf(xa: number, xb: number): { mass: number; lcg: number; kyy: number } {
    let m = 0, mx = 0;
    for (let i = 0; i < this.n; i++) {
      const x = this.xs[i];
      if (x < xa || x >= xb) continue;
      m += this.baseMass[i]; mx += this.baseMass[i] * x;
    }
    const lcg = mx / Math.max(1, m);
    let j = 0;
    for (let i = 0; i < this.n; i++) {
      const x = this.xs[i];
      if (x < xa || x >= xb) continue;
      j += this.baseMass[i] * (x - lcg) ** 2;
    }
    // Add each station's own length (uniform rod of length dx).
    return { mass: m, lcg, kyy: Math.sqrt(j / Math.max(1, m) + this.dx * this.dx / 12) };
  }

  /** Weaken the girder around x (holes, tears): `loss` = fraction of the section's strength removed. */
  weaken(x: number, loss: number, halfWidth = 4) {
    for (let k = 0; k <= this.n; k++) {
      const xk = this.p.x0 + k * this.dx;
      const f = Math.max(0, 1 - Math.abs(xk - x) / halfWidth);
      if (f > 0) this.strength[k] = Math.max(0.15, this.strength[k] * (1 - loss * f));
    }
  }

  /** Strength left after fatigue at boundary k (1 = none; 0.1 once it has cracked through). */
  fatigueFactor(k: number) { return Math.max(0.1, 1 - this.fatigue[k] / FATIGUE_LIFE); }

  resetStrength() { this.strength.fill(1); this.uFilt = 0; this.support.fill(0); this.plastic.fill(0); this.fatigue.fill(0); this.elastic = true; this.solveDeflection(); }
}
