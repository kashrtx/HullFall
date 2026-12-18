import { wetDisk } from './Immersion';
import * as THREE from 'three/webgpu';
import type { WaveField } from '../Waves';
import type { WaterSim } from '../WaterSim';
import type { ScrewNow } from '../../render/Effects';
import { SeaCompute, MAX, type SeaStep } from './SeaCompute';
import code from './sea.wgsl?raw';
import { FLOW_PERIOD } from './SurfaceFlow';

/**
 * Cells and side (m) of the square: 1.56 m cells. (1024 cells cost nine times as much for a bow wave 7 % higher.) The wake lies
 * astern of her, most of the square's length (see step): 800 m leaves almost 600 m of it clear, over a minute at 20 knots.
 */
const N = 512, SIZE = 800;
/** Most steps a second: a wave 2.5 m long takes over a second to pass, so every frame would be waste at 120 fps. */
const RATE = 64;
/** Longest step (simulated s): the waves are exact at any step, the hull's push is smeared past this. */
const LONGEST = 0.5;
/** Her design waterline over the keel (m), and how far outside the plating it is probed. */
const WATERLINE = 10.5, OFF_SIDE = 1.6;
/** Speed (m/s) at which the sea's waves are half as much thrown back off her: that would soak up her bow wave. */
const REFLECT_SPEED = 2.5;

/** The sea shader's table of how far the hull reaches each side (HullCut), and the box it spans (Ocean.hullTable). */
export interface HullTable { data: Float32Array; version: number; xMin: number; xMax: number; yMax: number; halfBreadth: (x: number, y: number) => number }

/**
 * The simulated sea round her (PLAN.md, "Fluid water", A): a square of waves that her hull pushes aside, carried
 * along with her, run on the GPU by SeaCompute and shown by the ocean. The CPU has it back only along her
 * waterline, a frame or two late, for the spray.
 */
export class WaveGrid implements WaterSim {
  readonly centre = new THREE.Vector2();
  readonly size = SIZE;
  /** What the wind drags the surface along at (m/s, world): set by the ocean from the wind. */
  readonly surfaceDrift = new THREE.Vector2();
  /** The rudder's angle (rad, + = trailing edge to starboard): it turns the centre screw's race, which runs straight at it. */
  rudder = 0;
  /** The ocean's visual clock (s): the eddies that carry the foam turn on it, not on simulated time (at 60× they would race). */
  visualClock = 0;
  private sea: SeaCompute | null = null;
  private tableVersion = -1;
  private started = false;
  private pending = 0;
  private steppedAt = 0;
  private lastStepAt = performance.now();
  private readonly lastAt = new THREE.Vector3();
  private speed = 0;
  private impulses: { x: number; z: number; radius: number; height: number }[] = [];
  private readonly v = new THREE.Vector3();
  private readonly inv = Array.from({ length: MAX.pieces }, () => new THREE.Matrix4());
  private readonly stations: { x: number; z: number }[] = [];

  private constructor(readonly texture: THREE.StorageTexture, private readonly waves: WaveField, private readonly table: () => HullTable, private readonly screws: () => ScrewNow[]) {}

  /** GPU time of the last measured step (ms). */
  get gpuMs() { return this.sea?.gpuMs ?? 0; }

  /** Null where there is no WebGPU to run it on, or it would not build (the drawn sea then stays). */
  static async create(renderer: THREE.WebGPURenderer, waves: WaveField, table: () => HullTable, screws: () => ScrewNow[]): Promise<WaveGrid | null> {
    const backend = renderer.backend as unknown as { isWebGPUBackend?: boolean; device?: unknown; get(o: object): { texture?: unknown } };
    if (!backend.isWebGPUBackend || !backend.device) return null;
    const tex = new THREE.StorageTexture(N, N);
    tex.type = THREE.HalfFloatType;
    tex.generateMipmaps = false;
    tex.name = 'sea round her';
    renderer.initTexture(tex);
    const gpu = backend.get(tex).texture;
    if (!gpu) { tex.dispose(); return null; }
    const grid = new WaveGrid(tex, waves, table, screws);
    try {
      grid.sea = await SeaCompute.create(backend.device, code, N, SIZE, gpu);
    } catch (e) {
      console.error('simulated sea not built: the drawn one stays', e);
      tex.dispose();
      return null;
    }
    const t = table(), L = t.xMax - t.xMin, each = MAX.probes / 2;
    for (const side of [1, -1]) {
      for (let i = 0; i < each; i++) {
        // Closer together at the bow, where it is thrown up.
        const x = t.xMin + 14 + (1 - (i / (each - 1)) ** 1.6) * (L - 16);
        grid.stations.push({ x, z: side * (t.halfBreadth(x, WATERLINE) + OFF_SIDE) });
      }
    }
    return grid;
  }

