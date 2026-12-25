import type { ScrewContact } from '../sim/HullDamage';
import * as THREE from 'three/webgpu';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { ShipParticulars } from './titanic/particulars';
import { ShipPhysics } from './ShipPhysics';
import { buildShipVisuals, toGeometry } from '../render/ShipVisuals';
import { CutawayView } from '../render/CutawayView';
import { HullDamageView } from '../render/HullDamageView';
import { createShipShader, playerShader } from '../render/ship/ShipBend';
import { CrumpleField } from '../sim/CrumpleField';
import { TornEdge } from '../render/ship/TornEdge';
import { SortedMesh } from '../render/ship/PieceGeometry';
import { FunnelFall, type PieceRef } from '../render/FunnelFall';
import { Fittings } from '../render/cut/Fittings';
import { cutMaterials } from '../render/ship/ShipMaterials';
import type { ScrewNow } from '../render/Effects';
import { machinery, bladeCount } from './titanic/machinery';
import { MASK } from '../render/Layers';
export type { PieceRef };

/**
 * One drawn mesh of a piece's copy, with what the level of detail needs: its ship-frame x extent, centre and
 * radius, whether it is fine detail (never worth a draw in the sea's mirror), and the layers it is on now.
 */
interface Part {
  o: THREE.Object3D; x0: number; x1: number;
  c: THREE.Vector3; r: number;
  /** Rigging, rails, the interior: drawn in the main view only, never in the reflection. */
  detail: boolean;
  /** Thin lines: judged by a stand-in thickness, not by how long they are. */
  line: boolean;
  /** Wholly outside this piece (see syncBreak). */
  cut: boolean;
  /** Too small on screen to draw at all / to be worth drawing in the mirror. */
  lod: boolean; small: boolean;
  /** Casts a shadow as built (a speck on screen gives none). */
  cast: boolean;
}

/** Level of detail, in pixels of projected radius: hide below HIDE (and show again above HIDE·SHOW_K), leave the mirror below MIRROR, cast no shadow below SHADOW. */
const LOD_HIDE_PX = 0.9, LOD_SHOW_K = 1.4, LOD_MIRROR_PX = 6, LOD_SHADOW_PX = 2.5;
/** A line is a hair: judged as if it were this thick (m). */
const LINE_R = 1.2;
/** Meshes that are fine detail by name (rails, the interior seen through holes). */
const DETAIL_NAMES = new Set(['rail', 'interior']);

interface Pose { pos: THREE.Vector3; rot: THREE.Quaternion }
const pose = (): Pose => ({ pos: new THREE.Vector3(), rot: new THREE.Quaternion() });

/** Physics states kept for interpolation. */
const HISTORY = 5;
/** Piece copies made and warmed at load (more are made if she breaks further, at ≈ 0.1 s each). */
const WARM_PIECES = 12;
/** Which way each screw turns going ahead (about +x): the wings outward, the centre with the starboard one. */
const HAND = { starboard: 1, port: -1, centre: 1 } as const;
const FULL_AHEAD = machinery.orders.find((o) => o.key === 'FULL_AHEAD')!.rpm;
/** Meshes longer than this are drawn by range (see PieceGeometry). */
const LONG_MESH = 20;

/** One hull piece as drawn: a clipped copy of the ship that follows that piece's rigid body. */
interface PieceView {
  group: THREE.Group;
  clip: THREE.ClippingGroup;
  /** Keeps x < fore end, and x ≥ after end (parked far away at the ship's own ends). */
  fore: THREE.Plane; aft: THREE.Plane;
  /** Meshes of this copy with their ship-frame extent (for hiding what lies outside the piece, and LOD). */
  parts: Part[];
  /** Meshes that run along the ship, each with a draw range of its own over the shared buffers. */
  long: { sorted: SortedMesh; geo: THREE.BufferGeometry }[];
  movers: [THREE.Object3D, THREE.Object3D][];
  /** This copy's hull shell (for picking: rays ignore clipping, so each piece is picked in its range). */
  hull: THREE.Mesh;
  xa: number; xb: number;
}


