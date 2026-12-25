import * as THREE from 'three/webgpu';
import { pieceAt, type PieceRef, type ShipShape } from '../FunnelFall';
import { DebrisBatches } from './DebrisBatches';

/**
 * Pieces cut, blown or knocked off the ship: rigid boxes with the cut-off part's own meshes. They fall,
 * tumble, land on her decks and slide as she lists, go over the side, float if they are wood and sink
 * if they are steel. Lying still on a deck they are carried along with the ship at no cost. Visual only
 * (a deckhouse weighs nothing next to 50,000 t).
 */
export interface Body {
  obj: THREE.Object3D;
  /** Centre and half extents in the meshes' own frame. */
  c0: THREE.Vector3; h: THREE.Vector3;
  C: THREE.Vector3; q: THREE.Quaternion; v: THREE.Vector3; w: THREE.Vector3;
  /** Relative to sea water: below 1 it floats. */
  density: number;
  heavy?: boolean;
  /** Lying on the ship: pose in her frame, and her up (world) when it came to rest. */
  rest: { m: THREE.Matrix4; x: number; up: THREE.Vector3 } | null;
  still: number; age: number; wet: boolean;
  /** Lines (a parted wire): no contacts, gone once in the water. */
  wire: boolean;
  /** Started under a deck: falls out of sight inside her. */
  inside: boolean;
  payload: unknown;
  /** Its meshes cast shadows just now. */
  shadow: boolean | null;
}

const G = 9.81, MAX_BODIES = 180, H_MAX = 1 / 60, MAX_SUB = 24;
/** Wider than half her beam anywhere, flare and all (m). */
const WIDEST = 17;
const UP = new THREE.Vector3(0, 1, 0);

export class Debris {
  readonly group = new THREE.Group();
  readonly bodies: Body[] = [];
  onSplash: ((p: THREE.Vector3, strength: number) => void) | null = null;
  /** Height of the sea at a place. */
  waterY: (x: number, z: number) => number = () => 0;
  /** Where wind and waves carry what is afloat (m/s, world). */
  readonly drift = new THREE.Vector3();
  /** The water the ship moves about her (her screws' draw and race, the pull along her side): adds its velocity at a place; what floats is carried by it. */
  wash: ((x: number, y: number, z: number, out: THREE.Vector3) => boolean) | null = null;
  private readonly washed = new THREE.Vector3();
  /** What stands on the decks between two ship-frame x, as boxes in her frame (houses, stumps, boats). */
  solids: (x0: number, x1: number) => THREE.Box3[] = () => [];
  /** Everything heavier than this many at once is dropped, oldest first. */
  max = MAX_BODIES;
  private readonly batches = new DebrisBatches();
  private readonly prev = new Map<THREE.Object3D, THREE.Matrix4>();
  private readonly m = new THREE.Matrix4();
  private readonly inv = new THREE.Matrix4();
  private readonly one = new THREE.Vector3(1, 1, 1);
  private readonly dq = new THREE.Quaternion();
  private readonly t = Array.from({ length: 8 }, () => new THREE.Vector3());

  constructor(readonly shape: ShipShape) {
    this.group.name = 'cut-debris';
    this.group.add(this.batches.group);
  }

  /** Let an object (meshes in a frame whose place in the world is `world`) go. */
  add(obj: THREE.Object3D, box: THREE.Box3, world: THREE.Matrix4, v: THREE.Vector3, w: THREE.Vector3, density: number, o: { wire?: boolean; heavy?: boolean; payload?: unknown } = {}): Body {
    const c0 = box.getCenter(new THREE.Vector3()), h = box.getSize(new THREE.Vector3()).multiplyScalar(0.5);
    h.set(Math.max(h.x, 0.04), Math.max(h.y, 0.04), Math.max(h.z, 0.04));
    const C = c0.clone().applyMatrix4(world), q = new THREE.Quaternion();
    world.decompose(this.t[0], q, this.t[1]);
    const b: Body = { obj, c0, h, C, q, v: v.clone(), w: w.clone(), density, rest: null, still: 0, age: 0, wet: false, wire: !!o.wire, heavy: o.heavy, inside: false, payload: o.payload, shadow: null };
    obj.matrixAutoUpdate = false;
    this.group.add(obj);
    this.bodies.push(b);
    if (!b.wire) this.batches.add(b);
    this.place(b);
    if (this.bodies.length > this.max) this.remove(this.bodies.reduce((a, x) => (x.age > a.age ? x : a)));
    return b;
  }

