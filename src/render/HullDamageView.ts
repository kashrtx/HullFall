import * as THREE from 'three/webgpu';
import type { DamageVisual, HullDamage } from '../sim/HullDamage';

const W = 2048, H = 512;
/** The coarse table of how far the plating is dented in (for the water): along her, and up each side. */
const DW = 512, DH = 64;
/** Share of a dent that is across her: the normal it goes in along, at the sides. */
const ACROSS = 0.95;

/**
 * Damage made visible:
 *  - dents: shell vertices pushed inward (CPU, recomputed normals);
 *  - a damage texture over the hull's (x, height, side) surface: R = hole (cut out with alpha test),
 *    G = scorch, B = scraped paint (bare steel), A = sprung seam / crack line. The hull material reads it.
 */
export class HullDamageView {
  readonly texture: THREE.DataTexture;
  private data: Uint8Array;
  private mesh: THREE.Mesh | null = null;
  private orig!: Float32Array;
  private normals!: Float32Array;
  private dents!: Float32Array;
  /**
   * Dents are local: only the vertices a dent moved are rewritten, and the normals only of the triangles round them.
   * (Rewriting every vertex of the hull and recomputing all its normals took 15–25 ms a time, a stutter as a bow
   * crunched in.) `touched` lists the vertices moved since the last upload; `all` asks for everything (a repair).
   */
  private touched: number[] = [];
  private touchMark!: Uint8Array;
  private all = false;
  /** Triangles at each vertex (CSR: offsets, then triangle numbers), and the vertices of each triangle. */
  private vtStart!: Uint32Array;
  private vtList!: Uint32Array;
  private triVerts!: Uint32Array;
  private half = 0;
  private texDirty = false;
  private geoDirty = false;
  private lastFlush = 0;
  readonly xMin: number; readonly xMax: number; readonly yMax: number;
  /** The stretch of her (x) with a hole drawn anywhere in it. */
  readonly holed = { from: Infinity, to: -Infinity };
  /** The stretch dented, and a count of the changes to it. */
  readonly dented = { from: Infinity, to: -Infinity };
  dentVersion = 0;
  private readonly inward = new Float32Array(DW * DH * 2);

  constructor(damage: HullDamage) {
    this.xMin = damage.xMin; this.xMax = damage.xMax; this.yMax = damage.yMax;
    this.data = new Uint8Array(W * H * 4);
    this.texture = new THREE.DataTexture(this.data, W, H, THREE.RGBAFormat);
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.generateMipmaps = false;
    this.texture.needsUpdate = true;
    damage.onVisual.push((v) => this.handle(v));
  }

  attach(mesh: THREE.Mesh) {
    this.mesh = mesh;
    const g = mesh.geometry;
    const pos = g.attributes.position as THREE.BufferAttribute;
    this.orig = new Float32Array(pos.array as Float32Array);
    g.computeVertexNormals();
    this.normals = new Float32Array((g.attributes.normal as THREE.BufferAttribute).array as Float32Array);
    this.dents = new Float32Array(pos.count);
    this.half = pos.count / 2; // starboard side first, then port (HullMesh.buildHullMeshes)
    this.touchMark = new Uint8Array(pos.count);
    // Which triangles each vertex is in, for normals done locally.
    const index = g.index ? (g.index.array as ArrayLike<number>) : null;
    const nTri = Math.floor((index ? index.length : pos.count) / 3);
    this.triVerts = new Uint32Array(nTri * 3);
    for (let t = 0; t < nTri * 3; t++) this.triVerts[t] = index ? index[t] : t;
    const count = new Uint32Array(pos.count + 1);
    for (let t = 0; t < nTri * 3; t++) count[this.triVerts[t] + 1]++;
    for (let v = 0; v < pos.count; v++) count[v + 1] += count[v];
    this.vtStart = count;
    this.vtList = new Uint32Array(nTri * 3);
    const fill = count.slice(0, pos.count);
    for (let t = 0; t < nTri * 3; t++) this.vtList[fill[this.triVerts[t]]++] = Math.floor(t / 3);
  }