/**
 * A ship in the scene: physics + visuals + render interpolation.
 *
 * `group` follows the ship (the bow-most piece once she has broken). Each further piece gets a
 * group of its own showing a clone of the same meshes (shared geometry and materials, so dents and
 * damage appear on every copy), clipped to that piece's length between two planes. She can break
 * any number of times; the copies are made as needed and kept (hidden) for the next break.
 */
export class ShipEntity {
  readonly phys: ShipPhysics;
  readonly group: THREE.Group;
  /** The second piece's group (made up front, so its shaders compile behind the loading screen). */
  readonly sternGroup: THREE.Group;
  /** Every piece group that can be shown (add `pieceRoot` to the scene). */
  readonly pieceRoot = new THREE.Group();
  readonly hullMesh: THREE.Mesh;
  readonly debugHydroMesh: THREE.Mesh;
  readonly propellers: THREE.Group[];
  readonly props: { port: THREE.Group; starboard: THREE.Group; centre: THREE.Group };
  readonly rudder: THREE.Mesh;
  readonly cutaway: CutawayView;
  readonly damageView: HullDamageView;
  /** The funnels coming down (add `funnels.debris` to the scene). */
  readonly funnels: FunnelFall;
  /** How she has been crushed out of shape. */
  readonly crumple = new CrumpleField();
  /** Everything on her that can be cut, blown or knocked off (add `fittings.debris.group` to the scene). */
  readonly fittings: Fittings;
  /** Visual exaggeration of the hull bending (1 = true scale; the permanent bend near failure shows at 1). */
  bendScale = 1;
  private readonly content: THREE.Group;
  private readonly views: PieceView[] = [];
  private readonly sharedOf = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  private readonly sorted = new Map<THREE.BufferGeometry, SortedMesh>();
  /**
   * The last few physics states by sim time, oldest first: the pose of every rigid body (pieces keep
   * their body when the hull splits again). The drawn pose lies between two of them.
   */
  private readonly history: { t: number; poses: Map<number, Pose> }[] = [];
  /** Torn plating round each fracture: one fringe for each side. */
  readonly shader: typeof playerShader;
  private readonly torn: TornEdge;
  private tornMeshes: { x: number; fore: THREE.Mesh; aft: THREE.Mesh }[] = [];
  private readonly partRoots: THREE.Object3D[];
  private readonly shipX0: number;
  private readonly shipX1: number;

