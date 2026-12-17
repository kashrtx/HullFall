import { clamp, v3, type Vec3 } from '../core/math';
import type { ParametricHull } from '../ship/HullForm';
import type { FloodingSystem, Opening } from './Flooding';
import type { CompartmentGeom } from './Compartments';
import { CrumpleField, type Crush } from './CrumpleField';

/**
 * Hull plating damage: the shell is divided into cells the size of Titanic's plates and every damage
 * tool works through them. Cells absorb energy as plastic deformation (dents), rivet seams open when
 * the plating strains past what the rivets hold (narrow slits — the 1912 failure mode), and plates
 * tear when strain exceeds the steel's ductility. Each leaking cell is one orifice in the flooding
 * network, so water follows from damage with no special cases.
 *
 * SOURCES
 *  [NIST] T. Foecke, "Metallurgy of the RMS Titanic", NISTIR 6118 (1998), Table 1: hull plate yield
 *         262–280 MPa, ultimate 430–432 MPa, elongation 29–31 % at room temperature; Charpy
 *         ductile–brittle transition +40 °C (longitudinal) / +70 °C (transverse), far above the −2 °C
 *         sea: ≤ 5 % ductile fracture at ice-brine temperature. Wrought-iron rivets with high slag.
 *  [PW]   Physics World, "The perfect storm" / JHU Engineering (McCarty & Foecke): the bow and stern
 *         fifths were hand-riveted with wrought-iron rivets; the middle with hydraulically driven steel rivets.
 *  [TC]   Plates ≈ 30 ft × 6 ft, average ≈ 1 in thick, thinner toward bow and stern.
 *
 * MODEL (energy method for a clamped plate panel; constants are estimates, see PLAN.md §5.4):
 *   E = (2π/3)·σy·t·δ²        energy to push a panel of half-span a into a dent of depth δ
 *   ε = (2/3)·(δ/a)²          mean membrane strain of that dent
 *   seams open when ε > ε_seam (rivets), plates tear when ε > ε_tear (ductility, temperature-dependent).
 */
export const STEEL = {
  yield: 270e6,        // Pa [NIST]
  ultimate: 431e6,     // Pa [NIST]
};

export const PLATE_LENGTH = 30 * 0.3048;   // [TC]
export const PLATE_HEIGHT = 6 * 0.3048;    // [TC] strake width
export const FRAME_SPACING = 0.9;          // m, ≈ 3 ft amidships — estimate (sets the smallest panel span)

/** Ice-tool default: energy absorbed by the plating per metre of contact, calibrated so a rub along
 *  the 1912 path (≈ 76 m, forepeak to boiler room 5) opens ≈ the 0.75 m² used by the 1912 scenario. */
export const DEFAULT_ICE_ENERGY_PER_M = 1.65e5;

/** Rivet seam strain limits — estimates: wrought iron (ends) fails before steel (middle) [NIST][PW]. */
const SEAM_STRAIN = { steel: 0.02, wroughtIron: 0.012 };

/** Grid (m) on which cuts through the side shell are booked. */
const CUT_BIN = 0.5;
/** Deck cuts: strip of breadth (m) booked at a time, over ± DECK_HALF m. */
const DECK_STRIP = 0.25, DECK_HALF = 16;
/** Deck cuts this close together (m along her) into the same compartment are one slit. */
const DECK_SLIT_MERGE = 3;

export interface DamageCell {
  side: 1 | -1;         // +1 starboard, −1 port
  i: number; j: number;
  x0: number; x1: number; y0: number; y1: number;
  thickness: number;
  wroughtRivets: boolean;
  compartment: number;
  energy: number;       // J absorbed
  span: number;         // effective panel half-span (m)
  dent: number;         // m
  strain: number;
  seamLen: number;      // m of seam affected
  seamGap: number;      // m
  holeArea: number;     // m²
  /** Height of plating severed by cuts across the cell (m): a slit across the plate carries no load. */
  cutY: number;
  opening: Opening | null;
  leakPos: Vec3 | null;
}