  /** Whether the plating is cut away at (x, y) of a side, as it is drawn. */
  openAt(x: number, y: number, side: number): boolean {
    if (y < 0 || y >= this.yMax || x < this.holed.from || x > this.holed.to) return false;
    const i = Math.min(W - 1, Math.max(0, Math.floor(this.tx(x)))), j = Math.min(H - 1, Math.floor(this.ty(y, side)));
    return this.data[(j * W + i) * 4] > 127;
  }

  /** How far the side is dented in across her at (x, y) (m). */
  inwardAt(x: number, y: number, side: number): number {
    if (x < this.dented.from || x > this.dented.to || y > this.yMax) return 0;
    const fx = Math.max(0, Math.min(DW - 1.001, ((x - this.xMin) / (this.xMax - this.xMin)) * DW - 0.5)), fy = Math.max(0, Math.min(DH - 1.001, (y / this.yMax) * DH - 0.5));
    const i = Math.floor(fx), j = Math.floor(fy), a = fx - i, b = fy - j, o = (side > 0 ? 0 : DW * DH) + j * DW + i, d = this.inward;
    return (d[o] * (1 - a) + d[o + 1] * a) * (1 - b) + (d[o + DW] * (1 - a) + d[o + DW + 1] * a) * b;
  }

  // ---- texture painting ----
  private tx(x: number) { return ((x - this.xMin) / (this.xMax - this.xMin)) * W; }
  private ty(y: number, side: number) { return (side > 0 ? H / 2 : 0) + Math.min(0.999, Math.max(0, y / this.yMax)) * (H / 2); }
  private get mPerTx() { return (this.xMax - this.xMin) / W; }
  private get mPerTy() { return this.yMax / (H / 2); }

