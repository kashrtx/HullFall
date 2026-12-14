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
 * For any attitude the level of a given water volume is found by binning the points by world height,
 * which handles heel, trim, and even a capsized hull without special cases.
 */
export interface CompartmentGeom extends CompartmentDef {
  /** Per point (stride 6): x, y, z, weight (m³ of floodable space), cell height, cell width. Ship frame. */
  points: Float32Array;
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
    const pts: number[] = [];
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
        for (let k = 0; k < nz; k++) {
          const z = -hb + ((k + 0.5) / nz) * 2 * hb;
          pts.push(x, y, z, w, dy, (2 * hb) / nz);
        }
        cap += rowVol;
        if (y < wtTop) wtCap += rowVol;
      }
    }
    return { ...d, points: new Float32Array(pts), cellDx: dx, capacity: cap, watertightCapacity: wtCap, floorY };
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

const BINS = 128;
const binW = new Float64Array(BINS);
const binX = new Float64Array(BINS);
const binY = new Float64Array(BINS);
const binZ = new Float64Array(BINS);
let worldY = new Float64Array(0);
let halfExt = new Float64Array(0);
const STRIDE = 6;

/**
 * Free surface for `volume` m³ of water given the ship's attitude.
 * @param up world "up" expressed in the ship frame (unit vector)
 * @param originY world height of the ship-frame origin
 */
export function solveLevel(c: CompartmentGeom, volume: number, up: { x: number; y: number; z: number }, originY: number, out: LevelSolution): LevelSolution {
  const P = c.points;
  const n = P.length / STRIDE;
  if (worldY.length < n) { worldY = new Float64Array(n); halfExt = new Float64Array(n); }
  const ax = Math.abs(up.x) * c.cellDx, ay = Math.abs(up.y), az = Math.abs(up.z);
  let mn = Infinity, mx = -Infinity;
  for (let i = 0; i < n; i++) {
    const o = i * STRIDE;
    const y = up.x * P[o] + up.y * P[o + 1] + up.z * P[o + 2] + originY;
    // Each point stands for a cell; its vertical extent in the world depends on attitude.
    const e = 0.5 * (ax + ay * P[o + 4] + az * P[o + 5]);
    worldY[i] = y; halfExt[i] = e;
    if (y - e < mn) mn = y - e;
    if (y + e > mx) mx = y + e;
  }
  out.minY = mn; out.maxY = mx;
  if (volume <= 1e-6) {
    out.level = mn; out.cx = out.cy = out.cz = 0; out.surfaceArea = 0;
    return out;
  }
  binW.fill(0); binX.fill(0); binY.fill(0); binZ.fill(0);
  const bw = (mx - mn) / BINS;
  // Spread each cell's volume uniformly over the bins its vertical extent covers.
  for (let i = 0; i < n; i++) {
    const o = i * STRIDE;
    const lo = (worldY[i] - halfExt[i] - mn) / bw, hi = (worldY[i] + halfExt[i] - mn) / bw;
    const w = P[o + 3], span = Math.max(1e-9, hi - lo);
    const b0 = Math.max(0, Math.floor(lo)), b1 = Math.min(BINS - 1, Math.floor(hi));
    for (let b = b0; b <= b1; b++) {
      const f = (Math.min(hi, b + 1) - Math.max(lo, b)) / span;
      if (f <= 0) continue;
      const wf = w * f;
      binW[b] += wf; binX[b] += wf * P[o]; binY[b] += wf * P[o + 1]; binZ[b] += wf * P[o + 2];
    }
  }
  let acc = 0, sx = 0, sy = 0, sz = 0;
  for (let b = 0; b < BINS; b++) {
    if (acc + binW[b] >= volume && binW[b] > 0) {
      const f = (volume - acc) / binW[b];
      out.level = mn + (b + f) * bw;
      sx += binX[b] * f; sy += binY[b] * f; sz += binZ[b] * f;
      out.cx = sx / volume; out.cy = sy / volume; out.cz = sz / volume;
      out.surfaceArea = binW[b] / bw;
      return out;
    }
    acc += binW[b]; sx += binX[b]; sy += binY[b]; sz += binZ[b];
  }
  // Completely full.
  out.level = mx;
  out.cx = sx / acc; out.cy = sy / acc; out.cz = sz / acc;
  out.surfaceArea = 0;
  return out;
}
