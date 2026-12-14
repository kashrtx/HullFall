import * as THREE from 'three/webgpu';

/**
 * Lets many hull pieces share the ship's meshes while each draws only its own stretch of them.
 *
 * Every mesh that runs along the ship has its triangles sorted by x once. A piece then needs one
 * contiguous range of the shared index buffer, so twelve pieces cost about the triangles of one ship
 * instead of twelve. No vertex is copied: dents and damage written to the shared attributes still
 * show on every piece. What straddles a fracture is drawn by both sides and cut by the clip planes.
 */
export class SortedMesh {
  /** Primitives in order: largest x seen so far (rising), and smallest x from here on (rising). */
  private readonly maxSoFar: Float32Array;
  private readonly minFromHere: Float32Array;
  private readonly box: THREE.Box3;

  constructor(readonly geometry: THREE.BufferGeometry, private readonly verts: 2 | 3) {
    const pos = geometry.attributes.position as THREE.BufferAttribute;
    const src = geometry.index;
    const n = Math.floor((src ? src.count : pos.count) / verts);
    const at = (i: number) => (src ? src.getX(i) : i);
    const lo = new Float32Array(n), hi = new Float32Array(n);
    for (let t = 0; t < n; t++) {
      let a = Infinity, b = -Infinity;
      for (let k = 0; k < verts; k++) { const x = pos.getX(at(t * verts + k)); if (x < a) a = x; if (x > b) b = x; }
      lo[t] = a; hi[t] = b;
    }
    const order = new Uint32Array(n);
    for (let i = 0; i < n; i++) order[i] = i;
    order.sort((a, b) => (lo[a] + hi[a]) - (lo[b] + hi[b]) || a - b);
    const idx = pos.count > 65535 ? new Uint32Array(n * verts) : new Uint16Array(n * verts);
    this.maxSoFar = new Float32Array(n);
    this.minFromHere = new Float32Array(n);
    let m = -Infinity;
    for (let i = 0; i < n; i++) {
      const t = order[i];
      for (let k = 0; k < verts; k++) idx[i * verts + k] = at(t * verts + k);
      m = Math.max(m, hi[t]);
      this.maxSoFar[i] = m;
    }
    m = Infinity;
    for (let i = n - 1; i >= 0; i--) { m = Math.min(m, lo[order[i]]); this.minFromHere[i] = m; }
    geometry.setIndex(new THREE.BufferAttribute(idx, 1));
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    this.box = geometry.boundingBox!.clone();
  }

  /** A geometry over the same buffers, with a draw range and bounds of its own. */
  share(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    for (const [name, a] of Object.entries(this.geometry.attributes)) g.setAttribute(name, a as THREE.BufferAttribute);
    g.setIndex(this.geometry.index);
    this.setRange(g, -Infinity, Infinity);
    return g;
  }

  /**
   * Where a ray (in the mesh's own frame) meets the triangles, testing only those near it: a stretch at a
   * time from the eye on, until `take` accepts a hit. Testing all of them takes milliseconds per pick.
   */
  raycast(mesh: THREE.Mesh, caster: THREE.Raycaster, ray: THREE.Ray, xa: number, xb: number, take: (h: THREE.Intersection, x: number) => boolean) {
    const o = ray.origin, d = ray.direction, b = this.box, M = 1.5;
    let t0 = 0, t1 = caster.far;
    for (const [p, v, lo, hi] of [[o.x, d.x, Math.max(xa, b.min.x - M), Math.min(xb, b.max.x + M)], [o.y, d.y, b.min.y - M, b.max.y + M], [o.z, d.z, b.min.z - M, b.max.z + M]]) {
      if (Math.abs(v) < 1e-9) { if (p < lo || p > hi) return; continue; }
      const a = (lo - p) / v, c = (hi - p) / v;
      t0 = Math.max(t0, Math.min(a, c)); t1 = Math.min(t1, Math.max(a, c));
    }
    if (t0 > t1) return;
    const g = mesh.geometry, was = { ...g.drawRange }, n = this.maxSoFar.length;
    const from = o.x + d.x * t0, to = o.x + d.x * t1, steps = Math.max(1, Math.ceil(Math.abs(to - from) / 6));
    const local = new THREE.Vector3(), inv = mesh.matrixWorld.clone().invert();
    let done = false;
    for (let i = 0; i < steps && !done; i++) {
      const p = from + ((to - from) * i) / steps, q = from + ((to - from) * (i + 1)) / steps;
      const lo = Math.min(p, q) - 1e-3, hi = Math.max(p, q) + 1e-3;
      const start = firstAt(this.maxSoFar, n, lo), end = firstAbove(this.minFromHere, n, hi);
      if (end <= start) continue;
      g.setDrawRange(start * this.verts, (end - start) * this.verts);
      for (const h of caster.intersectObject(mesh, false)) {
        const x = local.copy(h.point).applyMatrix4(inv).x;
        if (x >= lo && x <= hi && take(h, x)) { done = true; break; }
      }
    }
    g.setDrawRange(was.start, was.count);
  }

  /** Draw only what touches xa ≤ x ≤ xb. Returns false if nothing does. */
  setRange(g: THREE.BufferGeometry, xa: number, xb: number): boolean {
    const n = this.maxSoFar.length;
    // First primitive with something at or ahead of xa; last with something at or abaft xb.
    const start = firstAt(this.maxSoFar, n, xa), end = firstAbove(this.minFromHere, n, xb);
    const count = Math.max(0, end - start);
    g.setDrawRange(start * this.verts, count * this.verts);
    const b = (g.boundingBox ??= new THREE.Box3());
    b.copy(this.box);
    b.min.x = Math.max(b.min.x, Math.min(xa, b.max.x));
    b.max.x = Math.min(b.max.x, Math.max(xb, b.min.x));
    b.expandByScalar(1.5);   // room for dents and the girder's bend
    b.getBoundingSphere((g.boundingSphere ??= new THREE.Sphere()));
    return count > 0;
  }
}

/** Index of the first element ≥ v in a rising array. */
function firstAt(a: Float32Array, n: number, v: number): number {
  let lo = 0, hi = n;
  while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] >= v) hi = m; else lo = m + 1; }
  return lo;
}
/** Index of the first element > v in a rising array. */
function firstAbove(a: Float32Array, n: number, v: number): number {
  let lo = 0, hi = n;
  while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] > v) hi = m; else lo = m + 1; }
  return lo;
}