  private paint(cx: number, cy: number, side: number, rx: number, ry: number, fn: (dx: number, dy: number, idx: number) => void) {
    const x0 = Math.max(0, Math.floor(this.tx(cx - rx))), x1 = Math.min(W - 1, Math.ceil(this.tx(cx + rx)));
    const yLo = side > 0 ? H / 2 : 0, yHi = yLo + H / 2 - 1;
    const y0 = Math.max(yLo, Math.floor(this.ty(cy - ry, side))), y1 = Math.min(yHi, Math.ceil(this.ty(cy + ry, side)));
    for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) {
      const x = this.xMin + (i + 0.5) * this.mPerTx;
      const y = (j - yLo + 0.5) * this.mPerTy;
      fn(x - cx, y - cy, (j * W + i) * 4);
    }
    this.texDirty = true;
  }

  private line(ax: number, ay: number, bx: number, by: number, side: number, halfWidth: number, ch: number, value = 255, soft = true) {
    const len = Math.hypot(bx - ax, by - ay) || 1e-6;
    const ux = (bx - ax) / len, uy = (by - ay) / len;
    const hw = Math.max(halfWidth, 0.5 * Math.max(this.mPerTx, this.mPerTy));
    this.paint((ax + bx) / 2, (ay + by) / 2, side, len / 2 + hw, Math.abs(by - ay) / 2 + hw, (dx, dy, idx) => {
      const along = dx * ux + dy * uy, across = Math.abs(-dx * uy + dy * ux);
      if (Math.abs(along) > len / 2 + hw * 0.3 || across > hw) return;
      const v = soft ? value * (1 - (across / hw) ** 2) : value;
      this.data[idx + ch] = Math.max(this.data[idx + ch], v);
    });
  }

  private handle(v: DamageVisual) {
    switch (v.type) {
      case 'reset':
        this.data.fill(0);
        this.texDirty = true;
        this.inward.fill(0);
        this.holed.from = this.dented.from = Infinity;
        this.holed.to = this.dented.to = -Infinity;
        this.dentVersion++;
        if (this.dents) { this.dents.fill(0); this.geoDirty = true; this.all = true; }
        break;
      case 'hole': {
        const r = v.radius;
        this.holed.from = Math.min(this.holed.from, v.x - r * 1.2); this.holed.to = Math.max(this.holed.to, v.x + r * 1.2);
        const seed = v.x * 13.1 + v.y * 7.7;
        this.paint(v.x, v.y, v.side, r * 1.6, r * 1.6, (dx, dy, idx) => {
          const a = Math.atan2(dy, dx), d = Math.hypot(dx, dy);
          // Jagged, petalled outline.
          const edge = r * (0.82 + 0.12 * Math.sin(a * 5 + seed) + 0.08 * Math.sin(a * 11 + seed * 2.3) + 0.05 * Math.sin(a * 23 + seed));
          if (d < edge) this.data[idx] = 255;
          else if (d < edge + 0.14) this.data[idx] = Math.max(this.data[idx], 90); // torn, bent-back plate edge
          if (d >= edge && d < edge + 0.35 + r * 0.25) this.data[idx + 1] = Math.max(this.data[idx + 1], 150 * (1 - (d - edge) / (0.35 + r * 0.25)));
        });
        // Plating around a hole is bent inward.
        this.dent(v.x, v.y, v.side, r * 1.4 + 0.5, Math.min(1.5, 0.25 + r * 0.2));
        break;
      }
      case 'slit': {
        const hw = v.width / 2;
        this.line(v.ax, v.ay, v.bx, v.by, v.side, Math.max(hw, 0.04), 3, 255, false);
        if (v.width >= 0.08) {
          this.line(v.ax, v.ay, v.bx, v.by, v.side, hw, 0, 255, false);
          this.holed.from = Math.min(this.holed.from, v.ax - hw, v.bx - hw); this.holed.to = Math.max(this.holed.to, v.ax + hw, v.bx + hw);
        }
        this.line(v.ax, v.ay, v.bx, v.by, v.side, hw + 0.15, 2, 200); // cut edges: bare steel
        break;
      }
      case 'seam':
        this.line(v.ax, v.ay, v.bx, v.by, v.side, 0.05, 3, 255, false);
        // Rust-brown weeping below a leaking seam.
        this.line(v.ax, v.ay - 0.25, v.bx, v.by - 0.25, v.side, 0.25, 1, 60);
        break;
      case 'scrape':
        this.line(v.ax, v.ay, v.bx, v.by, v.side, v.width / 2, 2, 230);
        break;
      case 'scorch':
        this.paint(v.x, v.y, v.side, v.radius, v.radius, (dx, dy, idx) => {
          const d = Math.hypot(dx, dy) / v.radius;
          if (d < 1) this.data[idx + 1] = Math.max(this.data[idx + 1], 255 * (1 - d * d));
        });
        break;
      case 'dent':
        this.dent(v.x, v.y, v.side, v.radius, v.depth);
        break;
    }
  }

  /** The vertices dented since last time moved, and the normals of every vertex of every triangle they are in. */
  private local(g: THREE.BufferGeometry, pos: THREE.BufferAttribute, set: (i: number) => void) {
    const nor = g.attributes.normal as THREE.BufferAttribute, p = pos.array as Float32Array, nn = nor.array as Float32Array;
    const { vtStart, vtList, triVerts } = this;
    let lo = Infinity, hi = -1;
    const ring = new Set<number>();
    for (const v of this.touched) {
      set(v);
      lo = Math.min(lo, v); hi = Math.max(hi, v);
      for (let k = vtStart[v]; k < vtStart[v + 1]; k++) { const t = vtList[k]; ring.add(triVerts[t * 3]); ring.add(triVerts[t * 3 + 1]); ring.add(triVerts[t * 3 + 2]); }
    }
    if (hi < 0) return;
    pos.clearUpdateRanges();
    pos.addUpdateRange(lo * 3, (hi - lo + 1) * 3);
    pos.needsUpdate = true;
    // Each of those vertices: the sum of its triangles' (area-weighted) normals, as computeVertexNormals does.
    let nlo = Infinity, nhi = -1;
    for (const v of ring) {
      let x = 0, y = 0, z = 0;
      for (let k = vtStart[v]; k < vtStart[v + 1]; k++) {
        const t = vtList[k], a = triVerts[t * 3] * 3, b = triVerts[t * 3 + 1] * 3, c = triVerts[t * 3 + 2] * 3;
        const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], wx = p[c] - p[a], wy = p[c + 1] - p[a + 1], wz = p[c + 2] - p[a + 2];
        x += uy * wz - uz * wy; y += uz * wx - ux * wz; z += ux * wy - uy * wx;
      }
      const l = Math.hypot(x, y, z) || 1;
      nn[v * 3] = x / l; nn[v * 3 + 1] = y / l; nn[v * 3 + 2] = z / l;
      nlo = Math.min(nlo, v); nhi = Math.max(nhi, v);
    }
    nor.clearUpdateRanges();
    nor.addUpdateRange(nlo * 3, (nhi - nlo + 1) * 3);
    nor.needsUpdate = true;
  }

  private dent(x: number, y: number, side: number, radius: number, depth: number) {
    if (depth < 0.01) return;
    this.dentInward(x, y, side, radius, depth * ACROSS);
    if (!this.mesh) return;
    const start = side > 0 ? 0 : this.half, end = start + this.half;
    const o = this.orig, reach = radius * 2.5;
    for (let i = start; i < end; i++) {
      const dx = o[i * 3] - x;
      if (dx > reach || dx < -reach) continue;
      const dy = o[i * 3 + 1] - y;
      if (dy > reach || dy < -reach) continue;
      const w = Math.exp(-((dx * dx + dy * dy) / (radius * radius)));
      const d = depth * w;
      if (d > this.dents[i]) {
        this.dents[i] = d; this.geoDirty = true;
        if (!this.touchMark[i]) { this.touchMark[i] = 1; this.touched.push(i); }
      }
    }
  }

  private dentInward(x: number, y: number, side: number, radius: number, depth: number) {
    const sx = DW / (this.xMax - this.xMin), sy = DH / this.yMax, reach = radius * 2.5, base = side > 0 ? 0 : DW * DH;
    const i0 = Math.max(0, Math.floor((x - reach - this.xMin) * sx)), i1 = Math.min(DW - 1, Math.ceil((x + reach - this.xMin) * sx));
    const j0 = Math.max(0, Math.floor((y - reach) * sy)), j1 = Math.min(DH - 1, Math.ceil((y + reach) * sy));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const dx = this.xMin + (i + 0.5) / sx - x, dy = (j + 0.5) / sy - y, o = base + j * DW + i;
        this.inward[o] = Math.max(this.inward[o], depth * Math.exp(-(dx * dx + dy * dy) / (radius * radius)));
      }
    }
    this.dented.from = Math.min(this.dented.from, x - reach); this.dented.to = Math.max(this.dented.to, x + reach);
    this.dentVersion++;
  }

  /** Upload changes (at most ~12 times a second). */
  update() {
    const now = performance.now();
    if (now - this.lastFlush < 80 || (!this.texDirty && !this.geoDirty)) return;
    this.lastFlush = now;
    if (this.texDirty) { this.texture.needsUpdate = true; this.texDirty = false; }
    if (this.geoDirty && this.mesh) {
      this.geoDirty = false;
      const g = this.mesh.geometry;
      const pos = g.attributes.position as THREE.BufferAttribute;
      const p = pos.array as Float32Array, o = this.orig, n = this.normals, d = this.dents;
      const set = (i: number) => {
        p[i * 3] = o[i * 3] - n[i * 3] * d[i];
        p[i * 3 + 1] = o[i * 3 + 1] - n[i * 3 + 1] * d[i];
        p[i * 3 + 2] = o[i * 3 + 2] - n[i * 3 + 2] * d[i];
      };
      if (this.all || !g.attributes.normal) {
        for (let i = 0; i < pos.count; i++) set(i);
        pos.clearUpdateRanges();
        pos.needsUpdate = true;
        g.computeVertexNormals();
      } else this.local(g, pos, set);
      for (const i of this.touched) this.touchMark[i] = 0;
      this.touched.length = 0;
      this.all = false;
    }
  }
}
