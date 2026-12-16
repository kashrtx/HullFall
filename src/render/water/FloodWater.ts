import { clamp, type Vec3 } from '../../core/math';
import type { CompartmentGeom } from '../../sim/Compartments';
import type { FloodSurface } from '../../sim/FloodSurface';
import type { ParametricHull } from '../../ship/HullForm';

/** Rows of triangles down the side walls; heights a station's breadth is tabled at. */
const ROWS = 5, LEVELS = 16;
/** How far above the level (m) a surge is drawn running up a rising floor. */
const RUN_UP = 0.5;
/** Time (s) over which the drawn surface follows the columns, and the most its edge is carried on past them (m). */
const SETTLE = 0.16, EDGE = 0.2;
/** Spaces smaller than this (m³) are drawn with their level surface. */
const SMALLEST = 2000;

interface Shape { x: Float32Array; floor: Float32Array; top: Float32Array; hb: Float32Array; y: Float32Array; z: Float32Array; at: Float32Array; drawnAt: number }

/**
 * A flooded space's water as a closed body: the surface FloodSurface has it at, fitted to the hull's breadth at
 * that height, with walls down to the floor. Near full, or far over, it goes over to the level plane (`trust`).
 */
export class FloodWater {
  private readonly shapes: Shape[];
  private readonly col = { y: 0, hb: 0 };

  constructor(private readonly comps: readonly CompartmentGeom[], private readonly surface: FloodSurface, hull: ParametricHull,
    private readonly inward: (x: number, y: number, side: number) => number = () => 0) {
    const J = surface.across;
    this.shapes = comps.map((c, n) => {
      const I = surface.stations(n).length, N = I + 1;
      const x = new Float32Array(N), floor = new Float32Array(N), top = new Float32Array(N), hb = new Float32Array(N * (LEVELS + 1));
      for (let i = 0; i < N; i++) {
        const xi = clamp(c.xAft + ((c.xFwd - c.xAft) * i) / I, c.xAft + 0.05, c.xFwd - 0.05);
        x[i] = xi; floor[i] = c.floorY(xi); top[i] = Math.max(floor[i] + 0.01, hull.top(xi));
        for (let k = 0; k <= LEVELS; k++) {
          const h = hull.halfBreadth(xi, floor[i] + ((top[i] - floor[i]) * k) / LEVELS);
          // (A hand's breadth inside the frames, as the level bodies of water are.)
          hb[i * (LEVELS + 1) + k] = h - Math.min(0.45, 0.3 * h);
        }
      }
      return { x, floor, top, hb, y: new Float32Array(N * (J + 1)), z: new Float32Array(N * (J + 1)), at: new Float32Array(N), drawnAt: -1e9 };
    });
  }

  /** Whether the moving surface is drawn for a space now (if not, the level body of water is). */
  draws(c: number, up: Vec3): boolean {
    // (The afterpeak keeps its own body: the counter and the screw's opening are no floor and walls.)
    // (Nor the forepeak: a few columns up a steep stem never lie still, and there is no room in it to slosh.)
    return this.comps[c].xAft > 4 && this.comps[c].capacity > SMALLEST && this.surface.trust(c, up) > 0;
  }