  /** Something has struck the water: a hollow (height < 0) or a mound of it. */
  disturb(x: number, z: number, radius: number, height: number) {
    if (this.impulses.length < MAX.impulses) this.impulses.push({ x, z, radius: Math.max(radius, (2 * SIZE) / N), height });
  }

  private inflows: readonly { x: number; z: number; q: number }[] = [];
  /** The sea pouring into her near the surface: where (world), m³/s. It is drawn down there, and white. */
  setInflows(list: readonly { x: number; z: number; q: number }[]) { this.inflows = list; }

  step(dt: number, t: number, hulls: readonly { m: THREE.Matrix4; xa: number; xb: number }[]) {
    const sea = this.sea;
    if (!sea || !hulls.length) return;
    this.pending += dt;
    if (this.pending <= 0) return;
    const now = performance.now();
    if (this.started && now - this.steppedAt < 1000 / RATE - 2) return;
    this.steppedAt = now;
    const took = this.pending, T = this.table();
    this.pending = 0;
    if (T.version !== this.tableVersion) {
      this.tableVersion = T.version;
      sea.setHull(T.data, T.xMin, T.xMax, T.yMax);
    }

    // It stays with the longest piece that is still at the surface.
    const span = (h: { xa: number; xb: number }): [number, number] => [Math.max(h.xa, T.xMin), Math.min(h.xb, T.xMax)];
    let lead = hulls[0], long = -1;
    for (const h of hulls) {
      const [a, b] = span(h), y = this.v.set((a + b) / 2, WATERLINE, 0).applyMatrix4(h.m).y;
      if (b - a > long && Math.abs(y) < 60) { long = b - a; lead = h; }
    }
    const [a, b] = span(lead), m = lead.m.elements, flat = Math.hypot(m[0], m[2]) || 1, fx = m[0] / flat, fz = m[2] / flat;
    const at = this.v.set((a + b) / 2, 0, 0).applyMatrix4(lead.m), cell = SIZE / N;
    // A reset or a jump in time is not sailing: the water starts afresh, or the jump would be one great push.
    const restart = !this.started || at.distanceTo(this.lastAt) > 20 + 25 * took;
    if (restart) this.speed = 0;
    else this.speed += (Math.hypot(at.x - this.lastAt.x, at.z - this.lastAt.z) / took - this.speed) * (1 - Math.exp(-took / 0.5));
    this.lastAt.copy(at);
    // Most of the square lies astern, where her waves are.
    const wantX = at.x - fx * 0.17 * SIZE, wantZ = at.z - fz * 0.17 * SIZE;
    let moveX = 0, moveZ = 0;
    if (restart) this.centre.set(wantX, wantZ);
    else {
      moveX = Math.round((wantX - this.centre.x) / cell); moveZ = Math.round((wantZ - this.centre.y) / cell);
      this.centre.x += moveX * cell; this.centre.y += moveZ * cell;
    }
    this.started = true;

    const length = (h: { xa: number; xb: number }) => { const [p, q] = span(h); return q - p; };
    const pieces = [...hulls].sort((p, q) => length(q) - length(p)).slice(0, MAX.pieces).map((h, i) => {
      const [xa, xb] = span(h);
      return { inv: this.inv[i].copy(h.m).invert().elements, xa, xb };
    });
    const holding = (x: number) => hulls.find((h) => x >= h.xa && x < h.xb) ?? hulls[hulls.length - 1];

    const races: SeaStep['races'][number][] = [];
    for (const s of this.screws()) {
      const load = s.load * Math.sqrt(s.share);
      if (load < 0.03) continue;
      const g = holding(s.at.x).m, e = g.elements, hub = this.v.set(s.at.x, s.at.y, s.at.z).applyMatrix4(g);
      // (Deep under, her race does not whiten the surface.)
      const depth = this.waves.height(hub.x, hub.z, t) - hub.y;
      const radius = s.at.diameter * 0.5 * Math.max(0.01, Math.hypot(e[5], e[9]));
      const wet = wetDisk(depth, radius);
      const shown = wet * clamp01(1.35 - depth / 13), dir = Math.sign(s.rpm), far = 4 + (10 + 10 * load) * wet;
      if (!shown) continue;
      // The centre screw's race meets the rudder just astern of it and is turned by it, to leave at about three quarters of its angle:
      // slid past the blade, not through it.
      let x1 = hub.x - e[0] * dir * far, z1 = hub.z - e[2] * dir * far;
      if (s.key === 'centre' && dir > 0 && Math.abs(this.rudder) > 1e-3) {
        const f = Math.hypot(e[0], e[2]) || 1, fx = e[0] / f, fz = e[2] / f, a = 0.75 * this.rudder, along = Math.min(far, 9);
        const qx = hub.x - fx * along, qz = hub.z - fz * along;
        x1 = qx + (-fx * Math.cos(a) - fz * Math.sin(a)) * (far - along);
        z1 = qz + (-fz * Math.cos(a) + fx * Math.sin(a)) * (far - along);
      }
      races.push({
        x0: hub.x - e[0] * dir * 3, z0: hub.z - e[2] * dir * 3, x1, z1,
        radius: s.at.diameter * (0.28 + 0.28 * wet), foam: 0.54 * load * shown, milk: 0.18 * load * shown,
      });
    }
    for (const f of this.inflows) {
      if (races.length >= MAX.races) break;
      const root = Math.sqrt(f.q);
      races.push({
        x0: f.x, z0: f.z, x1: f.x, z1: f.z, radius: Math.min(4, 1.5 + 0.22 * root),
        foam: Math.min(0.55, 0.16 + 0.05 * root), milk: Math.min(0.04, 0.006 * root), pull: Math.min(0.4, 0.06 * root),
      });
    }
    const probes = this.stations.map((p) => {
      const w = this.v.set(p.x, WATERLINE, p.z).applyMatrix4(holding(p.x).m);
      return { x: w.x, z: w.z };
    });
    const cx = this.centre.x, cz = this.centre.y;
    const waves = [...this.waves.comps].sort((p, q) => q.amp * q.omega - p.amp * p.omega).slice(0, MAX.waves).map((c) => ({
      amp: c.amp, k: c.k, dx: c.dx, dz: c.dz, omega: c.omega,
      phase: (c.k * (c.dx * cx + c.dz * cz) - c.omega * t + c.phase) % (2 * Math.PI),
    }));
    // The surface drifts with the wind, and with the swell (Stokes drift: ω k a² along each wave, the sum of them all).
    let dx = this.surfaceDrift.x, dz = this.surfaceDrift.y;
    for (const c of this.waves.comps) { const u = c.omega * c.k * c.amp * c.amp; dx += u * c.dx; dz += u * c.dz; }
    // (At high time scales each step covers many seconds: the drift is held to a few times real speed, or the wake is flung sideways.)
    const real = Math.max(0.004, (now - this.lastStepAt) / 1000), pace = took / real, tame = Math.min(1, 3 / Math.max(pace, 1));
    this.lastStepAt = now;
    dx *= tame; dz *= tame;
    sea.step({ driftX: dx, driftZ: dz, clock: this.visualClock % FLOW_PERIOD, x: cx, z: cz, moveX, moveZ, dt: Math.min(took, LONGEST), restart, reflect: 1 / (1 + (this.speed / REFLECT_SPEED) ** 2), pieces, races, impulses: this.impulses, waves, probes });
    this.impulses.length = 0;
  }

