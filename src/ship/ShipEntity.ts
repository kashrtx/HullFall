import * as THREE from 'three/webgpu';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { ShipParticulars } from './titanic/particulars';
import { ShipPhysics } from './ShipPhysics';
import { buildShipVisuals, toGeometry } from '../render/ShipVisuals';
import { CutawayView } from '../render/CutawayView';
import { HullDamageView } from '../render/HullDamageView';
import { setBend } from '../render/ship/ShipBend';
import { TornEdge } from '../render/ship/TornEdge';
import { FunnelFall, type PieceRef } from '../render/FunnelFall';
export type { PieceRef };

interface Pose { pos: THREE.Vector3; rot: THREE.Quaternion }
const pose = (): Pose => ({ pos: new THREE.Vector3(), rot: new THREE.Quaternion() });

/** Layer for parts of a piece's copy that lie wholly outside that piece (not drawn, not shadowed). */
const HIDDEN_LAYER = 31;
/** Piece copies made and warmed at load (more are made as she breaks further). */
const WARM_PIECES = 5;

/** One hull piece as drawn: a clipped copy of the ship that follows that piece's rigid body. */
interface PieceView {
  group: THREE.Group;
  clip: THREE.ClippingGroup;
  /** Keeps x < fore end, and x ≥ after end (parked far away at the ship's own ends). */
  fore: THREE.Plane; aft: THREE.Plane;
  /** Meshes of this copy with their ship-frame x extent (for hiding what lies outside the piece). */
  parts: { o: THREE.Object3D; x0: number; x1: number }[];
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
  /** Visual exaggeration of the hull bending (1 = true scale; the permanent bend near failure shows at 1). */
  bendScale = 1;
  private readonly content: THREE.Group;
  private readonly views: PieceView[] = [];
  /** Render interpolation per rigid body (pieces keep their body when the hull splits again). */
  private poses = new Map<number, { prev: Pose; curr: Pose }>();
  /** Torn plating round each fracture: one fringe for each side. */
  private readonly torn = new TornEdge();
  private tornMeshes: { x: number; fore: THREE.Mesh; aft: THREE.Mesh }[] = [];
  private readonly partRoots: THREE.Object3D[];
  private readonly shipX0: number;
  private readonly shipX1: number;

