import * as THREE from 'three/webgpu';
import { v3, type Vec3 } from '../core/math';
import type { ShipEntity } from '../ship/ShipEntity';
import type { WaveField } from '../world/Waves';
import type { Effects } from './Effects';
import { CRUSH_FORCE } from '../sim/CrumpleField';

/** What a thrown weight has run into. */
export interface Struck { world: THREE.Vector3; local: THREE.Vector3; normal: THREE.Vector3; dist: number; kind: 'hull' | 'deck' | 'part'; part: { part: unknown; body: unknown; label: string; size: number; funnel: number } | null }

export interface Ball {
  /** On its way to where it was thrown: a place on a piece of her (or in the world), along a line of sight, time left (s). */
  aim: { g: THREE.Object3D | null; at: THREE.Vector3; dir: THREE.Vector3; speed: number; T: number; left: number } | null;
  /** On the winch's rope: where it is hauled to (world), and with how much force. */
  rope: { target: THREE.Vector3; force: number; line: THREE.Line } | null;
  /** How far it has ploughed through her since it last tore something (m). */
  ploughed: number;
  mesh: THREE.Mesh; r: number; m: number; p: THREE.Vector3; v: THREE.Vector3; wet: boolean;
  /** Driving the structure in: at a place on a piece (ship frame), along a direction, how far so far and in all. */
  crush: { g: THREE.Object3D; at: THREE.Vector3; dir: THREE.Vector3; s: number; depth: number; v: number; force: number; deck: boolean; end: boolean; torn: number; slide: THREE.Vector3 } | null;
  /** Lodged in her, or lying on a deck: where (ship frame), and her up when it came to rest. */
  held: { g: THREE.Object3D; at: THREE.Vector3; x: number } | null;
  /** Pressing a funnel in: which, where and which way (ship frame), how far so far, how thick it is. */
  tube: { i: number; at: THREE.Vector3; dir: THREE.Vector3; s: number; width: number; part: unknown } | null;
  /** No contacts with the ship for this long (s): it is on its way out of the dent it made. */
  free: number;
  lastPart: unknown;
}

/** Of the work done driving her in end on, what tears shell plating: the rest folds up decks, frames and sides, which stay on. */
const END_TEAR = 0.1;
const G = 9.81, STEEL = 7850, SEA = 1025, MAX = 12, SHIP = 5.3e7;

/**
 * Heavy steel balls thrown at the ship, to see her take it: a collision at any place, from any side.
 *
 * A ball in flight is a point with gravity, buoyancy and drag. Where it meets the plating or a deck it pushes the
 * structure in against a crushing force that goes with its width (CRUSH_FORCE for something as wide as her bow),
 * so a heavier or faster one goes deeper and takes longer: the energy is m·v²/2, the depth that over the force. While it
 * does, the ship takes the same force (she heels and is set sideways), and the plating takes the energy: it tears,
 * and she floods. What stands on deck is knocked off or holed, and slows the ball by its weight; a funnel is pressed
 * flat, and folds over, or is torn off bent round the ball.
 *
 * The winch (Pull) takes hold of a ball too, lodged or lying: hauled out and swung it is a wrecking ball, which dents
 * what it strikes, and ploughs through what it is dragged across.
 */
export class Thrown {
  readonly group = new THREE.Group();
  readonly balls: Ball[] = [];
  onHit: ((at: THREE.Vector3, energy: number, what?: 'ice') => void) | null = null;
  private readonly geo = new THREE.SphereGeometry(1, 40, 28);
  private readonly mat = new THREE.MeshStandardMaterial({ color: 0x2b2d30, roughness: 0.45, metalness: 0.7 });
  private warmer: THREE.Mesh | null;
  private readonly ropeMat = new THREE.LineBasicMaterial({ color: 0xe8d07a });
  private readonly caster = new THREE.Raycaster();
  private readonly t = Array.from({ length: 6 }, () => new THREE.Vector3());

  constructor(private ship: ShipEntity, private waves: WaveField, private effects: Effects, private simTime: () => number,
    private cast: (ray: THREE.Raycaster) => Struck | null) {
    this.group.name = 'thrown';
    // One in the first frames (inside the ship), so its shaders are built behind the loading screen.
    this.warmer = new THREE.Mesh(this.geo, this.mat);
    this.warmer.castShadow = this.warmer.receiveShadow = true;
    this.warmer.frustumCulled = false;
    this.group.add(this.warmer);
    ship.phys.damage.onVisual.push((v) => { if (v.type === 'reset') this.clear(); });
  }

