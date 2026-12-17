import * as THREE from 'three/webgpu';
import type { CrumpleField } from '../sim/CrumpleField';
import { baked } from './ship/ShipBend';
import { AXIS, FunnelShape } from './FunnelShape';

/**
 * The funnels (and masts) coming down: as she sinks, or knocked off with the damage tools.
 *
 * Each funnel stands on its casing held by its guy wires. It is torn off when:
 *  - the ship (or the piece carrying it) leans so far that the guys and base can't hold the
 *    overhanging weight (≈ 32° from upright);
 *  - water comes over the boat deck at its base while she is trimmed down (≈ 7° or more): the water running aft over
 *    the deck and the weight together break the forward guys (funnel No. 1, 1912, as the bow went under and before
 *    she broke);
 *  - its base goes down fast through the water (drag on the 20 m high, 7.5 m wide stack), or deep
 *    enough that the pressure crushes the casing;
 *  - the hull breaks close to it (the casing is torn open);
 *  - the hull tears through a little forward of it: as that part folds at the break and drops back into the sea the
 *    casing is racked and the guys part on one side, and it is whipped over aft and over the side (No. 4, 1912);
 *  - the ship is jolted (another ship driven into her, or she into it): 60 t standing 20 m high on its guys is thrown
 *    against them by the jolt at its base, and past what they can take (less the further she already lists: the guys
 *    on the low side already carry the stack's overhanging weight) they part and it goes over the way it was thrown.
 * Each funnel's strength varies a little, so they don't all go at once.
 *
 * Once free it first pivots about its base (a rod about one end: θ'' = (3/2)(g/H) sin θ), then,
 * torn off the deck, moves as a free rigid body under gravity: in water flooded and heavy, with
 * added mass and drag, until it lies on the seabed. It collides with the ship as a capsule against
 * her decks and sides (impulses with friction at points along its axis), so it lands on the deck or
 * a bridge wing, slides and rolls as she lists, and goes over the side. Visual only: ≈ 60 t a funnel against 50 000 t barely moves the ship.
 *
 * The masts work the same way (stayed by heavier shrouds, so they hold on to steeper angles). Any
 * part can also be knocked off by a tool (`knock`): thrown with the blast's or blow's velocity.
 *
 * A funnel is a thin tube, and gives way like one (FunnelShape): what hits it dents it (`press`), and where it
 * has lost its section the top folds over (`collapse`) and hangs there. Hit hard enough to be torn off, it goes
 * bent double (`wrap`), and it is stove in again where it lands.
 */

type Phase = 'up' | 'hinge' | 'free' | 'rest' | 'gone';
interface Funnel {
  index: number;
  orig: THREE.Object3D;          // on the ship (the bow-most piece once she has broken)
  copies: THREE.Object3D[];      // on the other pieces' copies of the ship
  fallen: THREE.Object3D;        // world-space clone, shown once it is off
  x: number; baseY: number; height: number;
  radius: number; label: string; kind: string;
  strength: number;
  /** Energy taken from hammer blows so far (J). */
  battered: number;
  phase: Phase;
  immersed: number;
  R: THREE.Quaternion; t: THREE.Vector3;   // fallen pose: world = R·p + t, p in the ship's frame
  C: THREE.Vector3; v: THREE.Vector3; w: THREE.Vector3;   // centre of mass, velocity, spin (world)
  pivot: THREE.Vector3; prevBase: THREE.Vector3 | null;
  /** Its base's sideways velocity last frame, and the jolt there (sideways acceleration, smoothed: m/s² and which way). */
  prevVel: THREE.Vector3 | null; jolt: THREE.Vector3;
  cause: string;
  /** Whipped over by the fold at a break (see WHIP_LEAN). */
  whipped: boolean;
  /** Half its length fore and aft (its radius is athwart). */
  long: number;
  /** Its shape, once anything has bent it. */
  shape: FunnelShape | null;
  /** Folding now: how fast (rad/s), how far so far and at most, and whether its own weight does it. */
  fold: { w: number; angle: number; max: number; above: number; weight: boolean } | null;
  /** It has folded over where it stands. */
  folded: boolean;
  /** No fresh dents from landing for this long (s). */
  slam: number;
}

const G = 9.81;

/** A hull piece: its group and ship-frame x range (bow first). */
export interface PieceRef { g: THREE.Object3D; xa: number; xb: number }
/** The piece whose range holds x (the ends take anything beyond them). */
export function pieceAt(pieces: PieceRef[], x: number): THREE.Object3D {
  for (const p of pieces) if (x >= p.xa) return p.g;
  return pieces[pieces.length - 1].g;
}

/** The ship's solid shape for collisions, in her own frame. */
export interface ShipShape {
  /** Height of the top surface (deck, boat deck over the superstructure) at x. */
  deckTop(x: number, z?: number): number;
  /** Half breadth at x, y. */
  halfBreadth(x: number, y: number): number;
  xMin: number; xMax: number;
}
/** Points tested along a part's axis for contacts (its radius is in userData). */
const SAMPLES = AXIS;
const UP = new THREE.Vector3(0, 1, 0);
/** Furthest (m) a part is eased out of what it has sunk into in one 1/120 s step. */
const PUSH_OUT = 0.07;
/**
 * How far (m) abaft a torn-through break the fold still whips a funnel off, the way it goes (ship frame: aft and to
 * port, where the side is nearest), how fast it starts over (rad/s), and how hard the parting guys throw it outboard (m/s) [E].
 */
