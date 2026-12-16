import * as THREE from 'three/webgpu';
import { playerShader } from './ship/ShipBend';
import type { PieceRef } from './FunnelFall';
import { rotateInv, v3, type Vec3 } from '../core/math';
import type { ShipPhysics } from '../ship/ShipPhysics';
import type { CompartmentGeom } from '../sim/Compartments';
import { APERTURE, STERN_POST_X } from '../ship/HullForm';
import type { FloodWater } from './water/FloodWater';

/**
 * X-ray / cutaway view: fades the ship, outlines the watertight bulkheads (red when water is
 * spilling over them), shows the floodwater body in every compartment with its true free surface,
 * and marks hull breaches.
 */
export class CutawayView {
  enabled = false;
  /** Called whenever the cutaway is switched on or off. */
  onToggle: ((on: boolean) => void)[] = [];
  /**
   * Every faded material has a twin built once for the cutaway (translucent, no depth writes), and
   * the toggle swaps them on the meshes. Changing a material's transparency in place would rebuild
   * and recompile its shader — a visible freeze across the ship's ~30 materials.
   */
  private twins = new Map<THREE.Material, THREE.Material>();
  private roots: THREE.Object3D[] = [];
  private root = new THREE.Group();
  private bulkheadLines: THREE.Line[] = [];
  private water: { mesh: THREE.Mesh; prism: Float32Array[]; geo: THREE.BufferGeometry; root: THREE.Object3D | null; vol: number; up: Vec3; d: number; full: boolean; moving: boolean }[] = [];
  /** Floodwater is always drawn (seen through holes, open decks and the break); one root per hull piece. */
  private waterRoots = new Map<THREE.Object3D, THREE.Group>();
  private waterMat = new THREE.MeshStandardNodeMaterial({ color: 0x0b2c3a, transparent: true, opacity: 0.93, roughness: 0.15, side: THREE.DoubleSide });
  /** X-ray floodwater: bright and translucent. */
  private waterMatCut = new THREE.MeshStandardNodeMaterial({ color: 0x2a8bd0, transparent: true, opacity: 0.55, depthWrite: false, roughness: 0.15, side: THREE.DoubleSide });
  /** Breach markers, one group per hull piece. */
  private breachGroups = new Map<THREE.Object3D, THREE.Group>();
  /** Compartment whose water is looked at first this frame. */
  private turn = 0;
  private breachKey = '';
  private breachMat = new THREE.MeshBasicMaterial({ color: 0xff2a1a });
  private lineMatOk = new THREE.LineBasicNodeMaterial({ color: 0xffd27a, transparent: true, opacity: 0.9 });
  private lineMatSpill = new THREE.LineBasicNodeMaterial({ color: 0xff3b2f });