  remove(b: Body) {
    const i = this.bodies.indexOf(b);
    if (i < 0) return;
    this.bodies.splice(i, 1);
    this.batches.remove(b);
    b.obj.removeFromParent();
    b.obj.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
  }

  clear() { for (const b of [...this.bodies]) this.remove(b); }

  shiftOrigin(dx: number, dz: number) {
    for (const b of this.bodies) { b.C.x -= dx; b.C.z -= dz; this.place(b); }
    for (const m of this.prev.values()) { m.elements[12] -= dx; m.elements[14] -= dz; }
  }

  private place(b: Body) {
    const m = b.obj.matrix.compose(b.C, b.q, this.one);
    m.multiply(this.m.makeTranslation(-b.c0.x, -b.c0.y, -b.c0.z));
    b.obj.matrixWorldNeedsUpdate = true;
  }

  update(dt: number, pieces: PieceRef[], bed: (x: number, z: number) => number) {
    if (dt > 0 && this.bodies.length) {
      // Each piece's frame once, not once a corner a substep: at sixty times speed that was 9 ms a frame.
      pieces.forEach((pc, i) => (this.toPiece[i] ??= new THREE.Matrix4()).copy(pc.g.matrixWorld).invert());
      for (let i = this.bodies.length - 1; i >= 0; i--) {
        const b = this.bodies[i];
        b.age += dt;
        if (b.rest && this.carry(b, pieces)) continue;
        if (!b.wire && !b.inside) this.surroundings(b, dt, pieces);
        const n = Math.max(1, Math.min(MAX_SUB, Math.ceil(dt / H_MAX))), h = Math.min(dt / n, 1 / 20);
        if (!b.rest) {
          const ground = bed(b.C.x, b.C.z), sea = this.waterY(b.C.x, b.C.z);
          for (let s = 0; s < n && !b.rest; s++) this.step(b, h, dt, pieces, ground, sea);
        }
        this.place(b);
        // Wires are gone in the water; what fell inside her is out of sight; nobody follows wreckage down.
        if ((b.wire && (b.wet || b.age > 20)) || (b.inside && b.age > 2) || (!b.heavy && b.C.y < -450)) this.remove(b);
      }
    }
    for (const p of pieces) (this.prev.get(p.g) ?? this.prev.set(p.g, new THREE.Matrix4()).get(p.g)!).copy(p.g.matrixWorld);
  }

  /**
   * Draw only what can be seen from `eye`: nothing under a couple of pixels across, nothing deep under a
   * sea looked at from above (`clear`: seen from below it, or with the water cut away), and shadows only of
   * what is above the water and big enough in the picture for its shadow to tell.
   */
  cull(eye: THREE.Vector3, clear: boolean) {
    for (const b of this.bodies) {
      const size = b.h.length(), far = b.C.distanceTo(eye), seen = size / Math.max(far, 1);
      b.obj.visible = (b.wire || seen > 0.0015) && (clear || b.C.y + size > -25);
      const shadow = !b.wire && size > 0.6 && seen > 0.006 && b.C.y + size > -2;
      // (It moves to the batch that casts, or the one that doesn't: no mesh's castShadow is ever switched.)
      b.shadow = shadow;
    }
    this.batches.sync();
  }