const WHIP_REACH = 48, WHIP_LEAN = new THREE.Vector3(-0.5, 0, -0.866), WHIP_SPIN = 0.45, WHIP_THROW = 3.5;

export class FunnelFall {
  /** How she has been crushed. */
  crumple: CrumpleField | null = null;
  /** World-space home of the funnels once they are off (add to the scene). */
  readonly debris = new THREE.Group();
  /** Which funnels are down (smoke stops, etc.). */
  readonly down: boolean[];
  /** Called where a falling funnel strikes the water. */
  surface = (_x: number, _z: number) => 0;
  /**
   * The change of her speed (m/s, world x and z) given by blows from outside since last asked: another ship's hull
   * driven into her (ShipContact). The jolt on the funnels' guys is that over the frame, straight from the physics:
   * read off the drawn pose, which is interpolated and comes in steps, it showed spikes of well over a g.
   */
  shock: () => { x: number; z: number } = () => ({ x: 0, z: 0 });
  private readonly frameShock = new THREE.Vector3();
  onDeckHit?: (point: THREE.Vector3, speed: number) => void;
  onSplash: ((p: THREE.Vector3, strength: number) => void) | null = null;
  /** Called when a part is torn off (its name, the reason). */
  onFall: ((label: string, cause: string) => void) | null = null;
  /** Part i has changed shape (for picking and cutting); its stays have parted as it folded. */
  onShape: ((i: number) => void) | null = null;
  onStays: ((i: number) => void) | null = null;
  /** Objects shown only while every mast stands (the wireless aerial strung between them). */
  readonly betweenMasts: THREE.Object3D[] = [];
  private readonly f: Funnel[];
  private readonly tmp = new THREE.Vector3();
  private readonly tmp2 = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();

  private readonly prevM = new Map<THREE.Object3D, THREE.Matrix4>();
  private readonly inv = new THREE.Matrix4();

  constructor(funnels: THREE.Object3D[], readonly shape: ShipShape) {
    this.debris.name = 'funnel-debris';
    this.f = funnels.map((orig, i) => {
      const fallen = orig.clone(true);
      fallen.visible = false;
      fallen.traverse((o) => { o.userData = { ...o.userData, loose: true, asBuilt: (o as THREE.Mesh).geometry }; });
      // Its guy wires part as it goes: the fallen funnel carries none.
      const guys = fallen.getObjectByName('guys');
      if (guys) guys.visible = false;
      fallen.matrixAutoUpdate = false;
      this.debris.add(fallen);
      const u = orig.userData as { x: number; baseY: number; height: number; radius: number; long?: number; label: string; kind: string; strength?: number };
      return {
        index: i, orig, copies: [], fallen, x: u.x, baseY: u.baseY, height: u.height,
        radius: u.radius, label: u.label, kind: u.kind, battered: 0,
        strength: (u.strength ?? 1) * (1 + 0.12 * Math.sin(i * 12.9898 + 4.1)),   // fixed per part, ±12 %
        phase: 'up' as Phase, immersed: 0,
        R: new THREE.Quaternion(), t: new THREE.Vector3(), C: new THREE.Vector3(), v: new THREE.Vector3(), w: new THREE.Vector3(),
        pivot: new THREE.Vector3(), prevBase: null, prevVel: null, jolt: new THREE.Vector3(), cause: '', whipped: false,
        long: u.long ?? u.radius, shape: null, fold: null, folded: false, slam: 0,
      };
    });
    this.down = this.f.map(() => false);
  }

  /** Another piece's copy of every part (in part order): shown only while that part stands. */
  addCopies(copies: THREE.Object3D[]) {
    this.f.forEach((k, i) => { const c = copies[i]; if (!c) return; k.copies.push(c); c.visible = k.orig.visible; });
  }

  /** Of one kind ('funnel', 'mast'): how many she has, and how many still stand. */
  standing(kind: string) { let n = 0, up = 0; this.f.forEach((k, i) => { if (k.kind === kind) { n++; if (!this.down[i]) up++; } }); return { n, up }; }

  /** Every mast still standing (the aerial between them is up). */
  allMastsUp() { return this.f.every((k) => k.kind !== 'mast' || k.orig.visible); }

  /** The ship's-frame centre of mass of funnel k (half way up its raked axis). */
  private comLocal(k: Funnel, out: THREE.Vector3) {
    if (k.shape) return out.copy(k.shape.com);
    const rake = (k.orig.userData.rake as number) ?? 0;
    return out.set(k.x - Math.tan(rake) * k.height * 0.5, k.baseY + k.height * 0.5, 0);
  }

