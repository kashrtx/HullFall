import * as THREE from 'three/webgpu';
import type { CrumpleField } from '../../sim/CrumpleField';
import { baked } from '../ship/ShipBend';
import { area, carve, rayHit, shells, type CutPlane } from './Carve';
import { Debris, type Body } from './Debris';
import { pieceAt, type FunnelFall, type PieceRef } from '../FunnelFall';
import { PART_SPANS, type PartKind } from '../ship/GeoBuilder';
import { BOSS, measure, reach, ROOT, ScrewState, type ScrewSpec } from './Screw';

/**
 * Everything on the ship that is not her shell plating, as things that can be cut: deckhouses, decks,
 * boats and their davits, ventilators, cranes, railings, funnels, masts and their stays, the aerial, the
 * screws, the rudder and the shaft bossings.
 *
 * The slicer's blade is the plane through the eye and the line you draw. Where it passes through a part
 * the steel it meets is taken out (a slit you can see through); what that leaves hanging on nothing comes
 * off as debris (Debris.ts). An explosion takes out a ragged ball and throws what it loosens.
 *
 * Whole parts stay in the ship's merged meshes. The first cut folds the part's triangles away there
 * (shared by every piece of a broken hull) and what is left of it is drawn from one extra mesh a material.
 */

/** A soup of one material that hangs together. */
interface Comp { key: string; shell: number; data: Float32Array; box: THREE.Box3; anchored: boolean; sum: THREE.Vector3 }
interface Group { comps: Comp[]; box: THREE.Box3 }
interface Span { key: string; geo: THREE.BufferGeometry; start: number; count: number }
interface Part {
  id: number; label: string; kind: PartKind;
  spans: Span[];
  /** Set for a mesh of its own (screws, rudder, bossings): rewritten in place. */
  own: THREE.Mesh | null;
  box: THREE.Box3;
  /** As built: triangles by material, and the same as one connected group. */
  soups: Map<string, Float32Array> | null;
  whole: Group[] | null;
  /** What is left of it on the ship; null while nothing has cut it. */
  groups: Group[] | null;
  /** Is this point of it made fast to the ship? */
  anchor: (x: number, y: number, z: number) => boolean;
  funnel: number;
  onShare?: (share: number) => void;
  screw?: ScrewState;
}
interface Layout { names: string[]; sizes: number[]; stride: number }
interface Wire { pos: THREE.BufferAttribute; i: number; a: THREE.Vector3; b: THREE.Vector3; funnel: number; aerial: boolean; alive: boolean; mat: THREE.Material }
interface Payload { group: Group; label: string }

export interface FittingHit {
  part: Part | null; group: Group | null; body: Body | null;
  label: string; kind: PartKind; t: number;
  piece: PieceRef;
  world: THREE.Vector3; normal: THREE.Vector3;
  local: THREE.Vector3; normalLocal: THREE.Vector3;
  funnel: number; size: number;
}
/** What one sweep of the blade did: places it cut, pieces that came away. */
export interface SweepResult { cuts: THREE.Vector3[]; parted: number; screw: boolean }

/** The blade of the slicer on a blade (or the boss) of a screw: how far in it has come. */
interface ScrewCut { part: Part; piece: PieceRef; entry: THREE.Vector3; last: THREE.Vector3; travel: number; at: THREE.Vector3; world: THREE.Vector3; seen: number }
interface Stroke { entry: THREE.Vector3; done: THREE.Vector3; seen: number; full: THREE.Vector3 | null; at: number }

const GAP = 0.08;              // narrowest slit drawn (m)
const JOIN = 0.06;             // parts closer than this hold together (m)
const ROOM = 90_000;           // vertices each material's cut mesh can hold
const SMALL = 5;               // a section narrower than this (m) goes in one stroke
/** Parts that float off when the sea reaches them, and the most pieces of loose woodwork adrift. */
const BOATS = /^(Lifeboat|Emergency cutter|Collapsible boat|Gantry boat)$/;
const FLOTSAM = 44;
const CRUMB = 0.2;             // pieces smaller than this (m) are not kept

const sizeOf = (b: THREE.Box3) => Math.hypot(b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z);
const rnd = () => Math.random() - 0.5;
const plane = (n: THREE.Vector3, d: number): CutPlane => ({ x: n.x, y: n.y, z: n.z, d });

export class Fittings {
  readonly debris: Debris;
  readonly parts: Part[] = [];
  /** Velocity of the ship's structure at a world point (ship-frame x picks the piece). */
  velocityAt: (p: THREE.Vector3, x: number) => THREE.Vector3 = () => new THREE.Vector3();
  /** Something came off (its name, its size in metres). */
  onPart: ((label: string, size: number) => void) | null = null;
  /** A screw out of balance has begun to shake, or has thrown a blade. */
  onScrew: ((label: string, what: 'shakes' | 'throws') => void) | null = null;
  private readonly screws: Part[] = [];
  private readonly screwCuts = new Map<Group, ScrewCut>();
  /** How she has been crushed (what comes off keeps that shape). */
  crumple: CrumpleField | null = null;
  private readonly layouts = new Map<string, Layout>();
  private readonly cutGeo = new Map<string, THREE.BufferGeometry>();
  private readonly cutMeshes = new Map<string, THREE.Mesh[]>();
  private readonly mats = new Map<string, THREE.Material>();
  private readonly counts = new Map<string, number>();
  private readonly dirty = new Set<string>();
  private readonly wires: Wire[] = [];
  private readonly strokes = new Map<object, Stroke>();
  private readonly cutFunnels = new Set<Part>();
  private warmers: THREE.Object3D[] = [];
  private refs: PieceRef[] = [];
  private sweepNo = 0;
  private breaksSeen = 0;
  private shellNo = 0;
  private readonly inv = new THREE.Matrix4();
  private readonly frame = new THREE.Matrix4();

  constructor(private readonly content: THREE.Group, readonly funnels: FunnelFall, readonly halfBreadth: (x: number, y: number) => number,
    cutMaterials: Record<string, THREE.Material>) {
    this.debris = new Debris(funnels.shape);
    for (const [k, m] of Object.entries(cutMaterials)) this.mats.set(k, m);
    this.debris.solids = (x0, x1) => this.solids(x0, x1);
    funnels.onShape = (i) => this.reshaped(i);
    funnels.onStays = (i) => { for (const w of this.wires) if (w.funnel === i) this.partWire(w, w.a, this.refAt(w.a.x) ?? null); };
  }

  // ---------- Setting up ----------