  /** What it may run into this frame, piece by piece. */
  private surroundings(b: Body, dt: number, pieces: PieceRef[]) {
    this.around.length = 0;
    const R = b.h.length() + b.v.length() * dt + 0.5, p = this.t[0];
    for (const pc of pieces) {
      p.copy(b.C).applyMatrix4(this.inv.copy(pc.g.matrixWorld).invert());
      const on = p.x > pc.xa - R && p.x < pc.xb + R && p.y > 10;
      this.around.push(on ? this.solids(p.x - R, p.x + R).filter((s) => s.distanceToPoint(p) < R) : []);
    }
  }
  private readonly around: THREE.Box3[][] = [];

  /** Wake what lies within a box in the ship's frame: what held it up may be gone. */
  wake(box: THREE.Box3) {
    for (const b of this.bodies) {
      const r = b.rest;
      if (!r) continue;
      const e = r.m.elements;
      if (box.distanceToPoint(this.t[0].set(e[12], e[13], e[14])) < b.h.length() + 0.3) { b.rest = null; b.still = 0; b.v.set(0, 0, 0); b.w.set(0, 0, 0); }
    }
  }

  /** Carried on the ship while it lies still; false once it has to move again. */
  private carry(b: Body, pieces: PieceRef[]) {
    const r = b.rest!, g = pieceAt(pieces, r.x);
    const up = this.t[0].copy(UP).transformDirection(g.matrixWorld);
    this.m.multiplyMatrices(g.matrixWorld, r.m);
    this.m.decompose(b.C, b.q, this.t[1]);
    this.place(b);
    if (up.dot(r.up) > 0.9976 && b.C.y > this.waterY(b.C.x, b.C.z) - b.h.y) return true;   // within 4°, and dry
    b.rest = null; b.still = 0;
    const was = this.prev.get(g);
    b.v.set(0, 0, 0); b.w.set(0, 0, 0);
    if (was) this.shipVelocity(b.C, g, was, 1 / 60, b.v);
    return false;
  }

  /** Velocity of the ship's material at world point p. */
  private shipVelocity(p: THREE.Vector3, g: THREE.Object3D, was: THREE.Matrix4, dt: number, out: THREE.Vector3) {
    out.copy(p).applyMatrix4(this.inv.copy(g.matrixWorld).invert()).applyMatrix4(was);
    return out.sub(p).multiplyScalar(-1 / Math.max(dt, 1e-4)).clampLength(0, 40);
  }

  private readonly toPiece: THREE.Matrix4[] = [];
  private highest: number | null = null;

  /** Whether any of its corners can reach the sea floor, her, or what stands on her this substep. */
  private canTouch(b: Body, R: number, pieces: PieceRef[], seabedY: number): boolean {
    if (b.C.y - R < seabedY + 0.2) return true;
    const sh = this.shape, p = this.t[0];
    if (this.highest === null) {
      let top = -Infinity;
      for (let x = sh.xMin; x <= sh.xMax; x += 0.5) top = Math.max(top, sh.deckTop(x));
      this.highest = top + 1;
    }
    for (let i = 0; i < pieces.length; i++) {
      if (this.around[i]?.length) return true;
      p.copy(b.C).applyMatrix4(this.toPiece[i]);
      if (p.y - R > this.highest || p.y + R < -1 || Math.abs(p.z) - R > WIDEST) continue;
      if (p.x + R < Math.max(pieces[i].xa, sh.xMin) || p.x - R > Math.min(pieces[i].xb, sh.xMax)) continue;
      return true;
    }
    return false;
  }