  constructor(readonly p: ShipParticulars, world: RAPIER.World, player = true) {
    this.shader = player ? playerShader : createShipShader();
    this.torn = new TornEdge(this.shader);
    this.phys = new ShipPhysics(p, world);
    this.damageView = new HullDamageView(this.phys.damage);
    const dv = this.damageView;
    const vis = buildShipVisuals(p, this.phys.hull, this.phys.profile, this.phys.renderMeshes.shell,
      { texture: dv.texture, xMin: dv.xMin, xMax: dv.xMax, yMax: dv.yMax },
      { comps: this.phys.compartments, bulkheads: this.phys.flooding.bulkheads }, this.shader);
    this.shipX0 = -this.phys.hull.counterLength;
    this.shipX1 = p.lengthBP;
    this.group = new THREE.Group();
    this.group.name = 'ship';
    this.content = vis.group;
    this.hullMesh = vis.hullMesh;
    this.propellers = vis.propellers;
    this.props = vis.props;
    this.rudder = vis.rudder;
    this.partRoots = vis.funnels;
    this.damageView.attach(this.hullMesh);
    const prof = this.phys.profile, ex = prof.ex, bd = ex.boatDeck;
    this.funnels = new FunnelFall(vis.funnels, {
      // Over the superstructure the boat deck is the top (full width); elsewhere the weather deck.
      deckTop: (x, z) => {
        if (x < bd.xAft || x > bd.xFwd) return Math.max(prof.deckY(x), prof.topY(x) - 1);
        let height = 0;
        for (const house of ex.houses) {
          if (z !== undefined && x >= house.x0 && x <= house.x1 && Math.abs(z - house.zOff) <= house.halfWidth)
            height = Math.max(height, house.height);
        }
        return prof.boatDeckY(x) + height;
      },
      halfBreadth: (x, y) => prof.hb(x, y),
      xMin: this.shipX0, xMax: p.lengthBP,
    });
    { const a = this.content.getObjectByName('aerial'); if (a) this.funnels.betweenMasts.push(a); }
    // The jolt on the funnels: blows from another ship's hull, as her change of speed (see FunnelFall.shock).
    this.funnels.shock = () => {
      const J = this.phys.contactImpulse;
      let m = 0;
      for (const s of this.phys.segments) m += s.massProps.mass;
      const dv = { x: J.x / Math.max(1, m), z: J.z / Math.max(1, m) };
      J.x = J.z = 0;
      return dv;
    };
    this.fittings = new Fittings(this.content, this.funnels, (x, y) => prof.hb(x, y), cutMaterials(vis.mats));
    this.funnels.crumple = this.fittings.crumple = this.crumple;
    const own = new Set<THREE.Object3D>();
    for (const o of vis.own) {
      own.add(o.mesh);
      const w = o.what;
      const screw = w && w !== 'rudder' ? {
        radius: o.radius!, blades: bladeCount(p.name, w),
        omega: () => HAND[w] * (this.screwRpm(w) / 60) * 2 * Math.PI,
        full: ((w === 'centre' ? machinery.turbineRatio : 1) * FULL_AHEAD * 2 * Math.PI) / 60,
      } : undefined;
      this.fittings.addOwn(o.mesh, o.label, o.anchor, w ? (share) => this.phys.propulsion.wreck(w, share) : undefined, screw);
    }
    this.fittings.velocityAt = (q, x) => this.velocityAt(q, x);
    this.sortLongMeshes(own);
    this.fittings.build();
    // Clipping stays on for good, with the planes parked far outside the ship until she breaks:
    // switching it on at the break made every ship shader recompile (a ≈ 0.4–0.75 s freeze). Every
    // copy uses the same two planes, so they all share the compiled variants.
    this.views.push(this.makeView(this.group, this.content, vis.hullMesh));
    this.debugHydroMesh = new THREE.Mesh(
      toGeometry(this.phys.closedMesh),
      new THREE.MeshBasicMaterial({ color: 0x33ffcc, wireframe: true, transparent: true, opacity: 0.35 }),
    );
    this.debugHydroMesh.visible = false;
    this.group.add(this.debugHydroMesh);
    this.group.add(this.torn.warmMesh());
    // The second piece's copy is made once, here (warmed with the rest), and only shown when she breaks.
    this.sternGroup = this.addView().group;
    // A few more, warmed with it behind the loading screen: the first draw of a fresh copy sets up
    // its GPU state (≈ 0.5–1 s for the whole ship), which would otherwise land on each new break.
    for (let i = 0; i < (player ? WARM_PIECES - 2 : 0); i++) this.addView();
    this.cutaway = new CutawayView(this.phys, this.group, () => this.pieceRefs(), () => this.views.map((v) => v.group), this.shader);
    this.snapshot(-1);
    this.syncVisual(-1);
    // Her hull made good again: so is everything on it.
    this.phys.damage.onVisual.push((v) => {
      if (v.type === 'reset') { this.funnels.reset(); this.fittings.restore(); this.crumple.reset(); }
      else if (v.type === 'crush') this.crumple.crush(v.c);
      else if (v.type === 'screw' && this.fittings.strikeScrew(this.props[v.key].children[0], v.depth, this.pieceRefs())) this.onScrewStrike?.(v.key, v.material, v.depth);
    });
  }

  /** One of her screws has struck something and lost metal (for the sound and a word to the player). */
  onScrewStrike: ((key: 'port' | 'starboard' | 'centre', material: ScrewContact, depth: number) => void) | null = null;

  /** Each screw as it is now: turning how fast, how much of it left, and where its blades' tips are. */
  screws(): ScrewNow[] {
    return (['starboard', 'port', 'centre'] as const).map((w) => {
      const g = this.props[w], s = this.fittings.screwState(g.children[0])!, rpm = this.screwRpm(w);
      return {
        key: w, rpm, at: { x: g.position.x, y: g.position.y, z: g.position.z, diameter: this.phys.mounts[w].diameter }, share: s.share, angle: g.rotation.x, omega: s.spec.omega(), tips: s.tips,
        torn: s.left.some((f) => f > 0.02 && f < 0.985), load: Math.min(1.2, Math.abs(s.spec.omega()) / s.spec.full),
      };
    });
  }