  static radius(mass: number) { return Math.cbrt((3 * mass) / (4 * Math.PI * STEEL)); }

  /** Throw `mass` kg at `speed` m/s (as it arrives) to a point, along a line of sight. It starts a couple of seconds off. */
  throwAt(target: THREE.Vector3, dir: THREE.Vector3, eye: THREE.Vector3, mass: number, speed: number, atShip = true) {
    const r = Thrown.radius(mass), d = target.distanceTo(eye);
    // A second and a half off, whatever the speed: a slow one started far out would have to be lobbed over her.
    const run = Math.min(Math.max(d - r - 2, 4 * r), THREE.MathUtils.clamp(speed * 1.5, 3 * r + 6, 130));
    const T = run / speed, mesh = new THREE.Mesh(this.geo, this.mat);
    mesh.scale.setScalar(r);
    mesh.castShadow = mesh.receiveShadow = true;
    let g: THREE.Object3D | null = null, at = target.clone();
    if (atShip) {
      let off = Infinity;
      for (const pc of this.ship.pieceRefs()) {
        const l = pc.g.worldToLocal(target.clone()), o = Math.max(pc.xa - l.x, l.x - pc.xb, 0) + Math.abs(l.z) + Math.abs(l.y - 12);
        if (o < off) { off = o; g = pc.g; at = l; }
      }
    }
    const v = dir.clone().multiplyScalar(speed);
    v.y += (G * T) / 2;
    const b: Ball = { aim: { g, at, dir: dir.clone(), speed, T, left: T }, mesh, r, m: mass, p: target.clone().addScaledVector(dir, -run), v, wet: false, rope: null, ploughed: 0, crush: null, held: null, tube: null, free: 0, lastPart: null };
    this.group.add(mesh);
    this.balls.push(b);
    if (this.balls.length > MAX) this.drop(this.balls[0]);
    this.place(b);
  }

