import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { IceShape } from '../sim/IceShape';
import { MAX_MINES, type Berg, type ObstacleSpec, type Obstacles } from '../sim/Obstacles';
import type { Ground } from '../world/Terrain';

/* eslint-disable @typescript-eslint/no-explicit-any */
const { abs, cameraPosition, float, fract, length, mix, mx_noise_float, normalLocal, normalize, positionGeometry, positionWorld, pow, dot, clamp, sin, smoothstep, transformNormalToView, uniform, vec3 } = TSL as any;

interface Node { mesh: THREE.Mesh; a: Pose; b: Pose; cuts: number }
interface Pose { t: number; x: number; y: number; z: number; yaw: number }

/** Draws the icebergs and mines of sim/Obstacles, and a ghost of one about to be put down. */
export class ObstacleView {
  readonly group = new THREE.Group();
  private nodes = new Map<string, Node>();
  private geos = new Map<string, THREE.BufferGeometry>();
  private readonly ice = new THREE.MeshStandardNodeMaterial({ roughness: 0.5, metalness: 0 });
  private readonly glow = uniform(new THREE.Vector3(0.2, 0.3, 0.4));
  /** Starlight on the ice: on a black night it is the one pale thing on the sea. */
  private readonly star = uniform(0);
  private readonly mines: THREE.InstancedMesh;
  private readonly chains: THREE.InstancedMesh;
  private readonly ghostMat = new THREE.MeshBasicMaterial({ color: 0x46b4f5, transparent: true, opacity: 0.55, depthWrite: false });
  private readonly ghost = new THREE.Mesh(new THREE.BufferGeometry(), this.ghostMat);
  private readonly mineGeo: THREE.BufferGeometry;
  private warm: THREE.Mesh | null;
  private readonly m = new THREE.Matrix4(); private readonly q = new THREE.Quaternion(); private readonly p = new THREE.Vector3(); private readonly s = new THREE.Vector3(); private readonly e = new THREE.Euler();

