import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { portMaterial, portTown } from './PortTown';
import { rng } from '../core/math';
import { CELL, TILE, type Ground, type Terrain } from '../world/Terrain';

/* eslint-disable @typescript-eslint/no-explicit-any */
const { abs, cameraPosition, clamp, float, length, mix, normalLocal, normalize, positionWorld, smoothstep, texture, transformNormalToView, uniform, vec2, vec3, pow, max } = TSL as any;

/** Largest tile: CELL · TILE · 2^LEVELS m on a side. Nothing is drawn further off than FAR. */
const LEVELS = 6, FAR = 15000;
const N = TILE + 1, SIDE = CELL * TILE;
/** Seen from above the water, ground deeper than this does not show (m). */
const SEEN_DEPTH = 70;
const KEEP = 420;
/** The tallest fir (m). */
const TREE_TOP = 16;
const TREES = 14000, ROCKS = 900, TREE_RANGE = 3600, ROCK_RANGE = 300;

interface Tile { level: number; i: number; j: number; mesh: THREE.Mesh; used: number; lo: number; hi: number }

/**
 * Draws the ground of world/Terrain: square tiles of 32 × 32 cells, finest (10 m, the very triangles the hull rests
 * on) about the camera and twice as coarse each step out. Tiles are made a few milliseconds at a time, and a tile
 * gives way to its four finer ones only once they are all there, so the ground never opens up. Under water only
 * what the visibility reaches is drawn; from above, only land and shallows. Boulders lie on the sea floor near the
 * camera, and firs grow on the land.
 */
export class TerrainView {
  readonly group = new THREE.Group();
  readonly material: THREE.MeshStandardNodeMaterial;
  private tiles = new Map<string, Tile>();
  private want: { level: number; i: number; j: number; d: number }[] = [];
  private version = -1;
  private readonly towns = new Map<number, THREE.Mesh>();
  private readonly masonry: ReturnType<typeof portMaterial>;
  /** Frames left in which more time goes into making ground: it is new. */
  private hurry = 0;
  private tick = 0;
  private readonly index: THREE.BufferAttribute;
  private readonly uOrigin: any;
  private readonly uTime: any;
  private readonly uSun: any;
  private readonly uSnow: any;
  /** As far as ground is drawn (m): what stands on it is drawn no further. */
  private readonly uReach: any;
  private readonly rocks: THREE.InstancedMesh;
  private readonly trees: THREE.InstancedMesh;
  private rockAt = new THREE.Vector2(1e9, 0);
  private treeAt = new THREE.Vector2(1e9, 0);
  private planting: Generator<void> | null = null;
  private readonly m = new THREE.Matrix4(); private readonly q = new THREE.Quaternion(); private readonly p = new THREE.Vector3(); private readonly s = new THREE.Vector3(); private readonly e = new THREE.Euler();

  /** The shape its tiles were made of. */
  private made: Terrain | null = null;
  /** A town in sight is still to be made. */
  private townDue = false;