  /** Take in every part of the ship's merged meshes, and add the meshes that show what is left of cut ones. */
  build() {
    const byId = new Map<number, Part>(), v = new THREE.Vector3();
    this.content.updateMatrixWorld(true);
    const interior = new Set<THREE.Object3D>();   // decks and bulkheads inside her go with the hull, not the fittings
    this.content.getObjectByName('interior')?.traverse((o) => interior.add(o));
    this.content.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (interior.has(o)) return;
      if ((o as THREE.LineSegments).isLineSegments) { this.addWires(o as THREE.LineSegments); return; }
      const spans = mesh.isMesh && PART_SPANS.get(mesh.geometry);
      if (!spans) return;
      const key = mesh.name;
      if (!this.mats.has(key)) return;
      this.layoutOf(key, mesh.geometry);
      const pos = mesh.geometry.attributes.position as THREE.BufferAttribute, funnel = this.funnels.partOf(mesh);
      for (const s of spans) {
        let p = byId.get(s.id);
        if (!p) {
          p = { id: s.id, label: s.label, kind: s.kind, spans: [], own: null, box: new THREE.Box3(), soups: null, whole: null, groups: null, anchor: () => true, funnel };
          byId.set(s.id, p);
          this.parts.push(p);
        }
        p.spans.push({ key, geo: mesh.geometry, start: s.start, count: s.count });
        for (let i = s.start; i < s.start + s.count; i++) p.box.expandByPoint(v.fromBufferAttribute(pos, i));
      }
    });
    for (const p of byId.values()) {
      if (p.kind === 'deck') {
        // Decks are held all along the ship's side, and where their planking's own corners rest.
        const corners = new Set<string>();
        const k = (x: number, y: number, z: number) => `${Math.round(x * 50)},${Math.round(y * 50)},${Math.round(z * 50)}`;
        let filled = false;
        p.anchor = (x, y, z) => {
          if (!filled) {
            filled = true;
            for (const [key, s] of this.soupsOf(p)) { const st = this.layouts.get(key)!.stride; for (let i = 0; i < s.length; i += st) corners.add(k(s[i], s[i + 1], s[i + 2])); }
          }
          return Math.abs(z) > this.halfBreadth(x, y) - 0.4 || corners.has(k(x, y, z));
        };
      } else {
        const base = p.box.min.y + 0.14;
        p.anchor = (_x, y) => y <= base;
      }
    }
    const group = new THREE.Group();
    group.name = 'cut-parts';
    for (const [key, lay] of this.layouts) {
      if (key.startsWith('own:')) continue;
      const g = new THREE.BufferGeometry();
      // Not DynamicDrawUsage: the WebGPU renderer sends such a buffer whole, in every pass, changed or not.
      lay.names.forEach((n, i) => g.setAttribute(n, new THREE.BufferAttribute(new Float32Array(ROOM * lay.sizes[i]), lay.sizes[i])));
      g.boundingBox = new THREE.Box3(new THREE.Vector3(-20, -5, -20), new THREE.Vector3(275, 80, 20));
      g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
      g.setDrawRange(0, 3);
      this.cutGeo.set(key, g);
      const m = new THREE.Mesh(g, this.mats.get(key)!);
      m.name = `cut:${key}`;
      m.castShadow = m.receiveShadow = true;
      m.visible = false;
      group.add(m);
    }
    this.content.add(group);
    this.registerView(this.content);
  }

  /** A mesh of its own (not part of a merged batch), in its own frame. Call before the ship is copied. */
  addOwn(mesh: THREE.Mesh, label: string, anchor: (x: number, y: number, z: number) => boolean, onShare?: (share: number) => void, spec?: ScrewSpec) {
    const key = `own:${this.parts.length}`;
    const src = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
    const n = src.attributes.position.count, room = n * 3 + 1500;
    const g = new THREE.BufferGeometry();
    for (const [name, a] of Object.entries(src.attributes)) {
      const arr = new Float32Array(room * a.itemSize);
      arr.set((a as THREE.BufferAttribute).array as Float32Array);
      g.setAttribute(name, new THREE.BufferAttribute(arr, a.itemSize));
    }
    src.computeBoundingBox(); src.computeBoundingSphere();
    g.boundingBox = src.boundingBox; g.boundingSphere = src.boundingSphere;
    g.setDrawRange(0, n);
    mesh.geometry = g;
    this.layoutOf(key, g);
    this.mats.set(key, mesh.material as THREE.Material);
    const p: Part = { id: -1, label, kind: 'fitting', spans: [{ key, geo: g, start: 0, count: n }], own: mesh, box: src.boundingBox!.clone(), soups: null, whole: null, groups: null, anchor, funnel: -1, onShare };
    this.parts.push(p);
    if (spec) {
      const st = this.stride(key);
      p.screw = new ScrewState(spec, measure(shells(this.soupsOf(p).get(key)!, st), st, spec.radius, spec.blades));
      this.screws.push(p);
    }
  }

  /** Another copy of the ship (one a hull piece): its cut meshes are shown and hidden with the rest. */
  registerView(content: THREE.Object3D) {
    content.traverse((o) => {
      if (!o.name.startsWith('cut:')) return;
      const key = o.name.slice(4);
      (this.cutMeshes.get(key) ?? this.cutMeshes.set(key, []).get(key)!).push(o as THREE.Mesh);
      o.visible = (this.counts.get(key) ?? 0) > 0;
    });
  }

  private layoutOf(key: string, g: THREE.BufferGeometry) {
    if (this.layouts.has(key)) return;
    const names = ['position', ...Object.keys(g.attributes).filter((n) => n !== 'position')];
    const sizes = names.map((n) => g.attributes[n].itemSize);
    this.layouts.set(key, { names, sizes, stride: sizes.reduce((a, b) => a + b, 0) });
  }
  /** A funnel has been bent: what is picked and cut is its new shape. */
  private reshaped(i: number) {
    const v = new THREE.Vector3();
    for (const p of this.parts) {
      if (p.funnel !== i) continue;
      p.soups = p.whole = null;
      p.box.makeEmpty();
      for (const s of p.spans) { const pos = s.geo.attributes.position as THREE.BufferAttribute; for (let k = s.start; k < s.start + s.count; k++) p.box.expandByPoint(v.fromBufferAttribute(pos, k)); }
    }
  }
  private stride(key: string) { return this.layouts.get(key)!.stride; }

  private addWires(l: THREE.LineSegments) {
    const pos = l.geometry.attributes.position as THREE.BufferAttribute, funnel = this.funnels.partOf(l);
    for (let i = 0; i + 1 < pos.count; i += 2) {
      this.wires.push({
        pos, i, a: new THREE.Vector3().fromBufferAttribute(pos, i), b: new THREE.Vector3().fromBufferAttribute(pos, i + 1),
        funnel, aerial: l.name === 'aerial', alive: true, mat: l.material as THREE.Material,
      });
    }
  }

  /** Show every material the cut parts and the debris use (compiled behind the loading screen). */
  warm(on: boolean, ship: THREE.Object3D) {
    for (const [key, list] of this.cutMeshes) for (const m of list) m.visible = on || (this.counts.get(key) ?? 0) > 0;
    for (const o of this.warmers) o.removeFromParent();
    this.warmers = [];
    if (!on) return;
    for (const p of this.parts) {
      const key = p.spans[0].key;
      if (this.warmers.some((w) => w.name === key)) continue;
      const m = this.meshOf(key, this.soupsOf(p).get(key)!.slice(0, 3 * this.stride(key)));
      m.name = key;
      m.matrixAutoUpdate = false;
      m.matrix.copy(ship.matrixWorld);
      m.frustumCulled = false;
      this.debris.group.add(m);
      this.warmers.push(m);
    }
  }

  // ---------- Geometry of a part ----------

  /** Its triangles as built, by material. */
  private soupsOf(p: Part): Map<string, Float32Array> {
    if (p.soups) return p.soups;
    p.soups = new Map();
    for (const key of new Set(p.spans.map((s) => s.key))) {
      const lay = this.layouts.get(key)!, spans = p.spans.filter((s) => s.key === key);
      const out = new Float32Array(spans.reduce((a, s) => a + s.count, 0) * lay.stride);
      let o = 0;
      for (const s of spans) {
        let off = 0;
        lay.names.forEach((n, i) => {
          const arr = (s.geo.attributes[n] as THREE.BufferAttribute).array, sz = lay.sizes[i];
          for (let v = 0; v < s.count; v++) for (let c = 0; c < sz; c++) out[o + v * lay.stride + off + c] = arr[(s.start + v) * sz + c];
          off += sz;
        });
        o += s.count * lay.stride;
      }
      p.soups.set(key, out);
    }
    return p.soups;
  }

  private comp(key: string, shell: number, data: Float32Array, anchor: Part['anchor'] | null): Comp {
    const st = this.stride(key), box = new THREE.Box3(), v = new THREE.Vector3(), sum = new THREE.Vector3();
    let anchored = false;
    for (let i = 0; i < data.length; i += st) {
      v.set(data[i], data[i + 1], data[i + 2]);
      box.expandByPoint(v); sum.add(v);
      if (!anchored && anchor && anchor(v.x, v.y, v.z)) anchored = true;
    }
    sum.multiplyScalar(st / Math.max(st, data.length));
    return { key, shell, data, box, anchored, sum };
  }

  private groupOf(comps: Comp[]): Group {
    const box = new THREE.Box3();
    for (const c of comps) box.union(c.box);
    return { comps, box };
  }

  /** What there is of the part on the ship, as connected groups (one until it is first cut). */
  private groupsOf(p: Part): Group[] {
    if (p.groups) return p.groups;
    if (!p.whole) {
      const comps: Comp[] = [];
      for (const [key, s] of this.soupsOf(p)) for (const sh of shells(s, this.stride(key))) comps.push(this.comp(key, ++this.shellNo, sh, p.anchor));
      // A screw is its boss and each blade on it: they come off one by one.
      p.whole = p.screw ? comps.map((c) => this.groupOf([c])) : [this.groupOf(comps)];
    }
    return p.whole;
  }

  /** Do two comps touch? (Two halves of one shell hold together only through corners they share, and are one comp then.) */
  private touch(a: Comp, b: Comp) {
    if (a.shell === b.shell) return false;
    const A = a.box, B = b.box;
    if (A.min.x > B.max.x + JOIN || B.min.x > A.max.x + JOIN || A.min.y > B.max.y + JOIN || B.min.y > A.max.y + JOIN || A.min.z > B.max.z + JOIN || B.min.z > A.max.z + JOIN) return false;
    const near = (c: Comp, o: THREE.Box3) => {
      const st = this.stride(c.key), d = c.data;
      for (let i = 0; i < d.length; i += st) {
        if (d[i] > o.min.x - JOIN && d[i] < o.max.x + JOIN && d[i + 1] > o.min.y - JOIN && d[i + 1] < o.max.y + JOIN && d[i + 2] > o.min.z - JOIN && d[i + 2] < o.max.z + JOIN) return true;
      }
      return false;
    };
    return near(a, B) || near(b, A);
  }

  /**
   * Take a convex region out of a group. `full`: the region is a slit right through it, so nothing on one
   * side holds on to anything on the other. Returns the separate groups left, and what was taken out;
   * null if it was not touched.
   */
  private cutGroup(g: Group, planes: CutPlane[], full: CutPlane | null, anchor: Part['anchor'] | null): { groups: Group[]; taken: { key: string; data: Float32Array }[] } | null {
    const comps: Comp[] = [], taken: { key: string; data: Float32Array }[] = [];
    let touched = false;
    for (const c of g.comps) {
      const st = this.stride(c.key);
      const r = planes.some((p) => outside(c.box, p)) ? null : carve(c.data, st, planes);
      if (!r) { comps.push(c); continue; }
      touched = true;
      if (r.taken.length) taken.push({ key: c.key, data: r.taken });
      for (const s of shells(r.kept, st)) comps.push(this.comp(c.key, c.shell, s, anchor));
    }
    if (!touched) return null;
    const n = comps.length, root = comps.map((_, i) => i);
    const find = (i: number) => { while (root[i] !== i) i = root[i] = root[root[i]]; return i; };
    const side = full ? comps.map((c) => Math.sign(full.x * c.sum.x + full.y * c.sum.y + full.z * c.sum.z - full.d)) : null;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      if (side && side[i] !== side[j]) continue;
      if (find(i) !== find(j) && this.touch(comps[i], comps[j])) root[find(j)] = find(i);
    }
    const sets = new Map<number, Comp[]>();
    comps.forEach((c, i) => { const r = find(i); (sets.get(r) ?? sets.set(r, []).get(r)!).push(c); });
    return { groups: [...sets.values()].map((c) => this.groupOf(c)), taken };
  }

  // ---------- What the ship's meshes show ----------

  /** Draw a part from its groups (null: as built). */
  private commit(p: Part) {
    const was = this.soupsOf(p);
    if (p.own) {
      const key = p.spans[0].key, data = p.groups ? p.groups.flatMap((g) => g.comps.map((c) => c.data)) : [was.get(key)!];
      this.write(key, p.own.geometry, data);
      const st = this.stride(key);
      if (p.screw) {
        const { radius, blades } = p.screw.spec;
        p.screw.set(measure(p.groups ? data : shells(data[0], st), st, radius, blades));
        p.onShare?.(p.screw.share);
      } else if (p.onShare) {
        p.onShare(Math.min(1, data.reduce((a, d) => a + area(d, st), 0) / area(was.get(key)!, st)));
      }
      return;
    }
    for (const s of p.spans) {
      const pos = s.geo.attributes.position as THREE.BufferAttribute, a = pos.array as Float32Array;
      if (p.groups) {
        const x = a[s.start * 3], y = a[s.start * 3 + 1], z = a[s.start * 3 + 2];
        for (let v = s.start; v < s.start + s.count; v++) { a[v * 3] = x; a[v * 3 + 1] = y; a[v * 3 + 2] = z; }
      } else {
        const st = this.stride(s.key), d = was.get(s.key)!;
        let o = 0;
        for (const q of p.spans) { if (q === s) break; if (q.key === s.key) o += q.count * st; }
        for (let v = 0; v < s.count; v++) for (let c = 0; c < 3; c++) a[(s.start + v) * 3 + c] = d[o + v * st + c];
      }
      pos.addUpdateRange(s.start * 3, s.count * 3);
      pos.needsUpdate = true;
      this.dirty.add(s.key);
    }
  }

  /** Fill a geometry from soups (as many as it has room for); returns the vertices written. */
  private write(key: string, g: THREE.BufferGeometry, soups: Float32Array[]) {
    const lay = this.layouts.get(key)!, room = g.attributes.position.count;
    let v = 0;
    for (const s of soups) {
      const n = Math.min(s.length / lay.stride, Math.floor((room - v) / 3) * 3);
      let off = 0;
      lay.names.forEach((name, i) => {
        const arr = (g.attributes[name] as THREE.BufferAttribute).array, sz = lay.sizes[i];
        for (let k = 0; k < n; k++) for (let c = 0; c < sz; c++) arr[(v + k) * sz + c] = s[k * lay.stride + off + c];
        off += sz;
      });
      v += n;
    }
    if (v) lay.names.forEach((name, i) => {
      const a = g.attributes[name] as THREE.BufferAttribute;
      a.addUpdateRange(0, v * lay.sizes[i]);
      a.needsUpdate = true;
    });
    g.setDrawRange(0, v);
    return v;
  }

  private flush() {
    for (const key of this.dirty) {
      const soups: Float32Array[] = [];
      for (const p of this.parts) if (p.groups && !p.own) for (const g of p.groups) for (const c of g.comps) if (c.key === key) soups.push(c.data);
      const n = this.write(key, this.cutGeo.get(key)!, soups);
      this.counts.set(key, n);
      for (const m of this.cutMeshes.get(key) ?? []) m.visible = n > 0;
    }
    this.dirty.clear();
  }

  private meshOf(key: string, data: Float32Array) {
    const lay = this.layouts.get(key)!, n = data.length / lay.stride;
    const g = new THREE.BufferGeometry();
    let off = 0;
    lay.names.forEach((name, i) => {
      const sz = lay.sizes[i], arr = new Float32Array(n * sz);
      for (let v = 0; v < n; v++) for (let c = 0; c < sz; c++) arr[v * sz + c] = data[v * lay.stride + off + c];
      g.setAttribute(name, new THREE.BufferAttribute(arr, sz));
      off += sz;
    });
    g.computeBoundingSphere();
    const m = new THREE.Mesh(this.crumple && !key.startsWith('own:') ? baked(this.crumple, g) : g, this.mats.get(key)!);
    m.userData.loose = true;
    m.castShadow = m.receiveShadow = true;
    return m;
  }

  /** What stands on the decks between two x, as boxes (for wreckage to land on). */
  private solids(x0: number, x1: number): THREE.Box3[] {
    const out: THREE.Box3[] = [];
    for (const p of this.parts) {
      if (p.kind !== 'fitting' || p.own || p.box.max.x < x0 || p.box.min.x > x1 || (p.funnel >= 0 && !p.groups && !this.funnels.isUp(p.funnel))) continue;
      const deck = this.funnels.shape.deckTop(THREE.MathUtils.clamp((p.box.min.x + p.box.max.x) / 2, x0, x1));
      for (const b of p.groups ? p.groups.map((g) => g.box) : [p.box]) if (b.max.y > deck + 0.25) out.push(b);
    }
    return out;
  }

  // ---------- Coming off ----------

  /** Where a part's own frame is in the ship's (the screws turn, the rudder swings). */
  private partFrame(p: Part, out: THREE.Matrix4) {
    if (!p.own) return out.identity();
    p.own.updateWorldMatrix(true, false);
    return out.copy(this.content.matrixWorld).invert().multiply(p.own.matrixWorld);
  }

  private bodyOf(g: Group, world: THREE.Matrix4, v: THREE.Vector3, w: THREE.Vector3, label: string): Body {
    const obj = new THREE.Group(), byKey = new Map<string, Float32Array[]>();
    for (const c of g.comps) (byKey.get(c.key) ?? byKey.set(c.key, []).get(c.key)!).push(c.data);
    let wood = /boat|raft|cutter|mast|hatch|collaps/i.test(label);
    for (const [key, list] of byKey) {
      const m = this.meshOf(key, join(list));
      if (key === 'deck') wood = true;
      obj.add(m);
    }
    const payload: Payload = { group: g, label };
    return this.debris.add(obj, g.box, world, v, w, wood ? 0.62 : 5, { payload, heavy: label.endsWith(" screw") && sizeOf(g.box) > 2 });
  }

  /** A group comes off its part: it becomes debris, and what stood on it or hung from it comes too. */
  private release(p: Part, g: Group, piece: PieceRef, throwV: THREE.Vector3 | null) {
    const M = this.partFrame(p, new THREE.Matrix4()), world = new THREE.Matrix4().multiplyMatrices(piece.g.matrixWorld, M);
    const box = g.box.clone().applyMatrix4(M), size = sizeOf(box), mid = box.getCenter(new THREE.Vector3());
    if (size > CRUMB) {
      const v = this.velocityAt(mid.clone().applyMatrix4(piece.g.matrixWorld), mid.x).clone();
      if (throwV) v.add(throwV);
      this.bodyOf(g, world, v, new THREE.Vector3(rnd(), rnd(), rnd()).multiplyScalar(throwV ? Math.min(6, throwV.length() / Math.max(1, size * 0.6)) : 0.25), p.label);
    }
    this.onPart?.(p.label, size);
    // Stays and falls made fast to it.
    this.debris.wake(box);
    const reach = box.clone().expandByScalar(0.6);
    for (const w of this.wires) {
      if (!w.alive) continue;
      if (reach.containsPoint(w.a)) this.partWire(w, w.a, piece);
      else if (reach.containsPoint(w.b)) this.partWire(w, w.b, piece);
    }
    // What stood on top of it.
    const grown = box.clone().expandByScalar(0.35);
    if (size > 1.5) for (const q of this.parts) {
      if (q === p || q.own || q.kind === 'deck' || (q.groups && !q.groups.length)) continue;
      const b = q.box, x = (b.min.x + b.max.x) / 2, z = (b.min.z + b.max.z) / 2;
      // (Or is a small thing fixed to it.)
      const on = b.min.y > box.max.y - 0.5 && b.min.y < box.max.y + 0.25 && x > box.min.x && x < box.max.x && z > box.min.z && z < box.max.z;
      if (!on && !(sizeOf(b) < 1.5 && b.min.y > box.min.y + 0.3 && grown.containsBox(b))) continue;
      if (q.funnel >= 0 && !q.groups) { if (this.funnels.isUp(q.funnel)) this.funnels.release(q.funnel, piece.g, 'its casing was cut from under it'); continue; }
      this.dropPart(q, piece, throwV);
    }
  }

  // A chip can come off the housing without severing the bearing. Check
  // the anchored steel left at its aft end, even if the cut removed it all.
  private checkBearing(p: Part, piece: PieceRef, v: THREE.Vector3 | null) {
    if (!p.own || !p.label.endsWith('shaft bossing') || !p.groups) return;
    if (p.groups.some(g => g.box.min.x <= p.box.min.x + 0.3)) return;
    const screw = this.screws.find(q => q.label === p.label.replace('shaft bossing', 'screw'));
    if (screw) this.dropPart(screw, piece, v);
  }

  /** Transfer intact boats to the evacuation renderer without spawning duplicate debris. */
  bowerAnchors() {
    return this.parts.filter(p => p.label === 'Bower anchor').map(p => {
      const at = p.box.getCenter(new THREE.Vector3());
      const geometry = new THREE.BufferGeometry();
      const vertices = p.spans.flatMap(s => Array.from(s.geo.attributes.position.array.slice(s.start*3,(s.start+s.count)*3)));
      geometry.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));
      geometry.translate(-at.x,-at.y,-at.z);
      geometry.computeVertexNormals();
      let out = false;
      return {at,geometry, show: (down:boolean) => {
        if (!p.groups) out = false;
        if (!out && p.groups) return false;
        if (out !== down) {
          p.groups = down ? [] : null;
          this.commit(p);
          out = down;
        }
        return out;
      }};
    });
  }

  boatStations() {
    return this.parts.filter(p => BOATS.test(p.label)).map(p => {
      const at = p.box.getCenter(new THREE.Vector3());
      at.y = p.box.max.y - 0.34;
      return { id: p.id, at, label: p.label, launch: () => {
        if (p.groups) return false;
        p.groups = [];
        this.commit(p);
        for (const w of this.wires) if (w.alive && Math.abs(w.b.z - at.z) < 0.2 &&
          Math.abs(w.b.x - at.x) < 4 && Math.abs(w.b.y - at.y) < 0.6) this.partWire(w, null, null);
        return true;
      } };
    });
  }

  /** All that is left of a part comes off. */
  private dropPart(p: Part, piece: PieceRef, v: THREE.Vector3 | null) {
    let gs = this.groupsOf(p);
    if (!gs.length) return;
    if (p.screw) gs = [this.groupOf(gs.flatMap((g) => g.comps))];   // off the shaft in one
    p.groups = [];
    this.takeFunnel(p);
    this.commit(p);
    this.checkBearing(p, piece, v);
    for (const g of gs) this.release(p, g, piece, v);
  }

  /** One group of a part comes off. */
  private dropGroup(p: Part, g: Group, piece: PieceRef, v: THREE.Vector3 | null) {
    if (p.screw && this.isBoss(p, g)) { this.dropPart(p, piece, v); return; }
    p.groups = this.groupsOf(p).filter((o) => o !== g);
    this.takeFunnel(p);
    this.commit(p);
    this.checkBearing(p, piece, v);
    this.release(p, g, piece, v);
  }

  /**
   * A screw (its mesh) turning into something solid: one blade, the one reaching furthest, is torn back `depth` m from
   * its tip; struck deep enough it goes at the root. Returns whether anything came away.
   */
  strikeScrew(mesh: THREE.Object3D, depth: number, pieces: PieceRef[]): boolean {
    const p = this.screws.find((o) => o.own === mesh);
    if (!p?.screw?.share) return false;
    this.refs = pieces;
    const R = p.screw.spec.radius, r = R - depth;
    let best: { g: Group; far: number; y: number; z: number } | null = null;
    for (const g of this.groupsOf(p)) {
      if (this.isBoss(p, g)) continue;
      let y = 0, z = 0, far = 0;
      for (const o of g.comps) { y += o.sum.y; z += o.sum.z; }
      const l = Math.hypot(y, z) || 1;
      y /= l; z /= l;
      for (const o of g.comps) { const st = this.stride(o.key); for (let i = 0; i < o.data.length; i += st) far = Math.max(far, o.data[i + 1] * y + o.data[i + 2] * z); }
      if (far > r + 0.05 && (!best || far > best.far)) best = { g, far, y, z };
    }
    if (!best) return false;
    const m = this.partFrame(p, this.frame), g = pieceAt(pieces, m.elements[12]), piece = pieces.find((q) => q.g === g);
    if (!piece) return false;
    const world = new THREE.Vector3(m.elements[12], m.elements[13], m.elements[14]).applyMatrix4(g.matrixWorld);
    const at = new THREE.Vector3(0, best.y * r, best.z * r);
    const res: SweepResult = { cuts: [], parted: 0, screw: false };
    this.cutScrew(best.g, { part: p, piece, entry: at.clone(), last: at.clone(), travel: 1, at, world, seen: this.sweepNo }, res, true);
    return res.parted > 0;
  }

  /** A screw's state as it has been cut. */
  screwState(mesh: THREE.Object3D) { return this.screws.find((p) => p.own === mesh)?.screw; }

  private isBoss(p: Part, g: Group) {
    return g.comps.some((c) => reach(c.data, this.stride(c.key)).min < BOSS * p.screw!.spec.radius);
  }

  /** A funnel or mast that has been cut is no longer the falling-funnel code's. */
  private takeFunnel(p: Part) {
    if (p.funnel < 0) return;
    if (this.funnels.isUp(p.funnel)) this.cutFunnels.add(p);
    this.funnels.remove(p.funnel);
  }

  /** Put back what a cut left of a group, and let go of what hangs on nothing. */
  private settle(p: Part, g: Group, left: Group[], piece: PieceRef, v: THREE.Vector3 | null) {
    const rest = this.groupsOf(p).filter((o) => o !== g), off: Group[] = [];
    for (const l of left) (l.comps.some((c) => c.anchored) ? rest : off).push(l);
    p.groups = rest;
    this.takeFunnel(p);
    this.commit(p);
    this.checkBearing(p, piece, v);
    for (const o of off) this.release(p, o, piece, v);
    return off.length;
  }

  /** A wire parts at a point of its own (none: it just goes), and both lengths fall. */
  private partWire(w: Wire, at: THREE.Vector3 | null, piece: PieceRef | null) {
    if (!w.alive) return;
    w.alive = false;
    w.pos.setXYZ(w.i + 1, w.pos.getX(w.i), w.pos.getY(w.i), w.pos.getZ(w.i));
    w.pos.addUpdateRange(w.i * 3, 6);
    w.pos.needsUpdate = true;
    // The lead-in hangs from the aerial.
    if (w.aerial && !this.wires.some((o) => o.aerial && o.alive && o.a.distanceTo(o.b) > 100)) for (const o of this.wires) if (o.aerial) this.partWire(o, null, piece);
    if (!piece) return;
    const cut = at ?? w.a.clone().lerp(w.b, 0.5);
    for (const e of [w.a, w.b]) {
      if (e.distanceTo(cut) < 0.5) continue;
      const l = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints([e, cut]), w.mat);
      const box = new THREE.Box3().setFromPoints([e, cut]), c = box.getCenter(new THREE.Vector3()), p = this.refAt(c.x) ?? piece;
      const v = this.velocityAt(c.clone().applyMatrix4(p.g.matrixWorld), c.x).clone();
      this.debris.add(l, box, p.g.matrixWorld, v, new THREE.Vector3(rnd(), 0, rnd()).multiplyScalar(0.6), 5, { wire: true });
    }
  }
  private refAt(x: number) { return this.refs.find((r) => x >= r.xa) ?? this.refs[this.refs.length - 1]; }

  // ---------- Picking ----------

  /**
   * Nearest part, or piece of wreckage, that a world ray meets within tMax. Railings count only if
   * `thin`; `rails` is told of those passed on the way.
   */
  pick(ray: THREE.Ray, pieces: PieceRef[], tMax: number, thin: boolean, rails?: (h: FittingHit) => void): FittingHit | null {
    this.refs = pieces;
    let best: FittingHit | null = null, limit = tMax;
    const O = [0, 0, 0], D = [0, 0, 0], M = new THREE.Matrix4(), inv = new THREE.Matrix4();
    const o = new THREE.Vector3(), d = new THREE.Vector3(), lo = new THREE.Vector3(), ld = new THREE.Vector3();
    const load = (p: THREE.Vector3, q: THREE.Vector3) => { O[0] = p.x; O[1] = p.y; O[2] = p.z; D[0] = q.x; D[1] = q.y; D[2] = q.z; };
    const normalOf = (key: string, data: Float32Array, i: number, dir: THREE.Vector3) => {
      const st = this.stride(key), a = new THREE.Vector3(data[i], data[i + 1], data[i + 2]);
      const n = new THREE.Vector3(data[i + st], data[i + st + 1], data[i + st + 2]).sub(a)
        .cross(new THREE.Vector3(data[i + 2 * st], data[i + 2 * st + 1], data[i + 2 * st + 2]).sub(a)).normalize();
      return n.dot(dir) > 0 ? n.negate() : n;
    };
    const many = pieces.length > 1;
    for (const pc of pieces) {
      if (!pc.g.visible) continue;
      inv.copy(pc.g.matrixWorld).invert();
      o.copy(ray.origin).applyMatrix4(inv);
      d.copy(ray.direction).transformDirection(inv);
      for (const p of this.parts) {
        if ((p.kind === 'thin' && !thin && !rails) || (p.groups && !p.groups.length) || (p.funnel >= 0 && !p.groups && !this.funnels.isUp(p.funnel))) continue;
        let po = o, pd = d;
        if (p.own) { this.partFrame(p, M); this.inv.copy(M).invert(); po = lo.copy(o).applyMatrix4(this.inv); pd = ld.copy(d).transformDirection(this.inv); }
        else if (many && (p.box.max.x < pc.xa || p.box.min.x > pc.xb)) continue;
        if (boxEntry(p.box, po, pd) > limit) continue;
        load(po, pd);
        let t = limit, tri = -1, key = '', data: Float32Array | null = null, group: Group | null = null;
        const test = (k: string, s: Float32Array, g: Group | null) => {
          const h = rayHit(s, this.stride(k), 0, s.length, O, D, t);
          if (h) { t = h.t; tri = h.tri; key = k; data = s; group = g; }
        };
        if (p.groups || p.screw) { for (const g of this.groupsOf(p)) if (boxEntry(g.box, po, pd) <= t) for (const c of g.comps) test(c.key, c.data, g); }
        else for (const [k, s] of this.soupsOf(p)) test(k, s, null);
        if (!data) continue;
        const local = o.clone().addScaledVector(d, t);
        if (many && (local.x < pc.xa || local.x >= pc.xb)) continue;
        const nl = normalOf(key, data, tri, pd);
        if (p.own) nl.transformDirection(M);
        const g = group as Group | null;
        const h: FittingHit = {
          part: p, group: g, body: null, label: p.label, kind: p.kind, t, piece: pc,
          world: ray.origin.clone().addScaledVector(ray.direction, t), local, normalLocal: nl, normal: nl.clone().transformDirection(pc.g.matrixWorld),
          funnel: p.groups ? -1 : p.funnel, size: sizeOf(g ? g.box : p.box),
        };
        if (p.kind === 'thin') { rails?.(h); if (!thin) continue; }
        best = h; limit = t;
      }
    }
    // Wreckage: pieces cut off before, and funnels already down.
    const wreck = (m: THREE.Matrix4, box: THREE.Box3, soups: Iterable<[string, Float32Array]>, label: string, part: Part | null, group: Group | null, body: Body | null) => {
      inv.copy(m).invert();
      lo.copy(ray.origin).applyMatrix4(inv); ld.copy(ray.direction).transformDirection(inv);
      if (boxEntry(box, lo, ld) > limit) return;
      load(lo, ld);
      for (const [key, s] of soups) {
        const h = rayHit(s, this.stride(key), 0, s.length, O, D, limit);
        if (!h) continue;
        limit = h.t;
        const world = ray.origin.clone().addScaledVector(ray.direction, h.t), pc = pieces[0], normal = normalOf(key, s, h.tri, ld).transformDirection(m);
        best = {
          part, group, body, label: `${label} (wreckage)`, kind: 'fitting', t: h.t, piece: pc, world, normal, local: pc.g.worldToLocal(world.clone()),
          normalLocal: normal.clone().transformDirection(pc.g.matrixWorld.clone().invert()), funnel: -1, size: sizeOf(box),
        };
      }
    };
    for (const b of this.debris.bodies) {
      // Loose deck plating (blown off a deck) has no cut groups of its own: not a target.
      if (b.wire || b.inside || !b.payload) continue;
      const { group: g, label } = b.payload as Payload;
      wreck(b.obj.matrix, g.box, g.comps.map((c) => [c.key, c.data] as [string, Float32Array]), label, null, g, b);
    }
    for (const p of this.parts) {
      if (p.funnel < 0 || p.groups || this.funnels.isUp(p.funnel)) continue;
      const m = this.funnels.fallenMatrix(p.funnel);
      if (m) wreck(m, p.box, this.soupsOf(p), p.label, p, null, null);
    }
    return best;
  }

  /** A fallen funnel hit by a tool becomes ordinary wreckage, so it can be cut up too. */
  private adopt(p: Part): Body | null {
    const m = this.funnels.fallenMatrix(p.funnel)?.clone(), vel = this.funnels.motion(p.funnel);
    if (!m || !vel) return null;
    const g = this.groupsOf(p)[0];
    p.groups = [];
    this.funnels.remove(p.funnel);
    this.commit(p);
    return this.bodyOf(g, m, vel.v, vel.w, p.label);
  }
  private fallen(p: Part | null): p is Part { return !!p && p.funnel >= 0 && !p.groups && !this.funnels.isUp(p.funnel); }

  // ---------- The blade ----------

  beginStroke() { this.strokes.clear(); this.screwCuts.clear(); }

  /** The blade is lifted: what it was in of a screw is cut. */
  endStroke(): SweepResult {
    const res: SweepResult = { cuts: [], parted: 0, screw: false };
    for (const [g, c] of this.screwCuts) this.cutScrew(g, c, res, true);
    this.screwCuts.clear();
    return res;
  }

  /**
   * How far along a world ray the space a screw's blades sweep is. Between the blades the line of sight
   * goes on to the post, the rudder or the plating, but the slicer there is at work on the screw.
   */
  screwAlong(ray: THREE.Ray, pieces: PieceRef[], margin = 1.05): number {
    let best = Infinity;
    const M = new THREE.Matrix4(), o = new THREE.Vector3(), d = new THREE.Vector3(), box = new THREE.Box3();
    for (const p of this.screws) {
      if (!p.screw!.share) continue;
      const R = p.screw!.spec.radius * margin, m = this.partFrame(p, M), g = pieceAt(pieces, m.elements[12]);
      if (!g.visible) continue;
      this.inv.multiplyMatrices(g.matrixWorld, m).invert();
      o.copy(ray.origin).applyMatrix4(this.inv); d.copy(ray.direction).transformDirection(this.inv);
      box.min.set(p.box.min.x - 0.3, -R, -R); box.max.set(p.box.max.x + 0.3, R, R);
      const t = boxEntry(box, o, d);
      if (t >= best) continue;
      // Within the circle, somewhere in the box's thickness.
      let t1 = 1e6;
      for (const [a, b, lo, hi] of [[o.x, d.x, box.min.x, box.max.x], [o.y, d.y, -R, R], [o.z, d.z, -R, R]]) if (b) t1 = Math.min(t1, Math.max((lo - a) / b, (hi - a) / b));
      const yz = d.y * d.y + d.z * d.z, s = yz ? THREE.MathUtils.clamp(-(o.y * d.y + o.z * d.z) / yz, t, t1) : t;
      if (Math.hypot(o.y + d.y * s, o.z + d.z * s) <= R) best = t;
    }
    return best;
  }

  /** The slicer is on a blade or the boss of a screw. */
  private onScrewMet(h: FittingHit, res: SweepResult) {
    const p = h.part!, g = h.group!;
    const at = h.world.clone().applyMatrix4(this.inv.multiplyMatrices(h.piece.g.matrixWorld, this.partFrame(p, this.frame)).invert());
    let c = this.screwCuts.get(g);
    // (Its path in the ship's frame: in the screw's own, the turning screw would draw it.)
    if (!c) { c = { part: p, piece: h.piece, entry: h.local.clone(), last: h.local.clone(), travel: 0, at: at.clone(), world: h.world.clone(), seen: 0 }; this.screwCuts.set(g, c); }
    c.travel += c.last.distanceTo(h.local); c.last.copy(h.local);
    if (Math.hypot(at.y, at.z) < Math.hypot(c.at.y, c.at.z)) c.at.copy(at);
    c.world.copy(h.world);
    c.seen = this.sweepNo;
    // Right across without leaving it: no waiting.
    if (c.entry.distanceTo(h.local) > (this.isBoss(p, g) ? 0.35 : 0.9)) { this.screwCuts.delete(g); this.cutScrew(g, c, res, true); }
  }

  /**
   * A screw is cut blade by blade: across the blade as far in as the slicer came, so all outboard of that falls
   * whole; near the root, the blade; across the boss, the screw comes off its shaft. (A free cut in the frame
   * of a turning screw left a dozen scraps, each still holding to the root.)
   */
  private cutScrew(g: Group, c: ScrewCut, res: SweepResult, left: boolean) {
    const p = c.part, R = p.screw!.spec.radius;
    if (!left || !this.groupsOf(p).includes(g)) return;
    const out = () => { res.cuts.push(c.world.clone()); res.screw = true; res.parted++; };
    if (this.isBoss(p, g)) {
      if (c.travel < 0.15) return;        // only grazed
      this.dropPart(p, c.piece, null);
      out();
      return;
    }
    let y = 0, z = 0, far = 0;
    for (const o of g.comps) { y += o.sum.y; z += o.sum.z; }
    const l = Math.hypot(y, z) || 1;
    y /= l; z /= l;
    for (const o of g.comps) { const st = this.stride(o.key); for (let i = 0; i < o.data.length; i += st) far = Math.max(far, o.data[i + 1] * y + o.data[i + 2] * z); }
    const r = Math.min(c.at.y * y + c.at.z * z, far - 0.15);
    if (r < ROOT * R) { this.dropGroup(p, g, c.piece, null); out(); return; }
    const n = new THREE.Vector3(0, y, z), w = GAP / 2;
    const cut = this.cutGroup(g, [plane(n, r + w), plane(n.clone().negate(), -r + w)], plane(n, r), p.anchor);
    if (!cut) return;
    this.settle(p, g, cut.groups, c.piece, null);
    out();
  }

  /**
   * The blade moves from looking along r0 to looking along r1 (from the same eye). It cuts what it meets
   * first along each line of sight, and every railing and wire in front of that.
   * @param far0 @param far1 how far off the shell plating is along each ray (nothing behind it is cut)
   */
  sweep(r0: THREE.Ray, r1: THREE.Ray, pieces: PieceRef[], far0: number, far1: number, width: number): SweepResult {
    this.refs = pieces;
    this.sweepNo++;
    const res: SweepResult = { cuts: [], parted: 0, screw: false };
    const angle = r0.direction.angleTo(r1.direction);
    if (angle < 1e-5) return res;
    const n = Math.max(1, Math.min(20, Math.ceil(angle / 0.006)));
    const ray = new THREE.Ray(r1.origin.clone(), new THREE.Vector3());
    const met = new Map<object, { h: FittingHit; prev: THREE.Vector3 }>();
    const depth: number[] = [];
    const dirAt = (k: number) => new THREE.Vector3().copy(r0.direction).lerp(r1.direction, k).normalize();
    for (let i = 0; i <= n; i++) {
      const k = i / n;
      ray.direction.copy(dirAt(k));
      const far = Math.min(Math.max(far0, far1), 3000) + 0.4;
      const note = (h: FittingHit) => {
        if (!h.body && h.part?.screw) { res.screw = true; this.onScrewMet(h, res); return; }
        const key = h.body ?? h.part!, was = met.get(key);
        if (was) was.h = h;
        // From just before the blade met it.
        else met.set(key, { h, prev: r1.origin.clone().addScaledVector(dirAt(Math.max(0, i - 1) / n), h.t) });
      };
      const rails: FittingHit[] = [];
      const h = this.pick(ray, pieces, far, false, (t) => rails.push(t));
      depth.push(h ? h.t : far);
      for (const t of rails) if (!h || t.t < h.t) note(t);
      // (What shows between a screw's blades is behind it, not under the slicer.)
      if (h && (h.part?.screw || h.body || this.screwAlong(ray, pieces) > h.t)) note(h);
    }
    for (const [g, c] of this.screwCuts) if (c.seen < this.sweepNo) { this.screwCuts.delete(g); this.cutScrew(g, c, res, true); }
    for (const { h, prev } of met.values()) this.advance(h, prev, r1, width, res);
    this.cutWires(r0, r1, depth, pieces, res);
    for (const [key, s] of this.strokes) if (s.seen < this.sweepNo - 1) this.strokes.delete(key);
    return res;
  }

  /** The blade is in (or has just left) a part: cut as far as it has come. */
  private advance(h: FittingHit, prev: THREE.Vector3, r1: THREE.Ray, width: number, res: SweepResult) {
    const body = this.fallen(h.part) ? this.adopt(h.part) : h.body;
    if (!body && !h.part) return;
    const key: object = body ?? h.part!;
    const world = body ? body.obj.matrix.clone() : new THREE.Matrix4().multiplyMatrices(h.piece.g.matrixWorld, this.partFrame(h.part!, this.frame));
    const inv = world.clone().invert();
    const eye = r1.origin.clone().applyMatrix4(inv), now = r1.origin.clone().addScaledVector(r1.direction, h.t).applyMatrix4(inv);
    let s = this.strokes.get(key);
    if (!s) { const e = prev.clone().applyMatrix4(inv); s = { entry: e, done: e.clone(), seen: 0, full: null, at: 0 }; this.strokes.set(key, s); }
    s.seen = this.sweepNo;
    const w = Math.max(GAP, width) / 2;
    const wedge = (from: THREE.Vector3) => {
      const dA = from.clone().sub(eye).normalize(), dB = now.clone().sub(eye).normalize(), n = new THREE.Vector3().crossVectors(dA, dB), l = n.length();
      if (l < 1e-6) return null;
      n.divideScalar(l);
      const m0 = new THREE.Vector3().crossVectors(n, dA), m1 = new THREE.Vector3().crossVectors(n, dB), d = n.dot(eye);
      return {
        dA, n, ang: dA.angleTo(dB), mid: plane(n, d),
        planes: [plane(n, d + w), plane(n.clone().negate(), -d + w), plane(m0.clone().negate(), -m0.dot(eye)), plane(m1, m1.dot(eye))],
      };
    };
    const full = wedge(s.entry);
    if (!full) return;
    const chord = s.entry.distanceTo(now);
    for (const g of body ? [(body.payload as Payload).group] : this.groupsOf(h.part!)) {
      if (outside(g.box, full.planes[0]) || outside(g.box, full.planes[1])) continue;
      const sec = this.section(g, eye, full.dA, full.n);
      if (!sec) continue;
      const cover = (Math.min(full.ang, sec.max) - Math.max(0, sec.min)) / Math.max(1e-6, sec.max - sec.min);
      if (cover <= 0) continue;
      const small = sec.size < SMALL;
      if (chord > Math.min(0.2, sec.size * 0.3) && cover >= (small ? 0.4 : 0.75) && (!s.full || (s.full.distanceTo(now) > 0.8 && performance.now() - s.at > 400))) {
        // (Not again at once: a screw turning past the blade would be minced.)
        // Right through: the slit runs across the whole of it.
        if (this.apply(h, body, g, full.planes.slice(0, 2), full.mid, res)) { s.full = now.clone(); s.at = performance.now(); s.entry.copy(now); s.done.copy(now); res.cuts.push(h.world.clone()); }
        return;
      }
      if (small) continue;
      // A long cut opens up behind the blade.
      const step = s.done.distanceTo(now) > 0.6 ? wedge(s.done) : null;
      if (!step) continue;
      if (this.apply(h, body, g, step.planes, null, res)) res.cuts.push(h.world.clone());
      s.done.copy(now);
      return;
    }
  }

  private apply(h: FittingHit, body: Body | null, g: Group, planes: CutPlane[], full: CutPlane | null, res: SweepResult): boolean {
    const r = this.cutGroup(g, planes, full, body ? null : h.part!.anchor);
    if (!r) return false;
    if (!body) { res.parted += this.settle(h.part!, g, r.groups, h.piece, null); return true; }
    const { label } = body.payload as Payload, world = body.obj.matrix.clone(), v = body.v.clone(), w = body.w.clone();
    if (body.rest) v.copy(this.velocityAt(body.C, body.rest.x));
    this.debris.remove(body);
    for (const l of r.groups) if (sizeOf(l.box) > CRUMB) this.bodyOf(l, world, v, w, label);
    res.parted += r.groups.length - 1;
    return true;
  }

  /** Where the blade's plane passes through a group: from which to which angle (from dA), and how wide that is (m). */
  private section(g: Group, eye: THREE.Vector3, dA: THREE.Vector3, n: THREE.Vector3) {
    const e2 = new THREE.Vector3().crossVectors(n, dA), f = [0, 0, 0];
    let min = Infinity, max = -Infinity, rMin = 0, rMax = 0;
    for (const c of g.comps) {
      const st = this.stride(c.key), d = c.data;
      for (let t = 0; t < d.length; t += 3 * st) {
        for (let k = 0; k < 3; k++) { const i = t + k * st; f[k] = (d[i] - eye.x) * n.x + (d[i + 1] - eye.y) * n.y + (d[i + 2] - eye.z) * n.z; }
        if ((f[0] > 0 && f[1] > 0 && f[2] > 0) || (f[0] < 0 && f[1] < 0 && f[2] < 0)) continue;
        for (let k = 0; k < 3; k++) {
          const j = (k + 1) % 3;
          if (f[k] * f[j] > 0 || f[k] === f[j]) continue;
          const u = f[k] / (f[k] - f[j]), a = t + k * st, b = t + j * st;
          const x = d[a] + (d[b] - d[a]) * u - eye.x, y = d[a + 1] + (d[b + 1] - d[a + 1]) * u - eye.y, z = d[a + 2] + (d[b + 2] - d[a + 2]) * u - eye.z;
          const p = x * dA.x + y * dA.y + z * dA.z, q = x * e2.x + y * e2.y + z * e2.z;
          if (p <= 0.01) continue;
          const ang = Math.atan2(q, p), r = Math.hypot(p, q);
          if (ang < min) { min = ang; rMin = r; }
          if (ang > max) { max = ang; rMax = r; }
        }
      }
    }
    return max > min ? { min, max, size: (max - min) * 0.5 * (rMin + rMax) } : null;
  }

  private cutWires(r0: THREE.Ray, r1: THREE.Ray, depth: number[], pieces: PieceRef[], res: SweepResult) {
    const inv = new THREE.Matrix4(), eye = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), n = new THREE.Vector3(), p = new THREE.Vector3(), e2 = new THREE.Vector3();
    const ang = r0.direction.angleTo(r1.direction);
    for (const pc of pieces) {
      if (!pc.g.visible) continue;
      inv.copy(pc.g.matrixWorld).invert();
      eye.copy(r1.origin).applyMatrix4(inv);
      a.copy(r0.direction).transformDirection(inv); b.copy(r1.direction).transformDirection(inv);
      n.crossVectors(a, b).normalize(); e2.crossVectors(n, a);
      for (const w of this.wires) {
        if (!w.alive || (w.funnel >= 0 && !this.funnels.shown(w.funnel))) continue;
        const fa = p.copy(w.a).sub(eye).dot(n), fb = p.copy(w.b).sub(eye).dot(n);
        if (fa * fb > 0) continue;
        const at = w.a.clone().lerp(w.b, fa / (fa - fb || 1));
        if (pieces.length > 1 && (at.x < pc.xa || at.x >= pc.xb)) continue;
        p.copy(at).sub(eye);
        const t = Math.atan2(p.dot(e2), p.dot(a));
        if (t < -1e-4 || t > ang + 1e-4 || p.length() > depth[Math.round(THREE.MathUtils.clamp(t / ang, 0, 1) * (depth.length - 1))]) continue;
        this.partWire(w, at.clone(), pc);
        res.cuts.push(at.applyMatrix4(pc.g.matrixWorld));
        res.parted++;
      }
    }
  }

  // ---------- Other tools ----------

  /** Knock or snip the thing under a hit right off, thrown at `v` (world). Decks stay. */
  knock(h: FittingHit, v: THREE.Vector3 | null): boolean {
    const b = this.fallen(h.part) ? this.adopt(h.part) : h.body;
    if (b) {
      if (b.rest) { b.v.copy(this.velocityAt(b.C, b.rest.x)); b.rest = null; }
      b.still = 0;
      if (v) b.v.add(v);
      return true;
    }
    if (!h.part || h.part.kind === 'deck') return false;
    const gs = this.groupsOf(h.part), g = h.group ?? gs[0];
    if (!gs.includes(g)) return false;   // cut up or gone since it was picked
    this.dropGroup(h.part, g, h.piece, v);
    return true;
  }

  /** A charge of `kg` TNT going off at a world point: holes torn in what is close, lighter things thrown off. */
  blast(at: THREE.Vector3, kg: number, pieces: PieceRef[]) {
    this.refs = pieces;
    const W3 = Math.cbrt(Math.max(kg, 0.01)), R = 1.3 * W3 + 0.8, hole = 0.5 * W3 + 0.25;
    const c = new THREE.Vector3(), near = new THREE.Vector3(), inv = new THREE.Matrix4(), M = new THREE.Matrix4();
    const before = new Set(this.debris.bodies);
    let shards = 36;
    const fling = (world: THREE.Vector3, size: number, d: number) => world.clone().sub(at).normalize().add(near.set(rnd() * 0.5, 0.55, rnd() * 0.5)).normalize()
      .multiplyScalar(Math.min(38, (9 * W3) / (1 + 0.6 * d) / (0.6 + 0.22 * size)));
    for (const pc of pieces) {
      for (const p of this.parts) {
        if ((p.groups && !p.groups.length) || (p.funnel >= 0 && !p.groups)) continue;   // whole funnels: FunnelFall throws those
        this.partFrame(p, M);
        inv.multiplyMatrices(pc.g.matrixWorld, M).invert();
        c.copy(at).applyMatrix4(inv);
        if (p.box.distanceToPoint(c) > R) continue;
        const cx = near.copy(c).clamp(p.box.min, p.box.max).applyMatrix4(M).x;
        if (pieces.length > 1 && (cx < pc.xa - 0.01 || cx > pc.xb + 0.01)) continue;
        const world = new THREE.Matrix4().multiplyMatrices(pc.g.matrixWorld, M);
        for (const g of [...this.groupsOf(p)]) {
          const d = g.box.distanceToPoint(c), size = sizeOf(g.box);
          if (d > R || !this.groupsOf(p).includes(g)) continue;
          const mid = g.box.getCenter(new THREE.Vector3()).applyMatrix4(world);
          if (p.kind !== 'deck' && size < 1.1 * R + 2 && d < R * 0.8) { this.dropGroup(p, g, pc, fling(mid, size, d)); continue; }
          if (hole - d < 0.3) continue;
          const r = this.cutGroup(g, ball(c, hole), null, p.anchor);
          if (!r) continue;
          this.settle(p, g, r.groups, pc, fling(mid, size, d));
          // What was blown out flies in pieces.
          for (const t of r.taken) {
            const st = this.stride(t.key);
            let bits = [t.data];
            for (let k = 0; k < 3 && bits.length < 6; k++) bits = bits.flatMap((b) => {
              const q = new THREE.Vector3(rnd(), rnd(), rnd()).normalize();
              const cut = carve(b, st, [plane(q, q.dot(this.comp(t.key, 0, b, null).sum))]);
              return cut ? [cut.kept, cut.taken].filter((x) => x.length) : [b];
            });
            for (const b of bits) {
              const s = this.groupOf([this.comp(t.key, ++this.shellNo, b, null)]), sz = sizeOf(s.box);
              if (sz < 0.3 || shards-- <= 0) continue;
              const sc = s.box.getCenter(new THREE.Vector3()).applyMatrix4(world);
              this.bodyOf(s, world, fling(sc, sz, 0).add(this.velocityAt(sc, cx)), new THREE.Vector3(rnd(), rnd(), rnd()).multiplyScalar(10), p.label);
            }
          }
        }
      }
      // Wires within the blast.
      c.copy(at).applyMatrix4(inv.copy(pc.g.matrixWorld).invert());
      const seg = new THREE.Line3();
      for (const w of this.wires) {
        if (!w.alive) continue;
        seg.set(w.a, w.b).closestPointToPoint(c, true, near);
        if (near.distanceTo(c) < R * 0.8 && (pieces.length === 1 || (near.x >= pc.xa && near.x <= pc.xb))) this.partWire(w, near.clone(), pc);
      }
    }
    for (const b of this.debris.bodies) {
      const d = b.C.distanceTo(at);
      if (d > R * 1.3 || !before.has(b)) continue;
      b.rest = null; b.still = 0;
      b.v.add(fling(b.C, b.h.length() * 2, d));
    }
  }

  /** Wires whose ends are on different pieces part as the hull comes in two. */
  private snapAcross(breaks: number[]) {
    for (const x of breaks) for (const w of this.wires) {
      if (w.alive && (w.a.x - x) * (w.b.x - x) < 0) this.partWire(w, w.a.clone().lerp(w.b, (x - w.a.x) / (w.b.x - w.a.x)), this.refAt(w.a.x) ?? null);
    }
  }

  // ---------- Each frame ----------

  update(dt: number, pieces: PieceRef[], breaks: number[], bed: (x: number, z: number) => number) {
    this.refs = pieces;
    if (breaks.length !== this.breaksSeen) { if (breaks.length > this.breaksSeen) this.snapAcross(breaks); this.breaksSeen = breaks.length; }
    // A tall stump comes down as the whole funnel would.
    if (dt > 0) for (const p of this.cutFunnels) {
      if (!p.groups?.length) { this.cutFunnels.delete(p); continue; }
      const g = pieceAt(pieces, (p.box.min.x + p.box.max.x) / 2), r = pieces.find((q) => q.g === g);
      if (r && g.matrixWorld.elements[5] < 0.8 && p.groups.some((o) => o.box.max.y - p.box.min.y > 4)) this.dropPart(p, r, null);
    }
    if (dt > 0) { this.floatOff(pieces); this.runScrews(dt, pieces); }
    this.debris.update(dt, pieces, bed);
    if (this.dirty.size) this.flush();
  }

  /** A screw cut about and still driven shakes itself to pieces (Screw.ts). */
  private runScrews(dt: number, pieces: PieceRef[]) {
    for (const p of this.screws) {
      const s = p.screw!, was = s.shaking;
      if (!p.groups || !s.share) { s.shaking = false; continue; }
      const i = s.run(dt);
      if (s.shaking && !was) this.onScrew?.(p.label, 'shakes');
      if (i < 0) continue;
      const M = this.partFrame(p, new THREE.Matrix4()), g = pieceAt(pieces, M.elements[12]), piece = pieces.find((q) => q.g === g);
      if (!piece) continue;
      const n = s.left.length, a = (i / n) * 2 * Math.PI;
      for (const o of [...p.groups]) {
        if (this.isBoss(p, o)) continue;
        let y = 0, z = 0;
        for (const c of o.comps) { y += c.sum.y; z += c.sum.z; }
        if (Math.cos(Math.atan2(z, y) - a) < Math.cos(Math.PI / n)) continue;
        // Off along the way it was going (the sea soon takes that out of it).
        const l = Math.hypot(y, z) || 1, v = 0.35 * s.spec.omega() * 0.55 * s.spec.radius;
        this.dropGroup(p, o, piece, new THREE.Vector3(0, (-z / l) * v, (y / l) * v).transformDirection(this.frame.multiplyMatrices(piece.g.matrixWorld, M)).multiplyScalar(Math.abs(v)));
      }
      this.onScrew?.(p.label, 'throws');
    }
  }

  /** Deck stations (one bit a side of her length) the sea has reached, and how much loose gear it has carried off. */
  private readonly washed = new Set<number>();
  private flotsam = 0;

  /**
   * The sea comes over her decks: what is wood and only lies on its chocks floats off them, the boats first. With them goes
   * what was loose about the decks and what the break spilled: planking, doors, chairs, crates.
   */
  private floatOff(pieces: PieceRef[]) {
    const c = new THREE.Vector3(), sea = this.debris.waterY;
    for (const p of this.parts) {
      if (!BOATS.test(p.label) || (p.groups && !p.groups.length)) continue;
      p.box.getCenter(c);
      const g = pieceAt(pieces, c.x), w = g.localToWorld(c);
      // (A hull on her beam ends spills them before the water reaches them.)
      if (w.y > sea(w.x, w.z) - 0.2 && g.matrixWorld.elements[5] > 0.35) continue;
      const r = pieces.find((q) => q.g === g);
      if (r) this.dropPart(p, r, new THREE.Vector3(rnd(), 0.6, rnd()));
      return;                          // one a frame: each is some triangles to copy
    }
    if (this.flotsam >= FLOTSAM) return;
    const { xMin, xMax } = this.funnels.shape;
    for (let i = 0, x = xMin + 8; x < xMax - 4; i++, x += 9) {
      if (this.washed.has(i)) continue;
      const g = pieceAt(pieces, x), y = this.funnels.shape.deckTop(x), z = rnd() * 1.4 * this.halfBreadth(x, 16), w = g.localToWorld(c.set(x, y + 0.8, z));
      if (w.y > sea(w.x, w.z)) continue;
      this.washed.add(i);
      for (let k = 0; k < 2; k++) this.spill(w, g, x);
    }
  }

  /** One piece of loose woodwork let go at a world point. */
  private spill(at: THREE.Vector3, g: THREE.Object3D, x: number) {
    const lay = this.layouts.get('deck'), deck = this.parts.find((p) => p.spans.some((s) => s.key === 'deck'));
    if (!lay || !deck || this.flotsam >= FLOTSAM) return;
    this.flotsam++;
    const [a, b, d] = [[2.6, 0.12, 0.5], [2, 0.09, 0.85], [1, 0.7, 0.8], [4.2, 0.16, 0.35], [1.3, 0.5, 0.6]][this.flotsam % 5], s = 0.8 + Math.random() * 0.5;
    const box = new THREE.BoxGeometry(a * s, b * s, d * s).toNonIndexed(), like = this.soupsOf(deck).get('deck')!, n = box.attributes.position.count;
    const data = new Float32Array(n * lay.stride);
    for (let v = 0, o = 0; v < n; v++) lay.names.forEach((name, i) => {
      const src = box.attributes[name] as THREE.BufferAttribute | undefined;
      for (let k = 0; k < lay.sizes[i]; k++, o++) data[o] = src && k < src.itemSize ? src.array[v * src.itemSize + k] : like[o % lay.stride];
    });
    const obj = new THREE.Group();
    const m = this.meshOf('deck', data);
    m.material = this.mats.get('deck')!;
    obj.add(m);
    box.computeBoundingBox();
    const p = at.clone().add(new THREE.Vector3(rnd() * 8, 0, rnd() * 8)), v = this.velocityAt(p, x).clone().multiplyScalar(0.5);
    const body = this.debris.add(obj, box.boundingBox!, new THREE.Matrix4().makeRotationY(Math.random() * 6).setPosition(p), v, new THREE.Vector3(rnd(), rnd(), rnd()), 0.55, { payload: null });
    // (Adrift already: nothing of her to hold it.)
    body.age = 1;
    void g;
  }

  shiftOrigin(dx: number, dz: number) { this.debris.shiftOrigin(dx, dz); }

  /** As built again. */
  restore() {
    this.debris.clear();
    this.strokes.clear();
    this.cutFunnels.clear();
    for (const p of this.parts) if (p.groups) { p.groups = null; this.commit(p); }
    for (const w of this.wires) {
      if (w.alive) continue;
      w.alive = true;
      w.pos.setXYZ(w.i, w.a.x, w.a.y, w.a.z); w.pos.setXYZ(w.i + 1, w.b.x, w.b.y, w.b.z);
      w.pos.addUpdateRange(w.i * 3, 6);
      w.pos.needsUpdate = true;
    }
    this.breaksSeen = 0;
    this.washed.clear();
    this.flotsam = 0;
    if (this.dirty.size) this.flush();
  }

  /** Counts, for checks. */
  stats() {
    let cut = 0, gone = 0;
    for (const p of this.parts) if (p.groups) { if (p.groups.length) cut++; else gone++; }
    return { parts: this.parts.length, cut, gone, debris: this.debris.bodies.length, wires: this.wires.filter((w) => w.alive).length };
  }
}

