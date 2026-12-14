import * as THREE from 'three/webgpu';

/** Points along a funnel's axis (share of its height) whose place is kept as it is bent: contacts are tried there. */
export const AXIS = [0, 0.2, 0.4, 0.6, 0.8, 1];

const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), Q = new THREE.Quaternion();
const smooth = (t: number) => { const k = Math.min(1, Math.max(0, t)); return k * k * (3 - 2 * k); };

/**
 * The shape of one funnel as it is knocked about: a thin steel tube, so it is dented and flattened where something
 * presses on it, and folds over where it has lost its section. Plastic: what is done stays done.
 *
 * It works on the funnel's own geometry (ship's frame), which its copies on the other hull pieces and the fallen
 * one share. At most one dent and one fold are under way at a time; starting another one fixes the shape so far.
 */
export class FunnelShape {
  /** Where the points of AXIS have got to, and their mean. */
  readonly axis = AXIS.map(() => new THREE.Vector3());
  readonly com = new THREE.Vector3();
  changed = false;
  private readonly m: { g: THREE.BufferGeometry; built: Float32Array; normals: Float32Array; base: Float32Array; weld: Uint32Array; welds: number; bin: Int8Array }[];
  private d: { c: THREE.Vector3; dir: THREE.Vector3; R: number; depth: number; mid: THREE.Vector3; width: number } | null = null;
  private f: { h: number; pivot: THREE.Vector3; lean: THREE.Vector3; axis: THREE.Vector3; angle: number } | null = null;

  constructor(geos: THREE.BufferGeometry[], private readonly y0: number, private readonly H: number) {
    this.m = geos.map((g) => {
      const built = (g.attributes.position.array as Float32Array).slice(), normals = (g.attributes.normal.array as Float32Array).slice();
      // Vertices that are one corner of a smooth surface share their normal.
      const ids = new Map<string, number>(), n = built.length / 3, weld = new Uint32Array(n), bin = new Int8Array(n).fill(-1);
      for (let i = 0; i < n; i++) {
        const o = i * 3, key = `${Math.round(built[o] * 500)},${Math.round(built[o + 1] * 500)},${Math.round(built[o + 2] * 500)},${Math.round(normals[o] * 3)},${Math.round(normals[o + 1] * 3)},${Math.round(normals[o + 2] * 3)}`;
        let id = ids.get(key);
        if (id === undefined) ids.set(key, (id = ids.size));
        weld[i] = id;
        AXIS.forEach((s, k) => { if (Math.abs(built[o + 1] - y0 - s * H) < 0.7) bin[i] = k; });
      }
      return { g, built, normals, base: built.slice(), weld, welds: ids.size, bin };
    });
    this.measure();
  }

  /** Fix the shape so far, and go on from it. */
  private freeze() {
    this.apply();
    for (const m of this.m) m.base.set(m.g.attributes.position.array as Float32Array);
    this.d = null;
    if (this.f) { this.f.angle = 0; this.centre(this.f.h, this.f.pivot); }
  }

  /** Middle of the tube at height h of it as built. */
  centre(h: number, out: THREE.Vector3) {
    const k = THREE.MathUtils.clamp(h / this.H, 0, 1) * (AXIS.length - 1), i = Math.min(AXIS.length - 2, Math.floor(k));
    return out.copy(this.axis[i]).lerp(this.axis[i + 1], k - i);
  }
  /** Height as built of the part of the tube nearest to p. */
  heightAt(p: THREE.Vector3) {
    let best = 0, near = Infinity;
    for (let h = 0; h <= 1.0001; h += 0.05) { const d = this.centre(h * this.H, A).distanceToSquared(p); if (d < near) { near = d; best = h; } }
    return best * this.H;
  }

  /** Something `R` in radius starts pressing at c, along dir (unit); `width`: how thick the funnel is that way. */
  press(c: THREE.Vector3, dir: THREE.Vector3, R: number, width: number) {
    this.freeze();
    this.d = { c: c.clone(), dir: dir.clone(), R, depth: 0, mid: this.centre(this.heightAt(c), new THREE.Vector3()), width };
  }
  /** It has gone in this far (m). */
  deepen(depth: number) { if (this.d) { this.d.depth = depth; this.changed = true; } }

  /** Start folding at height h, the top going towards `lean` (unit, ship's frame). */
  fold(h: number, lean: THREE.Vector3) {
    this.freeze();
    const along = this.centre(Math.min(this.H, h + 4), new THREE.Vector3()).sub(this.centre(Math.max(0, h - 4), A)).normalize();
    const axis = along.cross(lean);
    if (axis.lengthSq() < 1e-3) axis.set(1, 0, 0);
    this.f = { h, pivot: this.centre(h, new THREE.Vector3()), lean: lean.clone(), axis: axis.normalize(), angle: 0 };
  }
  /** Fold it further by this much (rad). */
  bend(by: number) { if (this.f) { this.f.angle += by; this.changed = true; } }