  private screwRpm(w: keyof typeof HAND) {
    const pr = this.phys.propulsion;
    return w === 'centre' ? pr.turbineRpm : pr.engines[w].rpm;
  }

  /** Sort the triangles of every mesh that runs along the ship by x (see PieceGeometry). */
  private sortLongMeshes(skip: Set<THREE.Object3D>) {
    this.content.updateMatrixWorld(true);
    const inv = this.content.matrixWorld.clone().invert(), m = new THREE.Matrix4(), one = new THREE.Matrix4();
    this.content.traverse((o) => {
      const mesh = o as THREE.Mesh, g = mesh.geometry;
      const lines = (o as THREE.LineSegments).isLineSegments;
      if ((!mesh.isMesh && !lines) || !g || Array.isArray(mesh.material) || this.sorted.has(g) || skip.has(o)) return;
      if (!m.multiplyMatrices(inv, o.matrixWorld).equals(one)) return;   // not built in the ship's frame
      if (!g.boundingBox) g.computeBoundingBox();
      if (g.boundingBox!.max.x - g.boundingBox!.min.x < LONG_MESH) return;
      this.sorted.set(g, new SortedMesh(g, lines ? 2 : 3));
    });
  }

  /** A clipped copy for one piece, under `g`. */
  private makeView(g: THREE.Group, content: THREE.Object3D, hull: THREE.Mesh, movers: [THREE.Object3D, THREE.Object3D][] = []): PieceView {
    const clip = new THREE.ClippingGroup();
    const fore = new THREE.Plane(), aft = new THREE.Plane();
    clip.clippingPlanes = [fore, aft];
    clip.clipShadows = true;
    clip.enabled = true;
    clip.add(content);
    g.add(clip);
    // Ship-frame x extent of every mesh, to skip drawing what lies wholly outside the piece.
    const parts: PieceView['parts'] = [], long: PieceView['long'] = [];
    const inv = new THREE.Matrix4();
    content.updateMatrixWorld(true);
    inv.copy(content.matrixWorld).invert();
    const box = new THREE.Box3(), sphere = new THREE.Sphere();
    const detailed = (o: THREE.Object3D) => {
      for (let p: THREE.Object3D | null = o; p && p !== content; p = p.parent) if (DETAIL_NAMES.has(p.name)) return true;
      return false;
    };
    content.traverse((o) => {
      const m = o as THREE.Mesh;
      const line = !!(o as THREE.LineSegments).isLineSegments;
      if (!m.isMesh && !line) return;
      const geo = (m as THREE.Mesh).geometry;
      if (!geo) return;
      if (!geo.boundingBox) geo.computeBoundingBox();
      box.copy(geo.boundingBox!).applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
      box.getBoundingSphere(sphere);
      parts.push({
        o, x0: box.min.x, x1: box.max.x, c: sphere.center.clone(), r: sphere.radius,
        detail: line || detailed(o), line, cut: false, lod: false, small: false, cast: o.castShadow,
      });
      const sorted = this.sorted.get(geo);
      if (sorted) { const own = sorted.share(); (o as THREE.Mesh).geometry = own; this.sharedOf.set(own, geo); long.push({ sorted, geo: own }); }
    });
    const v: PieceView = { group: g, clip, fore, aft, parts, long, movers, hull, xa: this.shipX0, xb: this.shipX1 };
    this.park(v);
    return v;
  }