export type ScrewContact = 'ground' | 'ice' | 'steel';
export type DamageVisual =
  | { type: 'dent'; x: number; y: number; side: number; radius: number; depth: number }
  | { type: 'hole'; x: number; y: number; side: number; radius: number }
  | { type: 'slit'; ax: number; ay: number; bx: number; by: number; side: number; width: number }
  | { type: 'seam'; ax: number; ay: number; bx: number; by: number; side: number }
  | { type: 'scrape'; ax: number; ay: number; bx: number; by: number; side: number; width: number }
  | { type: 'scorch'; x: number; y: number; side: number; radius: number }
  | { type: 'crush'; c: Crush }
  /** One of her screws struck something solid while turning: its blades are cut back by `depth` m from the tips. */
  | { type: 'screw'; material: ScrewContact; key: 'port' | 'starboard' | 'centre'; depth: number }
  | { type: 'reset' };

export interface ImpactResult { dent: number; leakAdded: number; tore: boolean; seamOpened: boolean }

export class HullDamage {
  readonly cells: DamageCell[] = [];
  readonly nx: number; readonly ny: number;
  readonly xMin: number; readonly xMax: number; readonly yMax: number;
  /** Sea temperature (°C): cold steel is brittle [NIST]. */
  waterTempC = -2;
  onVisual: ((v: DamageVisual) => void)[] = [];
  /** Running total of energy absorbed (J), for display. */
  totalEnergy = 0;
  /** Cell boundaries along x: the plate grid, broken at every watertight bulkhead. */
  readonly xEdges: number[];
  /**
   * Damage to the strength deck and the houses on it (explosions and cuts from above): each takes
   * away `loss` (0–1) of the section's strength at x, tapering to nothing `reach` m away.
   */
  readonly deckHits: { x: number; reach: number; loss: number }[] = [];
  /**
   * Where cuts sever the side shell across the ship's length: height `dy` (m) of plating cut through
   * at (x, y) on a side. A slit running fore and aft severs nothing; one running up the side severs
   * the section right there, however narrow it is.
   */
  readonly sectionCuts: { x: number; y: number; dy: number; side: number }[] = [];
  /** The same cuts by place, so going over one again severs nothing twice. */
  private readonly cutBins = new Map<string, { x: number; y: number; dy: number; side: number }>();
  /** Deck already severed, per metre of length: one flag per DECK_STRIP of breadth. */
  private readonly deckCut = new Map<number, Uint8Array>();
  /** Openings made by deck cuts: a long drag widens one slit instead of adding an orifice every metre. */
  private deckSlits: { o: Opening; side: number }[] = [];

  constructor(readonly hull: ParametricHull, readonly flooding: FloodingSystem, readonly comps: CompartmentGeom[]) {
    this.xMin = -hull.counterLength;
    this.xMax = hull.LBP;
    this.yMax = hull.top(hull.LBP) + 0.5;
    // Plates ≈ 9.1 m long, but no cell spans a bulkhead: damage on either side of one floods the
    // compartment it is in, and a blow right on it floods both.
    const nGrid = Math.ceil((this.xMax - this.xMin) / PLATE_LENGTH);
    const gdx = (this.xMax - this.xMin) / nGrid;
    const bx = [...new Set(comps.flatMap((c) => [c.xAft, c.xFwd]))].filter((x) => x > this.xMin + 0.5 && x < this.xMax - 0.5);
    const edges = [this.xMin, this.xMax, ...bx];
    for (let i = 1; i < nGrid; i++) {
      const x = this.xMin + i * gdx;
      if (bx.every((b) => Math.abs(b - x) > 1.5)) edges.push(x);
    }
    this.xEdges = edges.sort((a, b) => a - b);
    this.nx = this.xEdges.length - 1;
    this.ny = Math.ceil(this.yMax / PLATE_HEIGHT);
    const dy = this.yMax / this.ny;
    const L = hull.LBP;
    for (const side of [1, -1] as const) {
      for (let i = 0; i < this.nx; i++) {
        for (let j = 0; j < this.ny; j++) {
          const x0 = this.xEdges[i], x1 = this.xEdges[i + 1], xm = (x0 + x1) / 2;
          const ends = xm < 0.2 * L || xm > 0.8 * L;
          // ≈1 in amidships, thinning to ≈ 3/4 in at the ends [TC] (taper shape is an estimate).
          const fEnd = clamp(Math.min(xm / (0.25 * L), (L - xm) / (0.25 * L)), 0, 1);
          let t = 0.0191 + (0.0254 - 0.0191) * fEnd;
          if (j === this.ny - 1 || j === 0) t *= 1.25; // sheer strake / keel strake heavier — estimate
          this.cells.push({
            side, i, j, x0, x1, y0: j * dy, y1: (j + 1) * dy, thickness: t, wroughtRivets: ends,
            compartment: this.compartmentAt(xm), energy: 0, span: FRAME_SPACING, dent: 0, strain: 0,
            seamLen: 0, seamGap: 0, holeArea: 0, cutY: 0, opening: null, leakPos: null,
          });
        }
      }
    }
  }

