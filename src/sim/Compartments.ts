import type { ParametricHull } from '../ship/HullForm';
import { DECK_HEIGHTS, type BulkheadDef, type CompartmentDef } from '../ship/titanic/subdivision';

/**
 * Compartment geometry for flooding.
 *
 * Each watertight compartment is a column from its floor (tank top, or keel for the peaks) up to the
 * top of the hull side. Below the top of its bulkheads it is watertight; above that, the spaces of
 * neighbouring compartments are open to each other (decks, corridors, stairwells), modelled as a weir
 * over the bulkhead top.
 *
 * Interior volume is represented by a weighted point cloud (weight = cell volume × permeability).
 * For any attitude the level of a given water volume is found by filling the cells from below, which
 * handles heel, trim, and even a capsized hull without special cases.
 */
export interface CompartmentGeom extends CompartmentDef {
  /** Per point (stride 6): x, y, z, weight (m³ of floodable space), cell height, cell width. Ship frame. */
  points: Float32Array;
  /**
   * The same cells by rows across the ship (stride 7): x, y, weight of one cell, cell height, cell width,
   * number of cells, z of the first (the row runs symmetrically to −z). See solveLevel.
   */
  rows: Float64Array;
  /** Centroid of the whole space (weighted). */
  centroid: { x: number; y: number; z: number };
  /** Cell length along x (uniform per compartment). */
  cellDx: number;
  capacity: number;
  /** Floodable capacity below the lower of its bulkhead tops. */
  watertightCapacity: number;
  floorY(x: number): number;
}

export interface BulkheadGeom extends BulkheadDef {
  /** Height of the bulkhead top (deck it reaches) at its position, ship frame. */
  topY: number;
  /** Half-breadth of the hull at the bulkhead top (weir width). */
  halfBreadthAtTop: number;
  floorY: number;
}

const UPPER_PERMEABILITY = 0.95; // accommodation & open deck spaces above the bulkhead deck

export function deckY(hull: ParametricHull, deck: keyof typeof DECK_HEIGHTS, x: number): number {
  // Decks follow the sheer line of the hull side.
  const sheer = hull.top(x) - hull.p.hullSideTop;
  return DECK_HEIGHTS[deck] + sheer;
}

export function buildCompartments(
  hull: ParametricHull,
  defs: CompartmentDef[],
  bulkheads: BulkheadDef[],
  res = { dx: 2.0, dy: 0.6, dz: 1.6 },
): { compartments: CompartmentGeom[]; bulkheads: BulkheadGeom[] } {
  const bgeom: BulkheadGeom[] = bulkheads.map((b) => {
    const topY = deckY(hull, b.reaches, b.x);
    return { ...b, topY, halfBreadthAtTop: hull.halfBreadth(b.x, topY), floorY: deckY(hull, 'tankTop', b.x) };
  });
  const byLetter = new Map(bgeom.map((b) => [b.letter, b]));

  const compartments = defs.map((d): CompartmentGeom => {
    const floorY = (x: number) => (d.floorOnKeel ? hull.bottom(x) : Math.max(hull.bottom(x), deckY(hull, 'tankTop', x)));
    const bA = d.bulkheadAft ? byLetter.get(d.bulkheadAft)! : null;
    const bF = d.bulkheadFwd ? byLetter.get(d.bulkheadFwd)! : null;
    const wtTop = Math.min(bA?.topY ?? Infinity, bF?.topY ?? Infinity);
    const pts: number[] = [], rows: number[] = [];
    let mx = 0, my = 0;
    let cap = 0, wtCap = 0;
    const nx = Math.max(2, Math.ceil((d.xFwd - d.xAft) / res.dx));
    const dx = (d.xFwd - d.xAft) / nx;
    for (let i = 0; i < nx; i++) {
      const x = d.xAft + (i + 0.5) * dx;
      const y0 = floorY(x), y1 = hull.top(x);
      if (y1 <= y0) continue;
      const ny = Math.max(1, Math.ceil((y1 - y0) / res.dy));
      const dy = (y1 - y0) / ny;
      for (let j = 0; j < ny; j++) {
        const y = y0 + (j + 0.5) * dy;
        const hb = hull.halfBreadth(x, y);
        if (hb <= 1e-3) continue;
        const perm = y < wtTop ? d.permeability : UPPER_PERMEABILITY;
        // Distribute the exact row volume over evenly spaced points across the breadth.
        const rowVol = 2 * hb * dx * dy * perm;
        const nz = Math.max(1, Math.round((2 * hb) / res.dz));
        const w = rowVol / nz;
        rows.push(x, y, w, dy, (2 * hb) / nz, nz, -hb + hb / nz);
        mx += rowVol * x; my += rowVol * y;
        for (let k = 0; k < nz; k++) {
          const z = -hb + ((k + 0.5) / nz) * 2 * hb;
          pts.push(x, y, z, w, dy, (2 * hb) / nz);
        }
        cap += rowVol;
        if (y < wtTop) wtCap += rowVol;
      }
    }
    return { ...d, points: new Float32Array(pts), rows: new Float64Array(rows), centroid: { x: mx / cap, y: my / cap, z: 0 }, cellDx: dx, capacity: cap, watertightCapacity: wtCap, floorY };
  });
  return { compartments, bulkheads: bgeom };
}

