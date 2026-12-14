import * as THREE from 'three/webgpu';
import type { DamageVisual, HullDamage } from '../sim/HullDamage';

const W = 2048, H = 512;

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
  private half = 0;
  private texDirty = false;
  private geoDirty = false;
  private lastFlush = 0;
  readonly xMin: number; readonly xMax: number; readonly yMax: number;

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
    pos.setUsage(THREE.DynamicDrawUsage);
    this.orig = new Float32Array(pos.array as Float32Array);
    g.computeVertexNormals();
    this.normals = new Float32Array((g.attributes.normal as THREE.BufferAttribute).array as Float32Array);
    this.dents = new Float32Array(pos.count);
    this.half = pos.count / 2; // starboard side first, then port (HullMesh.buildHullMeshes)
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
        if (this.dents) { this.dents.fill(0); this.geoDirty = true; }
        break;
      case 'hole': {
        const r = v.radius;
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
        if (v.width >= 0.08) this.line(v.ax, v.ay, v.bx, v.by, v.side, hw, 0, 255, false);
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

  private dent(x: number, y: number, side: number, radius: number, depth: number) {
    if (!this.mesh || depth < 0.01) return;
    const start = side > 0 ? 0 : this.half, end = start + this.half;
    const o = this.orig, reach = radius * 2.5;
    for (let i = start; i < end; i++) {
      const dx = o[i * 3] - x;
      if (dx > reach || dx < -reach) continue;
      const dy = o[i * 3 + 1] - y;
      if (dy > reach || dy < -reach) continue;
      const w = Math.exp(-((dx * dx + dy * dy) / (radius * radius)));
      const d = depth * w;
      if (d > this.dents[i]) { this.dents[i] = d; this.geoDirty = true; }
    }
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
      for (let i = 0; i < pos.count; i++) {
        p[i * 3] = o[i * 3] - n[i * 3] * d[i];
        p[i * 3 + 1] = o[i * 3 + 1] - n[i * 3 + 1] * d[i];
        p[i * 3 + 2] = o[i * 3 + 2] - n[i * 3 + 2] * d[i];
      }
      pos.needsUpdate = true;
      g.computeVertexNormals();
    }
  }
}