  /**
   * @param pieces the hull pieces now (bow first), to hang each compartment's water on
   * @param allGroups every piece group there is (shown or not), for the material swap
   */
  constructor(private phys: ShipPhysics, group: THREE.Group, private pieces: () => PieceRef[], private allGroups: () => THREE.Object3D[], shader = playerShader) {
    // The water and the bulkheads bend and crumple with the hull round them.
    for (const m of [this.waterMat, this.waterMatCut]) m.positionNode = shader.bentPosition(true);
    for (const m of [this.lineMatOk, this.lineMatSpill]) m.positionNode = shader.bentPosition();
    group.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined;
      if ((o as THREE.Mesh).isMesh && m && !Array.isArray(m) && !(m as THREE.MeshBasicMaterial).wireframe) this.makeTwin(m, 0.14);
    });
    group.add(this.root);

    const hull = phys.hull;
    for (const b of phys.flooding.bulkheads) {
      const pts: THREE.Vector3[] = [];
      const n = 14;
      for (let k = 0; k <= n; k++) {
        const y = b.floorY + (b.topY - b.floorY) * (k / n);
        pts.push(new THREE.Vector3(b.x, y, hull.halfBreadth(b.x, y)));
      }
      for (let k = n; k >= 0; k--) {
        const y = b.floorY + (b.topY - b.floorY) * (k / n);
        pts.push(new THREE.Vector3(b.x, y, -hull.halfBreadth(b.x, y)));
      }
      pts.push(pts[0].clone());
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), this.lineMatOk);
      this.bulkheadLines.push(line);
      this.root.add(line);
    }

    const waterMat = this.waterMat;
    for (const c of phys.compartments) {
      const prism = buildPrism(c, phys);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(prism.reduce((a, b) => a + b.length * 3 + 600 * 3, 0)), 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(geo.attributes.position.array.length), 3));
      geo.setDrawRange(0, 0);
      geo.boundingBox = new THREE.Box3();
      for (const b of prism) geo.boundingBox.union(new THREE.Box3().setFromArray(b));
      geo.boundingSphere = geo.boundingBox.getBoundingSphere(new THREE.Sphere());
      const mesh = new THREE.Mesh(geo, waterMat);
      mesh.renderOrder = 2;
      // Dry until update() has filled it: an empty mesh left visible is still a draw call, every pass, every frame.
      mesh.visible = false;
      this.water.push({ mesh, prism, geo, root: null, vol: -1, up: v3(), d: 0, full: false, moving: false });
      this.waterRootOf(group).add(mesh);
    }
    this.root.visible = false;
  }

  private surface: FloodWater | null = null;
  private frame = 0;
  /** Draw the floodwater's moving surface (simulated water), or its level one (null). */
  setSurface(s: FloodWater | null) {
    this.surface = s;
    for (const w of this.water) { w.vol = -1; w.full = false; w.moving = false; }
  }

  private waterRootOf(g: THREE.Object3D) {
    let r = this.waterRoots.get(g);
    if (!r) { r = new THREE.Group(); g.add(r); this.waterRoots.set(g, r); }
    return r;
  }

  private breachGroupOf(g: THREE.Object3D) {
    let r = this.breachGroups.get(g);
    if (!r) { r = new THREE.Group(); r.visible = this.enabled; g.add(r); this.breachGroups.set(g, r); }
    return r;
  }

  private makeTwin(m: THREE.Material, cutOpacity: number, tweak?: (twin: THREE.Material) => void) {
    if (this.twins.has(m)) return;
    const t = m.clone();
    t.transparent = true;
    t.opacity = cutOpacity;
    t.depthWrite = false;
    tweak?.(t);
    this.twins.set(m, t);
  }

  /**
   * Also fade another mesh (e.g. the ocean, so floodwater below the waterline is visible).
   * `tweak` adjusts its cutaway twin (say, less surface reflection).
   */
  addFade(mesh: THREE.Mesh, cutOpacity: number, tweak?: (twin: THREE.Material) => void) {
    this.makeTwin(mesh.material as THREE.Material, cutOpacity, tweak);
    if (!this.roots.includes(mesh)) this.roots.push(mesh);
  }

  setEnabled(on: boolean) {
    if (on === this.enabled) return;
    this.enabled = on;
    for (const f of this.onToggle) f(on);
    this.root.visible = on;
    for (const g of this.breachGroups.values()) g.visible = on;
    for (const w of this.water) w.mesh.material = on ? this.waterMatCut : this.waterMat;
    const swap = new Map<THREE.Material, THREE.Material>();
    for (const [orig, twin] of this.twins) if (on) swap.set(orig, twin); else swap.set(twin, orig);
    for (const r of [...this.allGroups(), ...this.roots]) {
      r.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const next = swap.get(mesh.material as THREE.Material);
        if (next) mesh.material = next;
      });
    }
  }

  /**
   * Draw one frame with the cutaway on, behind the loading screen, so the first switch is instant too.
   * `draw` compiles for the buffers it will really be drawn into (PostFX.compile), then draws.
   */
  async warmUp(draw: () => void | Promise<void>): Promise<void> {
    if (this.enabled) return;
    const shown = this.water.map((w) => w.mesh.visible);
    for (const w of this.water) w.mesh.visible = true;
    this.setEnabled(true);
    try { await draw(); } finally {
      this.setEnabled(false);
      this.water.forEach((w, i) => { w.mesh.visible = shown[i]; });
    }
  }

  /** Rebuild water bodies from the current physics state (ship frame, so it follows the interpolated group). */
  update() {
    const phys = this.phys;
    const fl = phys.flooding;
    const ups = phys.segments.map((sg) => rotateInv(sg.body.rotation(), v3(0, 1, 0)));
    const pieces = this.pieces();
    // A sixteen-compartment rebuild every frame cost more than the sea itself. Unless the cutaway is
    // on (the water is then the whole picture) a few are brought up to date each frame, in turn.
    let budget = this.enabled ? Infinity : 3;
    const n = fl.state.length;
    const turn = this.turn, odd = this.frame++ & 1;
    for (let j = 0; j < n; j++) {
      const i = (turn + j) % n, s = fl.state[i];
      const w = this.water[i];
      const seg = Math.min(fl.segOf?.[i] ?? 0, phys.segments.length - 1, pieces.length - 1);
      const root = this.waterRootOf(pieces[seg].g);
      if (root !== w.root) { root.add(w.mesh); w.root = root; w.vol = -1; }
      w.mesh.visible = s.volume >= 0.5;
      if (s.volume < 0.5) { w.vol = -1; w.full = false; continue; }
      // Plane in ship frame: up·p + originY = level  ⇔  up·p = level - originY
      const up = ups[seg], d = s.sol.level - phys.segments[seg].body.translation().y;
      const b = w.geo.boundingBox!;
      // Filled to the top at any attitude: the water body is the compartment itself, and stays it.
      const top = Math.max(up.x * b.min.x, up.x * b.max.x) + Math.max(up.y * b.min.y, up.y * b.max.y) + Math.max(up.z * b.min.z, up.z * b.max.z);
      const full = d > top || s.volume > 0.995 * phys.compartments[i].capacity;
      // Full, and under the sea: water within water. Seen from below it was a blue block in her open end.
      if (full && !this.enabled && top + phys.segments[seg].body.translation().y < -3) w.mesh.visible = false;
      if (!full && this.surface?.draws(i, up)) {
        // It moves all the time, and costs a fraction of a clip: every other frame, half of them each.
        if (w.moving && w.vol >= 0 && (i & 1) !== odd) continue;
        w.moving = true; w.vol = s.volume; w.full = false;
        const pos = w.geo.attributes.position as THREE.BufferAttribute, nor = w.geo.attributes.normal as THREE.BufferAttribute;
        const count = this.surface.write(i, up, d, pos.array as Float32Array, nor.array as Float32Array);
        w.geo.setDrawRange(0, count);
        for (const a of [pos, nor]) { a.clearUpdateRanges(); a.addUpdateRange(0, count * 3); a.needsUpdate = true; }
        continue;
      }
      if (w.moving) { w.moving = false; w.vol = -1; w.full = false; }
      if (full && w.full && w.vol >= 0) continue;
      // Skip the rebuild while the surface has moved less than a few centimetres anywhere in the compartment.
      const hx = (b.max.x - b.min.x) / 2, hy = (b.max.y - b.min.y) / 2, hz = (b.max.z - b.min.z) / 2;
      const dx = up.x - w.up.x, dy = up.y - w.up.y, dz = up.z - w.up.z;
      const moved = Math.abs((d - w.d) - dx * (b.min.x + hx) - dy * (b.min.y + hy) - dz * (b.min.z + hz))
        + Math.abs(dx) * hx + Math.abs(dy) * hy + Math.abs(dz) * hz;
      if (w.vol >= 0 && moved < (this.enabled ? 0.02 : 0.05)) continue;
      if (budget-- <= 0) continue;
      this.turn = (i + 1) % n;
      w.vol = s.volume; w.up = { x: up.x, y: up.y, z: up.z }; w.d = d; w.full = full;
      const pos = w.geo.attributes.position as THREE.BufferAttribute, nor = w.geo.attributes.normal as THREE.BufferAttribute;
      let count = 0;
      for (const b of w.prism) count += clipBelow(b, up, d, (pos.array as Float32Array).subarray(count * 3));
      faceNormals(pos.array as Float32Array, nor.array as Float32Array, count);
      w.geo.setDrawRange(0, count);
      for (const a of [pos, nor]) { a.clearUpdateRanges(); a.addUpdateRange(0, count * 3); a.needsUpdate = true; }
    }
    if (!this.enabled) return;
    fl.bulkheads.forEach((_b, k) => {
      const spill = fl.state[k].overtopping || fl.state[k + 1]?.overtopping;
      this.bulkheadLines[k].material = spill ? this.lineMatSpill : this.lineMatOk;
    });
    // Rebuild the markers when the set of breaches (or their size, or the break) changes.
    let key = fl.segOf ? `b${pieces.length}` : 'w';
    for (const o of fl.openings) if (o.kind === 'breach' && o.open && o.area > 0) key += `|${o.id}:${o.area.toFixed(2)}`;
    if (key !== this.breachKey) {
      this.breachKey = key;
      for (const g of this.breachGroups.values()) {
        for (const c of g.children) (c as THREE.Mesh).geometry.dispose();
        g.clear();
      }
      for (const b of fl.openings) {
        if (b.kind !== 'breach' || !b.open || b.area <= 0) continue;
        const m = new THREE.Mesh(new THREE.SphereGeometry(Math.min(3, 0.6 + Math.sqrt(b.area) * 2), 12, 8), this.breachMat);
        m.position.set(b.pos.x, b.pos.y, b.pos.z);
        this.breachGroupOf(pieces[Math.min(fl.segOf?.[b.compartment] ?? 0, pieces.length - 1)].g).add(m);
      }
    }
  }
}