  /**
   * Writes its triangles and their normals; returns how many vertices.
   * @param d the level plane's: up·p = d in the ship's frame
   */
  write(c: number, up: Vec3, d: number, pos: Float32Array, nor: Float32Array): number {
    const S = this.shapes[c], sf = this.surface, col = this.col, I = S.x.length - 1, J = sf.across, W = J + 1, trust = sf.trust(c, up);
    const halfAt = (i: number, y: number, t: number) => {
      const f = clamp((y - S.floor[i]) / (S.top[i] - S.floor[i]), 0, 1) * LEVELS, k = Math.min(LEVELS - 1, Math.floor(f)), o = i * (LEVELS + 1) + k;
      const built = S.hb[o] + (S.hb[o + 1] - S.hb[o]) * (f - k);
      // (Its walls go in with plating that is stove in, or they would stand out through it.)
      return Math.max(Math.min(built, 0.1), built - this.inward(S.x[i], y, t < 0 ? -1 : 1));
    };
    const height = (i: number, j: number) => {
      sf.column(c, i, j, col);
      // (An empty column stands at its floor: up the stem, that is metres over the water.)
      const level = (d - up.x * 0.5 * (S.x[i] + S.x[i + 1])) / Math.max(up.y, 0.2);
      return 0.5 * (S.floor[i] + S.floor[i + 1]) > level + RUN_UP ? Math.min(col.y, level) : col.y;
    };
    // Where the floor rises clear of the water (the stem) it ends: dry floor is not drawn as water lying on it.
    const over = (i: number) => S.floor[i] - (d - up.x * S.x[i]) / Math.max(up.y, 0.2) - RUN_UP;
    let first = 0, last = I;
    while (first < I && over(first) > 0) first++;
    while (last > first && over(last) > 0) last--;
    const shore = (wet: number, dry: number) => S.x[wet] + ((S.x[dry] - S.x[wet]) * -over(wet)) / (over(dry) - over(wet));
    const aft = first > 0 && first <= last && over(first) <= 0 ? shore(first, first - 1) : S.x[first];
    const fore = last < I && over(last) <= 0 ? shore(last, last + 1) : S.x[last];
    for (let i = 0; i <= I; i++) S.at[i] = i < first ? aft : i > last ? fore : S.x[i];
    // Followed, not copied: what is left of the columns' chatter from one draw to the next is not seen.
    const now = performance.now(), since = (now - S.drawnAt) / 1000, follow = since > 0.5 || since < 0 ? 1 : 1 - Math.exp(-since / SETTLE);
    S.drawnAt = now;
    for (let i = 0; i <= I; i++) {
      const dry = i < first || i > last, rim = clamp(i, first, last);
      for (let j = 0; j <= J; j++) {
        // A corner stands between four columns.
        const i0 = Math.max(0, i - 1), i1 = Math.min(I - 1, i), j0 = Math.max(0, j - 1), j1 = Math.min(J - 1, j);
        let y = (height(i0, j0) + height(i1, j0) + height(i0, j1) + height(i1, j1)) / 4;
        // At the sides the slope is carried on: a heeled surface would flatten against the plating.
        if (j === 0) y += clamp(0.5 * (height(i1, 0) - height(i1, 1)), -EDGE, EDGE);
        else if (j === J) y += clamp(0.5 * (height(i1, J - 1) - height(i1, J - 2)), -EDGE, EDGE);
        const t = (j / J) * 2 - 1;
        if (trust < 1) {
          const level = (d - up.x * S.x[i] - up.z * t * halfAt(i, y, t)) / Math.max(up.y, 0.2);
          y = level + (y - level) * trust;
        }
        if (dry) y = (d - up.x * S.at[i]) / Math.max(up.y, 0.2) + RUN_UP * 0.2;
        y = clamp(y, S.floor[rim] + 0.02, S.top[rim]);
        y = S.y[i * W + j] + (y - S.y[i * W + j]) * follow;
        S.y[i * W + j] = y;
        S.z[i * W + j] = t * halfAt(rim, y, t) * (dry ? 0.25 : 1);
      }
    }

    let o = 0;
    const put = (x: number, y: number, z: number, nx: number, ny: number, nz: number) => {
      if (o + 3 > pos.length) return;
      pos[o] = x; pos[o + 1] = y; pos[o + 2] = z;
      nor[o] = nx; nor[o + 1] = ny; nor[o + 2] = nz;
      o += 3;
    };
    const top = (i: number, j: number) => {
      const a = Math.max(0, i - 1), b = Math.min(I, i + 1), e = Math.max(0, j - 1), f = Math.min(J, j + 1), k = i * W + j;
      const sx = (S.y[b * W + j] - S.y[a * W + j]) / Math.max(0.1, S.at[b] - S.at[a]);
      const sz = (S.y[i * W + f] - S.y[i * W + e]) / Math.max(0.5, S.z[i * W + f] - S.z[i * W + e]);
      const l = Math.hypot(sx, 1, sz);
      put(S.at[i], S.y[k], S.z[k], -sx / l, 1 / l, -sz / l);
    };
    for (let i = 0; i < I; i++) {
      for (let j = 0; j < J; j++) { top(i, j); top(i, j + 1); top(i + 1, j); top(i + 1, j); top(i, j + 1); top(i + 1, j + 1); }
    }
    // Walls: down the plating each side, and at each bulkhead.
    const wall = (i: number, j: number, r: number, nx: number, nz: number) => {
      const k = i * W + j, rim = clamp(i, first, last), y = S.floor[rim] + ((S.y[k] - S.floor[rim]) * r) / ROWS;
      put(S.at[i], y, r === ROWS ? S.z[k] : ((j / J) * 2 - 1) * halfAt(rim, y, (j / J) * 2 - 1) * (rim === i ? 1 : 0.25), nx, 0, nz);
    };
    const strip = (i0: number, j0: number, i1: number, j1: number, nx: number, nz: number) => {
      for (let r = 0; r < ROWS; r++) {
        wall(i0, j0, r, nx, nz); wall(i1, j1, r, nx, nz); wall(i0, j0, r + 1, nx, nz);
        wall(i0, j0, r + 1, nx, nz); wall(i1, j1, r, nx, nz); wall(i1, j1, r + 1, nx, nz);
      }
    };
    for (let i = 0; i < I; i++) { strip(i, 0, i + 1, 0, 0, -1); strip(i, J, i + 1, J, 0, 1); }
    for (let j = 0; j < J; j++) { strip(0, j, 0, j + 1, -1, 0); strip(I, j, I, j + 1, 1, 0); }
    return o / 3;
  }
}