/** Result of solving the free surface of a given volume in a compartment. */
export interface LevelSolution {
  /** World height of the free surface. */
  level: number;
  /** Centroid of the water, ship frame. */
  cx: number; cy: number; cz: number;
  /** Free-surface area (dV/dlevel) at the level, m² — used for stable flow limiting. */
  surfaceArea: number;
  /** Lowest/highest world height of the compartment's space. */
  minY: number; maxY: number;
}

const ROW = 7;
// Sums below a level (filled by `below`).
let bV = 0, bA = 0, bX = 0, bY = 0, bZ = 0;

/**
 * Space below world height L (relative to the ship-frame origin): volume, dV/dL and first moments.
 * A cell fills evenly over the height it spans at this attitude. Rows wholly under or wholly dry are
 * taken in one go; only those the surface cuts are looked at cell by cell.
 */
function below(c: CompartmentGeom, up: { x: number; y: number; z: number }, L: number) {
  const R = c.rows, ux = up.x, uy = up.y, uz = up.z;
  const ax = Math.abs(ux) * c.cellDx, ay = Math.abs(uy), az = Math.abs(uz);
  let V = 0, A = 0, X = 0, Y = 0, Z = 0;
  for (let o = 0; o < R.length; o += ROW) {
    const e2 = ax + ay * R[o + 3] + az * R[o + 4];          // height one cell spans
    const n = R[o + 5], z0 = R[o + 6], w = R[o + 2];
    const mid = ux * R[o] + uy * R[o + 1] - e2 / 2, half = az * -z0;
    if (mid - half >= L) continue;
    if (mid + half + e2 <= L) { const W = w * n; V += W; X += W * R[o]; Y += W * R[o + 1]; continue; }
    const dz = R[o + 4], inv = 1 / e2;
    let sum = 0, sz = 0;
    for (let k = 0, z = z0; k < n; k++, z += dz) {
      const f = (L - (mid + uz * z)) * inv;
      if (f <= 0) continue;
      if (f >= 1) { sum += 1; sz += z; } else { sum += f; sz += z * f; A += w * inv; }
    }
    V += w * sum; X += w * sum * R[o]; Y += w * sum * R[o + 1]; Z += w * sz;
  }
  bV = V; bA = A; bX = X; bY = Y; bZ = Z;
}

/**
 * Free surface for `volume` m³ of water given the ship's attitude. Newton's method on the filled
 * volume (rising and piecewise linear in the level), kept inside a bracket; it starts from the last
 * level in `out`, so it usually takes two or three passes.
 * @param up world "up" expressed in the ship frame (unit vector)
 * @param originY world height of the ship-frame origin
 */
export function solveLevel(c: CompartmentGeom, volume: number, up: { x: number; y: number; z: number }, originY: number, out: LevelSolution): LevelSolution {
  const R = c.rows;
  const ax = Math.abs(up.x) * c.cellDx, ay = Math.abs(up.y), az = Math.abs(up.z);
  let mn = Infinity, mx = -Infinity;
  for (let o = 0; o < R.length; o += ROW) {
    const y = up.x * R[o] + up.y * R[o + 1], e = az * -R[o + 6] + 0.5 * (ax + ay * R[o + 3] + az * R[o + 4]);
    if (y - e < mn) mn = y - e;
    if (y + e > mx) mx = y + e;
  }
  const last = out.level - originY;
  out.minY = mn + originY; out.maxY = mx + originY;
  if (volume <= 1e-6) {
    out.level = out.minY; out.cx = out.cy = out.cz = 0; out.surfaceArea = 0;
    return out;
  }
  if (volume >= c.capacity * (1 - 1e-9)) {
    out.level = out.maxY; out.cx = c.centroid.x; out.cy = c.centroid.y; out.cz = c.centroid.z; out.surfaceArea = 0;
    return out;
  }
  let lo = mn, hi = mx;
  let L = last > mn && last < mx ? last : mn + (mx - mn) * (volume / c.capacity);
  const tol = 1e-7 * c.capacity;
  for (let it = 0; it < 60; it++) {
    below(c, up, L);
    const err = volume - bV;
    if (Math.abs(err) <= tol || hi - lo < 1e-9) break;
    if (err > 0) lo = L; else hi = L;
    const next = bA > 1e-9 ? L + err / bA : NaN;
    L = next > lo && next < hi ? next : (lo + hi) / 2;
  }
  out.level = L + originY;
  const V = Math.max(bV, 1e-12);
  out.cx = bX / V; out.cy = bY / V; out.cz = bZ / V;
  out.surfaceArea = bA;
  return out;
}