  constructor(private obs: Obstacles, private ground: Ground, private wave: (x: number, z: number, t: number) => number) {
    this.group.name = 'obstacles';
    this.paintIce();
    // A moored contact mine: a steel ball with lead horns, on a wire to the bottom.
    const parts: THREE.BufferGeometry[] = [new THREE.SphereGeometry(0.6, 20, 14)];
    const horn = (y: number, n: number, off: number) => {
      for (let i = 0; i < n; i++) {
        const a = ((i + off) / n) * Math.PI * 2, r = Math.sqrt(1 - y * y), d = new THREE.Vector3(r * Math.cos(a), y, r * Math.sin(a));
        const g = new THREE.CylinderGeometry(0.045, 0.06, 0.26, 7);
        g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d)).translate(d.x * 0.7, d.y * 0.7, d.z * 0.7);
        parts.push(g);
      }
    };
    horn(0.8, 3, 0); horn(0.3, 5, 0.3); horn(-0.35, 4, 0.5);
    parts.push(new THREE.TorusGeometry(0.605, 0.03, 6, 28).rotateX(Math.PI / 2), new THREE.CylinderGeometry(0.14, 0.2, 0.3, 10).translate(0, -0.68, 0));
    this.mineGeo = mergeGeometries(parts)!;
    this.mines = new THREE.InstancedMesh(this.mineGeo, new THREE.MeshStandardMaterial({ color: 0x1d1c1a, roughness: 0.6, metalness: 0.45 }), MAX_MINES + 1);
    this.chains = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.035, 0.035, 1, 5, 1, true).translate(0, -0.5, 0), new THREE.MeshStandardMaterial({ color: 0x2a2620, roughness: 0.8 }), MAX_MINES + 1);
    const none = new THREE.Matrix4().makeScale(0, 0, 0);
    for (const i of [this.mines, this.chains]) { i.frustumCulled = false; i.setMatrixAt(0, none); i.count = 1; this.group.add(i); }
    this.mines.castShadow = true;
    this.ghost.visible = false;
    this.ghost.renderOrder = 5;
    this.group.add(this.ghost);
    // Its shaders are built behind the loading screen.
    this.warm = new THREE.Mesh(this.geometry('dome', 1), this.ice);
    this.warm.scale.setScalar(0.5);
    this.warm.castShadow = this.warm.receiveShadow = true;
    this.warm.frustumCulled = false;
    this.group.add(this.warm);
    for (let i = 0; i < IceShape.LUMPS; i++) { const l = IceShape.lump(i); this.geometry(l.ice, l.seed, l.shelf); }
  }

  private paintIce() {
    const P: any = positionGeometry, W: any = positionWorld, y = W.y, n: any = normalize(normalLocal), dist = length(cameraPosition.sub(W));
    const near = smoothstep(500, 60, dist);
    const a = mx_noise_float(P.mul(5)), b = mx_noise_float(P.mul(vec3(13, 22, 13))), c = mx_noise_float(P.mul(47));
    // Layers of old snowfall, tilted as the berg has rolled since; veins of clear blue ice.
    const lay = sin(P.y.mul(60).add(P.x.mul(14)).add(a.mul(5))).mul(0.5).add(0.5);
    const vein = smoothstep(0.035, 0.0, abs(fract(P.y.mul(0.9).add(P.z.mul(1.3)).add(a.mul(0.35))).sub(0.5)));
    const snow = smoothstep(0.35, 0.75, n.y.add(b.mul(0.2)));
    let col: any = mix(vec3(0.24, 0.4, 0.5), vec3(0.5, 0.6, 0.66), lay.mul(0.5).add(a.mul(0.5)).add(0.3));
    col = mix(col, vec3(0.1, 0.3, 0.44), vein.mul(0.75));
    col = mix(col, vec3(0.7, 0.73, 0.77), snow);
    // Washed smooth and green-blue at the water line and below.
    const wet = smoothstep(1.6, -0.4, y.add(b.mul(0.8)));
    col = mix(col, vec3(0.12, 0.34, 0.4).mul(b.mul(0.25).add(0.9)), wet.mul(0.85));
    const m = this.ice;
    m.colorNode = col.mul(c.mul(0.07).mul(near).add(0.97));
    m.roughnessNode = mix(mix(float(0.5), float(0.92), snow), float(0.22), wet);
    const g = vec3(mx_noise_float(P.mul(21)), mx_noise_float(P.mul(21).add(7.7)), mx_noise_float(P.mul(21).add(19.1))).mul(0.24).add(vec3(c, b, c.negate()).mul(near).mul(0.14));
    const N = normalize(n.add(g));
    m.normalNode = transformNormalToView((TSL as any).transformDirection(N, (TSL as any).modelWorldMatrix).normalize());
    // Light that has been through it.
    const V = normalize(cameraPosition.sub(W)), rim = pow(float(1).sub(clamp(abs(dot((TSL as any).normalWorld, V)), 0, 1)), 2);
    m.emissiveNode = col.mul(this.star.mul(smoothstep(-1.5, 0.5, y))).add(vec3(0.16, 0.42, 0.55).mul(this.glow).mul(rim.mul(0.35).add(wet.mul(0.25)).add(vein.mul(0.2)).add(0.03)).mul(0.6).mul(float(1).sub(snow.mul(0.8))));
  }

  private geometry(kind: IceShape['kind'], seed: number, shelf?: number): THREE.BufferGeometry {
    const key = `${kind}${seed}|${shelf}`;
    let g = this.geos.get(key);
    if (g) return g;
    const s = IceShape.get(kind, seed, shelf);
    g = (seed > 9000 ? this.small : this.ball).clone();
    this.form(g, s);
    this.geos.set(key, g);
    return g;
  }
  /** One ball for all of them: its points share their triangles, so a cut in the ice is soon redrawn. */
  private readonly ball = ObstacleView.sphere(48);
  private readonly small = ObstacleView.sphere(24);
  private static sphere(detail: number) { const b = new THREE.IcosahedronGeometry(1, detail); b.deleteAttribute('uv'); b.deleteAttribute('normal'); const m = mergeVertices(b, 1e-5); m.setAttribute('normal', m.attributes.position.clone()); return m; }
  private form(g: THREE.BufferGeometry, s: IceShape, again = false) {
    const p = g.attributes.position as THREE.BufferAttribute, from = (p.count === this.ball.attributes.position.count ? this.ball : this.small).attributes.position as THREE.BufferAttribute, nor = g.attributes.normal as THREE.BufferAttribute, n = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < p.count; i++) {
      const x = from.getX(i), y = from.getY(i), z = from.getZ(i), r = s.radius(x, y, z);
      if (again && Math.abs(Math.hypot(p.getX(i), p.getY(i), p.getZ(i)) - r) < 1e-4) continue;
      p.setXYZ(i, x * r, y * r, z * r);
      s.normal(x * r, y * r, z * r, n);
      nor.setXYZ(i, n.x, n.y, n.z);
    }
    p.needsUpdate = nor.needsUpdate = true;
    if (!again) g.computeBoundingSphere();
  }

  /** A state has come from the physics (sim time t). */
  snapshot(t: number) {
    const here = new Set<string>();
    for (const b of this.obs.bergs) {
      here.add(b.spec.id);
      let n = this.nodes.get(b.spec.id);
      if (!n || n.mesh.userData.berg !== b) {
        if (n) this.drop(n);
        const mesh = new THREE.Mesh(this.geometry(b.spec.ice, b.spec.seed, b.spec.shelf), this.ice);
        mesh.castShadow = mesh.receiveShadow = true;
        mesh.scale.setScalar(b.size);
        mesh.userData.berg = b;
        this.group.add(mesh);
        const a = { t, x: b.x, y: b.y, z: b.z, yaw: b.yaw };
        this.nodes.set(b.spec.id, (n = { mesh, a, b: { ...a }, cuts: 0 }));
      }
      if (b.cuts && n.cuts !== b.cuts) {
        if (!n.cuts) n.mesh.geometry = n.mesh.geometry.clone();
        n.cuts = b.cuts;
        this.form(n.mesh.geometry, b.shape, true);
      }
      if (t <= n.b.t) { if (t < n.b.t) n.a = { ...n.b, t }; Object.assign(n.b, { t, x: b.x, y: b.y, z: b.z, yaw: b.yaw }); continue; }
      const o = n.a; n.a = n.b; n.b = o;
      o.t = t; o.x = b.x; o.y = b.y; o.z = b.z; o.yaw = b.yaw;
    }
    for (const [id, n] of this.nodes) if (!here.has(id)) { this.drop(n); this.nodes.delete(id); }
    if (this.geos.size > 90) for (const [k, g] of this.geos) if (!/900\d\|/.test(k) && ![...this.nodes.values()].some((n) => n.mesh.geometry === g) && g !== this.warm?.geometry && g !== this.ghost.geometry) { g.dispose(); this.geos.delete(k); }
  }

  private drop(n: Node) { n.mesh.removeFromParent(); if (n.cuts) n.mesh.geometry.dispose(); }
  shiftOrigin(dx: number, dz: number) { for (const n of this.nodes.values()) for (const p of [n.a, n.b]) { p.x -= dx; p.z -= dz; } this.mineKey = ''; }

  private mineKey = '';
  update(t: number, sky: THREE.Color, skyI: number, sun: THREE.Color, sunI: number, below: boolean, night = 0) {
    this.star.value = 0.06 * night;
    if (this.warm) { this.warm.removeFromParent(); this.warm = null; }
    this.glow.value.set(sky.r * skyI + 0.35 * sun.r * sunI, sky.g * skyI + 0.35 * sun.g * sunI, sky.b * skyI + 0.35 * sun.b * sunI);
    for (const n of this.nodes.values()) {
      const { a, b } = n, k = b.t > a.t ? THREE.MathUtils.clamp((t - a.t) / (b.t - a.t), 0, 1) : 1, R = n.mesh.scale.x, o = n.mesh;
      o.position.set(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, a.z + (b.z - a.z) * k);
      // Small ones ride the waves.
      const ride = Math.exp(-R / 14);
      let lean = 0, roll = 0;
      if (ride > 0.02) {
        const x = o.position.x, z = o.position.z, h = this.wave(x, z, t);
        o.position.y += h * ride;
        lean = Math.atan((this.wave(x, z + R, t) - h) / R) * ride; roll = -Math.atan((this.wave(x + R, z, t) - h) / R) * ride;
      }
      o.quaternion.setFromEuler(this.e.set(lean, a.yaw + (b.yaw - a.yaw) * k, roll));
    }
    // Mines hang still on their wires (those near the surface sway).
    const ms = this.obs.mines, key = `${this.obs.version}|${ms.length}|${this.ground.version}`, sway = ms.some((m) => m.spec.depth < 4);
    if (key !== this.mineKey || sway) {
      this.mineKey = key;
      ms.forEach((m, i) => {
        const w = m.spec.depth < 4 ? this.wave(m.x, m.z, t) * 0.8 : 0, bed = this.ground.at(m.x, m.z);
        this.q.setFromEuler(this.e.set(0.12 * Math.sin(t * 0.7 + i), i * 2.4, 0.12 * Math.sin(t * 0.57 + i * 3)));
        this.mines.setMatrixAt(i, this.m.compose(this.p.set(m.x, m.y + w, m.z), this.q, this.s.setScalar(1)));
        this.chains.setMatrixAt(i, this.m.compose(this.p.set(m.x, m.y + w - 0.8, m.z), this.q.identity(), this.s.set(1, Math.max(0.1, m.y + w - 0.8 - bed), 1)));
      });
      if (!ms.length) { this.m.makeScale(0, 0, 0); this.mines.setMatrixAt(0, this.m); this.chains.setMatrixAt(0, this.m); }
      this.mines.count = this.chains.count = Math.max(1, ms.length);
      this.mines.instanceMatrix.needsUpdate = this.chains.instanceMatrix.needsUpdate = true;
    }
    this.chains.visible = below || ms.length > 0;
  }

  /** Show where one would go (world position), or nothing. `ok`: it can go there. */
  preview(s: ObstacleSpec | null, x = 0, z = 0, ok = true) {
    this.ghost.visible = !!s;
    if (!s) return;
    this.ghostMat.color.set(ok ? 0x46b4f5 : 0xff5a40);
    if (s.kind === 'berg') {
      const sh = IceShape.get(s.ice, s.seed, s.shelf), k = sh.scale(s.height);
      this.ghost.geometry = this.geometry(s.ice, s.seed, s.shelf);
      this.ghost.scale.setScalar(k);
      this.ghost.position.set(x, sh.middle * k, z);
      this.ghost.rotation.set(0, s.yaw, 0);
    } else {
      this.ghost.geometry = this.mineGeo;
      this.ghost.scale.setScalar(3);
      this.ghost.position.set(x, 1.5, z);
    }
  }

  /** The berg or mine a ray meets first. */
  pick(ray: THREE.Ray, far: number): { id: string; berg: Berg | null; dist: number; at: THREE.Vector3; normal: THREE.Vector3 } | null {
    let best: ReturnType<ObstacleView['pick']> = null;
    for (const b of this.obs.bergs) {
      const R = b.shape.reach * b.size, c = this.p.set(b.x, b.y, b.z), hit = ray.intersectSphere(new THREE.Sphere(c.clone(), R), new THREE.Vector3());
      if (!hit) continue;
      // Along the ray until inside, then back to the surface.
      let d = ray.origin.distanceTo(c) < R ? 0 : hit.distanceTo(ray.origin);
      const end = d + 2 * R, at = new THREE.Vector3();
      for (; d < end; ) {
        const out = -this.obs.depthIn(b, ray.at(d, at));
        if (out < 0.02 * R) break;
        d += Math.max(0.015 * R, 0.45 * out);
      }
      if (d >= end || d >= (best?.dist ?? far)) continue;
      const n = this.obs.normalAt(b, at, { x: 0, y: 0, z: 0 });
      best = { id: b.spec.id, berg: b, dist: d, at, normal: new THREE.Vector3(n.x, n.y, n.z) };
    }
    for (const m of this.obs.mines) {
      const d0 = this.p.set(m.x, m.y, m.z).distanceTo(ray.origin), hit = ray.intersectSphere(new THREE.Sphere(this.p.clone(), 0.75 + 0.006 * d0), new THREE.Vector3());
      const d = hit ? hit.distanceTo(ray.origin) : Infinity;
      if (hit && d < (best?.dist ?? far)) best = { id: m.spec.id, berg: null, dist: d, at: hit, normal: hit.clone().sub(this.p).normalize() };
    }
    return best;
  }
}