  /** A new piece copy (a clone of the ship), registered with the falling parts. */
  private addView(): PieceView {
    const copy = this.content.clone(true);
    // Back to the shared geometry, so makeView can give this copy ranges of its own.
    copy.traverse((o) => { const s = this.sharedOf.get((o as THREE.Mesh).geometry); if (s) (o as THREE.Mesh).geometry = s; });
    const orig: THREE.Object3D[] = [], dup: THREE.Object3D[] = [];
    this.content.traverse((o) => orig.push(o));
    copy.traverse((o) => dup.push(o));
    const movers = new Set<THREE.Object3D>([this.props.port, this.props.starboard, this.props.centre, this.rudder]);
    const pairs = orig.map((o, i) => [o, dup[i]] as [THREE.Object3D, THREE.Object3D]).filter(([o]) => movers.has(o));
    const g = new THREE.Group();
    g.name = `ship-piece-${this.views.length}`;
    g.visible = false;
    this.pieceRoot.add(g);
    // Parts already down stay down on the new copy too (FunnelFall hides them).
    this.funnels.addCopies(this.partRoots.map((fg) => dup[orig.indexOf(fg)]));
    const a = copy.getObjectByName('aerial');
    if (a) { this.funnels.betweenMasts.push(a); a.visible = this.funnels.allMastsUp(); }
    this.fittings.registerView(copy);
    const v = this.makeView(g, copy, dup[orig.indexOf(this.hullMesh)] as THREE.Mesh, pairs);
    this.views.push(v);
    return v;
  }

  get broken() { return this.phys.broken; }

  /** The drawn pieces, bow first, with their ship-frame ranges (match `phys.segments`). */
  pieceRefs(): PieceRef[] {
    const n = this.phys.segments.length;
    return this.views.slice(0, n).map((v) => ({ g: v.group, xa: v.xa, xb: v.xb }));
  }

  /** Each piece's hull shell, group and range (bow first), for picking. */
  hullPicks() {
    const n = this.phys.segments.length;
    return this.views.slice(0, n).map((v) => ({ mesh: v.hull, sorted: this.sorted.get(this.sharedOf.get(v.hull.geometry) ?? v.hull.geometry)!, g: v.group, xa: n === 1 ? -Infinity : v.xa, xb: n === 1 ? Infinity : v.xb }));
  }

  /** The group drawing ship-frame x. */
  groupAt(x: number): THREE.Group {
    const segs = this.phys.segments;
    for (let i = 0; i < segs.length; i++) if (x >= segs[i].xa) return this.views[i]?.group ?? this.group;
    return this.views[segs.length - 1]?.group ?? this.group;
  }

  /** Called after a reset (effects, sounds and views that hold state of their own). */
  readonly onReset: (() => void)[] = [];

  reset() {
    this.phys.reset(this.phys.seabedDepth);
    this.funnels.reset();
    this.fittings.restore();
    this.history.length = 0;
    this.snapshot(-1);
    this.syncVisual(-1);
    for (const f of this.onReset) f();
  }

  /** Forget where she has been (a saved voyage put back): she is drawn where she is now, not slid there. */
  forgetMotion() {
    this.history.length = 0;
  }

  /** Floating origin: move the interpolation history with the bodies. */
  shiftOrigin(dx: number, dz: number) {
    for (const h of this.history) for (const p of h.poses.values()) { p.pos.x -= dx; p.pos.z -= dz; }
    this.funnels.shiftOrigin(dx, dz);
    this.fittings.shiftOrigin(dx, dz);
  }

  /** Velocity (m/s, sim time) of the ship's structure at world point q, on the piece holding ship-frame x. */
  velocityAt(q: THREE.Vector3, x: number): THREE.Vector3 {
    const segs = this.phys.segments, sg = segs.find((s) => x >= s.xa) ?? segs[segs.length - 1], n = this.history.length;
    const b = this.history[n - 1], a = this.history[n - 2], pb = b?.poses.get(sg.body.handle), pa = a?.poses.get(sg.body.handle);
    if (!pa || !pb || b.t - a.t < 1e-6) return new THREE.Vector3();
    const local = q.clone().sub(pb.pos).applyQuaternion(pb.rot.clone().conjugate());
    return q.clone().sub(local.applyQuaternion(pa.rot).add(pa.pos)).divideScalar(b.t - a.t).clampLength(0, 60);
  }