  /** Its height at world (x, z) as far as the waterline's read-back tells (0 away from her side). */
  heightAt(x: number, z: number): number {
    const p = this.sea?.probed;
    if (!p?.length) return 0;
    if (p !== this.boxed) {
      this.boxed = p;
      const b = this.box.makeEmpty();
      for (let i = 0; i < p.length; i += 4) b.expandByPoint(this.corner.set(p[i + 2], p[i + 3]));
      b.expandByScalar(15);
    }
    // (Thousands a frame ask, and nearly all are out in the wake.)
    if (x < this.box.min.x || x > this.box.max.x || z < this.box.min.y || z > this.box.max.y) return 0;
    let best = 225, h = 0;
    for (let i = 0; i < p.length; i += 4) {
      const d = (p[i + 2] - x) ** 2 + (p[i + 3] - z) ** 2;
      if (d < best) { best = d; h = p[i]; }
    }
    return best < 225 ? h * (1 - best / 225) : 0;
  }

  private boxed: Float32Array | null = null;
  private readonly box = new THREE.Box2();
  private readonly corner = new THREE.Vector2();

  shiftOrigin(dx: number, dz: number) {
    this.boxed = null;
    this.centre.x -= dx; this.centre.y -= dz;
    this.lastAt.x -= dx; this.lastAt.z -= dz;
    const p = this.sea?.probed;
    if (p) for (let i = 0; i < p.length; i += 4) { p[i + 2] -= dx; p[i + 3] -= dz; }
    for (const m of this.impulses) { m.x -= dx; m.z -= dz; }
  }

  dispose() {
    this.sea?.dispose();
    this.sea = null;
    this.texture.dispose();
  }
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