  get tearStrain() {
    // Brittle at ice-water temperature (≤ 5 % ductile fracture), recovering toward the room-temperature
    // 29–31 % elongation as the transition (+40 °C) is approached [NIST]. Mapping is an estimate.
    return 0.1 + 0.15 * clamp((this.waterTempC + 2) / 42, 0, 1);
  }

  compartmentAt(x: number): number {
    for (const c of this.comps) if (x >= c.xAft && x < c.xFwd) return c.index;
    return x < this.comps[0].xAft ? this.comps[0].index : this.comps[this.comps.length - 1].index;
  }

  /** Index of the cell column containing x (−1 outside). */
  private column(x: number) {
    const e = this.xEdges;
    if (x < e[0] || x >= e[e.length - 1]) return -1;
    let lo = 0, hi = e.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (e[m] <= x) lo = m; else hi = m; }
    return lo;
  }

  cellAt(x: number, y: number, side: number): DamageCell | null {
    const i = this.column(x);
    const j = Math.floor((y / this.yMax) * this.ny);
    if (i < 0 || i >= this.nx || j < 0 || j >= this.ny) return null;
    return this.cells[(side > 0 ? 0 : this.nx * this.ny) + i * this.ny + j];
  }

  /** Point on the shell at (x, y) on a side (ship frame). */
  surfacePoint(x: number, y: number, side: number): Vec3 {
    return v3(x, y, side * this.hull.halfBreadth(x, y));
  }

  leakArea(c: DamageCell) { return c.holeArea + c.seamLen * c.seamGap; }

  totalLeakArea() { let a = 0; for (const c of this.cells) a += this.leakArea(c); return a; }

  /** The structure driven in as a whole at a point (a ramming, a strike on the bottom): see CrumpleField. */
  crush(c: Crush) { this.field.crush(c); this.emit({ type: 'crush', c }); }
  /** How far her structure has been crushed so far (the same field the drawing follows; the sea floor's contact reads it). */
  readonly field = new CrumpleField();

  /** A screw of hers has struck something: its blades lose their tips (drawn, and so its thrust, by whoever draws her). */
  screwStrike(key: 'port' | 'starboard' | 'centre', depth: number, material: ScrewContact = 'steel') { this.emit({ type: 'screw', key, depth, material }); }

  private emit(v: DamageVisual) { for (const f of this.onVisual) f(v); }

  /** Cells within `reach` of (x, y) on one side, with Gaussian weights normalised to 1. */
  private around(x: number, y: number, side: number, radius: number) {
    const reach = radius * 2 + PLATE_HEIGHT * 0.5;
    const out: { c: DamageCell; w: number }[] = [];
    let sum = 0;
    for (const c of this.cells) {
      if (c.side !== side || c.x1 < x - reach || c.x0 > x + reach || c.y1 < y - reach || c.y0 > y + reach) continue;
      const cx = clamp(x, c.x0, c.x1), cy = clamp(y, c.y0, c.y1); // nearest point of the cell
      const d = Math.hypot(cx - x, cy - y);
      const w = Math.exp(-((d / Math.max(radius, 0.3)) ** 2));
      if (w < 0.01) continue;
      out.push({ c, w });
      sum += w;
    }
    for (const o of out) o.w /= sum || 1;
    return out;
  }

  /** Update a cell's dent/strain/leaks from its absorbed energy; returns leak added (m²). */
  private settle(c: DamageCell, simTime: number, hitPos: Vec3 | null, seamPath = 0): { leak: number; tore: boolean; seam: boolean } {
    const before = this.leakArea(c);
    const stiff = (2 * Math.PI / 3) * STEEL.yield * c.thickness;
    c.dent = Math.sqrt(c.energy / stiff);
    // Approximate the clearance to Britannic’s inner side in machinery spaces.
    // Outer plating can dent before the inner skin starts leaking.
    const doubleSide = this.hull.p.name === 'HMHS Britannic' && /boiler room|engine room/i.test(this.comps[c.compartment].name) && c.y0 < 14.2;
    const penetration = doubleSide ? Math.max(0, c.dent - 0.9) : c.dent;
    c.strain = (2 / 3) * (penetration / c.span) ** 2;
    const eSeam = c.wroughtRivets ? SEAM_STRAIN.wroughtIron : SEAM_STRAIN.steel;
    let seam = false, tore = false;
    if (c.strain > eSeam) {
      const gap = clamp((c.strain - eSeam) * 0.4, 0, 0.05);
      if (gap > c.seamGap + 1e-4 || seamPath > 0) seam = c.seamGap === 0;
      c.seamGap = Math.max(c.seamGap, gap);
      // A dent opens seams around it (half its perimeter); a rubbing contact opens the seam it runs along.
      c.seamLen = seamPath > 0 ? Math.min(c.seamLen + seamPath, 2 * (c.x1 - c.x0)) : Math.max(c.seamLen, Math.min(Math.PI * c.span, 2 * (c.x1 - c.x0)));
    }
    const eTear = this.tearStrain;
    if (c.strain > eTear) {
      const r = c.span * clamp(((c.strain - eTear) / eTear) * 0.8 + 0.3, 0, 1);
      const a = Math.min(Math.PI * r * r, (c.x1 - c.x0) * (c.y1 - c.y0));
      if (a > c.holeArea) { c.holeArea = a; tore = true; }
    }
    const added = this.leakArea(c) - before;
    if (added > 1e-6) this.syncOpening(c, simTime, hitPos);
    return { leak: added, tore, seam };
  }

  private syncOpening(c: DamageCell, simTime: number, hitPos: Vec3 | null) {
    const area = this.leakArea(c);
    if (!c.leakPos) c.leakPos = hitPos ?? this.surfacePoint((c.x0 + c.x1) / 2, (c.y0 + c.y1) / 2, c.side);
    if (!c.opening) {
      const name = this.comps[c.compartment]?.name ?? '';
      const kind = c.holeArea > 0 ? 'Hole' : 'Sprung seams';
      c.opening = this.flooding.addBreach(c.compartment, c.leakPos, area, `${kind} — ${name} (${c.side > 0 ? 'stbd' : 'port'})`, simTime);
    } else {
      c.opening.area = area;
      if (c.holeArea > 0) c.opening.label = c.opening.label.replace('Sprung seams', 'Hole');
    }
  }

  /**
   * Damage at or across a watertight bulkhead tears it where it meets the shell: an opening between
   * the two compartments (as well as to the sea), so water runs from one into the other.
   * `x` is where the damage reaches; anything within `reach` m of a bulkhead counts.
   */
  private rupture(x: number, y: number, side: number, reach: number, area: number, simTime: number) {
    if (area <= 1e-4) return;
    const bhs = this.flooding.bulkheads;
    for (let k = 0; k < bhs.length; k++) {
      const b = bhs[k];
      if (Math.abs(b.x - x) > reach || y > b.topY) continue;
      const pos = v3(b.x, clamp(y, 0.5, b.topY - 0.2), side * Math.max(0.5, this.hull.halfBreadth(b.x, y) - 0.6));
      this.flooding.addRupture(k, pos, area, simTime);
    }
  }

  /**
   * A blow at a point (ship frame) delivering `energy` joules over a contact of `radius` metres.
   * Used by the hammer, collisions (M5) and as the building block of the other tools.
   */
  impact(p: Vec3, energy: number, radius: number, simTime: number, opts: { seamPath?: number; visual?: boolean } = {}): ImpactResult {
    const side = p.z >= 0 ? 1 : -1;
    const res: ImpactResult = { dent: 0, leakAdded: 0, tore: false, seamOpened: false };
    this.totalEnergy += energy;
    for (const { c, w } of this.around(p.x, p.y, side, radius)) {
      c.energy += energy * w;
      c.span = Math.max(c.span, Math.min(radius, 4));
      const s = this.settle(c, simTime, w > 0.3 ? v3(p.x, p.y, p.z) : null, (opts.seamPath ?? 0) * w);
      res.leakAdded += s.leak;
      res.tore ||= s.tore;
      res.seamOpened ||= s.seam;
      res.dent = Math.max(res.dent, c.dent);
      if (s.tore) this.emit({ type: 'hole', x: clamp(p.x, c.x0, c.x1), y: clamp(p.y, c.y0, c.y1), side, radius: Math.sqrt(c.holeArea / Math.PI) });
      if (s.seam && !opts.seamPath) {
        // The nearest plate edge springs: draw the seam (a butt or a lap seam).
        const yEdge = Math.abs(p.y - c.y0) < Math.abs(p.y - c.y1) ? c.y0 : c.y1;
        this.emit({ type: 'seam', ax: Math.max(c.x0, p.x - c.span * 1.5), ay: yEdge, bx: Math.min(c.x1, p.x + c.span * 1.5), by: yEdge, side });
      }
    }
    if (opts.visual !== false) this.emit({ type: 'dent', x: p.x, y: p.y, side, radius: Math.max(radius, FRAME_SPACING), depth: Math.min(res.dent, 2) });
    // A tear or sprung seams at a bulkhead spring the bulkhead's edge too.
    if (res.leakAdded > 0) this.rupture(p.x, p.y, side, Math.max(0.6, radius * 0.8), res.leakAdded * (res.tore ? 0.5 : 0.25), simTime);
    return res;
  }

  /**
   * Iceberg / grounding contact sliding along the hull from a to b (ship frame): energy per metre of
   * travel. Rivet heads shear and seams spring along the path [NIST]; scraped paint marks the track.
   */
  rub(a: Vec3, b: Vec3, energyPerMetre: number, radius: number, simTime: number): ImpactResult {
    const side = b.z >= 0 ? 1 : -1;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const res: ImpactResult = { dent: 0, leakAdded: 0, tore: false, seamOpened: false };
    const n = Math.max(1, Math.ceil(len / 0.5));
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n;
      const p = v3(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, side * this.hull.halfBreadth(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t));
      const r = this.impact(p, (energyPerMetre * len) / n, radius, simTime, { seamPath: len / n, visual: false });
      res.leakAdded += r.leakAdded; res.tore ||= r.tore; res.seamOpened ||= r.seamOpened; res.dent = Math.max(res.dent, r.dent);
      const c = this.cellAt(p.x, p.y, side);
      if (c && c.seamGap > 0) this.emit({ type: 'seam', ax: a.x + (b.x - a.x) * (k / n), ay: p.y, bx: a.x + (b.x - a.x) * ((k + 1) / n), by: p.y, side });
    }
    this.emit({ type: 'scrape', ax: a.x, ay: a.y, bx: b.x, by: b.y, side, width: radius * 1.6 });
    if (res.dent > 0.05) this.emit({ type: 'dent', x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, side, radius: Math.max(radius, FRAME_SPACING), depth: Math.min(res.dent, 1) });
    return res;
  }

  /**
   * Book `dy` metres of side plating at (x, y) as severed across the ship's length. Returns how much of
   * it was still whole: going over the same cut again takes nothing more away.
   */
  private sever(x: number, y: number, dy: number, side: number) {
    const ix = Math.round(x / CUT_BIN);
    let fresh = 0;
    for (let j = Math.floor((y - dy / 2) / CUT_BIN); j * CUT_BIN < y + dy / 2; j++) {
      const part = Math.min(y + dy / 2, (j + 1) * CUT_BIN) - Math.max(y - dy / 2, j * CUT_BIN);
      if (part <= 0) continue;
      const key = `${side}|${ix}|${j}`;
      let b = this.cutBins.get(key);
      if (!b) { b = { x, y: (j + 0.5) * CUT_BIN, dy: 0, side }; this.cutBins.set(key, b); this.sectionCuts.push(b); }
      const add = Math.min(part, CUT_BIN - b.dy);
      b.dy += add; fresh += add;
    }
    return fresh;
  }

  /** Slicer: cut a slit of `width` metres along a → b (ship frame, same side). */
  cut(a: Vec3, b: Vec3, width: number, simTime: number): number {
    const side = (a.z + b.z) >= 0 ? 1 : -1;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const n = Math.max(1, Math.ceil(len / 0.25));
    let added = 0;
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n;
      const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
      const c = this.cellAt(x, y, side);
      if (!c) continue;
      const before = this.leakArea(c);
      c.holeArea = Math.min(c.holeArea + (len / n) * width, (c.x1 - c.x0) * (c.y1 - c.y0));
      if (Math.abs(b.y - a.y) > 1e-3) c.cutY = Math.min(c.y1 - c.y0, c.cutY + this.sever(x, y, Math.abs(b.y - a.y) / n, side));
      added += this.leakArea(c) - before;
      if (!c.leakPos) c.leakPos = this.surfacePoint(x, y, side);
      this.syncOpening(c, simTime, null);
    }
    // A cut across a bulkhead slices into it: the slit runs on through the bulkhead plating.
    for (const bh of this.flooding.bulkheads) {
      if ((a.x - bh.x) * (b.x - bh.x) > 0 && Math.min(Math.abs(a.x - bh.x), Math.abs(b.x - bh.x)) > 0.3) continue;
      const tt = Math.abs(b.x - a.x) > 1e-6 ? clamp((bh.x - a.x) / (b.x - a.x), 0, 1) : 0.5;
      this.rupture(bh.x, a.y + (b.y - a.y) * tt, side, 0.31, Math.max(width * 1.5, width * Math.abs(b.y - a.y)), simTime);
    }
    this.emit({ type: 'slit', ax: a.x, ay: a.y, bx: b.x, by: b.y, side, width });
    return added;
  }

  /**
   * Explosion of `kgTNT` at `standoff` metres off the hull at p (ship frame).
   * Hole radius from a contact-charge scaling R ≈ k·W^⅓·√(t₀/t) (k: 0.55 underwater, 0.3 in air —
   * estimates fitted to WWI torpedo holes of ~5–9 m); surrounding plating dented by the share of the
   * charge's energy the hull intercepts. Returns the impulse (N·s) to apply to the ship, along −normal.
   */
  explode(p: Vec3, kgTNT: number, standoff: number, underwater: boolean, simTime: number) {
    const side = p.z >= 0 ? 1 : -1;
    const W3 = Math.cbrt(Math.max(kgTNT, 0.01));
    const c0 = this.cellAt(p.x, p.y, side);
    const t = c0?.thickness ?? 0.0254;
    const k = underwater ? 0.55 : 0.3;
    const fall = clamp(1 - standoff / (1.5 * W3), 0, 1);
    const holeR = k * W3 * Math.sqrt(0.0254 / t) * fall;
    const res = { holeRadius: holeR, leakAdded: 0, impulse: 0, damageRadius: 0 };
    // Plating energy: a fraction of the chemical energy (4.184 MJ/kg) reaches the hull.
    const eta = (underwater ? 0.1 : 0.025) * clamp(1 / (1 + (standoff / W3) ** 2), 0, 1);
    const E = kgTNT * 4.184e6 * eta;
    const dmgR = Math.max(holeR * 2.5, W3 * (underwater ? 1.6 : 0.9) + standoff * 0.5);
    res.damageRadius = dmgR;
    const r = this.impact(p, E, dmgR, simTime, { visual: true });
    res.leakAdded += r.leakAdded;
    if (holeR > 0.05) {
      // Punch the hole: every cell whose area overlaps the disc loses that overlap.
      for (const c of this.cells) {
        if (c.side !== side || c.x1 < p.x - holeR || c.x0 > p.x + holeR || c.y1 < p.y - holeR || c.y0 > p.y + holeR) continue;
        const ov = discRectOverlap(p.x, p.y, holeR, c.x0, c.y0, c.x1, c.y1);
        if (ov <= 0) continue;
        const before = this.leakArea(c);
        c.holeArea = Math.min(c.holeArea + ov, (c.x1 - c.x0) * (c.y1 - c.y0));
        res.leakAdded += this.leakArea(c) - before;
        this.syncOpening(c, simTime, v3(clamp(p.x, c.x0, c.x1), clamp(p.y, c.y0, c.y1), side * this.hull.halfBreadth(clamp(p.x, c.x0, c.x1), clamp(p.y, c.y0, c.y1))));
      }
      this.emit({ type: 'hole', x: p.x, y: p.y, side, radius: holeR });
      // The blast tears any bulkhead the hole reaches: an opening as wide as the hole is there.
      for (const bh of this.flooding.bulkheads) {
        const d = Math.abs(bh.x - p.x);
        if (d < holeR) this.rupture(bh.x, p.y, side, 0.01, 2 * Math.sqrt(holeR * holeR - d * d) * holeR * 0.6, simTime);
      }
    }
    // Near the top of the side the blast also buckles the strength deck.
    const top = this.hull.top(clamp(p.x, 0, this.hull.LBP));
    if (top - p.y < dmgR) this.deckDamage(p.x, dmgR, 0.35 * clamp(1 - (top - p.y) / dmgR, 0, 1) * clamp(dmgR / 12, 0.1, 1));
    this.emit({ type: 'scorch', x: p.x, y: p.y, side, radius: Math.max(holeR * 1.8, W3 * 0.6) });
    // Momentum: gas and water pushed against the hull — a rough figure; whipping of the girder is M6.
    res.impulse = (underwater ? 2e4 : 4e3) * Math.pow(kgTNT, 0.8) * clamp(1 / (1 + standoff / W3), 0, 1);
    return res;
  }

  /** Strength lost from the deck at x (combined with what is already lost there). */
  private deckDamage(x: number, reach: number, loss: number) {
    if (loss <= 0.002) return;
    const near = this.deckHits.find((h) => Math.abs(h.x - x) < 0.5 && Math.abs(h.reach - Math.max(1, reach)) < 0.5);
    if (near) { near.loss = clamp(1 - (1 - near.loss) * (1 - loss), 0, 0.95); return; }
    this.deckHits.push({ x, reach: Math.max(1, reach), loss: clamp(loss, 0, 0.95) });
  }

  /**
   * A charge on the deck or superstructure at p (ship frame; y the deck it lies on). It blows a hole
   * through the deck (water gets in there once the deck goes under) and buckles the deck plating
   * around it, the top flange of the hull girder: how much of the breadth is wrecked sets how much
   * strength is lost there. Returns the hole radius and the radius of damage.
   */
  explodeTop(p: Vec3, kgTNT: number, simTime: number) {
    const W3 = Math.cbrt(Math.max(kgTNT, 0.01));
    const holeR = 0.3 * W3;                       // as for a contact charge in air on ≈ 1 in plate
    const dmgR = 0.9 * W3 + holeR;
    const xc = clamp(p.x, 0, this.hull.LBP);
    const breadth = 2 * this.hull.halfBreadth(xc, this.hull.top(xc) - 0.1);
    this.deckDamage(p.x, dmgR * 1.5, 0.55 * clamp((2 * dmgR) / Math.max(breadth, 1), 0, 1));
    const comp = this.compartmentAt(p.x);
    const name = this.comps[comp]?.name ?? '';
    this.flooding.addBreach(comp, v3(p.x, Math.min(p.y, this.hull.top(xc)), p.z), Math.PI * holeR * holeR, `Deck blown open — ${name}`, simTime);
    this.totalEnergy += kgTNT * 4.184e6 * 0.03;
    return { holeRadius: holeR, damageRadius: dmgR };
  }

  /**
   * Slicer across the deck from a to b (ship frame): the deck plating is severed across the width of
   * the cut, and the slit lets water in once it goes under.
   */
  cutDeck(a: Vec3, b: Vec3, width: number, simTime: number) {
    const xm = (a.x + b.x) / 2, xc = clamp(xm, 0, this.hull.LBP);
    const breadth = 2 * this.hull.halfBreadth(xc, this.hull.top(xc) - 0.1);
    const across = this.severDeck(a, b);
    this.deckDamage(xm, 1 + Math.abs(b.x - a.x) / 2, 0.6 * clamp(across / Math.max(breadth, 1), 0, 1));
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const comp = this.compartmentAt(xm), zm = (a.z + b.z) / 2, side = Math.sign(zm);
    const slit = this.deckSlits.find((s) => s.o.compartment === comp && s.side === side && Math.abs(s.o.pos.x - xm) < DECK_SLIT_MERGE);
    if (slit) {
      // One orifice for the slit, at the middle of its area.
      const o = slit.o, add = len * width, f = add / Math.max(1e-9, o.area + add);
      o.pos.x += (xm - o.pos.x) * f; o.pos.z += (zm - o.pos.z) * f;
      o.area += add;
      return;
    }
    const o = this.flooding.addBreach(comp, v3(xm, Math.min((a.y + b.y) / 2, this.hull.top(xc)), zm), len * width, `Deck cut — ${this.comps[comp]?.name ?? ''}`, simTime);
    this.deckSlits.push({ o, side });
  }

  /** Breadth (m) of deck that a cut from a to b severs and no earlier cut there had. */
  private severDeck(a: Vec3, b: Vec3) {
    const ix = Math.round((a.x + b.x) / 2), z0 = Math.min(a.z, b.z), z1 = Math.max(a.z, b.z);
    if (z1 - z0 < 1e-3) return 0;
    let row = this.deckCut.get(ix);
    if (!row) this.deckCut.set(ix, (row = new Uint8Array(2 * DECK_HALF / DECK_STRIP)));
    const j0 = clamp(Math.floor((z0 + DECK_HALF) / DECK_STRIP), 0, row.length - 1), j1 = clamp(Math.ceil((z1 + DECK_HALF) / DECK_STRIP), j0 + 1, row.length);
    let fresh = 0;
    for (let j = j0; j < j1; j++) if (!row[j]) { row[j] = 1; fresh++; }
    return Math.min(z1 - z0, fresh * DECK_STRIP);
  }

  /** A plate torn out by a pull (or anything else) — hole of `area` m² at p. */
  tear(p: Vec3, area: number, simTime: number) {
    const side = p.z >= 0 ? 1 : -1;
    const c = this.cellAt(p.x, p.y, side);
    if (!c) return 0;
    const before = this.leakArea(c);
    c.holeArea = Math.min(c.holeArea + area, (c.x1 - c.x0) * (c.y1 - c.y0));
    c.leakPos ??= v3(p.x, p.y, p.z);
    this.syncOpening(c, simTime, v3(p.x, p.y, p.z));
    this.emit({ type: 'hole', x: p.x, y: p.y, side, radius: Math.sqrt(area / Math.PI) });
    return this.leakArea(c) - before;
  }

  /** Visual-only hole torn by a blast for damage whose flooding is set down elsewhere (the calibrated mine of 1916). */
  markHole(x: number, y: number, side: number, radius: number) {
    this.emit({ type: 'scorch', x, y, side, radius: radius * 1.8 });
    this.emit({ type: 'dent', x, y, side, radius: radius * 2.2, depth: 1.2 });
    this.emit({ type: 'hole', x, y, side, radius });
  }

  /** Visual-only seam line for damage created elsewhere (the calibrated 1912 breaches). */
  markSeam(x0: number, x1: number, y: number, side: number) {
    this.emit({ type: 'scrape', ax: x0, ay: y, bx: x1, by: y, side, width: 0.9 });
    this.emit({ type: 'seam', ax: x0, ay: y, bx: x1, by: y, side });
  }

  /**
   * Plate tear-out capacity for a pull spread over a grip of diameter d (N). The Pull tool grips like
   * pliers, a ≈ 2.5 m bite of plating and its frames, so it can wrench the hull rather than pop rivets.
   */
  pullCapacity(p: Vec3, attachDiameter = 2.5) {
    const c = this.cellAt(p.x, p.y, p.z >= 0 ? 1 : -1);
    return STEEL.ultimate * (c?.thickness ?? 0.0254) * Math.PI * attachDiameter;
  }

  reset() {
    for (const c of this.cells) {
      c.energy = 0; c.span = FRAME_SPACING; c.dent = 0; c.strain = 0; c.seamLen = 0; c.seamGap = 0; c.holeArea = 0; c.cutY = 0;
      c.opening = null; c.leakPos = null;
    }
    this.totalEnergy = 0;
    this.deckHits.length = 0;
    this.sectionCuts.length = 0;
    this.cutBins.clear();
    this.deckCut.clear();
    this.deckSlits = [];
    this.field.reset();
    this.emit({ type: 'reset' });
  }
}

/** Area of overlap between a disc and an axis-aligned rectangle (numerical, 12×12 samples). */
function discRectOverlap(cx: number, cy: number, r: number, x0: number, y0: number, x1: number, y1: number) {
  const N = 12;
  const dx = (x1 - x0) / N, dy = (y1 - y0) / N;
  let n = 0;
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const x = x0 + (i + 0.5) * dx, y = y0 + (j + 0.5) * dy;
    if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) n++;
  }
  return n * dx * dy;
}