  /** Show every falling funnel at the ship (for compiling their shaders behind the loading screen). */
  warm(on: boolean, ship: THREE.Object3D) {
    for (const k of this.f) {
      k.fallen.visible = on;
      if (on) { k.fallen.matrix.copy(ship.matrixWorld); k.fallen.matrixWorld.copy(ship.matrixWorld); }
    }
  }

  reset() {
    this.prevM.clear();
    for (const k of this.f) {
      k.phase = 'up'; k.immersed = 0;
      k.orig.visible = true;
      for (const c of k.copies) c.visible = true;
      k.fallen.visible = false;
      k.prevBase = null;
      k.prevVel = null; k.jolt.set(0, 0, 0);
      k.battered = 0;
      k.whipped = false;
      k.fold = null;
      k.folded = false;
      k.slam = 0;
      if (k.shape) { k.shape.reset(); k.shape = null; this.onShape?.(k.index); }
      k.fallen.traverse((o) => { if ((o as THREE.Mesh).isMesh) this.wear(o as THREE.Mesh, o.userData.asBuilt); });
      this.down[k.index] = false;
    }
    for (const o of this.betweenMasts) o.visible = true;
  }

  /** The standing parts, for picking with the tools (both copies after the break). */
  pickables(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    for (const k of this.f) if (k.phase === 'up') out.push(k.orig, ...k.copies);
    return out;
  }

  /** Which part an object (or one of its meshes) belongs to, or −1. */
  partOf(o: THREE.Object3D | null): number {
    for (; o; o = o.parent) for (const k of this.f) if (o === k.orig || k.copies.includes(o)) return k.index;
    return -1;
  }

  /**
   * Part i has been cut up by the tools, and is drawn and moved by render/cut/Fittings.ts from now on.
   * Cut while standing, its group stays shown (for the stays that still hold).
   */
  remove(i: number) {
    const k = this.f[i];
    if (!k || k.phase === 'gone') return;
    if (k.phase === 'up') { k.cause = 'cut down'; this.onFall?.(k.label, k.cause); }
    k.phase = 'gone';
    k.fallen.visible = false;
    this.down[i] = true;
  }
  /** Its own group (and so its stays) is drawn on the ship. */
  shown(i: number) { return this.f[i]?.orig.visible ?? false; }
  /** Where a fallen part lies (ship's frame → world), and how it moves. */
  fallenMatrix(i: number) { const k = this.f[i]; return k && k.fallen.visible && k.phase !== 'up' ? k.fallen.matrix : null; }
  motion(i: number) { const k = this.f[i]; return k ? { v: k.v.clone(), w: k.w.clone() } : null; }

  xOf(i: number) { return this.f[i]?.x ?? 0; }
  label(i: number) { return this.f[i]?.label ?? ''; }
  isUp(i: number) { return this.f[i]?.phase === 'up'; }
  strengthOf(i: number) { return this.f[i]?.strength ?? 1; }
  /** Parts standing within r of world point p (by their base), with distance. */
  near(p: THREE.Vector3, r: number, pieces: PieceRef[]) {
    const out: { i: number; d: number; at: THREE.Vector3 }[] = [];
    for (const k of this.f) {
      if (k.phase !== 'up') continue;
      const piece = pieceAt(pieces, k.x);
      // Nearest point of its axis.
      const a = new THREE.Vector3(k.x, k.baseY, 0).applyMatrix4(piece.matrixWorld);
      const b = this.comLocal(k, new THREE.Vector3()).multiplyScalar(2).sub(new THREE.Vector3(k.x, k.baseY, 0)).applyMatrix4(piece.matrixWorld);
      const ab = b.clone().sub(a), t = THREE.MathUtils.clamp(p.clone().sub(a).dot(ab) / ab.lengthSq(), 0, 1);
      const at = a.addScaledVector(ab, t);
      const d = at.distanceTo(p) - k.radius;
      if (d < r) out.push({ i: k.index, d: Math.max(0, d), at });
    }
    return out;
  }

  // ---------- Bending it ----------

  /** A funnel that can still be bent (masts are knocked over whole). */
  canBend(i: number) { const k = this.f[i]; return !!k && k.kind === 'funnel' && k.phase !== 'gone'; }
  isFolded(i: number) { return this.f[i]?.folded ?? false; }
  heightOf(i: number) { return this.f[i].height; }
  /** How thick it is along a direction (ship's frame), m. */
  widthAlong(i: number, dir: THREE.Vector3) { const k = this.f[i]; return 2 * Math.max(k.radius, Math.hypot(k.long * dir.x, k.radius * dir.z)); }
  private shapeOf(k: Funnel) {
    if (k.shape) return k.shape;
    const geos: THREE.BufferGeometry[] = [];
    k.fallen.traverse((o) => { if ((o as THREE.Mesh).isMesh) geos.push(o.userData.asBuilt); });
    return (k.shape = new FunnelShape(geos, k.baseY, k.height));
  }
  /** Something `R` in radius starts pressing on it at `at`, along `dir` (both in the ship's frame); then `deepen`. */
  press(i: number, at: THREE.Vector3, dir: THREE.Vector3, R: number) { if (this.canBend(i)) this.shapeOf(this.f[i]).press(at, dir, R, this.widthAlong(i, dir)); }
  deepen(i: number, depth: number) { this.f[i].shape?.deepen(depth); }
  /** A dent made at once. */
  dent(i: number, at: THREE.Vector3, dir: THREE.Vector3, R: number, depth: number) {
    if (!this.canBend(i)) return;
    this.press(i, at, dir, R);
    this.deepen(i, Math.min(depth, 0.9 * this.widthAlong(i, dir)));
  }

