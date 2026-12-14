import { clamp, rng } from '../core/math';

export type IceKind = 'pinnacle' | 'dome' | 'tabular';

/** How far the ledges reach unless told otherwise. */
export const DEFAULT_SHELF = 0.5;
/** Ice floats with this much of its volume under water. */
const SUNK = 0.878;
const NT = 96, NP = 49;

/**
 * The shape of an iceberg: how far its surface is from its middle in every direction (so any point can be tested
 * against it with one look-up). Built from cleavage planes, broken up by weathering; the part under water reaches
 * out further on one side, as the spur that opened Titanic's side must have. Unit size: scale it by `scale(height)`.
 * The same seed gives the same berg to the physics and to the drawing.
 */
export class IceShape {
  readonly r = new Float32Array(NT * NP);
  /** Middle of the shape over the water line, height of its top, and its foot under water (unit size). */
  middle = 0; top = 1; draught = 1;
  /** Furthest any of it is from the middle, volume, and mean radius at the water line. */
  reach = 0; volume = 0; waist = 0;

  private static cache = new Map<string, IceShape>();
  /** Pieces broken off others are these few, over and over (nobody could tell): none has to be made as it breaks off. */
  static readonly LUMPS = 6;
  static lump(i: number): { ice: IceKind; seed: number; shelf: number } { i = Math.abs(i) % IceShape.LUMPS; return { ice: i % 2 ? 'dome' : 'pinnacle', seed: 9001 + i, shelf: 0 }; }
  /** @param shelf 0 … 1: how far ledges of ice reach out under water, beyond what shows above it. */
  static get(kind: IceKind, seed: number, shelf = DEFAULT_SHELF): IceShape {
    shelf = Math.round(shelf * 10) / 10;
    const key = `${kind}${seed}|${shelf}`;
    let s = this.cache.get(key);
    if (!s) {
      if (this.cache.size > 80) for (const [k, o] of this.cache) if (o.seed < 9001) this.cache.delete(k);
      this.cache.set(key, (s = new IceShape(kind, seed, shelf)));
    }
    return s;
  }