/** A box wholly outside a plane (f > 0 everywhere)? */
function outside(b: THREE.Box3, p: CutPlane) {
  return p.x * (p.x > 0 ? b.min.x : b.max.x) + p.y * (p.y > 0 ? b.min.y : b.max.y) + p.z * (p.z > 0 ? b.min.z : b.max.z) - p.d > 0;
}

/** A ragged ball: the space inside a dozen planes about c. */
function ball(c: THREE.Vector3, r: number): CutPlane[] {
  const out: CutPlane[] = [], n = new THREE.Vector3(), g = Math.PI * (3 - Math.sqrt(5)), a0 = Math.random() * 6.28;
  for (let i = 0; i < 13; i++) {
    const y = 1 - (2 * (i + 0.5)) / 13, k = Math.sqrt(1 - y * y);
    n.set(Math.cos(a0 + g * i) * k, y, Math.sin(a0 + g * i) * k);
    out.push(plane(n, n.dot(c) + r * (0.72 + 0.4 * Math.random())));
  }
  return out;
}

/** Distance along a ray to a box (0 inside it, Infinity if it misses). */
function boxEntry(b: THREE.Box3, o: THREE.Vector3, d: THREE.Vector3): number {
  let t0 = 0, t1 = Infinity;
  for (const k of ['x', 'y', 'z'] as const) {
    if (Math.abs(d[k]) < 1e-9) { if (o[k] < b.min[k] - 1e-4 || o[k] > b.max[k] + 1e-4) return Infinity; continue; }
    const i = 1 / d[k], a = (b.min[k] - 1e-4 - o[k]) * i, c = (b.max[k] + 1e-4 - o[k]) * i;
    t0 = Math.max(t0, Math.min(a, c)); t1 = Math.min(t1, Math.max(a, c));
    if (t0 > t1) return Infinity;
  }
  return t0;
}

function join(list: Float32Array[]) {
  if (list.length === 1) return list[0];
  const out = new Float32Array(list.reduce((a, d) => a + d.length, 0));
  let o = 0;
  for (const d of list) { out.set(d, o); o += d.length; }
  return out;
}