  private step(b: Body, h: number, frame: number, pieces: PieceRef[], seabedY: number, sea: number) {
    const [, , , r, pw, pl, n, vs] = this.t;
    // How tall it stands just now, and how much of that is under water.
    const e = this.m.makeRotationFromQuaternion(b.q).elements;
    const tall = Math.abs(e[1]) * b.h.x + Math.abs(e[5]) * b.h.y + Math.abs(e[9]) * b.h.z;
    const sub = THREE.MathUtils.clamp((sea - (b.C.y - tall)) / (2 * tall), 0, 1);
    const size = b.h.length();
    if (sub > 0.02 && !b.wet) {
      b.wet = true;
      if (!b.wire && b.v.y < -2 && size > 0.4) this.onSplash?.(new THREE.Vector3(b.C.x, sea, b.C.z), Math.min(3, 0.25 * size * (1 + Math.abs(b.v.y) / 10)));
    } else if (sub === 0) b.wet = false;
    b.v.y -= G * (1 - sub / b.density) / (1 + sub / b.density * 0.5) * h;   // added mass in the water
    if (sub > 0) {
      const k = Math.exp(-(0.6 + 1.6 / Math.max(0.5, size)) * sub * h);
      b.v.multiplyScalar(k);
      if (b.density < 1 && sub < 0.95) {
        // Afloat: carried along by wind and waves, and lying on its flat side (a boat on her keel).
        b.v.addScaledVector(this.drift, 1 - k);
        if (this.wash && this.wash(b.C.x, b.C.y, b.C.z, this.washed.set(0, 0, 0))) b.v.addScaledVector(this.washed, 1 - k);
        const u = n.set(0, 1, 0).applyQuaternion(b.q), s = b.h.y > 0.4 || u.y >= 0 ? 1 : -1, a = 3 * h * s;
        b.w.x -= u.z * a; b.w.z += u.x * a;
      }
      b.w.multiplyScalar(Math.exp(-1.6 * sub * h));
    } else { b.v.multiplyScalar(Math.exp((-0.02 - (b.wire ? 0.5 : 0)) * h)); b.w.multiplyScalar(Math.exp(-0.04 * h)); }
    b.C.addScaledVector(b.v, h);
    const ang = b.w.length() * h;
    if (ang > 1e-7) b.q.premultiply(this.dq.setFromAxisAngle(r.copy(b.w).normalize(), Math.min(ang, 0.6))).normalize();
    if (b.wire || b.inside) return;
    if (!this.canTouch(b, size + 1e-3, pieces, seabedY)) { b.still = 0; return; }

    // Contacts of the eight corners and six faces with her decks and sides, what stands on them, and the sea floor.
    let touching: PieceRef | null = null, rel = 0;
    const I = this.inertia(b);
    for (let c = 0; c < 14; c++) {
      if (c < 8) pw.set(c & 1 ? b.h.x : -b.h.x, c & 2 ? b.h.y : -b.h.y, c & 4 ? b.h.z : -b.h.z);
      else { const s = c & 1 ? 1 : -1, k = (c - 8) >> 1; pw.set(k === 0 ? s * b.h.x : 0, k === 1 ? s * b.h.y : 0, k === 2 ? s * b.h.z : 0); }
      pw.applyQuaternion(b.q);
      r.copy(pw);
      pw.add(b.C);
      if (pw.y < seabedY + 0.2) { this.push(b, r, n.copy(UP), vs.set(0, 0, 0), seabedY + 0.2 - pw.y, I); continue; }
      for (let i = 0; i < pieces.length; i++) {
        const pc = pieces[i];
        pl.copy(pw).applyMatrix4(this.toPiece[i]);
        const sh = this.shape;
        let met = false;
        for (const s of this.around[i] ?? []) {
          if (!s.containsPoint(pl)) continue;
          const dy = s.max.y - pl.y, dx = Math.min(pl.x - s.min.x, s.max.x - pl.x), dz = Math.min(pl.z - s.min.z, s.max.z - pl.z), d = Math.min(dx, dy, dz);
          if (d > 1.5) continue;   // cut loose inside it
          if (d === dy) n.set(0, 1, 0); else if (d === dx) n.set(pl.x - s.min.x < s.max.x - pl.x ? -1 : 1, 0, 0); else n.set(0, 0, pl.z - s.min.z < s.max.z - pl.z ? -1 : 1);
          n.transformDirection(pc.g.matrixWorld);
          const was = this.prev.get(pc.g);
          if (was) this.shipVelocity(pw, pc.g, was, frame, vs); else vs.set(0, 0, 0);
          this.push(b, r, n, vs, d, I);
          if (n.y > 0.7) { touching = pc; rel = Math.max(rel, this.t[0].copy(b.v).sub(vs).length() + b.w.length() * size * 0.5); }
          met = true;
          break;
        }
        if (met) break;
        if (pl.x < Math.max(pc.xa, sh.xMin) || pl.x > Math.min(pc.xb, sh.xMax)) continue;
        const top = sh.deckTop(pl.x), up = top - pl.y;
        if (up <= 0 || pl.y < -1) continue;
        const side = sh.halfBreadth(pl.x, Math.min(pl.y, top)) - Math.abs(pl.z);
        if (side <= 0) continue;
        // Out through the deck or the side, whichever is nearer. Well inside: it was cut loose in there.
        if (Math.min(up, side) > 3) { if (!b.heavy && b.age < 0.2) b.inside = true; continue; }
        if (up <= side) n.set(0, 1, 0); else n.set(0, 0, Math.sign(pl.z) || 1);
        n.transformDirection(pc.g.matrixWorld);
        const was = this.prev.get(pc.g);
        if (was) this.shipVelocity(pw, pc.g, was, frame, vs); else vs.set(0, 0, 0);
        this.push(b, r, n, vs, Math.min(up, side), I);
        if (n.y > 0.7) { touching = pc; rel = Math.max(rel, this.t[0].copy(b.v).sub(vs).length() + b.w.length() * size * 0.5); }
        break;
      }
    }
    // Still for half a second on a deck: leave it lying there.
    b.still = touching && rel < 0.35 ? b.still + h : 0;
    if (b.still > 0.5 && touching) {
      const g = touching.g;
      const rest = new THREE.Matrix4().compose(b.C, b.q, this.one).premultiply(this.inv.copy(g.matrixWorld).invert());
      b.rest = { m: rest, x: THREE.MathUtils.clamp(rest.elements[12], touching.xa + 0.01, touching.xb - 0.01), up: new THREE.Vector3().copy(UP).transformDirection(g.matrixWorld) };
    }
  }

