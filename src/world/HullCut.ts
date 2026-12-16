import type { Vec3 } from '../core/math';

/**
 * Where the sea is not drawn because her hull stands in it: for every place along and up her, how far the hull
 * reaches to starboard of the centreline and how far to port. Both are signed, so a bow knocked bodily to one side
 * is an interval off the centreline (starboard −2, port 4: from 2 to 4 m to port).
 *
 * It was a half-breadth each side, which can only say "from the centreline out": an oblique blow then cut up to
 * 100 m² of open sea away beside the crushed bow, a straight-edged hole with what lay behind the water showing.
 */

export interface CutBox { w: number; h: number; xMin: number; xMax: number; yMax: number }

/**
 * The cut-out of her crushed plating: her sides as built, every point put where it has been pushed to (folds
 * and all), laid triangle by triangle into the table.
 *
 * @param built half-breadth as built at each texel's centre (w × h)
 * @param push where material built at a point has been pushed by
 * @param out starboard and port reach of each texel (2 × w × h)
 * @param moved the stretch of her that has moved, and how far along her (CrumpleField.extent): only that is laid again
 */
export function crushedCut(built: Float32Array, box: CutBox, push: (p: Vec3, out: Vec3) => Vec3, out: Float32Array,
  moved = { from: -Infinity, to: Infinity, shift: 0 }) {
  const { w, h, xMin, xMax, yMax } = box, n = w * h, sx = w / (xMax - xMin), sy = h / yMax;
  // Anything that can land among the moved texels started among them, or within the furthest shift of them.
  const first = Math.max(0, Math.floor((moved.from - moved.shift - xMin) * sx) - 2), last = Math.min(w - 1, Math.ceil((moved.to + moved.shift - xMin) * sx) + 2);
  if (P_.length < n * 6) P_ = new Float32Array(n * 6);
  // Each point of both sides in the table's texels, and its z.
  const P = P_, p = { x: 0, y: 0, z: 0 }, d = { x: 0, y: 0, z: 0 };
  for (let side = 0; side < 2; side++) {
    for (let j = 0; j < h; j++) {
      for (let i = first; i <= last; i++) {
        const k = j * w + i, hb = built[k];
        // (A point off her counts only as a neighbour's other corner: the stem's taper to nothing.)
        if (hb <= 0 && !besideHer(built, w, h, i, j)) continue;
        p.x = xMin + (i + 0.5) / sx; p.y = (j + 0.5) / sy; p.z = side ? -hb : hb;
        push(p, d);
        const o = (side * n + k) * 3;
        P[o] = (p.x + d.x - xMin) * sx - 0.5; P[o + 1] = (p.y + d.y) * sy - 0.5; P[o + 2] = p.z + d.z;
      }
    }
  }
  for (let i = 0; i < n; i++) out[i * 2] = out[i * 2 + 1] = built[i] > 0 ? built[i] : -Infinity;
  for (let j = 0; j < h; j++) out.fill(-Infinity, (j * w + first) * 2, (j * w + last + 1) * 2);
  for (let side = 0; side < 2; side++) {
    const base = side * n;
    for (let j = 0; j + 1 < h; j++) {
      for (let i = first; i < last; i++) {
        const a = j * w + i, b = a + 1, c = a + w, e = c + 1;
        if (built[a] > 0 || built[b] > 0 || built[c] > 0) lay(P, (base + a) * 3, (base + b) * 3, (base + c) * 3, w, h, out);
        if (built[b] > 0 || built[c] > 0 || built[e] > 0) lay(P, (base + b) * 3, (base + e) * 3, (base + c) * 3, w, h, out);
      }
    }
  }
  closeEnds(w, h, out);
}

let P_ = new Float32Array(0);

function besideHer(built: Float32Array, w: number, h: number, i: number, j: number): boolean {
  for (let b = Math.max(0, j - 1); b <= Math.min(h - 1, j + 1); b++) {
    for (let a = Math.max(0, i - 1); a <= Math.min(w - 1, i + 1); a++) if (built[b * w + a] > 0) return true;
  }
  return false;
}

/** One triangle of plating: the furthest it reaches each way at each texel centre under it. */
function lay(P: Float32Array, a: number, b: number, c: number, w: number, h: number, out: Float32Array) {
  const ax = P[a], ay = P[a + 1], bx = P[b], by = P[b + 1], cx = P[c], cy = P[c + 1];
  const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (Math.abs(area) < 1e-7) return;
  const i0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 1e-3)), i1 = Math.min(w - 1, Math.floor(Math.max(ax, bx, cx) + 1e-3));
  const j0 = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 1e-3)), j1 = Math.min(h - 1, Math.floor(Math.max(ay, by, cy) + 1e-3));
  const az = P[a + 2], bz = P[b + 2], cz = P[c + 2], inv = 1 / area, slack = -1e-3;
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const u = ((bx - i) * (cy - j) - (by - j) * (cx - i)) * inv, v = ((cx - i) * (ay - j) - (cy - j) * (ax - i)) * inv, t = 1 - u - v;
      if (u < slack || v < slack || t < slack) continue;
      const z = u * az + v * bz + t * cz, o = (j * w + i) * 2;
      if (z > out[o]) out[o] = z;
      if (-z > out[o + 1]) out[o + 1] = -z;
    }
  }
}

/**
 * Where there is none of her the reach is nothing wide, about the middle of the nearest of her along that height:
 * the table is read between texels, and about the centreline it would smear a hole from there to a bow off to one side.
 */
function closeEnds(w: number, h: number, out: Float32Array) {
  for (let j = 0; j < h; j++) {
    const at = (i: number) => (j * w + i) * 2, middle = (o: number) => (out[o] - out[o + 1]) / 2;
    let first = -1, last = -1;
    for (let i = 0; i < w; i++) {
      if (out[at(i)] === -Infinity) continue;
      if (first < 0) first = i;
      last = i;
    }
    let mid = first < 0 ? 0 : middle(at(first));
    for (let i = 0; i < w; i++) {
      const o = at(i);
      if (i >= first && i <= last && out[o] !== -Infinity) { mid = middle(o); continue; }
      out[o] = mid; out[o + 1] = -mid;
    }
  }
}
