import * as THREE from 'three/webgpu';
import type { Body } from './Debris';

/**
 * All the wreckage drawn as a few meshes: one for each material (and whether it casts a shadow), rather than one
 * for each scrap. 180 scraps of 10,000 triangles in all were 300 draw calls, with the shadows and the mirror, and
 * nearly doubled what drawing a frame cost the CPU.
 *
 * Each batch holds the scraps' vertices where they are in the world, and only the ones that moved are written again.
 * The vertices keep their attributes as they were, so the materials need no shaders of their own.
 * (An instanced or multi-draw batch would need them, compiled at the first blast.)
 */

interface Item {
  body: Body;
  mesh: THREE.Mesh;
  count: number;
  /** Its corners and normals in its own frame, one after another. */
  pos: Float32Array;
  nor: Float32Array | null;
  start: number;
  /** The matrix it was last written at. */
  at: Float64Array;
  batch: Batch | null;
}

interface Batch {
  mesh: THREE.Mesh;
  items: Item[];
  /** Attribute names, as in every geometry of it. */
  names: string[];
  room: number;
  dirty: boolean;
}

/** Vertices a batch has room for at first. */
const ROOM = 12_000;

export class DebrisBatches {
  readonly group = new THREE.Group();
  private readonly batches = new Map<string, Batch>();
  private readonly items = new Map<Body, Item[]>();
  private readonly world = new THREE.Matrix4();

  constructor() { this.group.name = 'debris-batches'; }