  /** Keep the bodies' poses as they are at sim time t (called after every physics state). */
  snapshot(t: number) {
    const hist = this.history, last = hist[hist.length - 1];
    if (last && t < last.t) hist.length = 0;
    const h = last && last.t === t ? last : hist.length >= HISTORY ? hist.shift()! : { t, poses: new Map<number, Pose>() };
    h.t = t;
    if (h !== hist[hist.length - 1]) hist.push(h);
    const seen = new Set<number>();
    for (const sg of this.phys.segments) {
      const b = sg.body, q = b.translation(), r = b.rotation();
      let p = h.poses.get(b.handle);
      if (!p) h.poses.set(b.handle, (p = pose()));
      p.pos.set(q.x, q.y, q.z);
      p.rot.set(r.x, r.y, r.z, r.w);
      seen.add(b.handle);
    }
    for (const k of h.poses.keys()) if (!seen.has(k)) h.poses.delete(k);
  }

  /** Pose of a body at sim time t (from the states either side of it). */
  private poseAt(handle: number, t: number, g: THREE.Group): boolean {
    const hist = this.history;
    let i = hist.length - 1;
    while (i > 0 && hist[i - 1].t >= t) i--;
    const b = hist[i]?.poses.get(handle), a = i > 0 ? hist[i - 1].poses.get(handle) : undefined;
    if (!b) return false;
    if (!a) { g.position.copy(b.pos); g.quaternion.copy(b.rot); return true; }
    const k = Math.min(1, Math.max(0, (t - hist[i - 1].t) / Math.max(1e-9, hist[i].t - hist[i - 1].t)));
    g.position.lerpVectors(a.pos, b.pos, k);
    g.quaternion.slerpQuaternions(a.rot, b.rot, k);
    return true;
  }

  /**
   * Compile, behind the loading screen, every shader variant the break needs: a piece's copy of the
   * ship (and its shadow pass) and the torn plating. Built the first time at the moment of the break,
   * they froze the frame for ≈ 0.4–0.75 s. Everything stays alive afterwards (only hidden), so the
   * renderer keeps the compiled variants (and later copies reuse them).
   */
  async warm(draw: () => void | Promise<void>): Promise<void> {
    if (this.phys.broken) return;
    const spare = this.views.slice(1).map((v) => v.group);
    for (const g of spare) {
      g.position.copy(this.group.position);
      g.quaternion.copy(this.group.quaternion);
      g.updateMatrixWorld();
      g.visible = true;
    }
    const g = this.sternGroup;
    this.funnels.warm(true, this.group);
    this.fittings.warm(true, this.group);
    const edge = this.torn.build(this.phys.hull, this.p.lengthBP / 2, 1, 1);
    g.add(edge);
    // Every mesh of every copy, whatever the loading-screen camera can see: a part outside its view
    // (the screws and rudder, the far end) was culled here and built at the break instead, on the
    // first frame that showed it (seconds on a cold shader cache, with the game stalled meanwhile).
    const culled: THREE.Object3D[] = [];
    for (const root of [this.group, ...spare]) root.traverse((o) => { if (o.frustumCulled) { o.frustumCulled = false; culled.push(o); } });
    try {
      await draw();   // a real frame: shadow, reflection and post-processing passes build their variants too
      await this.cutaway.warmUp(draw);
    } finally {
      for (const o of culled) o.frustumCulled = true;
      edge.visible = false;   // kept (hidden): its geometry layout is the one the break's fringes use
      for (const sg of spare) sg.visible = false;
      this.funnels.warm(false, this.group);
      this.fittings.warm(false, this.group);
    }
  }

  /** Park a copy's clip planes far outside the ship and draw all of it. */
  private park(v: PieceView) {
    v.fore.set(new THREE.Vector3(-1, 0, 0), 1e6);
    v.aft.set(new THREE.Vector3(1, 0, 0), 1e6);
    v.xa = this.shipX0; v.xb = this.shipX1;
    for (const p of v.parts) { p.cut = false; this.layerPart(p); }
    for (const l of v.long) l.sorted.setRange(l.geo, -Infinity, Infinity);
  }