  /** @param like a view to share materials with: what is compiled for the one then serves for both */
  constructor(private ground: Ground, like?: TerrainView) {
    this.material = like?.material ?? new THREE.MeshStandardNodeMaterial({ roughness: 0.95, metalness: 0 });
    this.masonry = like?.masonry ?? portMaterial();
    this.uOrigin = like?.uOrigin ?? uniform(new THREE.Vector2());
    this.uTime = like?.uTime ?? uniform(0);
    this.uSun = like?.uSun ?? uniform(0);
    this.uSnow = like?.uSnow ?? uniform(200);
    this.uReach = like?.uReach ?? uniform(1e9);
    // (The sky takes no fog: a tree or a town beyond the last of the ground stood out against it, pale, on nothing.)
    const onGround = length(cameraPosition.sub(positionWorld)).lessThan(this.uReach);
    if (!like) this.masonry.maskNode = onGround;
    this.group.name = 'terrain';
    // Every tile has the same triangles: the grid, and a skirt hanging from its edge over the steps between levels.
    const idx: number[] = [];
    for (let b = 0; b < TILE; b++) for (let a = 0; a < TILE; a++) {
      const o = b * N + a;
      idx.push(o, o + N, o + 1, o + 1, o + N, o + N + 1);
    }
    const ring: number[] = [];
    for (let a = 0; a < TILE; a++) ring.push(a);
    for (let b = 0; b < TILE; b++) ring.push(b * N + TILE);
    for (let a = TILE; a > 0; a--) ring.push(TILE * N + a);
    for (let b = TILE; b > 0; b--) ring.push(b * N);
    ring.forEach((v, k) => {
      const w = ring[(k + 1) % ring.length], a = N * N + k, b = N * N + ((k + 1) % ring.length);
      idx.push(v, w, a, w, b, a);
    });
    this.ring = ring;
    this.index = new THREE.BufferAttribute(new Uint16Array(idx), 1);
    if (!like) this.paint();

    const rock = new THREE.IcosahedronGeometry(1, 1), rp = rock.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < rp.count; i++) {
      const x = rp.getX(i), y = rp.getY(i), z = rp.getZ(i), k = 0.8 + 0.24 * Math.sin(x * 5 + y * 3) * Math.cos(z * 4 - y * 2) + 0.12 * Math.sin(9 * x - 7 * z);
      rp.setXYZ(i, x * k, y * k * 0.75, z * k);
    }
    rock.computeVertexNormals();
    this.rocks = new THREE.InstancedMesh(rock, this.material, ROCKS);
    const tree = new THREE.BufferGeometry(), v: number[] = [];
    for (const [y0, y1, r] of [[0.08, 0.62, 0.23], [0.4, 1, 0.16]]) for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2, b = ((i + 1) / 6) * Math.PI * 2;
      v.push(Math.cos(b) * r, y0, Math.sin(b) * r, Math.cos(a) * r, y0, Math.sin(a) * r, 0, y1, 0);
    }
    tree.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    tree.computeVertexNormals();
    let fir = like?.trees.material as THREE.MeshStandardNodeMaterial | undefined;
    if (!fir) {
      fir = new THREE.MeshStandardNodeMaterial({ roughness: 1, metalness: 0 });
      fir.maskNode = onGround;
      fir.colorNode = mix(vec3(0.018, 0.035, 0.014), vec3(0.05, 0.075, 0.03), (TSL as any).positionGeometry.y);
    }
    this.trees = new THREE.InstancedMesh(tree, fir, TREES);
    const none = new THREE.Matrix4().makeScale(0, 0, 0);
    for (const i of [this.rocks, this.trees]) { i.frustumCulled = false; i.receiveShadow = true; i.setMatrixAt(0, none); i.count = 1; this.group.add(i); }
  }
  private readonly ring: number[];

  private paint() {
    const tex = noiseMap(), P: any = positionWorld, at = vec2(P.x, P.z).add(this.uOrigin), n: any = normalize(normalLocal), y = P.y;
    const dist = length(cameraPosition.sub(P));
    const steep = float(1).sub(n.y);
    // The picture lies flat on level ground and hangs down a cliff.
    const onto = (size: number) => mix(texture(tex, at.div(size)), texture(tex, vec2(at.x.add(at.y), y.mul(1.4)).div(size)), smoothstep(0.35, 0.6, steep));
    const big = texture(tex, at.div(611)), mid = onto(83), fine = onto(11.7), near = smoothstep(260, 20, dist), k = smoothstep(1600, 250, dist);
    const g = big.z.mul(0.5).add(mid.z.mul(0.35)).add(fine.z.mul(0.15).mul(near)).add(float(0.075).mul(float(1).sub(near)));
    const rockiness = smoothstep(0.1, 0.24, steep.add(g.sub(0.5).mul(0.25)));
    // Sea floor: pale sand in the shallows, grey-brown ooze deep down, dark rock where it is steep.
    const sand = vec3(0.4, 0.33, 0.21), ooze = vec3(0.105, 0.092, 0.066), weed = vec3(0.05, 0.06, 0.02);
    const shallow = smoothstep(-75, -4, y);
    const drifts = smoothstep(0.36, 0.64, big.z.mul(0.45).add(mid.z.mul(0.55)));
    let floor: any = mix(ooze, sand, shallow).mul(g.mul(0.9).add(0.55)).mul(mix(vec3(0.5, 0.5, 0.53), vec3(1.3, 1.22, 1.08), drifts));
    floor = mix(floor, weed, smoothstep(0.52, 0.66, big.z.add(mid.z.mul(0.3)).sub(0.12)).mul(smoothstep(-45, -14, y)).mul(smoothstep(-2, -6, y)).mul(0.8));
    const bedrock = mix(vec3(0.022, 0.021, 0.02), vec3(0.085, 0.078, 0.066), mid.z.mul(0.6).add(fine.z.mul(0.4)));
    floor = mix(floor, bedrock, rockiness);
    // Land: beach, turf and heath, scree and cliff, old snow on the tops.
    const turf = mix(vec3(0.075, 0.1, 0.028), vec3(0.15, 0.125, 0.05), smoothstep(0.4, 0.62, big.z.mul(0.6).add(mid.z.mul(0.4))));
    const crag = mix(vec3(0.1, 0.095, 0.088), vec3(0.27, 0.255, 0.235), mid.z.mul(0.55).add(fine.z.mul(0.45)));
    let land: any = mix(sand.mul(1.05), turf.mul(g.mul(0.8).add(0.6)), smoothstep(2.2, 6, y.add(mid.z.mul(3)).sub(1)));
    land = mix(land, crag, rockiness);
    land = mix(land, vec3(0.75, 0.78, 0.82), smoothstep(0, 18, y.sub(this.uSnow).add(mid.z.sub(0.5).mul(70))).mul(smoothstep(0.4, 0.2, steep)));
    // Wet, and darker, as far up as the waves reach.
    const c = mix(floor, land, smoothstep(-0.6, 0.4, y)).mul(mix(1, 0.6, smoothstep(1.6, 0.4, y).mul(smoothstep(-3, 0, y))));
    // Sunlight drawn into bright lines by the waves above.
    const t = this.uTime, web = texture(tex, at.div(19).add(vec2(t.mul(0.013), t.mul(0.009)))).w.mul(texture(tex, at.div(23).sub(vec2(t.mul(0.011), t.mul(0.014)))).w);
    const caustic = pow(web, 2).mul(5).mul(smoothstep(-34, -3, y)).mul(smoothstep(0, -1.2, y)).mul(this.uSun).mul(smoothstep(300, 60, dist));
    const m = this.material;
    m.colorNode = c.mul(caustic.add(1));
    const d2 = (q: any, a: any) => q.xy.sub(0.5).mul(a);
    const bump = d2(mid, float(1.9).mul(k)).add(d2(fine, near.mul(1.9))).mul(clamp(rockiness.add(0.35), 0, 1));
    m.normalNode = transformNormalToView(normalize(vec3(n.x.sub(bump.x), n.y, n.z.sub(bump.y))));
    m.roughnessNode = mix(float(0.97), float(0.5), smoothstep(1.2, 0.2, abs(y.sub(0.2))).mul(max(this.uSun, 0.2)));
  }

  /** Whether its tiles are those of this ground as it now is, where it now is. */
  draws(g: Ground): boolean {
    if (!this.made) return false;
    if (g === this.ground && this.version === g.version) return true;
    const a = this.made, b = g.terrain, o = this.ground.origin;
    return a.depth === b.depth && Math.abs(o.x - g.origin.x) < 1 && Math.abs(o.z - g.origin.z) < 1 && JSON.stringify(a.s) === JSON.stringify(b.s);
  }
  /** Go on with the tiles there are, as those of `g` (see draws). */
  take(g: Ground) { this.ground = g; this.version = g.version; }
  /** Start on other ground. */
  begin(g: Ground) {
    this.ground = g;
    this.version = -1;
    this.trees.count = this.rocks.count = 0;
  }
  /** Nothing that shows from where it was last updated is still to be made. */
  get ready(): boolean { return !!this.made && !this.want.length && !this.planting && !this.townDue; }
  /** Its snow line: the uniform is both views'. */
  lead() { if (this.made) this.uSnow.value = Math.max(95, 0.85 * this.made.s.landHeight); }
  /** Left as it stands, but where the floating origin now puts it. */
  hold() {
    const { x, z } = this.ground.origin;
    if (this.group.position.x === -x && this.group.position.z === -z) return;
    this.group.position.set(-x, 0, -z);
    this.group.updateMatrixWorld();
  }

  private lastView = new THREE.Vector3();
  private lastRange = -1;
  private lastBelow = false;
  shiftOrigin() { this.lastRange = -1; this.rockAt.set(1e9, 0); this.treeAt.set(1e9, 0); this.planting = null; }

  private key(l: number, i: number, j: number) { return `${l}|${i}|${j}`; }

  private build(level: number, i: number, j: number) {
    const st = 2 ** level, w = CELL * st, g = this.ground, n2 = N + 2, h = new Float32Array(n2 * n2), T = g.terrain;
    const a0 = i * TILE * st, b0 = j * TILE * st;
    for (let b = -1; b <= N; b++) for (let a = -1; a <= N; a++) {
      const ga = a0 + a * st, gb = b0 + b * st;
      h[(b + 1) * n2 + a + 1] = level === 0 ? g.node(ga, gb) : T.height(ga * CELL, gb * CELL);
    }
    const pos = new Float32Array((N * N + this.ring.length) * 3), nor = new Float32Array(pos.length);
    let lo = 1e9, hi = -1e9;
    for (let b = 0; b < N; b++) for (let a = 0; a < N; a++) {
      const o = (b + 1) * n2 + a + 1, k = (b * N + a) * 3, y = h[o];
      pos[k] = a * w; pos[k + 1] = y; pos[k + 2] = b * w;
      const sx = (h[o + 1] - h[o - 1]) / (2 * w), sz = (h[o + n2] - h[o - n2]) / (2 * w), l = Math.hypot(sx, 1, sz);
      nor[k] = -sx / l; nor[k + 1] = 1 / l; nor[k + 2] = -sz / l;
      if (y < lo) lo = y;
      if (y > hi) hi = y;
    }
    this.ring.forEach((v, q) => {
      const k = (N * N + q) * 3;
      pos[k] = pos[v * 3]; pos[k + 1] = pos[v * 3 + 1] - 1.2 * w; pos[k + 2] = pos[v * 3 + 2];
      nor[k] = nor[v * 3]; nor[k + 1] = nor[v * 3 + 1]; nor[k + 2] = nor[v * 3 + 2];
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geo.setIndex(this.index);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3((w * TILE) / 2, (lo + hi) / 2, (w * TILE) / 2), Math.hypot(w * TILE * 0.7072, (hi - lo) / 2 + w));
    const mesh = new THREE.Mesh(geo, this.material);
    mesh.position.set(a0 * CELL, 0, b0 * CELL);
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.visible = false;
    this.group.add(mesh);
    this.tiles.set(this.key(level, i, j), { level, i, j, mesh, used: this.tick, lo, hi });
  }
  private drop(k: string, t: Tile) { t.mesh.removeFromParent(); t.mesh.geometry.dispose(); this.tiles.delete(k); }

  private visit(level: number, i: number, j: number, x: number, y: number, z: number, range: number, below: boolean): boolean {
    const size = SIDE * 2 ** level, dx = Math.max(i * size - x, 0, x - (i + 1) * size), dz = Math.max(j * size - z, 0, z - (j + 1) * size), flat = Math.hypot(dx, dz);
    if (flat > range) return true;   // nothing to show there: not a gap
    const t = this.tiles.get(this.key(level, i, j));
    if (!t) { this.want.push({ level, i, j, d: flat - level * 2000 }); return false; }
    t.used = this.tick;
    if (!below && t.hi < -SEEN_DEPTH && level < 3) return true;
    const d = Math.hypot(flat, Math.max(0, y - t.hi, t.lo - y));
    if (d > range) return true;
    if (level > 0 && d < 1.5 * size) {
      const n = this.shown.length;
      let all = true;
      for (let b = 0; b < 2; b++) for (let a = 0; a < 2; a++) all = this.visit(level - 1, i * 2 + a, j * 2 + b, x, y, z, range, below) && all;
      if (all) return true;
      this.shown.length = n;   // not all there yet: this one stands in for them
    }
    this.shown.push(t);
    return true;
  }
  private shown: Tile[] = [];

  /**
   * @param cam camera (world), `below` under water, `fog` how far one sees, `sun` strength of sunlight 0 … 1
   * @param budget milliseconds that may go into making ground this frame
   */
  update(cam: THREE.Vector3, below: boolean, fog: number, t: number, sun: number, budget = 2.5) {
    const g = this.ground, o = g.origin;
    this.tick++;
    this.hold();
    if (this.version !== g.version) {
      this.version = g.version;
      this.made = g.terrain;
      for (const town of this.towns.values()) {
        town.removeFromParent();
        town.geometry.dispose();
      }
      this.towns.clear();
      for (const [k, tile] of this.tiles) this.drop(k, tile);
      this.shiftOrigin();
      this.uSnow.value = Math.max(95, 0.85 * g.terrain.s.landHeight);
      this.hurry = 90;
    }
    if (this.hurry-- > 0) budget = Math.max(budget, 9);
    this.uOrigin.value.set(o.x % 1e5, o.z % 1e5);
    this.uTime.value = t % 3600;
    this.uSun.value = sun;
    const x = cam.x + o.x, z = cam.z + o.z, land = g.terrain.s.land !== 'off';
    const range = Math.min(FAR, fog);
    this.uReach.value = range - TREE_TOP;
    // Visibility and LOD are radial. Camera rotation and tiny bobbing motions
    // need no tree traversal. Always finish queued terrain, ports and planting.
    if (this.ready && below === this.lastBelow && Math.abs(range - this.lastRange) < 1 &&
        this.lastView.distanceToSquared(cam) < 1) return;
    this.lastView.copy(cam);
    this.lastRange = range;
    this.lastBelow = below;
    for (const s of this.shown) s.mesh.visible = false;
    this.shown.length = 0;
    this.want.length = 0;
    // Stream at most one batch per frame. Origin shifts move the parent
    // exactly as they do for the terrain. Never rebuild on camera motion.
    let built = false;
    this.townDue = false;
    for (const port of g.terrain.ports) {
      const visible = Math.hypot(x-port.x,z-port.z) < Math.min(range, 7000)+420;
      let town = this.towns.get(port.seed);
      if (visible && !town && !built) {
        town = portTown(port, this.masonry);
        this.towns.set(port.seed,town);
        this.group.add(town);
        town.updateMatrixWorld();
        built = true;
      }
      if (visible && !town) this.townDue = true;
      if (town) town.visible = visible;
    }
    if (below || land) {
      const size = SIDE * 2 ** LEVELS, i0 = Math.floor((x - range) / size), i1 = Math.floor((x + range) / size), j0 = Math.floor((z - range) / size), j1 = Math.floor((z + range) / size);
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) this.visit(LEVELS, i, j, x, cam.y, z, range, below);
    }
    for (const s of this.shown) s.mesh.visible = below || s.hi > -SEEN_DEPTH;
    if (this.want.length) {
      // Coarse ones first (they cover for the rest), then the nearest.
      this.want.sort((a, b) => a.d - b.d);
      const t0 = performance.now();
      for (const w of this.want) { this.build(w.level, w.i, w.j); if (performance.now() - t0 > budget) break; }
    }
    if (this.tiles.size > KEEP) {
      const old = [...this.tiles].sort((a, b) => a[1].used - b[1].used);
      for (let k = 0; k < old.length - KEEP * 0.8 && old[k][1].used < this.tick; k++) this.drop(...old[k]);
    }
    // ---- What lies and grows on it ----
    const deep = cam.y - g.at(cam.x, cam.z);
    this.rocks.visible = deep < ROCK_RANGE && !g.flat;
    if (this.rocks.visible && Math.hypot(x - this.rockAt.x, z - this.rockAt.y) > 45) { this.rockAt.set(x, z); this.strew(x, z); }
    this.trees.visible = land && !below;
    if (land && !this.planting && Math.hypot(x - this.treeAt.x, z - this.treeAt.y) > 700) { this.treeAt.set(x, z); this.planting = this.plant(x, z); }
    if (this.planting) {
      const t0 = performance.now();
      while (performance.now() - t0 < Math.min(budget, 8) * 0.5) if (this.planting.next().done) { this.planting = null; break; }
    }
  }

  /** Make all that shows from here now (behind the loading screen, or after the settings change). */
  settle(cam: THREE.Vector3, below: boolean, fog: number) { for (let i = 0; i < 40; i++) { this.update(cam, below, fog, 0, 1, 40); if (!this.want.length && !this.planting) break; } }

  private put(i: THREE.InstancedMesh, n: number, x: number, y: number, z: number, ang: number, sx: number, sy: number, lean = 0) {
    this.q.setFromEuler(this.e.set(lean, ang, lean * 0.7));
    i.setMatrixAt(n, this.m.compose(this.p.set(x, y, z), this.q, this.s.set(sx, sy, sx)));
  }

  private strew(x: number, z: number) {
    const C = 13, R = ROCK_RANGE, T = this.ground.terrain, g = this.ground, o = g.origin, few = 0.1 + 0.5 * T.s.roughness;
    let n = 0;
    for (let i = Math.floor((x - R) / C); i * C < x + R && n < ROCKS - 1; i++) for (let j = Math.floor((z - R) / C); j * C < z + R && n < ROCKS - 1; j++) {
      const r = rng(i * 73856093 ^ j * 19349663 ^ T.s.seed), clump = 0.5 + 0.5 * Math.sin(i * 0.31 + Math.sin(j * 0.23) * 2) * Math.cos(j * 0.27);
      if (r() > few * clump) continue;
      const px = (i + r()) * C, pz = (j + r()) * C;
      if (Math.hypot(px - x, pz - z) > R) continue;
      const size = 0.35 + 0.5 / (0.09 + r()) * (0.4 + T.s.roughness), y = g.at(px - o.x, pz - o.z);
      this.put(this.rocks, n++, px, y + 0.1 * size, pz, r() * 7, size, size * (0.7 + 0.5 * r()), (r() - 0.5) * 0.8);
    }
    this.rocks.count = Math.max(1, n);
    this.rocks.instanceMatrix.needsUpdate = true;
  }

  private *plant(x: number, z: number): Generator<void> {
    const C = 112, F = 8, T = this.ground.terrain, H = T.s.landHeight, R = TREE_RANGE;
    const near: [number, number, number][] = [];
    for (let i = Math.floor((x - R) / C); i * C < x + R; i++) {
      for (let j = Math.floor((z - R) / C); j * C < z + R; j++) {
        const d = Math.hypot((i + 0.5) * C - x, (j + 0.5) * C - z);
        if (d < R && T.height((i + 0.5) * C, (j + 0.5) * C) > 4) near.push([d, i, j]);
      }
      yield;
    }
    near.sort((a, b) => a[0] - b[0]);
    let n = 0;
    for (const [, i, j] of near) {
      for (let a = 0; a < F; a++) for (let b = 0; b < F; b++) {
        const r = rng((i * F + a) * 73856093 ^ (j * F + b) * 19349663 ^ T.s.seed), px = i * C + ((a + r()) * C) / F, pz = j * C + ((b + r()) * C) / F;
        const wood = Math.sin(px * 0.0071 + 1.7 * Math.sin(pz * 0.0053)) * Math.cos(pz * 0.0083 + 1.1) + 0.35;
        if (r() > wood * 1.6 || n >= TREES - 1) continue;
        if (T.ports.some(p => Math.abs((px-p.x)*p.nz-(pz-p.z)*p.nx)<300 &&
          Math.abs((px-p.x)*p.nx+(pz-p.z)*p.nz)<250)) continue;
        const y = T.height(px, pz);
        if (y < 7 || y > 0.62 * H + 20 || Math.abs(T.height(px + 5, pz) - y) + Math.abs(T.height(px, pz + 5) - y) > 4) continue;
        const s = 7 + 9 * r();
        this.put(this.trees, n++, px, y - 0.6, pz, r() * 7, s, s);
      }
      yield;
    }
    this.trees.count = Math.max(1, n);
    this.trees.instanceMatrix.needsUpdate = true;
  }
}