  constructor(readonly kind: IceKind, readonly seed: number, readonly shelf: number = DEFAULT_SHELF) {
    const rand = rng(seed * 31 + (kind === 'tabular' ? 1 : kind === 'dome' ? 2 : 3)), R = (a: number, b: number) => a + (b - a) * rand();
    type Solid = { c: [number, number, number]; p: [number, number, number, number][] };
    const solids: Solid[] = [];
    const block = (c: [number, number, number], size: number, slope: [number, number], lid: number) => {
      const p: Solid['p'] = [], n = 7 + Math.floor(rand() * 4), a0 = rand() * 7;
      for (let i = 0; i < n; i++) {
        const a = a0 + ((i + R(-0.3, 0.3)) / n) * Math.PI * 2, up = R(slope[0], slope[1]), l = Math.hypot(1, up);
        p.push([Math.cos(a) / l, up / l, Math.sin(a) / l, size * R(0.75, 1.15)]);
      }
      // Under water: steeper, rounded in, further out on one side.
      const spur = rand() * 7;
      for (let i = 0; i < 8; i++) {
        const a = a0 + ((i + R(-0.3, 0.3)) / 8) * Math.PI * 2, dn = -R(0.35, 1.1), l = Math.hypot(1, dn);
        p.push([Math.cos(a) / l, dn / l, Math.sin(a) / l, size * R(0.95, 1.2) * (1 + 0.3 * Math.max(0, Math.cos(a - spur)))]);
      }
      p.push([R(-0.1, 0.1), 1, R(-0.1, 0.1), lid], [R(-0.2, 0.2), -1, R(-0.2, 0.2), size * R(0.85, 1.1)]);
      solids.push({ c, p });
    };
    if (kind === 'tabular') block([0, 0, 0], 1.35, [-0.06, 0.1], 0.5);
    else if (kind === 'dome') { block([0, 0, 0], 1, [0.2, 0.9], 0.8); block([R(-0.3, 0.3), -0.1, R(-0.3, 0.3)], 0.9, [0.1, 0.5], 0.6); }
    else {
      block([0, -0.2, 0], 1, [0.35, 0.9], 0.62);
      const a = rand() * 7;
      block([0.34 * Math.cos(a), 0.1, 0.34 * Math.sin(a)], 0.6, [0.35, 0.75], 1.15);
      block([-0.36 * Math.cos(a + 0.4), 0, -0.36 * Math.sin(a + 0.4)], 0.55, [0.3, 0.7], R(0.75, 1));
    }
    // Weathering: waves in all directions, wrapped round the ball.
    const waves = Array.from({ length: 46 }, (_, i) => {
      const f = 2.2 * 1.075 ** i, th = Math.acos(R(-1, 1)), ph = rand() * 7;
      return { x: f * Math.sin(th) * Math.cos(ph), y: f * Math.cos(th) * 1.4, z: f * Math.sin(th) * Math.sin(ph), a: 0.075 / f ** 0.85, p: rand() * 7 };
    });
    const worn = new Float64Array(NT * NP).fill(-1);
    const carve = () => { for (let j = 0; j < NP; j++) for (let i = 0; i < NT; i++) {
      const v = (j / (NP - 1)) * Math.PI, u = (i / NT) * Math.PI * 2, x = Math.sin(v) * Math.cos(u), y = Math.cos(v), z = Math.sin(v) * Math.sin(u);
      let far = 0;
      for (const s of solids) {
        let t = 9, from = 0;
        for (const [nx, ny, nz, d] of s.p) {
          const k = x * nx + y * ny + z * nz;
          const e = d + s.c[0] * nx + s.c[1] * ny + s.c[2] * nz;
          if (k > 1e-3) t = Math.min(t, e / k);
          else if (k < -1e-3) from = Math.max(from, e / k);
          else if (e < 0) t = -1;
        }
        if (t > from) far = Math.max(far, t);
      }
      let w = worn[j * NT + i];
      if (w < 0) { w = 0; for (const q of waves) w += q.a * Math.abs(Math.sin(q.x * x + q.y * y + q.z * z + q.p)); worn[j * NT + i] = w; }
      this.r[j * NT + i] = Math.max(0.25, far * (1.12 - w));
    }
    // One value at each pole.
    for (const j of [0, NP - 1]) { let m = 0; for (let i = 0; i < NT; i++) m += this.r[j * NT + i] / NT; this.r.fill(m, j * NT, (j + 1) * NT); }
    this.reach = 0;
    for (const v of this.r) this.reach = Math.max(this.reach, v); };
    carve();
    let level = this.float(rand);
    if (shelf > 0) {
      // Ledges under water, one below the other: the sea undercuts the cliff, and what it leaves below stands out.
      // The first is a few metres down, where it meets a ship's side under her water line and nothing is seen of it.
      // (Weathering takes a share off everything: built that much bigger.)
      const f = 1 / (1.12 - waves.reduce((s, q) => s + q.a * 0.64, 0)), w = this.waist * f, lead = rand() * 7, sea = level * f;
      for (const [top, thick, out] of [[0.055, 0.11, 0.9], [0.22, 0.14, 1.1], [0.43, 0.16, 0.8]]) {
        const p: Solid['p'] = [[0, 1, 0, sea - top * f], [0, -1, 0, (top + thick) * f - sea]], a0 = rand() * 7;
        for (let i = 0; i < 11; i++) {
          const a = a0 + ((i + R(-0.3, 0.3)) / 11) * Math.PI * 2, far = w * (1 + shelf * out * (R(0.35, 0.8) + 0.45 * Math.cos(a - lead)));
          p.push([Math.cos(a), 0, Math.sin(a), far]);
        }
        solids.push({ c: [0, 0, 0], p });
      }
      carve();
      level = this.float(rand);
    }
    this.middle = -level;
  }