  constructor(readonly p: ShipParticulars, world: RAPIER.World) {
    this.phys = new ShipPhysics(p, world);
    this.damageView = new HullDamageView(this.phys.damage);
    const dv = this.damageView;
    const vis = buildShipVisuals(p, this.phys.hull, this.phys.profile, this.phys.renderMeshes.shell,
      { texture: dv.texture, xMin: dv.xMin, xMax: dv.xMax, yMax: dv.yMax },
      { comps: this.phys.compartments, bulkheads: this.phys.flooding.bulkheads });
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
    const prof = this.phys.profile, ex = prof.ex, bd = ex.boatDeck;
    const boatTop = ex.deck.boat + prof.sheer((bd.xFwd + bd.xAft) / 2);
    this.funnels = new FunnelFall(vis.funnels, {
      // Over the superstructure the boat deck is the top (full width); elsewhere the weather deck.
      deckTop: (x) => (x >= bd.xAft && x <= bd.xFwd ? boatTop : Math.max(prof.deckY(x), prof.topY(x) - 1)),
      halfBreadth: (x, y) => prof.hb(x, y),
      xMin: this.shipX0, xMax: p.lengthBP,
    });
    { const a = this.content.getObjectByName('aerial'); if (a) this.funnels.betweenMasts.push(a); }
    // The second piece's copy is made once, here (warmed with the rest), and only shown when she breaks.
    this.sternGroup = this.addView().group;
    // A few more, warmed with it behind the loading screen: the first draw of a fresh copy sets up
    // its GPU state (≈ 0.5–1 s for the whole ship), which would otherwise land on each new break.
    for (let i = 0; i < WARM_PIECES - 2; i++) this.addView();
    this.cutaway = new CutawayView(this.phys, this.group, () => this.pieceRefs(), () => this.views.map((v) => v.group));
    this.snapshot();
    this.snapshot();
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
    const parts: PieceView['parts'] = [];
    const inv = new THREE.Matrix4();
    content.updateMatrixWorld(true);
    inv.copy(content.matrixWorld).invert();
    const box = new THREE.Box3();
    content.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh && !(o as THREE.LineSegments).isLineSegments) return;
      const geo = (m as THREE.Mesh).geometry;
      if (!geo) return;
      if (!geo.boundingBox) geo.computeBoundingBox();
      box.copy(geo.boundingBox!).applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
      parts.push({ o, x0: box.min.x, x1: box.max.x });
    });
    const v: PieceView = { group: g, clip, fore, aft, parts, movers, hull, xa: this.shipX0, xb: this.shipX1 };
    this.park(v);
    return v;
  }

  /** A new piece copy (a clone of the ship), registered with the falling parts. */
  private addView(): PieceView {
    const copy = this.content.clone(true);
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
    return this.views.slice(0, n).map((v) => ({ mesh: v.hull, g: v.group, xa: n === 1 ? -Infinity : v.xa, xb: n === 1 ? Infinity : v.xb }));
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
    this.phys.reset();
    this.funnels.reset();
    this.snapshot();
    this.snapshot();
    for (const f of this.onReset) f();
  }

  /** Floating origin: move the interpolation history with the bodies. */
  shiftOrigin(dx: number, dz: number) {
    for (const { prev, curr } of this.poses.values()) for (const p of [prev, curr]) { p.pos.x -= dx; p.pos.z -= dz; }
    this.funnels.shiftOrigin(dx, dz);
  }

  snapshot() {
    const segs = this.phys.segments;
    const seen = new Set<number>();
    for (const sg of segs) {
      const b = sg.body, h = b.handle;
      seen.add(h);
      const t = b.translation(), r = b.rotation();
      let e = this.poses.get(h);
      if (!e) {
        // A new piece starts from where it was on the piece it came off (both poses the same).
        e = { prev: pose(), curr: pose() };
        e.curr.pos.set(t.x, t.y, t.z); e.curr.rot.set(r.x, r.y, r.z, r.w);
        this.poses.set(h, e);
      }
      e.prev.pos.copy(e.curr.pos); e.prev.rot.copy(e.curr.rot);
      e.curr.pos.set(t.x, t.y, t.z); e.curr.rot.set(r.x, r.y, r.z, r.w);
    }
    for (const h of [...this.poses.keys()]) if (!seen.has(h)) this.poses.delete(h);
    this.syncBreak();
  }

  /**
   * Compile, behind the loading screen, every shader variant the break needs: a piece's copy of the
   * ship (and its shadow pass) and the torn plating. Built the first time at the moment of the break,
   * they froze the frame for ≈ 0.4–0.75 s. Everything stays alive afterwards (only hidden), so the
   * renderer keeps the compiled variants (and later copies reuse them).
   */
  async warmBreak(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera, draw: () => void) {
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
    const edge = this.torn.build(this.phys.hull, this.p.lengthBP / 2, 1, 1);
    g.add(edge);
    try {
      await renderer.compileAsync(scene, camera);
      draw();   // a real frame: shadow, reflection and post-processing passes build their variants too
    } finally {
      edge.visible = false;   // kept (hidden): its geometry layout is the one the break's fringes use
      for (const sg of spare) sg.visible = false;
      this.funnels.warm(false, this.group);
    }
  }

  /** Park a copy's clip planes far outside the ship and draw all of it. */
  private park(v: PieceView) {
    v.fore.set(new THREE.Vector3(-1, 0, 0), 1e6);
    v.aft.set(new THREE.Vector3(1, 0, 0), 1e6);
    v.xa = this.shipX0; v.xb = this.shipX1;
    for (const p of v.parts) p.o.layers.set(0);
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
      for (const p of v.parts) p.o.layers.set(whole || (p.x1 >= sg.xa - 1 && p.x0 <= sg.xb + 1) ? 0 : HIDDEN_LAYER);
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
    const turn = (g: THREE.Group, rpm: number, hand: number) => { g.rotation.x += hand * (rpm / 60) * 2 * Math.PI * dt; };
    turn(this.props.starboard, pr.engines.starboard.rpm, 1);
    turn(this.props.port, pr.engines.port.rpm, -1);
    turn(this.props.centre, pr.turbineRpm, -1);
    this.rudder.rotation.y = (pr.rudderAngle * Math.PI) / 180; // + = trailing edge to starboard
    for (const v of this.views) for (const [o, c] of v.movers) c.rotation.copy(o.rotation);
  }

  syncVisual(alpha: number) {
    const segs = this.phys.segments;
    const n = new THREE.Vector3(), pt = new THREE.Vector3();
    segs.forEach((sg, i) => {
      const v = this.views[i];
      const e = this.poses.get(sg.body.handle);
      if (!v || !e) return;
      const g = v.group;
      g.position.lerpVectors(e.prev.pos, e.curr.pos, alpha);
      g.quaternion.slerpQuaternions(e.prev.rot, e.curr.rot, alpha);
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
    setBend(g.deflection, g.p.x0, g.p.x1, this.bendScale);
  }
}