/** Tiling noise: slopes in r and g, height in b, fine bright lines in a. */
function noiseMap(S = 256) {
  const rand = rng(90210), data = new Uint8Array(S * S * 4), h = new Float32Array(S * S), l = new Float32Array(S * S);
  const layer = (n: number) => {
    const g = Float32Array.from({ length: n * n }, () => rand());
    return (x: number, y: number) => {
      const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), q = (a: number, b: number) => g[(b % n) * n + (a % n)];
      return (q(xi, yi) * (1 - u) + q(xi + 1, yi) * u) * (1 - v) + (q(xi, yi + 1) * (1 - u) + q(xi + 1, yi + 1) * u) * v;
    };
  };
  let a = 1, sum = 0;
  for (const n of [4, 8, 16, 32, 64, 128]) {
    const f = layer(n), e = layer(n);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      h[y * S + x] += a * f((x / S) * n, (y / S) * n);
      if (n <= 16) l[y * S + x] += a * Math.abs(2 * e((x / S) * n, (y / S) * n) - 1);
    }
    sum += a; a *= 0.6;
  }
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const o = y * S + x, at = (i: number, j: number) => h[((j + S) % S) * S + ((i + S) % S)] / sum;
    const put = (c: number, v: number) => { data[o * 4 + c] = Math.max(0, Math.min(255, Math.round(v * 255))); };
    put(0, 0.5 + 6 * (at(x + 1, y) - at(x - 1, y))); put(1, 0.5 + 6 * (at(x, y + 1) - at(x, y - 1)));
    put(2, 0.5 + 1.9 * (h[o] / sum - 0.5)); put(3, 1 - 1.5 * l[o] / 1.96);
  }
  const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = 16; t.needsUpdate = true;
  return t;
}