  /** It gives way at the height of `at`, and the part above comes down towards `lean` (ship's frame) and hangs there. */
  collapse(i: number, at: THREE.Vector3, lean: THREE.Vector3, cause: string) {
    const k = this.f[i];
    if (!this.canBend(i) || k.phase !== 'up' || k.folded) return false;
    const s = this.shapeOf(k), H = k.height, h = THREE.MathUtils.clamp(s.heightAt(at), 0.16 * H, 0.78 * H), above = H - h;
    s.fold(h, lean.clone().setY(0).normalize());
    // Until it hangs against its own foot, or its top lies on the deck.
    k.fold = { w: 0.3, angle: 0, max: Math.min(2.6, Math.acos(THREE.MathUtils.clamp(-(h - 0.9 * k.radius) / above, -1, 1))), above, weight: true };
    k.folded = true;
    k.battered = 0;
    k.cause = cause;
    this.down[i] = true;
    this.onStays?.(i);
    this.onFall?.(k.label, cause);
    return true;
  }

  /** Bent double about what has struck it there, at `rate` rad/s: its ends lag behind. */
  wrap(i: number, at: THREE.Vector3, lean: THREE.Vector3, rate: number, max = 2) {
    if (!this.canBend(i)) return;
    const k = this.f[i], s = this.shapeOf(k), h = THREE.MathUtils.clamp(s.heightAt(at), 0.25 * k.height, 0.75 * k.height);
    s.fold(h, lean);
    k.fold = { w: rate, angle: 0, max, above: k.height - h, weight: false };
  }

  private folding(k: Funnel, dt: number) {
    const f = k.fold;
    if (f) {
      const n = Math.ceil(dt * 120), h = dt / n, was = f.angle, wet = this.comWorld(k).y < 0;
      for (let s = 0; s < n; s++) {
        // Its own weight against what the flattened plating still holds; without that, it just stiffens.
        f.w += (f.weight ? ((1.5 * G) / f.above) * (Math.sin(Math.min(f.angle, 2)) - 0.1) * (wet ? 0.4 : 1) : -1.6 * f.w) * h;
        if (wet) f.w *= Math.exp(-1.2 * h);
        f.angle += Math.max(0, f.w) * h;
      }
      if (f.angle >= f.max) f.angle = f.max;
      k.shape!.bend(f.angle - was);
      if (f.angle >= f.max || f.w < 0.02) k.fold = null;
    }
    k.slam -= dt;
    if (!k.shape?.changed) return;
    k.shape.apply();
    if (k.phase !== 'up') this.dress(k);
    if (k.phase === 'free') k.C.copy(k.shape.com).applyQuaternion(k.R).add(k.t);
    this.onShape?.(k.index);
  }
  private comWorld(k: Funnel) { return k.phase === 'up' ? this.comLocal(k, this.tmp).applyMatrix4(k.orig.matrixWorld) : k.C; }

  private wear(o: THREE.Mesh, g: THREE.BufferGeometry) {
    if (o.geometry === g) return;
    if (o.geometry !== o.userData.asBuilt) o.geometry.dispose();
    o.geometry = g;
  }
  /** The fallen one as it is now: bent, and as the hull was crushed where it stood. */
  private dress(k: Funnel) {
    k.fallen.traverse((o) => { if ((o as THREE.Mesh).isMesh && this.crumple) this.wear(o as THREE.Mesh, baked(this.crumple, o.userData.asBuilt)); });
  }

  /** Landing on something (normal n and where, both world, at `speed`): stove in there, and bent over it. */
  private land(k: Funnel, at: THREE.Vector3, n: THREE.Vector3, speed: number, s: number) {
    if (k.kind !== 'funnel' || k.slam > 0 || speed < 4) return;
    k.slam = 0.35;
    this.onDeckHit?.(at.clone().addScaledVector(n, -k.radius), speed);
    const inv = k.R.clone().invert(), dir = n.clone().applyQuaternion(inv).normalize(), p = at.clone().sub(k.t).applyQuaternion(inv);
    // (F = 2.5 MN over a third of its weight.)
    this.dent(k.index, p.addScaledVector(dir, -k.radius), dir, 0.8 * k.radius, Math.min(1.3 * k.radius, (0.5 * 2e4 * speed * speed) / 2.5e6));
    if (speed > 7 && !k.fold) this.wrap(k.index, k.shape!.centre(THREE.MathUtils.clamp(s, 0.3, 0.7) * k.height, new THREE.Vector3()), dir.clone().negate(), Math.min(2, speed / 8), 0.6);
  }