  /** The ball a ray meets first, nearer than `far`. */
  pick(ray: THREE.Ray, far: number): { ball: Ball; dist: number; at: THREE.Vector3 } | null {
    let best: { ball: Ball; dist: number; at: THREE.Vector3 } | null = null;
    for (const b of this.balls) {
      const at = ray.intersectSphere(new THREE.Sphere(b.p, b.r), new THREE.Vector3());
      const d = at ? at.distanceTo(ray.origin) : Infinity;
      // (One sunk into her plating shows more than the plating as built lets through.)
      if (at && d < far + (b.held ? 2 * b.r : 0) && d < (best?.dist ?? Infinity)) best = { ball: b, dist: d, at };
    }
    return best;
  }
  /** Haul a ball towards a point. */
  haul(b: Ball, target: THREE.Vector3, force: number) {
    if (!this.balls.includes(b)) return;
    if (!b.rope) {
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([b.p, target]), this.ropeMat);
      line.frustumCulled = false;
      b.rope = { target: target.clone(), force, line };
      this.group.add(line);
    }
    b.rope.target.copy(target);
    b.rope.force = force;
  }
  castOff(b: Ball) {
    if (!b.rope) return;
    b.rope.line.removeFromParent();
    b.rope.line.geometry.dispose();
    b.rope = null;
  }
  castOffAll() { for (const b of this.balls) this.castOff(b); }

  clear() { for (const b of [...this.balls]) this.drop(b); }
  private drop(b: Ball) { this.castOff(b); b.mesh.removeFromParent(); this.balls.splice(this.balls.indexOf(b), 1); }
  shiftOrigin(dx: number, dz: number) { for (const b of this.balls) { b.p.x -= dx; b.p.z -= dz; if (b.rope) { b.rope.target.x -= dx; b.rope.target.z -= dz; } this.place(b); } }
  private place(b: Ball) {
    b.mesh.position.copy(b.p);
    if (!b.rope) return;
    const a = b.rope.line.geometry.attributes.position as THREE.BufferAttribute;
    a.setXYZ(0, b.p.x, b.p.y, b.p.z); a.setXYZ(1, b.rope.target.x, b.rope.target.y, b.rope.target.z);
    a.needsUpdate = true;
  }
  /** Velocity the rope gives it in h: it carries the weight, and hauls with what the winch has besides. */
  private tow(b: Ball, h: number) {
    const r = b.rope;
    if (!r) return;
    const a = this.t[0].copy(r.target).sub(b.p).multiplyScalar(4).addScaledVector(b.v, -4).clampLength(0, r.force / b.m);
    a.y += G;
    b.v.addScaledVector(a, h).clampLength(0, 60);
  }
  /** Where its middle is inside her as built (ship frame), if it is. */
  private within(b: Ball): { g: THREE.Object3D; l: THREE.Vector3; hb: number; top: number } | null {
    const s = this.ship.funnels.shape;
    for (const pc of this.ship.pieceRefs()) {
      const l = this.t[5].copy(b.p).applyMatrix4(pc.g.matrixWorld.clone().invert());
      if (l.x < Math.max(pc.xa, s.xMin) || l.x > Math.min(pc.xb, s.xMax) || l.y < 0) continue;
      const top = s.deckTop(l.x), hb = s.halfBreadth(l.x, Math.min(l.y, top));
      if (l.y < top && Math.abs(l.z) < hb) return { g: pc.g, l: l.clone(), hb, top };
    }
    return null;
  }
  /** Hauled about inside her: everything in its way is torn, and holds it back. */
  private plough(b: Ball, at: NonNullable<ReturnType<Thrown['within']>>, h: number) {
    const phys = this.ship.phys, drift = this.ship.velocityAt(b.p, at.l.x), rel = b.v.clone().sub(drift), v = rel.length();
    const F = 0.3 * CRUSH_FORCE * Math.min(1, b.r / 10), inv = at.g.matrixWorld.clone().invert();
    const dv = Math.min(v, (F / b.m) * h);
    if (v > 1e-3) {
      const dir = rel.divideScalar(v), dl = dir.clone().transformDirection(inv);
      b.v.addScaledVector(dir, -dv);
      phys.applyImpulseAt(v3(at.l.x, at.l.y, at.l.z), v3(dl.x, dl.y, dl.z), b.m * dv);
      b.ploughed += (v - dv) * h;
      if (b.ploughed > 2.5) {
        const d = b.ploughed, n = at.l.clone().addScaledVector(dl, 0.7 * b.r), side = Math.sign(at.l.z) || 1;
        b.ploughed = 0;
        phys.damage.crush({ x: n.x, y: n.y, z: n.z, dx: dl.x, dy: dl.y, dz: dl.z, depth: Math.min(1, 0.3 * d), radius: b.r });
        const shell = Math.abs(at.l.z) > at.hb - 1.2 * b.r && at.l.y < phys.profile.deckY(at.l.x);
        if (shell) phys.damage.impact(v3(at.l.x, at.l.y, side * at.hb), F * d, Math.max(1, 0.8 * b.r), this.simTime(), { visual: false });
        const world = n.clone().applyMatrix4(at.g.matrixWorld);
        if (at.l.y > at.top - 1.2 * b.r) {
          const kg = (1.3 * b.r) ** 3;
          phys.damage.explodeTop(v3(n.x, at.top, n.z), 0.3 * kg, this.simTime());
          this.ship.fittings.blast(world, kg, this.ship.pieceRefs());
        }
        this.effects.burst('hammer', world, F * d, false, dir.clone().negate());
        this.onHit?.(world, F * d);
      }
    }
    b.p.addScaledVector(b.v, h);
  }

  update(dt: number) {
    if (this.warmer) { this.warmer.removeFromParent(); this.warmer = null; }
    if (dt <= 0) return;
    for (const b of [...this.balls]) {
      const n = Math.min(12, Math.ceil(dt * 90));
      for (let i = 0; i < n; i++) this.step(b, dt / n);
      this.place(b);
      if (b.p.y < -1500) this.drop(b);
    }
  }

  private step(b: Ball, h: number) {
    if (b.crush) { this.drive(b, h); return; }
    if (b.tube) { this.flatten(b, h); return; }
    if (b.held && b.rope) {
      // Hauled out of where it lay, once the winch takes a strain.
      const g = this.ship.groupAt(b.held.x);
      b.p.copy(b.held.at).applyMatrix4(g.matrixWorld);
      if (b.rope.target.distanceTo(b.p) < 0.4 * b.r) return;
      b.v.copy(this.ship.velocityAt(b.p, b.held.x)); b.held = null; b.free = 0;
    }
    if (b.held) {
      const g = this.ship.groupAt(b.held.x), up = this.t[0].set(0, 1, 0).transformDirection(g.matrixWorld);
      b.p.copy(b.held.at).applyMatrix4(g.matrixWorld);
      if (b.held.g === g && up.y > 0.94) return;
      // She has leaned over too far: it rolls off.
      b.v.copy(this.ship.velocityAt(b.p, b.held.x)); b.held = null; b.free = 2;
    }
    if (b.aim) {
      // It meets the very place it was aimed at, wherever she has carried that by then: the arc is as seen from her.
      const a = b.aim, to = this.t[0].copy(a.at), go = a.g ? this.ship.velocityAt(a.g.localToWorld(to), a.at.x) : new THREE.Vector3(), s = Math.max(0, a.left);
      b.p.copy(to).addScaledVector(a.dir, -a.speed * s);
      b.p.y += (G / 2) * s * (a.T - s);
      b.v.copy(a.dir).multiplyScalar(a.speed).add(go);
      b.v.y -= (G / 2) * (a.T - 2 * s);
      a.left -= h;
      if (a.left < 0 || b.rope) b.aim = null;
      if (this.afloat(b, h)) return;
      const hit = this.meet(b, h);
      if (!hit) return;
      b.aim = null;
      this.touch(b, hit, h);
      return;
    }
    // Flight, and the sea.
    const sea = this.waves.height(b.p.x, b.p.z, this.simTime()), sub = THREE.MathUtils.clamp((sea - b.p.y + b.r) / (2 * b.r), 0, 1);
    const V = (4 / 3) * Math.PI * b.r ** 3, speed = b.v.length();
    b.v.y -= G * (1 - (sub * SEA * V) / b.m) * h;
    this.tow(b, h);
    if (sub > 0) b.v.multiplyScalar(1 / (1 + ((0.5 * SEA * 0.47 * Math.PI * b.r * b.r * speed * sub) / b.m) * h));
    if (sub > 0.3 && !b.wet) { b.wet = true; this.effects.airBurst(this.t[0].set(b.p.x, sea, b.p.z), Math.min(3, 0.12 * b.r * Math.sqrt(Math.abs(b.v.y) + 1))); }
    if (b.rope) {
      const at = this.within(b);
      if (at) { this.plough(b, at, h); return; }
    }
    if (this.afloat(b, h)) return;
    b.free -= h;
    if (b.free > 0) { b.p.addScaledVector(b.v, h); return; }
    const hit = this.meet(b, h);
    // Swung clear of it: the next pass strikes it again.
    if (!hit && b.rope) b.lastPart = null;
    if (!hit) { b.p.addScaledVector(b.v, h); return; }
    this.touch(b, hit, h);
  }

  /** It has run into something. */
  private touch(b: Ball, hit: Struck, h: number) {
    const x = hit.local.x, shipV = this.ship.velocityAt(hit.world, x), rel = this.t[1].copy(b.v).sub(shipV);
    if (hit.kind === 'part' || hit.part?.body) { this.through(b, hit, rel, h); return; }
    // Deck normals come either way up.
    const nrm = hit.normal.clone();
    if (nrm.dot(rel) > 0) nrm.negate();
    // Her stem (or stern) inside the ball's width: it cannot slip off to one side, it is driven in end on.
    const end = this.endOn(b, hit, rel);
    if (end > 0) nrm.lerp(this.t[2].copy(rel).normalize().negate(), Math.min(1, 1.5 * end)).normalize();
    const vn = -rel.dot(nrm);
    if (vn < 2.5) {
      // Too slow to do anything: it stays on a deck, and slides down a side.
      if (nrm.y > 0.6 && !b.rope) { const g = this.ship.groupAt(x); b.held = { g, at: g.worldToLocal(b.p.clone()), x }; return; }
      b.v.addScaledVector(nrm, vn + 0.5);
      b.p.addScaledVector(b.v, h);
      return;
    }
    this.strike(b, hit, rel, nrm, vn, end > 0.3);
  }

  /** Ice, mines and the ground in its way. True: that is all for this step. */
  private afloat(b: Ball, h: number): boolean {
    const phys = this.ship.phys, obs = phys.obstacles;
    for (const m of obs.mines) if (Math.hypot(m.x - b.p.x, m.y - b.p.y, m.z - b.p.z) < b.r + 0.75) { obs.detonate(m.spec.id, this.simTime()); break; }
    for (const g of obs.bergs) {
      if (Math.hypot(g.x - b.p.x, g.z - b.p.z) > g.shape.reach * g.size + b.r || obs.depthIn(g, b.p) < -b.r) continue;
      const q = obs.normalAt(g, b.p, v3()), n = new THREE.Vector3(q.x, q.y, q.z), vn = -((b.v.x - g.vx) * n.x + b.v.y * n.y + (b.v.z - g.vz) * n.z);
      if (vn <= 0) continue;
      const E = 0.5 * b.m * vn * vn, at = b.p.clone().addScaledVector(n, -b.r);
      b.v.addScaledVector(n, 1.1 * vn);
      if (vn < 1) continue;
      obs.push(g.spec.id, v3(at.x, at.y, at.z), -1.1 * vn * b.m * n.x, -1.1 * vn * b.m * n.z);
      // A hard enough blow splits it, like a charge of the same energy.
      if (E > 1e6) obs.blast(v3(at.x, at.y, at.z), E / 4.6e6);
      this.effects.burst('ice', at, Math.min(14, 2 + Math.sqrt(E / 2e6)), false, n);
      this.onHit?.(at, E, 'ice');
      break;
    }
    const y = phys.groundY(b.p.x, b.p.z) + b.r;
    if (b.p.y >= y) return false;
    const n = phys.ground.normal(b.p.x, b.p.z, v3()), vn = b.v.x * n.x + b.v.y * n.y + b.v.z * n.z;
    if (vn < 0) b.v.addScaledVector(this.t[0].set(n.x, n.y, n.z), -1.15 * vn);
    b.v.multiplyScalar(1 / (1 + 1.2 * h));
    b.p.addScaledVector(b.v, h);
    b.p.y = Math.max(b.p.y, y - 0.02);
    return false;
  }

  /** 0 … 1: how squarely the ball is meeting the end of her. */
  private endOn(b: Ball, hit: Struck, rel: THREE.Vector3) {
    const L = this.ship.phys.p.lengthBP, x = hit.local.x, bow = x > L - 2 * b.r - 4;
    if (hit.kind !== 'hull' || (!bow && x > 2 * b.r)) return 0;
    const inv = this.ship.groupAt(x).matrixWorld.clone().invert(), d = rel.clone().transformDirection(inv), c = b.p.clone().applyMatrix4(inv);
    if ((bow ? -d.x : d.x) < 0.5) return 0;
    // How far off her centreline its middle passes her end.
    const z = c.z + (d.z * (x - c.x)) / d.x;
    return THREE.MathUtils.clamp(1.25 - Math.abs(z) / b.r, 0, 1);
  }

  /** The first thing the ball touches within this step: tried along its middle and round its edge. */
  private meet(b: Ball, h: number): Struck | null {
    // As she sees it: at full speed she may be overtaking it.
    const dir = this.t[2].copy(b.v).sub(this.ship.velocityAt(b.p, this.ship.group.worldToLocal(this.t[5].copy(b.p)).x)), rel = dir.length(), step = rel * h;
    if (rel < 1e-3) return null;
    dir.divideScalar(rel);
    const e1 = this.t[3].set(-dir.z, 0, dir.x);
    if (e1.lengthSq() < 1e-4) e1.set(1, 0, 0);
    e1.normalize();
    const e2 = this.t[4].crossVectors(dir, e1);
    let best: Struck | null = null, near = Infinity;
    // Nothing of her within reach: no rays.
    const L = this.ship.phys.p.lengthBP;
    if (!this.ship.pieceRefs().some((p) => { const c = this.t[5].copy(b.p).applyMatrix4(p.g.matrixWorld.clone().invert()), R = b.r + step + 5; return c.x > -20 - R && c.x < L + 10 + R && Math.abs(c.z) < 20 + R && c.y > -5 - R && c.y < 75 + R; })
      && !this.ship.fittings.debris.bodies.some((d) => d.C.distanceTo(b.p) < d.h.length() + b.r + step)) return null;
    for (let i = 0; i < 5; i++) {
      const a = (i * Math.PI) / 2, off = i === 4 ? 0 : 0.7 * b.r, ahead = Math.sqrt(b.r * b.r - off * off);
      this.caster.set(b.p.clone().addScaledVector(e1, Math.cos(a) * off).addScaledVector(e2, Math.sin(a) * off), dir);
      this.caster.far = ahead + step;
      const hit = this.cast(this.caster);
      if (!hit || hit.dist > ahead + step || hit.dist - ahead >= near) continue;
      near = hit.dist - ahead; best = hit;
    }
    return best;
  }

  /** Through (or into) something standing on deck: it is knocked off, or holed if it is far bigger than the ball. */
  private through(b: Ball, hit: Struck, rel: THREE.Vector3, h: number) {
    const part = hit.part!, what = part.body ?? part.part;
    if (what !== b.lastPart) {
      b.lastPart = what;
      const speed = rel.length(), ff = this.ship.funnels, whole = part.funnel >= 0 && ff.isUp(part.funnel);
      if (whole && ff.canBend(part.funnel)) {
        const at = hit.local.clone(), dir = rel.clone().transformDirection(this.ship.groupAt(at.x).matrixWorld.clone().invert());
        ff.press(part.funnel, at, dir, b.r);
        b.tube = { i: part.funnel, at, dir, s: 0, width: ff.widthAlong(part.funnel, dir), part: what };
        this.effects.burst('hammer', hit.world, 0.5 * Math.min(6e4, b.m) * speed * speed, false, hit.normal);
        this.onHit?.(hit.world, 0.5 * Math.min(6e4, b.m) * speed * speed);
        return;
      }
      const mp = whole ? 6e4 : 60 * Math.max(0.5, part.size) ** 2.2, share = b.m / (b.m + mp);
      const push = rel.clone().multiplyScalar(Math.min(1, 40 / speed) * share);
      if (whole) ff.knock(part.funnel, this.ship.groupAt(hit.local.x), push, 'struck by a thrown weight');
      else if (part.body || part.size < 5 * b.r) this.ship.fittings.knock(part as never, push);
      else this.ship.fittings.blast(hit.world, (2.4 * b.r) ** 3, this.ship.pieceRefs());
      b.v.addScaledVector(rel, -(1 - share));
      this.effects.burst('hammer', hit.world, 0.5 * Math.min(mp, b.m) * speed * speed, false, hit.normal);
      this.onHit?.(hit.world, 0.5 * Math.min(mp, b.m) * speed * speed);
    }
    b.p.addScaledVector(b.v, h);
  }

  /** A funnel giving way in front of it: dented, flattened, then folded over or torn off. */
  private flatten(b: Ball, h: number) {
    const t = b.tube!, ff = this.ship.funnels, g = this.ship.groupAt(t.at.x), dir = t.dir.clone().transformDirection(g.matrixWorld);
    const drift = this.ship.velocityAt(b.p, t.at.x), contact = t.at.clone().addScaledVector(t.dir, t.s);
    if (!ff.isUp(t.i)) { b.tube = null; return; }
    let v = this.t[1].copy(b.v).sub(drift).dot(dir);
    v -= ((1.2e6 * (1 + b.r)) / b.m) * h;
    if (b.rope) { this.tow(b, h); b.v.y -= G * h; v += this.t[0].dot(dir) * h; }
    const lean = t.dir.clone().negate();
    b.lastPart = t.part;
    if (v < 0.3) {
      // Stopped. With half its section gone it cannot carry its own top.
      if (t.s > 0.4 * t.width) ff.collapse(t.i, contact, lean, 'stove in, and folded over');
      b.v.copy(drift).addScaledVector(dir, -3);
      b.tube = null;
      return;
    }
    t.s = Math.min(t.s + v * h, 0.9 * t.width);
    ff.deepen(t.i, t.s);
    b.v.copy(drift).addScaledVector(dir, v);
    b.p.copy(t.at).addScaledVector(t.dir, t.s - b.r).applyMatrix4(g.matrixWorld);
    if (t.s < 0.9 * t.width) return;
    // Flat, and the ball still going: it is folded round it and torn from its base.
    b.tube = null;
    const after = (v * b.m) / (b.m + 3e4);
    if (after < 5 && ff.collapse(t.i, contact, lean, 'stove in, and folded over')) { b.v.copy(drift); return; }
    ff.wrap(t.i, contact, lean, Math.min(6, 1.2 + after / 6));
    ff.knock(t.i, g, dir.clone().multiplyScalar(Math.min(15, 0.5 * after)), 'torn off by a thrown weight');
    b.v.copy(drift).addScaledVector(dir, after);
  }

  private strike(b: Ball, hit: Struck, rel: THREE.Vector3, nrm: THREE.Vector3, vn: number, end: boolean) {
    const phys = this.ship.phys, g = this.ship.groupAt(hit.local.x), deck = hit.kind === 'deck';
    const mu = (b.m * SHIP) / (b.m + SHIP), E = 0.5 * mu * vn * vn;
    // Crushing force by width; decks are lighter built than the side. More than it can take in: it tears through, and sticks.
    // End on, the stem and the decks behind it take it whatever its width.
    const F0 = CRUSH_FORCE * Math.min(1, b.r / (end ? 5 : 10)) * (deck ? 0.5 : 1), depth = Math.min(E / F0, end ? 28 : Math.min(1.6 * b.r + 3, 14));
    const dir = rel.clone().normalize().addScaledVector(nrm, -0.6).normalize();
    const dl = dir.clone().transformDirection(g.matrixWorld.clone().invert());
    b.crush = { g, at: g.worldToLocal(hit.world.clone()), dir: dl, s: 0, depth, v: vn, force: E / depth, deck, end, torn: 0, slide: new THREE.Vector3() };
    b.lastPart = null;
    if (b.rope) {
      // Swung on a rope it goes on along her while it digs in, from as far in as it was already.
      const inv = g.matrixWorld.clone().invert(), tan = rel.clone().addScaledVector(nrm, vn);
      b.crush.slide.copy(tan).transformDirection(inv).multiplyScalar(0.8 * tan.length());
      b.crush.at.addScaledVector(dl, THREE.MathUtils.clamp(b.r - hit.world.clone().sub(b.p).dot(dir), 0, b.r));
    }
    const at = b.crush.at;
    if (deck) {
      const kg = (1.8 * b.r) ** 3 * Math.min(1, depth / b.r);
      phys.damage.explodeTop(v3(at.x, at.y, at.z), kg, this.simTime());
      this.ship.fittings.blast(hit.world, kg, this.ship.pieceRefs());
    } else phys.damage.impact(v3(at.x, at.y, at.z), end ? END_TEAR * E : E, Math.max(1, 0.8 * b.r), this.simTime(), { visual: false });
    this.effects.burst('hammer', hit.world, E, false, nrm);
    if (hit.world.y < this.waves.height(hit.world.x, hit.world.z, this.simTime()) + b.r) this.effects.airBurst(hit.world.clone(), Math.min(3, 0.4 * b.r));
    this.onHit?.(hit.world, E);
  }

  /** The structure giving way in front of it, at a steady force, until it has stopped. */
  private drive(b: Ball, h: number) {
    const c = b.crush!, phys = this.ship.phys, mu = (b.m * SHIP) / (b.m + SHIP);
    const g = this.ship.groupAt(c.at.x), dv = Math.min(c.v, (c.force / mu) * h), ds = Math.min(c.depth - c.s, (c.v - dv / 2) * h);
    c.at.addScaledVector(c.slide, h);
    const p = c.at.clone().addScaledVector(c.dir, c.s), d: Vec3 = v3(c.dir.x, c.dir.y, c.dir.z);
    if (ds > 0.001) phys.damage.crush({ x: p.x, y: p.y, z: p.z, dx: d.x, dy: d.y, dz: d.z, depth: ds, radius: b.r, reach: c.depth });
    phys.applyImpulseAt(v3(p.x, p.y, p.z), d, mu * dv);
    c.s += ds; c.v -= dv;
    // Driven in from the end, it opens her up on both sides as far back as it gets.
    if (c.end && c.s > c.torn + 5) {
      c.torn += 5;
      for (const z of [-1, 1]) phys.damage.impact(v3(p.x, p.y, z), (END_TEAR * c.force * 5) / 2, Math.max(1, 0.8 * b.r), this.simTime(), { visual: false });
    }
    const back = c.at.clone().addScaledVector(c.dir, c.s - b.r);
    b.p.copy(back).applyMatrix4(g.matrixWorld);
    if (c.v > 0.05 && c.s < c.depth - 0.005) return;
    const x = c.at.x;
    b.crush = null;
    if (b.rope) {
      b.v.copy(this.ship.velocityAt(b.p, x)).add(c.slide.clone().transformDirection(g.matrixWorld).multiplyScalar(c.slide.length()));
      return;
    }
    if (c.deck || c.depth > 1.4 * b.r) { b.held = { g, at: back, x }; return; }   // lodged in her
    // Springs back a little, and falls away.
    b.v.copy(this.ship.velocityAt(b.p, x)).addScaledVector(c.dir.clone().transformDirection(g.matrixWorld), -2.5);
    b.free = 2.5;
  }
}
