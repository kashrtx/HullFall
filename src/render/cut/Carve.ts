/**
 * Cutting triangle soups. A soup is a flat array of triangles, `stride` numbers a vertex, the first
 * three its position; everything after that (normal, paint, window pattern) is carried along and
 * interpolated where an edge is cut.
 */

/** f(p) = x·p.x + y·p.y + z·p.z − d; the inside is f ≤ 0. */
export interface CutPlane { x: number; y: number; z: number; d: number }

const EPS = 1e-5;
const at = (p: CutPlane, a: ArrayLike<number>, i: number) => p.x * a[i] + p.y * a[i + 1] + p.z * a[i + 2] - p.d;

/** Growing list of numbers (typed, so cutting a big wall doesn't make a million boxed pushes). */
class Out {
  a = new Float32Array(1024);
  n = 0;
  room(k: number) { if (this.n + k > this.a.length) { const b = new Float32Array(Math.max(this.a.length * 2, this.n + k)); b.set(this.a); this.a = b; } }
  done() { return this.a.slice(0, this.n); }
}

/** The point where edge i→j of `poly` crosses the plane. Computed from the same end whichever way round it is walked, so neighbours meet. */
function cross(poly: Float32Array, i: number, j: number, fi: number, fj: number, s: number, out: Float32Array, o: number) {
  let a = i, b = j, fa = fi, fb = fj;
  const swap = poly[i] !== poly[j] ? poly[i] > poly[j] : poly[i + 1] !== poly[j + 1] ? poly[i + 1] > poly[j + 1] : poly[i + 2] > poly[j + 2];
  if (swap) { a = j; b = i; fa = fj; fb = fi; }
  const t = fa / (fa - fb);
  for (let k = 0; k < s; k++) out[o + k] = poly[a + k] + (poly[b + k] - poly[a + k]) * t;
}

/** Split a convex polygon (n vertices) by a plane into the part outside (f > 0) and inside. */
function splitPoly(poly: Float32Array, n: number, s: number, p: CutPlane, outside: Float32Array, inside: Float32Array): [number, number] {
  let no = 0, ni = 0;
  for (let v = 0; v < n; v++) {
    const i = v * s, j = ((v + 1) % n) * s, fi = at(p, poly, i), fj = at(p, poly, j);
    if (fi >= -EPS) { outside.set(poly.subarray(i, i + s), no * s); no++; }
    if (fi <= EPS) { inside.set(poly.subarray(i, i + s), ni * s); ni++; }
    if ((fi > EPS && fj < -EPS) || (fi < -EPS && fj > EPS)) {
      cross(poly, i, j, fi, fj, s, outside, no * s); no++;
      inside.set(outside.subarray((no - 1) * s, no * s), ni * s); ni++;
    }
  }
  return [no, ni];
}

function fan(out: Out, poly: Float32Array, n: number, s: number) {
  for (let v = 2; v < n; v++) {
    const a = 0, b = (v - 1) * s, c = v * s;
    // Slivers thinner than a tenth of a millimetre are not worth drawing.
    const ux = poly[b] - poly[a], uy = poly[b + 1] - poly[a + 1], uz = poly[b + 2] - poly[a + 2];
    const wx = poly[c] - poly[a], wy = poly[c + 1] - poly[a + 1], wz = poly[c + 2] - poly[a + 2];
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    if (nx * nx + ny * ny + nz * nz < 1e-12) continue;
    out.room(3 * s);
    out.a.set(poly.subarray(a, a + s), out.n); out.a.set(poly.subarray(b, b + s), out.n + s); out.a.set(poly.subarray(c, c + s), out.n + 2 * s);
    out.n += 3 * s;
  }
}

/**
 * Take the convex region (inside every plane) out of a soup. Returns what is left and what was taken,
 * or null if the region touches none of it.
 */