  /** Take over drawing a body's meshes (its lines, and meshes of several materials, go on drawing themselves). */
  add(body: Body) {
    const mine: Item[] = [];
    body.obj.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || Array.isArray(mesh.material) || !mesh.geometry.attributes.position) return;
      mesh.visible = false;
      const g = mesh.geometry, count = g.index ? g.index.count : g.attributes.position.count;
      const flat = (a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) => {
        const out = new Float32Array(count * 3);
        for (let i = 0; i < count; i++) {
          const j = g.index ? g.index.getX(i) : i;
          out[i * 3] = a.getX(j); out[i * 3 + 1] = a.getY(j); out[i * 3 + 2] = a.getZ(j);
        }
        return out;
      };
      mine.push({ body, mesh, count, pos: flat(g.attributes.position), nor: g.attributes.normal ? flat(g.attributes.normal) : null, start: 0, at: new Float64Array(16), batch: null });
    });
    if (mine.length) this.items.set(body, mine);
  }

  remove(body: Body) {
    for (const it of this.items.get(body) ?? []) this.leave(it);
    this.items.delete(body);
  }

  private leave(it: Item) {
    if (!it.batch) return;
    it.batch.items.splice(it.batch.items.indexOf(it), 1);
    it.batch.dirty = true;
    it.batch = null;
  }

  private batchFor(it: Item, shadow: boolean): Batch {
    const g = it.mesh.geometry, mat = it.mesh.material as THREE.Material, names = Object.keys(g.attributes).sort();
    const loose = !!it.mesh.userData.loose;
    const key = `${mat.uuid}|${shadow}|${loose}|${names.map((n) => n + g.attributes[n].itemSize).join(',')}`;
    let b = this.batches.get(key);
    if (!b) {
      const mesh = new THREE.Mesh(new THREE.BufferGeometry(), mat);
      mesh.userData.loose = loose;
      mesh.castShadow = shadow;
      mesh.receiveShadow = true;
      // (They lie all over the sea and her decks: a sphere round them all would hardly ever be out of sight.)
      mesh.frustumCulled = false;
      mesh.visible = false;
      this.group.add(mesh);
      b = { mesh, items: [], names, room: 0, dirty: true };
      this.batches.set(key, b);
    }
    return b;
  }

  /** Once a frame, after the bodies have moved and been culled (`obj.visible`, `shadow`). */
  sync() {
    for (const list of this.items.values()) {
      for (const it of list) {
        const want = it.body.obj.visible ? this.batchFor(it, !!it.body.shadow) : null;
        if (want === it.batch) continue;
        this.leave(it);
        if (!want) continue;
        it.batch = want;
        want.items.push(it);
        want.dirty = true;
      }
    }
    for (const b of this.batches.values()) {
      if (b.dirty) this.rebuild(b);
      else this.move(b);
    }
  }

  /** Lay the batch out again: what is in it has changed. */
  private rebuild(b: Batch) {
    b.dirty = false;
    let total = 0;
    for (const it of b.items) { it.start = total; total += it.count; }
    b.mesh.visible = total > 0;
    if (!total) return;
    let geo = b.mesh.geometry;
    if (total > b.room) {
      b.room = Math.max(ROOM, Math.ceil(total * 1.6));
      const g = new THREE.BufferGeometry(), like = b.items[0].mesh.geometry;
      for (const name of b.names) g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(b.room * like.attributes[name].itemSize), like.attributes[name].itemSize));
      geo.dispose();
      geo = b.mesh.geometry = g;
    }
    for (const it of b.items) {
      const src = it.mesh.geometry, index = src.index;
      for (const name of b.names) {
        if (name === 'position' || name === 'normal') continue;       // `write` does those
        const from = src.attributes[name], size = from.itemSize, to = geo.attributes[name].array as Float32Array;
        for (let i = 0; i < it.count; i++) {
          const j = index ? index.getX(i) : i;
          for (let c = 0; c < size; c++) to[(it.start + i) * size + c] = from.getComponent(j, c);
        }
      }
      this.write(b, it, this.worldOf(it));
    }
    for (const name of b.names) {
      const a = geo.attributes[name] as THREE.BufferAttribute;
      a.clearUpdateRanges();
      a.addUpdateRange(0, total * a.itemSize);
      a.needsUpdate = true;
    }
    geo.setDrawRange(0, total);
  }

  /** Write again what has moved, in as few runs as it lies in. */
  private move(b: Batch) {
    if (!b.items.length) return;
    const geo = b.mesh.geometry, pos = geo.attributes.position as THREE.BufferAttribute, nor = geo.attributes.normal as THREE.BufferAttribute | undefined;
    let any = false, from = -1, to = -1;
    const flush = () => {
      if (from < 0) return;
      pos.addUpdateRange(from * 3, (to - from) * 3);
      nor?.addUpdateRange(from * 3, (to - from) * 3);
      from = -1;
    };
    for (const it of b.items) {
      const m = this.worldOf(it), e = m.elements, was = it.at;
      let same = true;
      for (let i = 0; i < 15 && same; i++) same = Math.abs(e[i] - was[i]) < (i < 12 ? 1e-5 : 1e-3);
      if (same) { flush(); continue; }
      if (!any) { any = true; pos.clearUpdateRanges(); nor?.clearUpdateRanges(); }
      this.write(b, it, m);
      if (from < 0) from = it.start;
      to = it.start + it.count;
    }
    flush();
    if (!any) return;
    pos.needsUpdate = true;
    if (nor) nor.needsUpdate = true;
  }

  private worldOf(it: Item): THREE.Matrix4 {
    const root = it.body.obj, m = this.world.copy(root.matrix);
    // (A body is a group of meshes lying in its own frame, or a lone mesh.)
    if (it.mesh !== root) {
      if (it.mesh.matrixAutoUpdate) it.mesh.updateMatrix();
      m.multiply(it.mesh.matrix);
    }
    return m;
  }

  private write(b: Batch, it: Item, m: THREE.Matrix4) {
    it.at.set(m.elements);
    // (Rigid, so normals only turn. Written out by hand: tens of thousands of corners a frame.)
    const e = m.elements, a = e[0], bx = e[1], c = e[2], d = e[4], f = e[5], g = e[6], h = e[8], k = e[9], l = e[10], x0 = e[12], y0 = e[13], z0 = e[14];
    const P = b.mesh.geometry.attributes.position.array as Float32Array, p = it.pos, end = it.count * 3, at = it.start * 3;
    for (let i = 0; i < end; i += 3) {
      const x = p[i], y = p[i + 1], z = p[i + 2];
      P[at + i] = a * x + d * y + h * z + x0; P[at + i + 1] = bx * x + f * y + k * z + y0; P[at + i + 2] = c * x + g * y + l * z + z0;
    }
    const n = it.nor, N = b.mesh.geometry.attributes.normal?.array as Float32Array | undefined;
    if (!n || !N) return;
    for (let i = 0; i < end; i += 3) {
      const x = n[i], y = n[i + 1], z = n[i + 2];
      N[at + i] = a * x + d * y + h * z; N[at + i + 1] = bx * x + f * y + k * z; N[at + i + 2] = c * x + g * y + l * z;
    }
  }
}