/**
 * A compartment's interior as closed triangle soups (x,y,z per vertex, 3 verts per tri): one, or at the stern one
 * each side of its two steps, so that the water's surface in each can be capped from its middle.
 */
function buildPrism(c: CompartmentGeom, phys: ShipPhysics) {
  // (A hand's breadth inside the frames: level with the plating it showed through in patches from afar.)
  const hull = phys.hull, aft = c.xAft < STERN_POST_X, hbIn = (x: number, y: number) => {
    let h = hull.halfBreadth(x, y);
    // At the stern the least of the form close round, so nothing between two samples stands out through it.
    if (aft) for (const [u, v] of [[-0.45, 0], [0.45, 0], [0, -0.75], [0, -0.35], [0, 0.35], [-0.45, -0.75]]) h = Math.min(h, hull.halfBreadth(x + u, y + v));
    return h - Math.min(0.45, 0.3 * h);
  };
  const R = aft ? 30 : 10, xs0 = c.xAft + 0.05, xs1 = c.xFwd - 0.05;
  let stations = Array.from({ length: 7 }, (_, i) => Math.min(Math.max(c.xAft + ((c.xFwd - c.xAft) * i) / 6, xs0), xs1));
  // Right aft the form turns sharply (the knuckle of the counter, the screw's opening in the deadwood): sections
  // close together there, and one each side of both steps. Straight between six they were a wedge out in the sea.
  const A = APERTURE, openFwd = A.x + A.hx + 0.1, openTop = A.y + A.hy + 0.15;
  if (c.xAft < openFwd) {
    for (let x = xs0; x < Math.min(xs1, openFwd + 4); x += 0.4) stations.push(x);
    for (const x of [STERN_POST_X, openFwd]) if (x > xs0 + 0.01 && x < xs1 - 0.01) stations.push(x - 0.005, x + 0.005);
    stations = stations.sort((a, b) => a - b).filter((x, i, all) => !i || x - all[i - 1] > 0.002);
  }
  const S = stations.length - 1;
  const secs: [number, number, number][][] = [];
  for (const xs of stations) {
    const y0 = Math.max(c.floorY(xs), hull.bottom(xs) + (xs < STERN_POST_X ? 0.12 : 0), xs >= STERN_POST_X && xs < openFwd ? openTop : -Infinity);
    const y1 = Math.max(y0 + 0.01, hull.top(xs));
    const ring: [number, number, number][] = [];
    for (let k = 0; k <= R; k++) { const y = y0 + ((y1 - y0) * k) / R; ring.push([xs, y, hbIn(xs, y)]); }
    for (let k = R; k >= 0; k--) { const y = y0 + ((y1 - y0) * k) / R; ring.push([xs, y, -hbIn(xs, y)]); }
    secs.push(ring);
  }
  const M = secs[0].length;
  const soup = (from: number, to: number) => {
    const tris: number[] = [];
    const P = (p: [number, number, number]) => tris.push(p[0], p[1], p[2]);
    for (let i = from; i < to; i++) {
      for (let k = 0; k < M; k++) {
        const a = secs[i][k], b = secs[i][(k + 1) % M], cc = secs[i + 1][k], d = secs[i + 1][(k + 1) % M];
        P(a); P(cc); P(b); P(b); P(cc); P(d);
      }
    }
    // End caps: level strips from side to side (a fan from the middle spilt out under the counter's overhang).
    for (const ring of [secs[from], secs[to]]) {
      for (let k = 0; k < R; k++) {
        const a = ring[k], b = ring[k + 1], cc = ring[M - 1 - k], d = ring[M - 2 - k];
        P(a); P(b); P(cc); P(cc); P(b); P(d);
      }
    }
    return new Float32Array(tris);
  };
  const out: Float32Array[] = [];
  let from = 0;
  for (let i = 0; i < S; i++) {
    if (stations[i + 1] - stations[i] > 0.011) continue;
    if (i > from) out.push(soup(from, i));
    from = i + 1;
  }
  out.push(soup(from, S));
  return out;
}