  /** Match the drawn pieces to the physics: one copy per piece, torn plating at every fracture. */
  private syncBreak() {
    const segs = this.phys.segments;
    while (this.views.length < segs.length) this.addView();
    this.views.forEach((v, i) => {
      const sg = segs[i];
      if (!sg) {
        if (i > 0) v.group.visible = false;
        if (v.xa !== this.shipX0 || v.xb !== this.shipX1) this.park(v);
        return;
      }
      if (i > 0) v.group.visible = true;
      if (v.xa === sg.xa && v.xb === sg.xb) return;
      v.xa = sg.xa; v.xb = sg.xb;
      // Hide what lies wholly outside this piece (keeps the cost of many pieces near one ship).
      const whole = segs.length === 1;
      for (const p of v.parts) { p.cut = !(whole || (p.x1 >= sg.xa - 1 && p.x0 <= sg.xb + 1)); this.layerPart(p); }
      for (const l of v.long) l.sorted.setRange(l.geo, whole ? -Infinity : sg.xa, whole ? Infinity : sg.xb);
      if (whole) this.park(v);
    });
    // Torn plating: a fringe either side of each fracture, on whichever piece now holds that side.
    const breaks = this.phys.breaks;
    while (this.tornMeshes.length > breaks.length) {
      const t = this.tornMeshes.pop()!;
      for (const m of [t.fore, t.aft]) { m.removeFromParent(); m.geometry.dispose(); }
    }
    breaks.forEach((hb, i) => {
      let t = this.tornMeshes[i];
      if (!t || Math.abs(t.x - hb.x) > 0.01) {
        if (t) for (const m of [t.fore, t.aft]) { m.removeFromParent(); m.geometry.dispose(); }
        const seed = Math.round(hb.x * 1000) ^ Math.round(hb.time);
        t = this.tornMeshes[i] = { x: hb.x, fore: this.torn.build(this.phys.hull, hb.x, -1, seed), aft: this.torn.build(this.phys.hull, hb.x, 1, seed + 7919) };
      }
      const gf = this.groupAt(hb.x + 0.01), ga = this.groupAt(hb.x - 0.01);
      if (t.fore.parent !== gf) gf.add(t.fore);
      if (t.aft.parent !== ga) ga.add(t.aft);
    });
  }

  /**
   * Spin the screws at their real rate and swing the rudder. Wing screws turn outward going ahead
   * (starboard clockwise seen from astern); every screw reverses with its engine.
   */
  animate(dt: number) {
    const pr = this.phys.propulsion;
    const { port, starboard, centre } = HAND;
    const turn = (g: THREE.Group, rpm: number, hand: number) => { g.rotation.x += hand * (rpm / 60) * 2 * Math.PI * dt; };
    turn(this.props.starboard, pr.engines.starboard.rpm, starboard);
    turn(this.props.port, pr.engines.port.rpm, port);
    turn(this.props.centre, pr.turbineRpm, centre);
    this.rudder.rotation.y = (pr.rudderAngle * Math.PI) / 180; // + = trailing edge to starboard
    for (const v of this.views) for (const [o, c] of v.movers) c.rotation.copy(o.rotation);
  }

  /**
   * Skip drawing (and shadowing, and mirroring) pieces that can't be seen: sunk far below the
   * surface when looking from above, or beyond the visibility under water.
   * @param below the camera is under water; `visibility` how far one sees through water from there
   * @param clarity depth (m) at which the sea hides what is under it, seen from above
   */
  cull(cam: THREE.Vector3, below: boolean, visibility: number, clarity: number, pxPerMetre = 0) {
    const n = this.phys.segments.length, mid = this.cullV;
    for (let i = 0; i < n; i++) {
      const v = this.views[i];
      if (!v) continue;
      let show = true;
      if (n > 1 || below || v.group.position.y < -60) {
        const r = Math.hypot((v.xb - v.xa) / 2, 35) + 5;
        mid.set((v.xa + v.xb) / 2, 20, 0).applyMatrix4(v.group.matrixWorld);
        show = below ? mid.distanceTo(cam) - r < visibility : this.cutaway.enabled || mid.y + r > -4 * clarity;
      }
      v.group.visible = show;
      if (show) this.levelOfDetail(v, cam, this.cutaway.enabled ? 0 : pxPerMetre);
    }
  }
  private readonly cullV = new THREE.Vector3();