  /**
   * A hammer blow on part i: it takes the energy; past what its base and stays can stand (≈ 4 MJ a
   * funnel, more for a mast) it is knocked off, moving along `dir` (world) at what the blow gives it.
   */
  batter(i: number, energy: number, dir: THREE.Vector3, piece: THREE.Object3D, at: THREE.Vector3, R: number) {
    const k = this.f[i];
    if (!k || k.phase !== 'up') return false;
    k.battered += energy;
    const dl = dir.clone().transformDirection(this.inv.copy(piece.matrixWorld).invert());
    this.dent(i, at, dl, R + 0.5, energy / (1.5e6 * (1 + R)));
    if (k.battered < 4e6 * k.strength) return false;
    // A funnel first buckles where it has been beaten in; only what is left of it is knocked off.
    if (energy < 4e7 && this.collapse(i, at, dl.clone().negate(), 'beaten in with the hammer')) return true;
    const mass = k.kind === 'mast' ? 2.5e4 : 6e4;
    this.knock(i, piece, dir.clone().normalize().multiplyScalar(Math.min(12, Math.sqrt((2 * energy) / mass) + 1)), 'knocked off with the hammer');
    return true;
  }

  /**
   * Knock part i off now, thrown with velocity `vel` (world, m/s) applied at its upper part, so it
   * tips and flies, or (zero) just let go to fall over under its own weight.
   */
  knock(i: number, piece: THREE.Object3D, vel: THREE.Vector3, cause: string) {
    const k = this.f[i];
    if (!k || k.phase !== 'up') return;
    this.tearOff(k, piece, cause, 0);
    k.phase = 'free';
    // The push lands above the centre: part translation, part tipping.
    const r = this.tmp.copy(k.C).sub(k.pivot);
    k.v.copy(vel).multiplyScalar(0.7);
    k.w.crossVectors(r, vel).multiplyScalar(0.6 / Math.max(1, r.lengthSq()));
    this.place(k);
  }

  shiftOrigin(dx: number, dz: number) {
    for (const m of this.prevM.values()) { m.elements[12] -= dx; m.elements[14] -= dz; }
    for (const k of this.f) {
      if (k.phase === 'gone') continue;
      k.t.x -= dx; k.t.z -= dz; k.C.x -= dx; k.C.z -= dz; k.pivot.x -= dx; k.pivot.z -= dz;
      if (k.prevBase) { k.prevBase.x -= dx; k.prevBase.z -= dz; }
      k.prevVel = null;   // (the base moved without moving: no jolt in that)
      this.place(k);
    }
  }

  /** Release part i now (sandbox / tests): it falls over under its own weight. */
  release(i: number, bow: THREE.Object3D, cause = 'released') {
    const k = this.f[i];
    if (k && k.phase === 'up') this.tearOff(k, bow, cause, 0);
  }

  /**
   * @param dt sim seconds this frame
   * @param pieces the hull pieces (bow first) with their ship-frame ranges
   * @param breaks x of every fracture
   * @param torn x of those that tore through from the deck down, folding under her own weight (not cut by the tools)
   */
  update(dt: number, pieces: PieceRef[], breaks: number[], bed: (x: number, z: number) => number, torn: number[] = []) {
    if (dt <= 0) return;
    this.frameDt = dt;
    { const dv = this.shock(); this.frameShock.set(dv.x / dt, 0, dv.z / dt); }
    const n = pieces.length;
    this.pieces = pieces.map((pc, i) => [pc.g, i === n - 1 ? -1e9 : pc.xa, i === 0 ? 1e9 : pc.xb]);
    for (const k of this.f) {
      if (k.phase === 'gone') continue;
      if (k.phase === 'up') this.check(k, dt, pieceAt(pieces, k.x), breaks, torn);
      this.folding(k, dt);
      if (k.phase === 'hinge' || k.phase === 'free') {
        const piece = pieceAt(pieces, k.x);
        const n = Math.min(240, Math.ceil(dt / (1 / 120)));
        const h = dt / n;
        for (let s = 0; s < n && (k.phase === 'hinge' || k.phase === 'free'); s++) {
          this.step(k, h, piece, bed(k.C.x, k.C.z));
          if (s % 6 === 5 || s === n - 1) this.waterEntry(k);
        }
        this.place(k);
      }
    }
    for (const [g] of this.pieces) (this.prevM.get(g) ?? this.prevM.set(g, new THREE.Matrix4()).get(g)!).copy(g.matrixWorld);
  }
  // Sample rims and waist during long frames so accelerated time cannot skip a splash.
  // A bit per station suppresses repeated bursts while bobbing in a wave.
  private waterEntry(k: Funnel) {
    if (!this.onSplash || k.immersed === 7 || k.C.y > k.height + 12) return;
    const p = this.tmp, axis = this.tmp2.copy(UP).applyQuaternion(k.R);
    const reach = k.radius * Math.sqrt(Math.max(0, 1 - axis.y ** 2));
    for (let j = 0; j < 3; j++) {
      if (k.immersed & (1 << j)) continue;
      const h = k.height * j / 2;
      if (j === 1) p.copy(k.C);
      else {
        if (k.shape) p.copy(k.shape.axis[j ? SAMPLES.length - 1 : 0]);
        else p.set(k.x - Math.tan(k.orig.userData.rake ?? 0) * h, k.baseY + h, 0);
        p.applyQuaternion(k.R).add(k.t);
      }
      const surface = this.surface(p.x, p.z);
      if (p.y - reach > surface) continue;
      k.immersed |= 1 << j;
      const speed = -k.v.y - k.w.z * (p.x - k.C.x) + k.w.x * (p.z - k.C.z);
      if (p.y + reach >= surface - 3 && speed > 0.15)
        this.onSplash(p.clone().setY(surface), Math.min(3, (0.48 + speed / 6) * Math.min(1, k.radius / 2)));
    }
  }