/** Milliseconds a frame that may go into ground still out of sight. */
const STAGE_BUDGET = 9;
/** Frames a new voyage's ground is waited for from the physics, at most (settings changed meanwhile, it never comes). */
const ARRIVE_FRAMES = 240;

/**
 * The ground on show, and the one to follow it. The old stays until all that shows of the new has been made, then the
 * two change places. (Cleared first, the land was gone meanwhile from under its town and trees, and the shader it was
 * drawn with went with it, to be built again.)
 */
export class TerrainStage {
  readonly group = new THREE.Group();
  private front: TerrainView;
  private back: TerrainView;
  /** The ground the back view is being made of, at which count of its changes. */
  private making: { ground: Ground; version: number } | null = null;
  private previewed: Ground | null = null;
  private arriving = 0;

  constructor(private home: Ground) {
    this.front = new TerrainView(home);
    this.back = new TerrainView(home, this.front);
    this.back.group.visible = false;
    this.group.name = 'terrain stage';
    this.group.add(this.front.group, this.back.group);
  }

  /** Draw other ground (the menu's look at the waters of a new voyage), or null for hers again. Only drawn: the physics keeps hers. */
  preview(ground: Ground | null) { this.previewed = ground; this.arriving = 0; }
  /** A new voyage begun: draw its ground until the physics has laid the same, a moment later. */
  arrive(ground: Ground) { this.previewed = ground; this.arriving = ARRIVE_FRAMES; }
  /** The ground that is to be on show. */
  get showing(): Ground { return this.previewed ?? this.home; }

