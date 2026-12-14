import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * Batches the procedural ship model into one merged geometry per material, so the whole
 * superstructure costs a handful of draw calls. Every geometry added is converted to a common
 * non-indexed layout: position, normal and `win` (window pattern, see below).
 *
 * `win` (vec4) drives the shader-drawn windows/portholes on a face, so no geometry is spent on them:
 *   x: spacing along the wall (m), 0 = no openings
 *   y: opening width (m)
 *   z: sill height (ship frame y, m)
 *   w: opening height (m); negative = round porthole of diameter |w|
 */
export type Win = [number, number, number, number];
export const NO_WIN: Win = [0, 0, 0, 0];

type R = number | [number, number];

export class GeoBuilder {
  private buckets = new Map<string, THREE.BufferGeometry[]>();

  add(key: string, geo: THREE.BufferGeometry, win: Win = NO_WIN, matrix?: THREE.Matrix4) {
    let g = geo.index ? geo.toNonIndexed() : geo;
    if (matrix) g.applyMatrix4(matrix);
    if (!g.attributes.normal) g.computeVertexNormals();
    for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
    const n = g.attributes.position.count;
    const w = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) w.set(win, i * 4);
    g.setAttribute('win', new THREE.BufferAttribute(w, 4));
    g.morphAttributes = {};
    let list = this.buckets.get(key);
    if (!list) this.buckets.set(key, (list = []));
    list.push(g);
    if (g !== geo) geo.dispose();
  }

  box(key: string, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, win: Win = NO_WIN) {
    const g = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0);
    g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    this.add(key, g, win);
  }

  /** Cylinder along y from (x, y0, z) to (x, y1, z), optionally raked aft by `rake` radians. */
  cylinder(key: string, x: number, z: number, y0: number, y1: number, r0: number, r1 = r0, seg = 10, rake = 0, open = false) {
    const h = y1 - y0;
    const g = new THREE.CylinderGeometry(r1, r0, h, seg, 1, open);
    g.translate(0, h / 2, 0);
    if (rake) g.rotateZ(rake);
    g.translate(x, y0, z);
    this.add(key, g);
  }

  /**
   * Vertical prism: a closed plan outline (x, z) extruded from y0 to y1, flat-shaded walls,
   * optional roof. Walls carry the window pattern.
   */
  prism(key: string, outline: [number, number][], y0: number, y1: number, win: Win = NO_WIN, roof = true, roofKey = key) {
    const pos: number[] = [];
    const n = outline.length;
    // Walls (outline counter-clockwise seen from above ⇒ outward normals; fix winding by area sign).
    let area = 0;
    for (let i = 0; i < n; i++) {
      const [ax, az] = outline[i], [bx, bz] = outline[(i + 1) % n];
      area += ax * bz - bx * az;
    }
    const pts = area > 0 ? outline : [...outline].reverse();
    for (let i = 0; i < n; i++) {
      const [ax, az] = pts[i], [bx, bz] = pts[(i + 1) % n];
      pos.push(ax, y0, az, ax, y1, az, bx, y1, bz, ax, y0, az, bx, y1, bz, bx, y0, bz);
    }
    const walls = new THREE.BufferGeometry();
    walls.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    walls.computeVertexNormals();
    this.add(key, walls, win);
    if (roof) this.add(roofKey, this.cap(pts, y1, true));
  }

  /** Flat horizontal polygon at height y facing up (or down). */
  cap(outline: [number, number][], y: number, up: boolean): THREE.BufferGeometry {
    const shape = new THREE.Shape(outline.map(([x, z]) => new THREE.Vector2(x, z)));
    const g = new THREE.ShapeGeometry(shape);
    // Shape is in (x, y) — map to (x, z) on the plane.
    g.rotateX(Math.PI / 2);
    g.translate(0, y, 0);
    if (!up) g.scale(1, 1, 1);
    const ni = g.index ? g.toNonIndexed() : g;
    const p = ni.attributes.position.array as Float32Array;
    const norm = new Float32Array(p.length);
    for (let i = 0; i < p.length; i += 3) norm[i + 1] = up ? 1 : -1;
    // Ensure the winding matches the requested facing.
    for (let i = 0; i < p.length; i += 9) {
      const ax = p[i], az = p[i + 2], bx = p[i + 3], bz = p[i + 5], cx = p[i + 6], cz = p[i + 8];
      const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      if ((ny > 0) !== up) {
        for (let k = 0; k < 3; k++) { const t = p[i + 3 + k]; p[i + 3 + k] = p[i + 6 + k]; p[i + 6 + k] = t; }
      }
    }
    ni.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
    return ni;
  }

  /** Thin vertical panel between two plan points (bulkheads, screens, bulwarks), visible from both sides. */
  panel(key: string, ax: number, az: number, bx: number, bz: number, y0: number, y1: number, win: Win = NO_WIN) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([
      ax, y0, az, bx, y0, bz, bx, y1, bz, ax, y0, az, bx, y1, bz, ax, y1, az,
      ax, y0, az, bx, y1, bz, bx, y0, bz, ax, y0, az, ax, y1, az, bx, y1, bz,
    ], 3));
    g.computeVertexNormals();
    this.add(key, g, win);
  }

  /**
   * Side plating between xa and xb (yLo(x)..yHi(x), lying on z = zAt(x, y)) with one opening cut
   * out of it: a rectangle with independently rounded corners, radii [aft-bottom, aft-top,
   * fwd-top, fwd-bottom], each a circle radius or a quarter ellipse [along x, along y]. Built as thin vertical columns so the curved edges stay smooth and the
   * plate can follow the ship's curved side. Visible from both sides.
   */
  pierced(key: string, xa: number, xb: number, yLo: (x: number) => number, yHi: (x: number) => number,
    zAt: (x: number, y: number) => number,
    hole: { x0: number; x1: number; y0: number | ((x: number) => number); y1: number; r: [R, R, R, R] }, step = 0.12) {
    // A corner radius is a circle (r) or a quarter ellipse ([along x, along y]).
    type R2 = [number, number];
    const rr = (r: R): R2 => (typeof r === 'number' ? [r, r] : r);
    const round = (d: number, r: R2) => {
      const [rx, ry] = r;
      if (rx <= 0 || ry <= 0 || d >= rx) return 0;
      const u = (rx - d) / rx;
      return ry * (1 - Math.sqrt(Math.max(0, 1 - u * u)));
    };
    const [rab, rat, rft, rfb] = hole.r.map(rr);
    const range = (x: number): [number, number] | null => {
      if (x < hole.x0 - 1e-6 || x > hole.x1 + 1e-6) return null;
      const da = x - hole.x0, df = hole.x1 - x;
      const y0 = typeof hole.y0 === 'number' ? hole.y0 : hole.y0(x);
      const lo = y0 + Math.max(round(da, rab), round(df, rfb));
      const hi = hole.y1 - Math.max(round(da, rat), round(df, rft));
      return hi > lo ? [lo, hi] : [(lo + hi) / 2, (lo + hi) / 2];
    };
    // Column edges: an even pitch plus the hole's ends, so the cut lands exactly.
    const xs = new Set<number>();
    const n = Math.max(1, Math.ceil((xb - xa) / step));
    for (let i = 0; i <= n; i++) xs.add(xa + ((xb - xa) * i) / n);
    for (const x of [hole.x0, hole.x1]) if (x > xa && x < xb) xs.add(x);
    const cols = [...xs].sort((p, q) => p - q);
    const pos: number[] = [];
    const quad = (x0: number, a0: number, b0: number, x1: number, a1: number, b1: number) => {
      if (b0 - a0 < 1e-4 && b1 - a1 < 1e-4) return;
      const P = (x: number, y: number) => [x, y, zAt(x, y)];
      const p00 = P(x0, a0), p01 = P(x0, b0), p10 = P(x1, a1), p11 = P(x1, b1);
      pos.push(...p00, ...p10, ...p11, ...p00, ...p11, ...p01);
      pos.push(...p00, ...p11, ...p10, ...p00, ...p01, ...p11);
    };
    for (let i = 0; i < cols.length - 1; i++) {
      const x0 = cols[i], x1 = cols[i + 1], xm = (x0 + x1) / 2;
      const lo0 = yLo(x0), lo1 = yLo(x1), hi0 = yHi(x0), hi1 = yHi(x1);
      if (!range(xm)) { quad(x0, lo0, hi0, x1, lo1, hi1); continue; }
      const r0 = range(x0) ?? range(xm)!, r1 = range(x1) ?? range(xm)!;
      quad(x0, lo0, Math.max(lo0, r0[0]), x1, lo1, Math.max(lo1, r1[0]));
      quad(x0, Math.min(hi0, r0[1]), hi0, x1, Math.min(hi1, r1[1]), hi1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    this.add(key, g);
  }

  build(materials: Record<string, THREE.Material>, opts: { castShadow?: Set<string> } = {}): THREE.Group {
    const group = new THREE.Group();
    for (const [key, list] of this.buckets) {
      const mat = materials[key];
      if (!mat) throw new Error(`GeoBuilder: no material for "${key}"`);
      const merged = mergeGeometries(list, false);
      if (!merged) throw new Error(`GeoBuilder: merge failed for "${key}"`);
      for (const g of list) g.dispose();
      merged.computeBoundingSphere();
      const mesh = new THREE.Mesh(merged, mat);
      mesh.name = key;
      mesh.castShadow = opts.castShadow ? opts.castShadow.has(key) : true;
      mesh.receiveShadow = true;
      group.add(mesh);
    }
    this.buckets.clear();
    return group;
  }
}