  /** Inverse inertia about the box's own axes, per unit mass. */
  private inertia(b: Body) {
    const { x, y, z } = b.h;
    return this.t[2].set(3 / (y * y + z * z), 3 / (x * x + z * z), 3 / (x * x + y * y));
  }
  private readonly a = new THREE.Vector3();
  private readonly b2 = new THREE.Vector3();
  private readonly iq = new THREE.Quaternion();
  /** I⁻¹ (r × j) in the world. */
  private spin(b: Body, r: THREE.Vector3, j: THREE.Vector3, I: THREE.Vector3, out: THREE.Vector3) {
    this.iq.copy(b.q).conjugate();
    return out.crossVectors(r, j).applyQuaternion(this.iq).multiply(I).applyQuaternion(b.q);
  }

  /** Contact impulse at offset r along n: little bounce, friction 0.45 against a surface moving at vs. */
  private push(b: Body, r: THREE.Vector3, n: THREE.Vector3, vs: THREE.Vector3, depth: number, I: THREE.Vector3) {
    const vel = this.b2.crossVectors(b.w, r).add(b.v).sub(vs), vn = vel.dot(n);
    b.C.addScaledVector(n, Math.min(depth, 0.5) * 0.35);
    if (vn >= 0) return;
    const ang = this.spin(b, r, n, I, this.a), kn = 1 + this.vec.crossVectors(ang, r).dot(n);
    const j = (-(vn < -1.5 ? 1.15 : 1) * vn) / kn;
    b.v.addScaledVector(n, j); b.w.addScaledVector(ang, j);
    vel.addScaledVector(n, -vn);
    const vt = vel.length();
    if (vt < 1e-4) return;
    vel.divideScalar(vt);
    const at = this.spin(b, r, vel, I, this.a), kt = 1 + this.vec.crossVectors(at, r).dot(vel);
    const jt = Math.min(0.45 * j, vt / kt);
    b.v.addScaledVector(vel, -jt); b.w.addScaledVector(at, -jt);
  }
  private readonly vec = new THREE.Vector3();
}