  private frameDt = 1 / 60;
  private pieces: [THREE.Object3D, number, number][] = [];

  private check(k: Funnel, dt: number, piece: THREE.Object3D, breaks: number[], torn: number[]) {
    const up = this.tmp.copy(UP).transformDirection(piece.matrixWorld);
    const tilt = (Math.acos(THREE.MathUtils.clamp(up.y, -1, 1)) * 180) / Math.PI;
    const base = this.tmp2.set(k.x, k.baseY, 0).applyMatrix4(piece.matrixWorld);
    const depth = (base.y < 6 ? this.surface(base.x, base.z) : 0) - base.y;
    let sink = 0;
    if (k.prevBase) sink = (k.prevBase.y - base.y) / dt;
    // The jolt at its base: the blows from outside this frame (see shock), averaged over about a third of a second, the
    // time a 60 t stack on its guys takes to feel a load.
    {
      const e = 1 - Math.exp(-dt / 0.35);
      k.jolt.x += (this.frameShock.x - k.jolt.x) * e;
      k.jolt.z += (this.frameShock.z - k.jolt.z) * e;
    }
    k.prevBase = (k.prevBase ?? new THREE.Vector3()).copy(base);
    const s = k.strength;
    let cause = '';
    if (breaks.some((bx) => Math.abs(k.x - bx) < 9)) cause = 'torn off as the hull broke beneath it';
    else if (k.kind === 'funnel' && tilt > 8 && breaks.some(bx => k.x > bx && k.x - bx < 36))
      cause = 'the forward stays parted as the deck folded';
    else if (k.kind === 'funnel' && torn.some((bx) => bx > k.x && bx - k.x < WHIP_REACH)) {
      cause = 'shaken loose as her back broke and the stern fell back';
      k.whipped = true;
    }
    else if (k.kind === 'funnel' && depth > 0 && depth * (1 + Math.max(0, sink) * 0.3 + tilt / 12) > 4 * s)
      cause = 'the sea swept the stays away at the casing';
    else if (tilt > 32 * s) cause = `toppled at ${tilt.toFixed(0)}°`;
    else if (depth > 0.5 && tilt > 7 * s) cause = `water over its base at ${tilt.toFixed(0)}°`;
    else if (depth > 0 && sink > 3.5 * s) cause = `dragged off going down at ${sink.toFixed(1)} m/s`;
    else if (depth > 30 * s) cause = `casing crushed ${depth.toFixed(0)} m down`;
    else {
      // The jolt its guys can take: about 1.1 g for a funnel, more for a mast (heavier shrouds). Upright, a ship rammed at
      // full speed keeps them (Olympic and HMS Hawke, 1911; Empress of Ireland; Andrea Doria). Listing, the low side's guys
      // already hold the stack's overhanging weight: past 8° they can take less, down to 30 % of it at about 30°.
      const jolt = Math.hypot(k.jolt.x, k.jolt.z), take = (k.kind === 'mast' ? 16 : 11) * s * Math.max(0.3, 1 - Math.max(0, tilt - 8) / 32);
      if (jolt > take) cause = `its guys parted in the shock of the collision (${(jolt / 9.81).toFixed(2)} g${tilt > 8 ? `, listing ${tilt.toFixed(0)}°` : ''})`;
    }
    if (cause) this.tearOff(k, piece, cause, sink, cause.startsWith('its guys parted') ? k.jolt : null);
  }