export function carve(soup: Float32Array, s: number, planes: readonly CutPlane[]): { kept: Float32Array; taken: Float32Array } | null {
  const kept = new Out(), taken = new Out(), M = (3 + planes.length * 2) * s;
  let poly = new Float32Array(M), outside = new Float32Array(M), inside = new Float32Array(M);
  let touched = false;
  for (let t = 0; t < soup.length; t += 3 * s) {
    let clear = false;
    for (const p of planes) if (at(p, soup, t) >= -EPS && at(p, soup, t + s) >= -EPS && at(p, soup, t + 2 * s) >= -EPS) { clear = true; break; }
    if (clear) { kept.room(3 * s); kept.a.set(soup.subarray(t, t + 3 * s), kept.n); kept.n += 3 * s; continue; }
    poly.set(soup.subarray(t, t + 3 * s));
    let n = 3;
    const mark = kept.n;
    for (const p of planes) {
      const [no, ni] = splitPoly(poly, n, s, p, outside, inside);
      if (no > 2) fan(kept, outside, no, s);
      [poly, inside] = [inside, poly];
      n = ni;
      if (n < 3) break;
    }
    if (n < 3) {
      // It lay beside the region after all: keep the triangle whole rather than in slices.
      kept.n = mark; kept.room(3 * s); kept.a.set(soup.subarray(t, t + 3 * s), kept.n); kept.n += 3 * s;
      continue;
    }
    touched = true;
    fan(taken, poly, n, s);
  }
  return touched ? { kept: kept.done(), taken: taken.done() } : null;
}

/** Split a soup in two by a plane: [outside (f > 0), inside]. */
export function halve(soup: Float32Array, s: number, p: CutPlane): [Float32Array, Float32Array] {
  const r = carve(soup, s, [p]);
  return r ? [r.kept, r.taken] : [soup, new Float32Array(0)];
}

/** Triangles joined through shared corners (to 5 mm), as separate soups. */
export function shells(soup: Float32Array, s: number): Float32Array[] {
  const n = soup.length / s, T = n / 3;
  if (T <= 1) return T ? [soup] : [];
  const root = new Int32Array(T);
  for (let i = 0; i < T; i++) root[i] = i;
  const find = (i: number) => { while (root[i] !== i) { root[i] = root[root[i]]; i = root[i]; } return i; };
  const first = new Map<number, number>();
  for (let v = 0; v < n; v++) {
    const k = (Math.round(soup[v * s] * 200) + 131072) * 1073741824 + (Math.round(soup[v * s + 1] * 200) + 16384) * 32768 + Math.round(soup[v * s + 2] * 200) + 16384;
    const t = (v / 3) | 0, f = first.get(k);
    if (f === undefined) first.set(k, t);
    else { const a = find(f), b = find(t); if (a !== b) root[b] = a; }
  }
  const size = new Map<number, number>();
  for (let t = 0; t < T; t++) { const r = find(t); size.set(r, (size.get(r) ?? 0) + 1); }
  if (size.size === 1) return [soup];
  const out = new Map<number, { a: Float32Array; n: number }>();
  for (const [r, k] of size) out.set(r, { a: new Float32Array(k * 3 * s), n: 0 });
  for (let t = 0; t < T; t++) { const o = out.get(find(t))!; o.a.set(soup.subarray(t * 3 * s, (t + 1) * 3 * s), o.n); o.n += 3 * s; }
  return [...out.values()].map((o) => o.a);
}

/** Surface area of a soup (m²). */
export function area(soup: Float32Array, s: number): number {
  let A = 0;
  for (let t = 0; t < soup.length; t += 3 * s) {
    const b = t + s, c = t + 2 * s;
    const ux = soup[b] - soup[t], uy = soup[b + 1] - soup[t + 1], uz = soup[b + 2] - soup[t + 2];
    const wx = soup[c] - soup[t], wy = soup[c + 1] - soup[t + 1], wz = soup[c + 2] - soup[t + 2];
    A += 0.5 * Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx);
  }
  return A;
}

/** Nearest hit of a ray (unit direction) on a soup: distance and triangle, within tMax. */
export function rayHit(soup: ArrayLike<number>, s: number, start: number, end: number, o: ArrayLike<number>, d: ArrayLike<number>, tMax: number): { t: number; tri: number } | null {
  let best = tMax, tri = -1;
  for (let i = start; i < end; i += 3 * s) {
    const b = i + s, c = i + 2 * s;
    const e1x = soup[b] - soup[i], e1y = soup[b + 1] - soup[i + 1], e1z = soup[b + 2] - soup[i + 2];
    const e2x = soup[c] - soup[i], e2y = soup[c + 1] - soup[i + 1], e2z = soup[c + 2] - soup[i + 2];
    const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-12) continue;
    const inv = 1 / det, tx = o[0] - soup[i], ty = o[1] - soup[i + 1], tz = o[2] - soup[i + 2];
    const u = (tx * px + ty * py + tz * pz) * inv;
    if (u < -1e-6 || u > 1 + 1e-6) continue;
    const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
    const v = (d[0] * qx + d[1] * qy + d[2] * qz) * inv;
    if (v < -1e-6 || u + v > 1 + 1e-6) continue;
    const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (t > 1e-4 && t < best) { best = t; tri = i; }
  }
  return tri < 0 ? null : { t: best, tri };
}