  /** Where it floats, and what follows from that. */
  private float(rand: () => number): number {
    // Where it floats: the level with the right share of its volume below.
    const n = 30, h = (2 * this.reach) / n, ys: number[] = [];
    for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) for (let c = 0; c < n; c++) {
      const x = (a + 0.5) * h - this.reach, y = (b + 0.5) * h - this.reach, z = (c + 0.5) * h - this.reach;
      if (this.at(x, y, z) > 0) ys.push(y + (rand() - 0.5) * h);
    }
    ys.sort((p, q) => p - q);
    this.volume = ys.length * h ** 3;
    const level = ys[Math.floor(ys.length * SUNK)];
    let hi = -9, lo = 9, waist = 0, k = 0;
    for (let j = 0; j < NP; j++) for (let i = 0; i < NT; i++) {
      const y = this.r[j * NT + i] * Math.cos((j / (NP - 1)) * Math.PI) - level;
      hi = Math.max(hi, y); lo = Math.min(lo, y);
      if (Math.abs(y) < 0.08) { waist += this.r[j * NT + i] * Math.sin((j / (NP - 1)) * Math.PI); k++; }
    }
    this.top = hi; this.draught = -lo; this.waist = k ? waist / k : 1;
    return level;
  }

  /** One of its own, to be cut about. */
  clone(): IceShape {
    const s = Object.assign(Object.create(IceShape.prototype) as IceShape, this);
    (s as { r: Float32Array }).r = this.r.slice();
    return s;
  }
  /** The four points of the table about a direction (unit vector). */
  private about(x: number, y: number, z: number): [number, number, number, number] {
    let u = (Math.atan2(z, x) / (Math.PI * 2)) * NT;
    if (u < 0) u += NT;
    const i = Math.min(NT - 1, u | 0), j = Math.min(NP - 2, ((Math.acos(clamp(y, -1, 1)) / Math.PI) * (NP - 1)) | 0), i2 = (i + 1) % NT;
    return [j * NT + i, j * NT + i2, (j + 1) * NT + i, (j + 1) * NT + i2];
  }
  /** Ice crushed away until no more is left than `to` from the middle, in the direction of a point. True if there was any. */
  press(x: number, y: number, z: number, to: number): boolean {
    const l = Math.hypot(x, y, z) || 1;
    let cut = false;
    for (const k of this.about(x / l, y / l, z / l)) if (this.r[k] > Math.max(0.12, to) + 1e-4) { this.r[k] = Math.max(0.12, to); cut = true; }
    return cut;
  }
  /** Blow a hollow in it round a point: so wide, so deep (unit size). */
  hollow(x: number, y: number, z: number, wide: number, deep: number) {
    for (let j = 1; j < NP - 1; j++) for (let i = 0; i < NT; i++) {
      const v = (j / (NP - 1)) * Math.PI, u = (i / NT) * Math.PI * 2, k = j * NT + i, r = this.r[k], s = Math.sin(v);
      const d2 = (s * Math.cos(u) * r - x) ** 2 + (Math.cos(v) * r - y) ** 2 + (s * Math.sin(u) * r - z) ** 2;
      if (d2 > 6 * wide * wide) continue;
      // Broken ice, not a bowl.
      this.r[k] = Math.max(0.12, r - deep * Math.exp(-d2 / (wide * wide)) * (0.75 + 0.5 * Math.abs(Math.sin(i * 12.9 + j * 78.2))));
    }
  }
  /** Volume now (the table's own measure; compare one with another). */
  bulk(): number {
    let v = 0;
    for (let j = 1; j < NP - 1; j++) { const s = Math.sin((j / (NP - 1)) * Math.PI); for (let i = 0; i < NT; i++) v += s * this.r[j * NT + i] ** 3; }
    return v;
  }

  /** Size factor for a berg `height` m above the water. */
  scale(height: number) { return height / this.top; }

  /** How deep a point (from the middle, unit size) is inside along its radius: negative outside. */
  at(x: number, y: number, z: number): number {
    const l = Math.hypot(x, y, z);
    if (l > this.reach) return this.reach - l - 1e-6;
    if (l < 1e-6) return this.r[0];
    return this.radius(x / l, y / l, z / l) - l;
  }

  radius(x: number, y: number, z: number): number {
    let u = (Math.atan2(z, x) / (Math.PI * 2)) * NT;
    if (u < 0) u += NT;
    const v = (Math.acos(y < -1 ? -1 : y > 1 ? 1 : y) / Math.PI) * (NP - 1);
    const i = Math.min(NT - 1, u | 0), j = Math.min(NP - 2, v | 0), fu = u - i, fv = v - j, i2 = (i + 1) % NT, r = this.r;
    const a = r[j * NT + i], b = r[j * NT + i2], c = r[(j + 1) * NT + i], d = r[(j + 1) * NT + i2];
    return a + (b - a) * fu + (c - a + (a - b - c + d) * fu) * fv;
  }

  /** Outward normal of the surface under (or over) a point. */
  normal(x: number, y: number, z: number, out: { x: number; y: number; z: number }) {
    const e = 0.04, f = this.at(x, y, z);
    let nx = f - this.at(x + e, y, z), ny = f - this.at(x, y + e, z), nz = f - this.at(x, y, z + e);
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-9) { const k = Math.hypot(x, y, z) || 1; nx = x / k; ny = y / k; nz = z / k; } else { nx /= l; ny /= l; nz /= l; }
    out.x = nx; out.y = ny; out.z = nz;
    return out;
  }
}