  /** Work out where everything is now. */
  apply() {
    if (!this.changed) return;
    this.changed = false;
    const d = this.d, f = this.f, L = 2.2;
    const w = d ? d.R + 0.35 * d.depth + 0.6 : 1, e = d ? new THREE.Vector3(-d.dir.z, 0, d.dir.x).normalize() : A;
    const flat = d ? Math.min(1, d.depth / d.width) : 0;
    for (const m of this.m) {
      const out = m.g.attributes.position.array as Float32Array;
      for (let i = 0; i < out.length; i += 3) {
        const p = A.set(m.base[i], m.base[i + 1], m.base[i + 2]);
        if (d) {
          const s = B.copy(p).sub(d.c).dot(d.dir), a2 = Math.max(0, B.lengthSq() - s * s);
          // What it has reached goes ahead of it, the far side too once the tube is flat there.
          const want = d.depth * Math.exp(-a2 / (w * w));
          const push = want - 0.92 * Math.max(0, s);
          // The rest of the section is squeezed out sideways.
          const q = B.copy(p).sub(d.mid).dot(e), near = B.addScaledVector(e, -q).addScaledVector(d.dir, -B.dot(d.dir)).lengthSq();
          p.addScaledVector(e, q * 0.4 * flat * Math.exp(-near / (2 * w * w)));
          if (push > 0) p.addScaledVector(d.dir, push);
        }
        if (f && f.angle) {
          const h = m.built[i + 1] - this.y0, u = (h - f.h) / L, th = f.angle * smooth((u + 1) / 2);
          B.copy(p).sub(f.pivot);
          const k = Math.min(1, Math.abs(f.angle)) * Math.exp(-u * u);
          if (k > 0.01) {
            // At the fold the tube goes flat, and its plating buckles into rings.
            const l = B.dot(f.lean), z = B.dot(f.axis);
            B.addScaledVector(f.lean, l * (-0.5 * k + 0.09 * k * Math.sin(h * 4.2))).addScaledVector(f.axis, z * (0.22 * k + 0.07 * k * Math.sin(h * 4.2 + 1)));
          }
          if (th) B.applyQuaternion(Q.setFromAxisAngle(f.axis, th));
          p.copy(f.pivot).add(B);
        }
        out[i] = p.x; out[i + 1] = p.y; out[i + 2] = p.z;
      }
      this.light(m);
    }
    this.measure();
  }

  private light(m: FunnelShape['m'][number]) {
    const p = m.g.attributes.position.array as Float32Array, n = m.g.attributes.normal.array as Float32Array, sum = new Float32Array(m.welds * 3);
    for (let i = 0; i < p.length; i += 9) {
      A.set(p[i], p[i + 1], p[i + 2]);
      B.set(p[i + 3], p[i + 4], p[i + 5]).sub(A);
      C.set(p[i + 6], p[i + 7], p[i + 8]).sub(A);
      B.cross(C);
      for (let v = 0; v < 3; v++) { const o = m.weld[i / 3 + v] * 3; sum[o] += B.x; sum[o + 1] += B.y; sum[o + 2] += B.z; }
    }
    for (let i = 0; i < m.weld.length; i++) {
      const o = m.weld[i] * 3, len = Math.hypot(sum[o], sum[o + 1], sum[o + 2]);
      if (len > 1e-9) for (let c = 0; c < 3; c++) n[i * 3 + c] = sum[o + c] / len;
    }
    this.send(m.g);
  }
  private send(g: THREE.BufferGeometry) {
    for (const a of [g.attributes.position, g.attributes.normal] as THREE.BufferAttribute[]) { a.clearUpdateRanges(); a.addUpdateRange(0, a.array.length); a.needsUpdate = true; }
    g.computeBoundingSphere();
    g.boundingBox = null;
  }
  private measure() {
    const n = AXIS.map(() => 0);
    for (const a of this.axis) a.set(0, 0, 0);
    for (const m of this.m) {
      const p = m.g.attributes.position.array as Float32Array;
      for (let i = 0; i < m.bin.length; i++) if (m.bin[i] >= 0) { n[m.bin[i]]++; const a = this.axis[m.bin[i]]; a.x += p[i * 3]; a.y += p[i * 3 + 1]; a.z += p[i * 3 + 2]; }
    }
    this.com.set(0, 0, 0);
    this.axis.forEach((a, i) => { a.divideScalar(Math.max(1, n[i])); this.com.addScaledVector(a, 1 / AXIS.length); });
  }

  /** As built. */
  reset() {
    this.d = this.f = null;
    this.changed = false;
    for (const m of this.m) {
      m.base.set(m.built);
      (m.g.attributes.position.array as Float32Array).set(m.built);
      (m.g.attributes.normal.array as Float32Array).set(m.normals);
      this.send(m.g);
    }
    this.measure();
  }
}