  /** @param thrown the jolt that tore it off (it goes over the opposite way: its inertia carries it on as the hull is stopped). */
  private tearOff(k: Funnel, piece: THREE.Object3D, cause: string, sink: number, thrown: THREE.Vector3 | null = null) {
    k.phase = 'hinge';
    k.cause = cause;
    this.down[k.index] = true;
    piece.updateMatrixWorld();
    piece.matrixWorld.decompose(k.t, k.R, this.tmp);
    this.comLocal(k, k.C).applyMatrix4(piece.matrixWorld);
    k.pivot.set(k.x, k.baseY, 0).applyMatrix4(piece.matrixWorld);
    k.v.set(0, -sink, 0);
    // A small kick toward the way it leans (or outboard, if she's upright): it has to start somewhere.
    const axis = this.tmp.copy(k.C).sub(k.pivot);
    const lean = this.tmp2.set(axis.x, 0, axis.z);
    if (lean.lengthSq() < 1e-4) lean.set(0, 0, k.index % 2 ? 1 : -1).applyQuaternion(k.R).setY(0);
    // Unsupported stacks fall towards the low rail. With little list, give
    // the fore pair a port bias, instead of following their fore-aft rake.
    if (k.kind === 'funnel' && !thrown) {
      const rail = new THREE.Vector3(0, 0, 1).applyQuaternion(k.R);
      const side = Math.abs(rail.y) > 0.025 ? -Math.sign(rail.y) : k.index < 2 ? -1 : 1;
      lean.addScaledVector(rail, side * k.height * 0.28).setY(0);
    }
    if (k.whipped) lean.copy(WHIP_LEAN).applyQuaternion(k.R).setY(0);
    if (thrown) lean.copy(thrown).negate().setY(0);
    k.w.crossVectors(UP, lean.normalize()).multiplyScalar(k.whipped ? WHIP_SPIN : thrown ? Math.min(0.6, 0.15 + 0.03 * thrown.length()) : 0.15);
    k.orig.visible = false;
    for (const c of k.copies) c.visible = false;
    k.fallen.visible = true;
    // It comes down in the shape it had been crushed to.
    this.dress(k);
    if (k.fold?.weight) k.fold = null;
    if (k.kind === 'mast') for (const o of this.betweenMasts) o.visible = false;
    this.place(k);
    this.onFall?.(k.label, cause);
  }

  private step(k: Funnel, h: number, piece: THREE.Object3D, seabedY: number) {
    const wet = k.C.y < 0;
    // Flooded steel: weight less buoyancy (ρ 7.85), with added mass ≈ its own; in air, plain g.
    const g = wet ? (G * (1 - 1 / 7.85)) / 2 : G;
    const r = this.tmp.copy(k.C).sub(k.pivot);
    if (k.phase === 'hinge') {
      // The base rides on the deck: the pivot moves with the ship.
      const newPivot = this.tmp2.set(k.x, k.baseY, 0).applyMatrix4(piece.matrixWorld);
      // Inherit one frame of deck motion, not the whole displacement in
      // the first substep followed by zero velocity at release.
      const prev = this.prevM.get(piece);
      if (prev) k.v.set(k.x, k.baseY, 0).applyMatrix4(prev).sub(newPivot).multiplyScalar(-1 / this.frameDt);
      // Rod about one end: α = (r × g) / (H²/3).
      const H = k.height;
      const alpha = new THREE.Vector3().crossVectors(r, new THREE.Vector3(0, -g, 0)).divideScalar((H * H) / 3);
      k.w.addScaledVector(alpha, h);
      if (wet) k.w.multiplyScalar(Math.exp(-1.2 * h));
      this.rotate(k, h, k.pivot);
      // Carry with the deck.
      k.C.add(newPivot).sub(k.pivot); k.t.add(newPivot).sub(k.pivot);
      k.pivot.copy(newPivot);
      // Torn off the deck once it has swung 35° from the ship's upright (guys and base gone).
      const shipUp = this.tmp2.copy(UP).transformDirection(piece.matrixWorld);
      const axis = new THREE.Vector3().copy(k.C).sub(k.pivot).normalize();
      if (axis.dot(shipUp) < Math.cos((35 * Math.PI) / 180)) {
        k.phase = 'free';
        k.v.add(r.copy(k.C).sub(k.pivot).cross(k.w).negate());
        if (k.whipped) k.v.addScaledVector(this.tmp.copy(WHIP_LEAN).setX(0).normalize().transformDirection(piece.matrixWorld), WHIP_THROW);
      }
      return;
    }
    // Free: gravity, drag in water, splash at the surface, rest on the seabed.

    k.v.y -= g * h;
    if (wet) { k.v.multiplyScalar(Math.exp(-0.8 * h)); k.w.multiplyScalar(Math.exp(-1.0 * h)); }
    else k.w.multiplyScalar(Math.exp(-0.05 * h));
    const dC = this.tmp2.copy(k.v).multiplyScalar(h);
    k.C.add(dC); k.t.add(dC);
    this.rotate(k, h, k.C);
    this.collide(k);
    // On the bottom: settle once its axis is near level or it has stopped.
    if (k.C.y < seabedY + k.radius + 0.9) {
      const lift = seabedY + k.radius + 0.9 - k.C.y;
      k.C.y += lift; k.t.y += lift;
      k.v.set(0, 0, 0);
      k.w.multiplyScalar(Math.exp(-3 * h));
      if (k.w.lengthSq() < 1e-3) { k.phase = 'rest'; k.w.set(0, 0, 0); }
    }
  }