  shiftOrigin() { this.front.shiftOrigin(); this.back.shiftOrigin(); }

  update(cam: THREE.Vector3, below: boolean, fog: number, t: number, sun: number, budget = 2.5) {
    if (this.arriving && this.previewed && (--this.arriving === 0 || JSON.stringify(this.previewed.terrain.s) === JSON.stringify(this.home.terrain.s))) {
      this.previewed = null;
      this.arriving = 0;
    }
    const g = this.showing;
    if (this.front.draws(g)) {
      this.making = null;
      this.front.take(g);
      this.front.update(cam, below, fog, t, sun, budget);
      return;
    }
    if (this.making?.ground !== g || this.making.version !== g.version) {
      this.making = { ground: g, version: g.version };
      this.back.begin(g);
    }
    this.back.update(cam, below, fog, t, sun, Math.max(budget, STAGE_BUDGET));
    if (this.back.ready) {
      [this.front, this.back] = [this.back, this.front];
      this.front.group.visible = true;
      this.back.group.visible = false;
      this.making = null;
    } else this.front.hold();
    this.front.lead();
  }

  /** Make all that shows from here now (behind the loading screen). */
  settle(cam: THREE.Vector3, below: boolean, fog: number) {
    for (let i = 0; i < 80; i++) {
      this.update(cam, below, fog, 0, 1, 40);
      if (!this.making && this.front.ready) break;
    }
  }
}