  /**
   * Level of detail by size on screen, the open-world way: a part is drawn as long as it is more than about a
   * pixel across; under a few pixels it leaves the sea's mirror (half resolution, smeared by the waves) and casts
   * no shadow. Hysteresis keeps a part at the threshold from flickering. Off (everything drawn) when
   * `pxPerMetre` is 0: in the cutaway, the ship designer, and before the first frame (so warm-up builds it all).
   * @param pxPerMetre screen pixels one metre covers at one metre's distance (viewport height / (2 tan(fov/2)))
   */
  private levelOfDetail(v: PieceView, cam: THREE.Vector3, pxPerMetre: number) {
    const m = v.group.matrixWorld, at = this.cullV;
    for (const p of v.parts) {
      let lod = false, small = false, cast = p.cast;
      if (pxPerMetre > 0) {
        const d = Math.max(1, at.copy(p.c).applyMatrix4(m).distanceTo(cam) - p.r);
        const px = ((p.line ? LINE_R : p.r) * pxPerMetre) / d;
        lod = px < (p.lod ? LOD_HIDE_PX * LOD_SHOW_K : LOD_HIDE_PX);
        small = px < LOD_MIRROR_PX;
        cast = p.cast && px >= LOD_SHADOW_PX;
      }
      if (p.o.castShadow !== cast) p.o.castShadow = cast;
      if (lod !== p.lod || small !== p.small) { p.lod = lod; p.small = small; this.layerPart(p); }
    }
  }

  /** Put a part on the layers its state calls for (see Layers). */
  private layerPart(p: Part) {
    const mask = p.cut ? MASK.CUT : p.lod ? MASK.LOD : p.detail || p.small ? MASK.DETAIL : MASK.MAIN;
    if (p.o.layers.mask !== mask) p.o.layers.mask = mask;
  }

  /** Place every piece as it was at sim time t. */
  private mountVersion = -1;
  private readonly mountShift = new THREE.Vector3();

  syncVisual(t: number) {
    // The shaft housings deform in the hull shader. Move each rigid screw by
    // the same displacement at the bearing, without warping spinning blades.
    if (this.mountVersion !== this.crumple.version) {
      this.mountVersion = this.crumple.version;
      for (const key of ['port', 'starboard', 'centre'] as const) {
        const m = this.phys.mounts[key];
        const socket = { x: m.x + (key === 'centre' ? 0.4 : 0.9), y: m.y, z: m.z };
        this.crumple.folded(socket, this.mountShift);
        this.props[key].position.copy(m).add(this.mountShift);
      }
      for (const v of this.views) for (const [original, copy] of v.movers) copy.position.copy(original.position);
    }
    this.syncBreak();
    const segs = this.phys.segments;
    const n = new THREE.Vector3(), pt = new THREE.Vector3();
    segs.forEach((sg, i) => {
      const v = this.views[i];
      if (!v) return;
      const g = v.group;
      if (!this.poseAt(sg.body.handle, t, g)) {
        // Broken off this very moment, before any state with it: where its body is now.
        const q = sg.body.translation(), r = sg.body.rotation();
        g.position.set(q.x, q.y, q.z);
        g.quaternion.set(r.x, r.y, r.z, r.w);
      }
      g.updateMatrixWorld();
      if (segs.length === 1) return;
      // World-space clip planes at the fractures: keep x < fore end and x ≥ after end of this piece.
      const set = (plane: THREE.Plane, x: number, sign: number, atEnd: boolean) => {
        if (atEnd) { plane.set(n.set(sign, 0, 0), 1e6); return; }
        n.set(sign, 0, 0).transformDirection(g.matrixWorld);
        pt.set(x, 0, 0).applyMatrix4(g.matrixWorld);
        plane.setFromNormalAndCoplanarPoint(n, pt);
      };
      set(v.fore, sg.xb, -1, sg.xb >= this.shipX1 - 0.01);
      set(v.aft, sg.xa, 1, sg.xa <= this.shipX0 + 0.01);
    });
    // Bending of the girder: elastic + permanent while whole; once broken, each piece keeps its permanent bend.
    const g = this.phys.girder;
    const circuit = this.phys.poweredRange();
    this.shader.powered.value.set(Math.max(-1e5, circuit.xa), Math.min(1e5, circuit.xb));
    this.shader.setBend(g.deflection, g.p.x0, g.p.x1, this.bendScale);
    this.shader.setCrumple(this.crumple);
  }
}