/** Flat normals of the first n vertices of a triangle soup. */
function faceNormals(p: Float32Array, out: Float32Array, n: number) {
  for (let i = 0; i < n * 3; i += 9) {
    const ax = p[i + 3] - p[i], ay = p[i + 4] - p[i + 1], az = p[i + 5] - p[i + 2];
    const bx = p[i + 6] - p[i], by = p[i + 7] - p[i + 1], bz = p[i + 8] - p[i + 2];
    const x = ay * bz - az * by, y = az * bx - ax * bz, z = ax * by - ay * bx, l = 1 / (Math.hypot(x, y, z) || 1);
    for (let k = 0; k < 9; k += 3) { out[i + k] = x * l; out[i + k + 1] = y * l; out[i + k + 2] = z * l; }
  }
}

/** Clip a closed triangle soup to the half-space up·p ≤ d and cap the cut. Returns vertex count written. */
function clipBelow(src: Float32Array, up: { x: number; y: number; z: number }, d: number, out: Float32Array): number {
  let o = 0;
  const cut: number[] = [];
  const vx = [0, 0, 0, 0], vy = [0, 0, 0, 0], vz = [0, 0, 0, 0];
  for (let t = 0; t < src.length; t += 9) {
    let m = 0;
    for (let e = 0; e < 3; e++) {
      const i0 = t + e * 3, i1 = t + ((e + 1) % 3) * 3;
      const s0 = up.x * src[i0] + up.y * src[i0 + 1] + up.z * src[i0 + 2] - d;
      const s1 = up.x * src[i1] + up.y * src[i1 + 1] + up.z * src[i1 + 2] - d;
      if (s0 <= 0) { vx[m] = src[i0]; vy[m] = src[i0 + 1]; vz[m] = src[i0 + 2]; m++; }
      if ((s0 <= 0) !== (s1 <= 0)) {
        const f = s0 / (s0 - s1);
        vx[m] = src[i0] + (src[i1] - src[i0]) * f;
        vy[m] = src[i0 + 1] + (src[i1 + 1] - src[i0 + 1]) * f;
        vz[m] = src[i0 + 2] + (src[i1 + 2] - src[i0 + 2]) * f;
        cut.push(vx[m], vy[m], vz[m]);
        m++;
      }
    }
    for (let k = 1; k + 1 < m; k++) {
      if (o + 9 > out.length) return o / 3;
      out[o++] = vx[0]; out[o++] = vy[0]; out[o++] = vz[0];
      out[o++] = vx[k]; out[o++] = vy[k]; out[o++] = vz[k];
      out[o++] = vx[k + 1]; out[o++] = vy[k + 1]; out[o++] = vz[k + 1];
    }
  }
  // Cap: order cut points by angle around their centroid in the plane, then fan.
  const n = cut.length / 3;
  if (n >= 3) {
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < n; i++) { cx += cut[i * 3]; cy += cut[i * 3 + 1]; cz += cut[i * 3 + 2]; }
    cx /= n; cy /= n; cz /= n;
    // In-plane basis
    const ax = Math.abs(up.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 0, z: 1 };
    let ux = ax.y * up.z - ax.z * up.y, uy = ax.z * up.x - ax.x * up.z, uz = ax.x * up.y - ax.y * up.x;
    const ul = Math.hypot(ux, uy, uz); ux /= ul; uy /= ul; uz /= ul;
    const wx = up.y * uz - up.z * uy, wy = up.z * ux - up.x * uz, wz = up.x * uy - up.y * ux;
    const idx = [...Array(n).keys()].map((i) => {
      const px = cut[i * 3] - cx, py = cut[i * 3 + 1] - cy, pz = cut[i * 3 + 2] - cz;
      return { i, a: Math.atan2(px * wx + py * wy + pz * wz, px * ux + py * uy + pz * uz) };
    }).sort((a, b) => a.a - b.a);
    for (let k = 0; k < idx.length; k++) {
      if (o + 9 > out.length) break;
      const a = idx[k].i, b = idx[(k + 1) % idx.length].i;
      out[o++] = cx; out[o++] = cy; out[o++] = cz;
      out[o++] = cut[a * 3]; out[o++] = cut[a * 3 + 1]; out[o++] = cut[a * 3 + 2];
      out[o++] = cut[b * 3]; out[o++] = cut[b * 3 + 1]; out[o++] = cut[b * 3 + 2];
    }
  }
  return o / 3;
}