  /**
   * Contacts with the ship: points along the funnel's axis, as a capsule of RADIUS, against each
   * piece's decks (normal: her up) and sides (normal: outboard), whichever is the shallower way out.
   * Impulse with restitution 0.15 and friction 0.5 for a slender rod (I = H²/12 per unit mass).
   */
  private collide(k: Funnel) {
    const sh = this.shape, H = k.height, invI = 12 / (H * H), RADIUS = k.radius;
    const rake = Math.tan(k.orig.userData.rake ?? 0);
    const axisW = new THREE.Vector3(-rake, 1, 0).applyQuaternion(k.R);   // its axis (ship-frame y at release)
    const pw = new THREE.Vector3(), pl = new THREE.Vector3(), n = new THREE.Vector3(), r = new THREE.Vector3();
    const vp = new THREE.Vector3(), vs = new THREE.Vector3(), rn = new THREE.Vector3(), vt = new THREE.Vector3();
    const push = new THREE.Vector3();
    const base = new THREE.Vector3(k.x, k.baseY, 0).applyQuaternion(k.R).add(k.t);
    for (const [g, x0, x1] of this.pieces) {
      this.inv.copy(g.matrixWorld).invert();
      const prev = this.prevM.get(g);
      const axisL = axisW.clone().transformDirection(this.inv);
      const ey = RADIUS * Math.sqrt(Math.max(0, 1 - axisL.y * axisL.y));   // capsule's reach down
      const ez = RADIUS * Math.sqrt(Math.max(0, 1 - axisL.z * axisL.z));   // and sideways
      // The whole of it goes out on the side its middle is, and by its deepest point once: not each point out by its own
      // nearest side (added up, those held a funnel lying across the rail bouncing there instead of letting it go over).
      const out = Math.sign(pl.copy(k.C).applyMatrix4(this.inv).z) || (k.index % 2 ? -1 : 1);
      push.set(0, 0, 0);
      let deepest = 0;
      for (const s of SAMPLES) {
        if (k.shape) pw.copy(k.shape.axis[SAMPLES.indexOf(s)]).applyQuaternion(k.R).add(k.t);
        else pw.copy(base).addScaledVector(axisW, H * s);
        pl.copy(pw).applyMatrix4(this.inv);
        if (pl.x < Math.max(x0, sh.xMin) || pl.x > Math.min(x1, sh.xMax)) continue;
        const top = sh.deckTop(pl.x, pl.z);
        const yLow = pl.y - ey;
        if (yLow >= top || pl.y < -2) continue;
        const hb = sh.halfBreadth(pl.x, Math.min(pl.y, top));
        const side = pl.z * out - ez;
        if (side >= hb) continue;
        const penUp = top - yLow, penSide = hb - side;
        if (penUp <= penSide) n.set(0, 1, 0); else n.set(0, 0, out);
        const pen = Math.min(penUp, penSide);
        n.transformDirection(g.matrixWorld);
        // The ship's own velocity there.
        if (prev) vs.copy(pl).applyMatrix4(prev).sub(pw).multiplyScalar(-1 / this.frameDt); else vs.set(0, 0, 0);
        r.copy(pw).sub(k.C);
        vp.crossVectors(k.w, r).add(k.v).sub(vs);
        const vn = vp.dot(n);
        if (pen > deepest) { deepest = pen; push.copy(n); }
        if (vn >= 0) continue;
        this.land(k, pw, n, -vn, s);
        rn.crossVectors(r, n);
        const j = (-(1.15) * vn) / (1 + rn.lengthSq() * invI);
        k.v.addScaledVector(n, j);
        k.w.addScaledVector(rn, j * invI);
        // Friction along the deck.
        vt.copy(vp).addScaledVector(n, -vn);
        const vtl = vt.length();
        if (vtl > 1e-4) {
          vt.divideScalar(vtl);
          rn.crossVectors(r, vt);
          const jt = Math.min(0.5 * j, vtl / (1 + rn.lengthSq() * invI));
          k.v.addScaledVector(vt, -jt);
          k.w.addScaledVector(rn, -jt * invI);
        }
      }
      // Eased out of her, no faster than it could be shoved.
      const by = Math.min(deepest * 0.6, PUSH_OUT);
      k.C.addScaledVector(push, by); k.t.addScaledVector(push, by);
    }
  }

  /** Rotate the funnel by its spin over h, about the world point O. */
  private rotate(k: Funnel, h: number, O: THREE.Vector3) {
    const ang = k.w.length() * h;
    if (ang < 1e-9) return;
    this.q.setFromAxisAngle(this.tmp.copy(k.w).normalize(), ang);
    k.R.premultiply(this.q);
    k.t.sub(O).applyQuaternion(this.q).add(O);
    if (O !== k.C) k.C.sub(O).applyQuaternion(this.q).add(O);
  }

  private place(k: Funnel) {
    if (k.phase === 'up' || k.phase === 'gone') return;
    k.fallen.matrix.compose(k.t, k.R, this.tmp.set(1, 1, 1));
    k.fallen.matrixWorld.copy(k.fallen.matrix);
    k.fallen.updateMatrixWorld(true);
  }

  /** For the HUD: funnels down and why. */
  status(): string[] {
    return this.f.filter((k) => k.phase !== 'up' || k.folded).map((k) => `${k.label}: ${k.cause}`);
  }
}
