import * as THREE from 'three/webgpu';
import type { PieceRef } from './FunnelFall';
import { rotateInv, v3 } from '../core/math';
import type { ShipPhysics } from '../ship/ShipPhysics';
import type { CompartmentGeom } from '../sim/Compartments';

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
  private water: { mesh: THREE.Mesh; prism: Float32Array; geo: THREE.BufferGeometry; root: THREE.Object3D | null; vol: number; up: string }[] = [];
  /** Floodwater is always drawn (seen through holes, open decks and the break); one root per hull piece. */
  private waterRoots = new Map<THREE.Object3D, THREE.Group>();
  private waterMat = new THREE.MeshStandardMaterial({ color: 0x0b2c3a, transparent: true, opacity: 0.93, roughness: 0.15, side: THREE.DoubleSide });
  /** X-ray floodwater: bright and translucent. */
  private waterMatCut = new THREE.MeshStandardMaterial({ color: 0x2a8bd0, transparent: true, opacity: 0.55, depthWrite: false, roughness: 0.15, side: THREE.DoubleSide });
  /** Breach markers, one group per hull piece. */
  private breachGroups = new Map<THREE.Object3D, THREE.Group>();
  private breachKey = '';
  private breachMat = new THREE.MeshBasicMaterial({ color: 0xff2a1a });
  private lineMatOk = new THREE.LineBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.9 });
  private lineMatSpill = new THREE.LineBasicMaterial({ color: 0xff3b2f });

  /**
   * @param pieces the hull pieces now (bow first), to hang each compartment's water on
   * @param allGroups every piece group there is (shown or not), for the material swap
   */
  constructor(private phys: ShipPhysics, group: THREE.Group, private pieces: () => PieceRef[], private allGroups: () => THREE.Object3D[]) {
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
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(prism.length * 3 + 600 * 3), 3).setUsage(THREE.DynamicDrawUsage));
      geo.setDrawRange(0, 0);
      const mesh = new THREE.Mesh(geo, waterMat);
      mesh.frustumCulled = false;
      mesh.renderOrder = 2;
      this.water.push({ mesh, prism, geo, root: null, vol: -1, up: '' });
      this.waterRootOf(group).add(mesh);
    }
    this.root.visible = false;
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
   * Compile the cutaway's materials ahead of time, so the first switch is instant too. The cutaway
   * is switched on and off within one call: the renderer gathers the scene synchronously at the
   * start of compileAsync (so it sees the real meshes, in their clipping groups and lighting), and
   * no frame is drawn in between. Call once the scene is lit (environment map in place).
   */
  async warmUp(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera) {
    if (this.enabled) return;
    let pending: Promise<void>;
    this.setEnabled(true);
    try { pending = renderer.compileAsync(scene, camera); } finally { this.setEnabled(false); }
    await pending;
  }

  /** Rebuild water bodies from the current physics state (ship frame, so it follows the interpolated group). */
  update() {
    const phys = this.phys;
    const fl = phys.flooding;
    const ups = phys.segments.map((sg) => rotateInv(sg.body.rotation(), v3(0, 1, 0)));
    const pieces = this.pieces();
    fl.state.forEach((s, i) => {
      const w = this.water[i];
      const seg = Math.min(fl.segOf?.[i] ?? 0, phys.segments.length - 1, pieces.length - 1);
      const root = this.waterRootOf(pieces[seg].g);
      if (root !== w.root) { root.add(w.mesh); w.root = root; w.vol = -1; }
      if (s.volume < 0.5) { if (w.vol !== 0) { w.geo.setDrawRange(0, 0); w.vol = 0; } return; }
      const up = ups[seg], originY = phys.segments[seg].body.translation().y;
      // Skip the rebuild while neither the water nor the attitude has changed noticeably.
      const key = `${up.x.toFixed(3)},${up.y.toFixed(3)},${up.z.toFixed(3)},${originY.toFixed(2)}`;
      if (Math.abs(s.volume - w.vol) < 0.002 * s.volume + 0.05 && key === w.up) return;
      w.vol = s.volume; w.up = key;
      // Plane in ship frame: up·p + originY = level  ⇔  up·p = level - originY
      const n = clipBelow(w.prism, up, s.sol.level - originY, w.geo.attributes.position.array as Float32Array);
      w.geo.setDrawRange(0, n);
      w.geo.attributes.position.needsUpdate = true;
      w.geo.computeVertexNormals();
    });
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
        const m = new THREE.Mesh(new THREE.SphereGeometry(0.6 + Math.sqrt(b.area) * 2, 12, 8), this.breachMat);
        m.position.set(b.pos.x, b.pos.y, b.pos.z);
        this.breachGroupOf(pieces[Math.min(fl.segOf?.[b.compartment] ?? 0, pieces.length - 1)].g).add(m);
      }
    }
  }
}

/** Closed triangle soup (x,y,z per vertex, 3 verts per tri) approximating a compartment's interior. */
function buildPrism(c: CompartmentGeom, phys: ShipPhysics): Float32Array {
  const hull = phys.hull;
  const S = 6, R = 10;
  const secs: [number, number, number][][] = [];
  for (let i = 0; i <= S; i++) {
    const x = c.xAft + ((c.xFwd - c.xAft) * i) / S;
    const xs = Math.min(Math.max(x, c.xAft + 0.05), c.xFwd - 0.05);
    const y0 = c.floorY(xs), y1 = Math.max(y0 + 0.01, hull.top(xs));
    const ring: [number, number, number][] = [];
    for (let k = 0; k <= R; k++) { const y = y0 + ((y1 - y0) * k) / R; ring.push([xs, y, hull.halfBreadth(xs, y)]); }
    for (let k = R; k >= 0; k--) { const y = y0 + ((y1 - y0) * k) / R; ring.push([xs, y, -hull.halfBreadth(xs, y)]); }
    secs.push(ring);
  }
  const tris: number[] = [];
  const P = (p: [number, number, number]) => tris.push(p[0], p[1], p[2]);
  const M = secs[0].length;
  for (let i = 0; i < S; i++) {
    for (let k = 0; k < M; k++) {
      const a = secs[i][k], b = secs[i][(k + 1) % M], cc = secs[i + 1][k], d = secs[i + 1][(k + 1) % M];
      P(a); P(cc); P(b); P(b); P(cc); P(d);
    }
  }
  // End caps (fan from centre)
  for (const ring of [secs[0], secs[S]]) {
    let cx = 0, cy = 0, cz = 0;
    for (const p of ring) { cx += p[0]; cy += p[1]; cz += p[2]; }
    const ctr: [number, number, number] = [cx / M, cy / M, cz / M];
    for (let k = 0; k < M; k++) { P(ctr); P(ring[k]); P(ring[(k + 1) % M]); }
  }
  return new Float32Array(tris);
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
