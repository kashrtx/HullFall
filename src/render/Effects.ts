import * as THREE from 'three/webgpu';
import { cos, instancedBufferAttribute, positionGeometry, sin, texture, uniform, uv, varying, vec3 } from 'three/tsl';
import type { WaveField } from '../world/Waves';
import { wetDisk } from '../world/water/Immersion';
import { staticWater } from '../world/ShipWater';
import type { ShipPhysics } from '../ship/ShipPhysics';
import { machinery } from '../ship/titanic/machinery';
import { clamp, rng } from '../core/math';
import { WreckFx } from './WreckFx';
import { FLOW_PERIOD, surfaceFlow } from '../world/water/SurfaceFlow';

/** A screw as it is now (ShipEntity.screws): `load` is its speed against Full Ahead's, `tips` are in its own turning frame. */
export interface ScrewNow {
  key: 'starboard' | 'port' | 'centre'; at: { x: number; y: number; z: number; diameter: number };
  rpm: number; omega: number; angle: number; load: number; share: number; torn: boolean;
  tips: readonly ({ x: number; y: number; z: number } | null)[];
}

export function softTexture(kind: 'foam' | 'smoke' | 'spray'): THREE.Texture {
  const N = 128, c = document.createElement('canvas');
  c.width = c.height = N;
  const g = c.getContext('2d')!;
  const img = g.createImageData(N, N);
  const rand = rng(kind === 'foam' ? 7 : 11);
  // A few octaves of blotchy value noise under a radial falloff.
  const grid = (s: number) => Array.from({ length: s * s }, () => rand());
  const octs = [4, 8, 16].map((s) => ({ s, v: grid(s) }));
  const sample = (o: { s: number; v: number[] }, x: number, y: number) => {
    const fx = x * o.s, fy = y * o.s, ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
    const at = (i: number, j: number) => o.v[((j % o.s + o.s) % o.s) * o.s + ((i % o.s + o.s) % o.s)];
    const a = at(ix, iy) + (at(ix + 1, iy) - at(ix, iy)) * tx;
    const b = at(ix, iy + 1) + (at(ix + 1, iy + 1) - at(ix, iy + 1)) * tx;
    return a + (b - a) * ty;
  };
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const u = x / N, v = y / N;
    const r = Math.hypot(u - 0.5, v - 0.5) * 2;
    const n = 0.5 * sample(octs[0], u, v) + 0.3 * sample(octs[1], u, v) + 0.2 * sample(octs[2], u, v);
    const fall = Math.max(0, 1 - r);
    const a = kind === 'foam'
      ? Math.max(0, fall * fall * (n * 1.8 - 0.45))
      // Spray: torn mist with drops in it, not a ball.
      : kind === 'spray'
      ? fall * Math.max(0, (n - 0.42) * 2.1) + (rand() < 0.09 * fall ? 0.55 * fall : 0)
      : Math.max(0, Math.pow(fall, 1.4) * (0.4 + n * 0.9));
    const i = (y * N + x) * 4;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
    img.data[i + 3] = Math.min(255, a * 255);
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Camera axes the sprites face (shared by every pool; set once a frame). */
const camRight = uniform(new THREE.Vector3(1, 0, 0)), camUp = uniform(new THREE.Vector3(0, 1, 0));

/** The camera, as the pools need it to see how much of the screen their sprites cover. */
interface Eye { p: THREE.Vector3; right: THREE.Vector3; up: THREE.Vector3; fwd: THREE.Vector3; /** 1 / tan(half the field of view) */ f: number; aspect: number }

/**
 * Most that one pool's sprites may cover, in whole screens. What a puff costs is the pixels it blends:
 * inside the funnels' plume two thousand of them used to lie a hundred deep over every pixel (two thirds of
 * the frame rate), though all but the first few layers add nothing to be seen.
 */
const MAX_COVER = 9;
/** No current. */
const STILL = { x: 0, z: 0 };
const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/**
 * Pool of camera-facing or sea-lying quads with per-instance opacity. Only live particles are kept
 * (packed at the front), integrated, uploaded and drawn, so an idle pool costs nothing.
 */
export class ParticlePool {
  readonly mesh: THREE.Mesh;
  readonly px: Float32Array; readonly py: Float32Array; readonly pz: Float32Array;
  readonly vx: Float32Array; readonly vy: Float32Array; readonly vz: Float32Array;
  readonly age: Float32Array; readonly life: Float32Array; readonly size0: Float32Array; readonly grow: Float32Array;
  readonly a0: Float32Array; readonly spin: Float32Array;
  readonly flat: boolean;
  /** Live particles: slots 0 … count − 1. */
  count = 0;
  private next = 0;
  /** Sprites drawn (fewer than live when they would cover the screen many times over). */
  private drawn = 0;
  /** Opacity just now; share of it left close to the eye; screens covered, and by the whole sprite. */
  private readonly alpha: Float32Array; private readonly near: Float32Array; private readonly area: Float32Array;
  /** How many screens all its sprites cover (before thinning). */
  cover = 0;
  private readonly all: Float32Array[];
  private readonly geo: THREE.InstancedBufferGeometry;
  /** Per instance: centre and size; opacity and angle. */
  private readonly place: THREE.InstancedBufferAttribute;
  private readonly look: THREE.InstancedBufferAttribute;
  private base: THREE.Color;
  /** Unlit particles: colour is scaled by the scene's light level each frame. */
  readonly tint = uniform(new THREE.Color());
  setLight(l: number) { (this.tint.value as THREE.Color).copy(this.base).multiplyScalar(l); }

  /** Height kept above the sea surface by flat particles (m): clears the shader's fine ripples. */
  readonly lift: number;

  constructor(readonly n: number, tex: THREE.Texture, color: THREE.Color, opts: { flat: boolean; blending?: THREE.Blending; lift?: number; shaded?: boolean }) {
    // Eight-sided round the sprite's circle: the quad's empty corners were a sixth of the pixels blended.
    const disc = new THREE.CircleGeometry(0.5 / Math.cos(Math.PI / 8), 8, Math.PI / 8);
    const dp = disc.attributes.position, du = disc.attributes.uv;
    for (let i = 0; i < dp.count; i++) du.setXY(i, dp.getX(i) + 0.5, dp.getY(i) + 0.5);
    this.geo = new THREE.InstancedBufferGeometry();
    this.geo.setIndex(disc.index);
    for (const k of ['position', 'normal', 'uv']) this.geo.setAttribute(k, disc.attributes[k] as THREE.BufferAttribute);
    this.place = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4);
    this.look = new THREE.InstancedBufferAttribute(new Float32Array(n * 2), 2);
    const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: true });
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const place: any = instancedBufferAttribute(this.place, 'vec4'), look: any = instancedBufferAttribute(this.look, 'vec2');
    const c = cos(look.y), s = sin(look.y), q: any = positionGeometry;
    const x = q.x.mul(c).sub(q.y.mul(s)).mul(place.w), y = q.x.mul(s).add(q.y.mul(c)).mul(place.w);
    const off: any = opts.flat ? vec3(x, 0, (y as any).negate()) : (camRight as any).mul(x).add((camUp as any).mul(y));
    mat.positionNode = place.xyz.add(off);
    this.base = color.clone();
    // Smoke and steam: lighter on top than underneath, so the puffs show in the plume.
    mat.colorNode = opts.shaded ? (this.tint as any).mul((varying(q.x.mul(s).add(q.y.mul(c))) as any).mul(0.7).add(1)) : this.tint;
    mat.opacityNode = texture(tex, uv()).a.mul(varying(look.x));
    /* eslint-enable @typescript-eslint/no-explicit-any */
    if (opts.blending !== undefined) mat.blending = opts.blending;
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    // One invisible sprite until the first update, so the shader is built behind the loading screen.
    this.geo.instanceCount = 1;
    this.flat = opts.flat;
    this.lift = opts.lift ?? 0.12;
    const f = () => new Float32Array(n);
    this.px = f(); this.py = f(); this.pz = f(); this.vx = f(); this.vy = f(); this.vz = f();
    this.age = f(); this.life = f(); this.size0 = f(); this.grow = f(); this.a0 = f(); this.spin = f();
    this.alpha = f(); this.near = f(); this.area = f();
    this.all = [this.px, this.py, this.pz, this.vx, this.vy, this.vz, this.age, this.life, this.size0, this.grow, this.a0, this.spin];
  }

  /** Carry a number a particle of the caller's along with them, as they are moved between slots. */
  track(values: Float32Array) { this.all.push(values); }

  /** @returns the slot it went into */
  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number, grow: number, a0: number): number {
    let i = this.count;
    if (i < this.n) this.count++;
    else { i = this.next % this.n; this.next = i + 1; }   // full: replace one of the older ones
    this.px[i] = x; this.py[i] = y; this.pz[i] = z;
    this.vx[i] = vx; this.vy[i] = vy; this.vz[i] = vz;
    this.age[i] = 0; this.life[i] = life; this.size0[i] = size; this.grow[i] = grow; this.a0[i] = a0;
    this.spin[i] = Math.random() * Math.PI * 2;
    this.alpha[i] = 0;
    return i;
  }

  shift(dx: number, dz: number) {
    const d = this.place.array as Float32Array;
    for (let i = 0; i < this.count; i++) { this.px[i] -= dx; this.pz[i] -= dz; }
    for (let i = 0; i < this.drawn; i++) { d[i * 4] -= dx; d[i * 4 + 2] -= dz; }
    this.upload();
  }

  /** Remove every live particle at once. */
  clear() { this.count = this.drawn = 0; this.upload(); }

  private upload() {
    const n = this.drawn;
    this.mesh.visible = n > 0;
    this.geo.instanceCount = n;
    if (!n) return;
    for (const a of [this.place, this.look]) { a.clearUpdateRanges(); a.addUpdateRange(0, n * a.itemSize); a.needsUpdate = true; }
  }

  /**
   * Integrate and write instance data. `surface(x,z)` pins flat particles to the sea; drag relaxes
   * the velocity toward the ambient flow.
   */
  update(dt: number, alphaCurve: (t: number) => number,
    surface: ((x: number, z: number) => number) | null, drag: number, wind: { x: number; z: number }, rise = 0,
    flow: ((x: number, z: number, out: { x: number; z: number }) => void) | null = null) {
    const k = Math.exp(-drag * dt), carried = { x: 0, z: 0 };
    const { px, py, pz, vx, vy, vz, age, life, a0, spin, alpha, all } = this;
    for (let i = 0; i < this.count;) {
      age[i] += dt;
      if (age[i] >= life[i]) {
        // Gone: the last live one takes its place (every sprite of a pool has one colour, so order is free).
        const last = --this.count;
        if (i < last) for (const a of all) a[i] = a[last];
        continue;
      }
      // Velocity relaxes toward the ambient flow (still water / wind) — particles stay in the world frame.
      // (Carried, as well, by the surface's own flow where there is one: its drift and eddies, as the simulated sea's foam is.)
      let ax = wind.x, az = wind.z;
      if (flow) { flow(px[i], pz[i], carried); ax += carried.x; az += carried.z; }
      vx[i] = ax + (vx[i] - ax) * k;
      vz[i] = az + (vz[i] - az) * k;
      vy[i] = rise + (vy[i] - rise) * k;
      px[i] += vx[i] * dt; pz[i] += vz[i] * dt;
      py[i] = surface ? surface(px[i], pz[i]) + this.lift + spin[i] * 0.012 : py[i] + vy[i] * dt;
      alpha[i] = a0[i] * alphaCurve(age[i] / life[i]);
      i++;
    }
  }

  /** Write what is to be drawn this frame (every frame, paused too: what is too much depends on the view). */
  present(eye: Eye) {
    const { px, py, pz, age, size0, grow, spin, alpha, near, area } = this;
    const place = this.place.array as Float32Array, look = this.look.array as Float32Array;
    const turn = this.flat ? 0 : 0.05;
    let keep = 1;
    if (!this.flat) {
      const { p, right, up, fwd, f, aspect } = eye;
      let cover = 0;
      for (let i = 0; i < this.count; i++) {
        const dx = px[i] - p.x, dy = py[i] - p.y, dz = pz[i] - p.z, s = size0[i] + grow[i] * age[i];
        // A puff fades as the eye comes up to it, rather than filling the screen and then popping.
        const d2 = dx * dx + dy * dy + dz * dz;
        near[i] = s > 2 && d2 < s * s ? smooth(0.15, 0.8, Math.sqrt(d2) / s) : 1;
        area[i] = 0;
        const z = dx * fwd.x + dy * fwd.y + dz * fwd.z;
        if (z < 0.2 || near[i] * alpha[i] < 0.004) continue;
        const k = f / z, hy = 0.5 * s * k, hx = hy / aspect;
        const x = ((dx * right.x + dy * right.y + dz * right.z) * k) / aspect, y = (dx * up.x + dy * up.y + dz * up.z) * k;
        const ox = Math.min(1, x + hx) - Math.max(-1, x - hx), oy = Math.min(1, y + hy) - Math.max(-1, y - hy);
        area[i] = Math.min(1, hx * hy);
        if (ox > 0 && oy > 0) cover += ox * oy * 0.2;   // of the screen's 2 × 2, and the sprite is round
      }
      this.cover = cover;
      keep = clamp(MAX_COVER / Math.max(cover, 1e-3), 0.06, 1);
    }
    // Bound each rotated disc by a sphere before packing the GPU buffers.
    // Keep simulating the entire trail, including during camera changes.
    const { p, fwd, right, up, f, aspect } = eye;
    const tx = aspect / f, ty = 1 / f, rx = 0.55 * Math.hypot(1, tx), ry = 0.55 * Math.hypot(1, ty);
    let n = 0;
    for (let i = 0; i < this.count; i++) {
      let a = alpha[i];
      if (this.flat) {
        const dx = px[i] - p.x, dy = py[i] - p.y, dz = pz[i] - p.z;
        const z = dx * fwd.x + dy * fwd.y + dz * fwd.z, s = size0[i] + grow[i] * age[i];
        if (z < -0.55 * s || Math.abs(dx * right.x + dy * right.y + dz * right.z) > z * tx + s * rx
          || Math.abs(dx * up.x + dy * up.y + dz * up.z) > z * ty + s * ry) continue;
      }
      if (!this.flat) {
        a *= near[i];
        if (keep < 1) {
          // Thin out the big ones; each that stays (always the same ones, by their spin) stands for those left out.
          const share = 1 + (keep - 1) * smooth(0.0004, 0.006, area[i]), rank = spin[i] / (Math.PI * 2);
          const w = clamp((share * 1.1 - rank) / 0.1, 0, 1);
          if (w <= 0) continue;
          a = (1 - Math.pow(1 - Math.min(a, 0.98), Math.min(4, 1 / share))) * w;
        }
      }
      if (a < 0.004) continue;
      const q = n * 4, l = n * 2;
      place[q] = px[i]; place[q + 1] = py[i]; place[q + 2] = pz[i]; place[q + 3] = size0[i] + grow[i] * age[i];
      look[l] = a;
      look[l + 1] = spin[i] + age[i] * turn;
      n++;
    }
    this.drawn = n;
    this.upload();
  }
}

/**
 * Propeller wash, bow foam, funnel smoke and whistle steam.
 *  - Wash: white churn behind each turning screw ∝ |rpm| (behind when ahead, forward along the hull
 *    when astern). The centre screw (turbine) only churns when it turns — never astern.
 *  - Foam stays where it was made (world frame), spreads and fades over ~1–2 minutes: a wake.
 *  - Smoke from funnels 1–3 only (No. 4 was a dummy ventilation funnel), ∝ firing and remaining
 *    boiler power; carried by the true wind, so a ship under way trails it astern.
 */
export class Effects {
  readonly group = new THREE.Group();
  readonly foam: ParticlePool;
  /** Bow wave: its own pool, so the long screw wake never starves it. */
  readonly bowFoam: ParticlePool;
  /** Extra surface height drawn by the ocean (the ship's own waves), so foam and spray sit on it. */
  surfaceExtra: ((x: number, z: number) => number) | null = null;
  /** Water height against the hull at waterline sample points last step (for slap spray). */
  private slap: number[] = [];
  private slapMean: number[] = [];
  readonly smoke: ParticlePool;
  readonly steam: ParticlePool;
  readonly fire: ParticlePool;
  readonly spray: ParticlePool;
  /** Under water: air and torn water streaming off a sinking piece, and silt thrown up from the sea floor. */
  readonly bubbles: ParticlePool;
  readonly wake: ParticlePool;
  readonly silt: ParticlePool;
  /** The vapour and air the screws' blade tips tear out of the water (its own pool, beside the wreck's). */
  readonly churn: ParticlePool;
  /** The screws as they are now. */
  screws: () => ScrewNow[] = () => [];
  readonly wreck: WreckFx;
  /** Something has struck the sea: where, how wide, how deep a hollow (the simulated sea takes it). */
  onDisturb: ((x: number, z: number, radius: number, height: number) => void) | null = null;
  private readonly underPools: ParticlePool[];
  private readonly pools: ParticlePool[];
  /**
   * The explosion flash. A light entering or leaving the scene makes every material in it build its shaders again
   * (a freeze of up to a second): so there is one, always in the scene, and other ships' effects share it.
   */
  readonly flash: THREE.PointLight;
  /** This one's own flash (not borrowed): it alone resets, moves and fades it. */
  private readonly ownFlash: boolean;
  private emitAcc = new Map<string, number>();
  /** As last drawn for (where the sea floor is). */
  private phys: ShipPhysics | null = null;
  particleScale = 1;
  whistleOn = false;
  /**
   * The sea round this ship is drawn, never simulated (other ships: the water simulation follows the player's alone).
   * Her wake, the churn astern and the full bow crest are then hers to make, whatever the water setting.
   */
  ownSea = false;
  /**
   * How much of the small stuff is made (1 all … 0): a ship far off makes her wake, her bow crest and her smoke, but
   * not the spray off her plating or the churn under her stern, which nobody could see from there (see Fleet).
   */
  detail = 1;
  private get drawnSea() { return this.ownSea || staticWater.on; }

  /** Funnels that have come down (no smoke, no whistle steam). */
  funnelGone: readonly boolean[] = [];

  /** @param sharedFlash another Effects' flash to use (that one keeps it in the scene); else one of its own. */
  constructor(private waves: WaveField, sharedFlash?: THREE.PointLight) {
    this.flash = sharedFlash ?? new THREE.PointLight(0xffb060, 0, 600, 1.6);
    this.ownFlash = !sharedFlash;
    this.foam = new ParticlePool(5000, softTexture('foam'), new THREE.Color(0.92, 0.96, 0.97), { flat: true });
    this.smoke = new ParticlePool(3000, softTexture('smoke'), new THREE.Color(0.16, 0.155, 0.155), { flat: false, shaded: true });
    this.steam = new ParticlePool(1500, softTexture('smoke'), new THREE.Color(0.95, 0.95, 0.95), { flat: false, shaded: true });
    this.fire = new ParticlePool(400, softTexture('smoke'), new THREE.Color(1.0, 0.55, 0.18), { flat: false, blending: THREE.AdditiveBlending });
    this.spray = new ParticlePool(2500, softTexture('spray'), new THREE.Color(0.8, 0.85, 0.88), { flat: false });
    this.bowFoam = new ParticlePool(5000, softTexture('foam'), new THREE.Color(0.97, 0.99, 1.0), { flat: true, lift: 0.15 });
    this.foam.mesh.renderOrder = 2;
    this.bowFoam.mesh.renderOrder = 2;
    this.bubbles = new ParticlePool(1800, softTexture('foam'), new THREE.Color(0.62, 0.82, 0.88), { flat: false });
    this.wake = new ParticlePool(700, softTexture('smoke'), new THREE.Color(0.3, 0.52, 0.58), { flat: false });
    this.silt = new ParticlePool(1800, softTexture('smoke'), new THREE.Color(0.4, 0.35, 0.26), { flat: false, shaded: true });
    this.churn = new ParticlePool(2600, softTexture('foam'), new THREE.Color(0.78, 0.92, 0.95), { flat: false });
    this.underPools = [this.bubbles, this.wake, this.silt, this.churn];
    this.wreck = new WreckFx(this.bubbles, this.wake, this.silt);
    for (const p of this.underPools) this.group.add(p.mesh);
    this.pools = [this.foam, this.bowFoam, this.smoke, this.steam, this.fire, this.spray, ...this.underPools];
    this.group.add(this.bowFoam.mesh, this.foam.mesh, this.smoke.mesh, this.steam.mesh, this.fire.mesh, this.spray.mesh);
    if (this.ownFlash) this.group.add(this.flash);
  }

  /** Ship reset: clear wake, smoke, spray and fire, and the explosion flash. */
  reset() {
    for (const p of [this.foam, this.bowFoam, this.smoke, this.steam, this.fire, this.spray]) p.clear();
    this.slap = [];
    this.slapMean = [];
    this.emitAcc.clear();
    this.wreck.reset();
    this.churn.clear();
    if (this.ownFlash) this.flash.intensity = 0;
  }

  shiftOrigin(dx: number, dz: number) {
    for (const p of [this.foam, this.bowFoam, this.smoke, this.steam, this.fire, this.spray]) p.shift(dx, dz);
    this.wreck.shiftOrigin(dx, dz);
    this.churn.shift(dx, dz);
    if (this.ownFlash) { this.flash.position.x -= dx; this.flash.position.z -= dz; }
  }

  /**
   * One-off bursts for the damage tools.
   *  - explosion: fireball + smoke in air; below the surface a flash, its gas rising in bubbles, and silt off
   *    the bottom if that is near. The white column and foam ring (height ∝ W^⅓ — rough figure) only from a
   *    charge shallow enough to vent: all of it to 1.5 W^⅓ m deep, none from 6 W^⅓.
   *  - sparks/debris for hammer blows, ice crumbs for the ice tool, grinding sparks for the slicer.
   */
  burst(kind: 'explosion' | 'hammer' | 'ice' | 'cut', p: THREE.Vector3, scale: number, underwater = false, normal?: THREE.Vector3) {
    const R = () => Math.random() - 0.5;
    const n = normal ?? new THREE.Vector3(0, 0, 0);
    if (kind === 'explosion') {
      const W3 = Math.cbrt(Math.max(scale, 0.1));
      this.flash.position.copy(p).addScaledVector(n, 4);
      this.flash.intensity = 4e5 * W3;
      if (underwater) {
        const deep = Math.max(0, -p.y), vents = 1 - THREE.MathUtils.smoothstep(deep, 1.5 * W3, 6 * W3);
        if (deep > 3) this.burstBelow(p, W3);
        if (vents < 0.02) return;
        this.onDisturb?.(p.x, p.z, 3 + 1.8 * W3, -Math.min(4, 0.55 * W3) * vents);
        const top = new THREE.Vector3(p.x, Math.max(p.y, 0) + 1, p.z);
        const N = Math.min(160, 30 + 18 * W3) * vents;
        for (let i = 0; i < N; i++) {
          const up = (10 + 14 * W3) * (0.4 + Math.random() * 0.8) * Math.sqrt(vents);
          this.spray.emit(top.x + R() * 2 * W3, top.y, top.z + R() * 2 * W3, R() * 6 * W3 + n.x * 3, up, R() * 6 * W3 + n.z * 3, 2.5 + Math.random() * 3, 1 + 0.6 * W3, 0.5 + 0.3 * W3, 0.85);
        }
        for (let i = 0; i < N; i++) {
          const a = Math.random() * Math.PI * 2, sp = (3 + Math.random() * 6) * W3 * 0.6;
          this.foam.emit(top.x, 0, top.z, Math.cos(a) * sp, 0, Math.sin(a) * sp, 40 + Math.random() * 40, 3 + W3, 0.3, 0.9);
        }
      } else {
        // Fill rate, not particle count, is what costs here: a few dozen big soft sprites stacked over the
        // screen cost more than the rest of the frame. So: a compact fireball of short-lived additive
        // puffs, then a smoke column of a few puffs whose growth is capped (≈ 6·W^⅓ m across at most),
        // which rises and thins out in about ten seconds.
        const nFire = Math.min(48, 10 + 5 * W3);
        for (let i = 0; i < nFire; i++) {
          const v = new THREE.Vector3(R(), R() + 0.3, R()).normalize().multiplyScalar((4 + Math.random() * 8) * W3 * 0.5).addScaledVector(n, 4 * W3);
          this.fire.emit(p.x, p.y, p.z, v.x, v.y, v.z, 0.35 + Math.random() * 0.45, 1.2 * W3, 1.6 * W3, 0.9);
        }
        const nSmoke = Math.min(28, 6 + 3 * W3);
        for (let i = 0; i < nSmoke; i++) {
          const v = new THREE.Vector3(R(), Math.random() * 0.6 + 0.2, R()).normalize().multiplyScalar((2 + Math.random() * 4) * Math.sqrt(W3)).addScaledVector(n, 2 * Math.sqrt(W3));
          const life = 6 + Math.random() * 6;
          this.smoke.emit(p.x + R() * W3, p.y + R() * W3, p.z + R() * W3, v.x, v.y + 2.5, v.z, life, 1.4 * W3, (4.5 * W3) / life, 0.55);
        }
        // Glowing fragments and sparks thrown out (cheap: tiny sprites).
        const nSpark = Math.min(80, 20 + 8 * W3);
        for (let i = 0; i < nSpark; i++) {
          const v = new THREE.Vector3(R(), R() + 0.4, R()).normalize().multiplyScalar((10 + Math.random() * 25) * Math.sqrt(W3)).addScaledVector(n, 8);
          this.fire.emit(p.x, p.y, p.z, v.x, v.y, v.z, 0.6 + Math.random() * 1.2, 0.18, 0.02, 1);
        }
      }
    } else if (kind === 'hammer' || kind === 'cut') {
      const N = kind === 'cut' ? 6 : Math.min(40, 5 + Math.log10(Math.max(scale, 10)) * 4);
      for (let i = 0; i < N; i++) {
        const v = n.clone().multiplyScalar(4 + Math.random() * 6).add(new THREE.Vector3(R() * 6, Math.random() * 5, R() * 6));
        this.fire.emit(p.x, p.y, p.z, v.x, v.y, v.z, 0.15 + Math.random() * 0.25, 0.12, 0.05, 1);
      }
      if (kind === 'hammer') for (let i = 0; i < 4; i++) this.smoke.emit(p.x, p.y, p.z, n.x * 2 + R(), 1, n.z * 2 + R(), 3, 0.6, 0.6, 0.35);
    } else if (kind === 'ice') {
      const big = Math.sqrt(scale);
      for (let i = 0; i < Math.min(90, 6 * scale); i++) {
        const v = n.clone().multiplyScalar(1 + Math.random() * 3).add(new THREE.Vector3(R() * 2, Math.random() * 2, R() * 2)).multiplyScalar(0.6 + 0.4 * big);
        this.spray.emit(p.x + R() * big, p.y + R() * big, p.z + R() * big, v.x, v.y, v.z, 1.5 + Math.random(), (0.3 + Math.random() * 0.4) * (0.7 + 0.3 * big), 0.2 * big, 0.9);
      }
    }
  }

  /** A blast with water all round it: the gas, broken up and rising, and the bottom stirred up if it is near. */
  private burstBelow(p: THREE.Vector3, W3: number) {
    const R = () => Math.random() - 0.5, k = this.particleScale, bed = this.phys?.groundY(p.x, p.z) ?? -Infinity;
    for (let i = Math.min(170, 30 + 16 * W3) * k; i > 0; i--) {
      this.bubbles.emit(p.x + R() * W3, p.y + R() * W3, p.z + R() * W3, R() * 5 * W3, (R() + 0.35) * 4 * W3, R() * 5 * W3,
        3 + Math.random() * 6, 0.4 + 0.25 * W3 * Math.random(), 0.5, 0.75);
    }
    const near = 1 - (p.y - bed) / (4 * W3);
    if (near <= 0) return;
    for (let i = Math.min(170, 25 + 14 * W3) * near * k; i > 0; i--) {
      const a = Math.random() * Math.PI * 2, out = W3 * (0.8 + 2.2 * Math.random()), up = Math.random() ** 2;
      this.silt.emit(p.x + R() * 2 * W3, bed + 0.5 + Math.random() * 2, p.z + R() * 2 * W3, Math.cos(a) * out, 0.4 + up * W3, Math.sin(a) * out,
        20 + 30 * Math.random(), 1.5 + 0.6 * W3, 0.3 + 0.4 * Math.random(), 0.2 + 0.25 * Math.random());
    }
  }

  /**
   * Trapped air driven out as a part of the hull goes under: a burst of white water and spray thrown
   * up from the surface, foam spreading on the water and a little mist. `strength` ≈ 0.2 (a porthole row
   * slipping under) … 3 (a whole section plunging, the break, the final plunge).
   */
  airBurst(p: THREE.Vector3, strength: number) {
    if (p.y < -15) { this.burstBelow(p, 2 * Math.max(0.2, strength)); return; }    // (far down, none of it reaches the surface)
    this.onDisturb?.(p.x, p.z, 3 + 2 * strength, -Math.min(2.5, 0.6 * strength));
    const R = () => Math.random() - 0.5;
    const s = Math.max(0.1, strength) * this.particleScale;
    const N = Math.min(220, Math.round(18 + 40 * s));
    for (let i = 0; i < N; i++) {
      const up = (3 + 9 * Math.random()) * Math.sqrt(s);
      this.spray.emit(p.x + R() * 4 * s, p.y + 0.3, p.z + R() * 4 * s, R() * 5 * s, up, R() * 5 * s, 1.5 + Math.random() * 2.5, 0.8 + s * 0.6, 0.8 + s * 0.4, 0.8);
    }
    for (let i = 0; i < N * 0.6; i++) {
      const a = Math.random() * Math.PI * 2, sp = (1 + Math.random() * 3) * Math.sqrt(s);
      this.foam.emit(p.x + R() * 3, 0, p.z + R() * 3, Math.cos(a) * sp, 0, Math.sin(a) * sp, 30 + Math.random() * 50, 2 + s, 0.25, 0.85);
    }
    for (let i = 0; i < Math.min(30, 4 + 6 * s); i++) {
      this.steam.emit(p.x + R() * 6, p.y + 1, p.z + R() * 6, R() * 2, 1.5 + Math.random() * 2, R() * 2, 4 + Math.random() * 4, 2 + s, 1.5, 0.35);
    }
  }

  /** Something falling into the sea: a crown of spray and a patch of foam of its own size, soon gone. */
  private splashBudget = 280;
  splash(p: THREE.Vector3, strength: number) {
    strength = Math.min(6, Math.max(0, strength));
    if (this.splashBudget <= 0 || !strength) return;
    const cost = Math.ceil((7 + 19 * strength) * this.particleScale);
    const fraction = Math.min(1, this.splashBudget / Math.max(cost, 1));
    this.splashBudget -= cost;
    this.onDisturb?.(p.x, p.z, 2 + 1.5 * strength, -Math.min(1.5, 0.35 * strength));
    const R = () => Math.random() - 0.5, s = strength, n = this.particleScale * fraction;
    for (let i = (5 + 14 * s) * n; i > 0; i--) {
      this.spray.emit(p.x + R() * 2 * s, p.y + 0.2, p.z + R() * 2 * s, R() * 4 * s, (3 + 7 * Math.random()) * Math.sqrt(s), R() * 4 * s,
        0.9 + Math.random() * 1.2, 0.35 + s * 0.5, 0.5 + s * 0.4, 0.7);
    }
    for (let i = (2 + 5 * s) * n; i > 0; i--) {
      const a = Math.random() * Math.PI * 2, v = (0.5 + Math.random() * 1.5) * Math.sqrt(s);
      this.foam.emit(p.x + R() * s, 0, p.z + R() * s, Math.cos(a) * v, 0, Math.sin(a) * v, 5 + Math.random() * 10, 0.8 + s * 1.2, 0.2, 0.7);
    }
  }

  /**
   * Air driven out of a flooding compartment. Water coming in at q m³/s pushes the same volume of
   * air out through the hatches, companionways and ventilators at the top of the space.
   *  - Vents above water: a jet of air at q / A (A = the open area) carrying mist and spray; the
   *    blast as a hold floods in seconds during the plunge.
   *  - Vents under water: the air rises as bubbles and boils up through the surface, weaker the
   *    deeper it escapes (the plume spreads and breaks up on the way up).
   * @param depth vent depth below the local sea surface (m; negative above it)
   */
  airVent(key: string, p: THREE.Vector3, q: number, ventArea: number, depth: number, surfY: number, dt: number) {
    if (dt <= 0 || q <= 0) return;
    const R = () => Math.random() - 0.5;
    if (depth < 0) {
      const v = Math.min(60, q / Math.max(0.5, ventArea));
      if (v < 4) return;
      const strength = clamp(v / 40, 0, 1.5);
      const n = this.rate(key, Math.min(140, 6 + v * 2.5), dt);
      for (let i = 0; i < n; i++) {
        const up = v * (0.35 + 0.35 * Math.random());
        this.steam.emit(p.x + R() * 3, p.y + 0.5, p.z + R() * 3, R() * v * 0.2, up, R() * v * 0.2,
          1.2 + Math.random() * 2, 1 + v * 0.05, 1.2 + v * 0.06, 0.25 + 0.35 * clamp(strength, 0, 1));
      }
      if (v > 15) {
        const m = this.rate(`${key}s`, (v - 15) * 3, dt);
        for (let i = 0; i < m; i++) this.spray.emit(p.x + R() * 2, p.y + 0.5, p.z + R() * 2, R() * v * 0.3, v * (0.3 + 0.4 * Math.random()), R() * v * 0.3, 1 + Math.random() * 1.5, 0.6 + Math.random(), 0.9, 0.7);
      }
    } else {
      const s = q * Math.exp(-depth / 35);
      if (s < 2) return;
      const r = 2 + Math.sqrt(s) * 0.8 + depth * 0.15;   // the bubble plume widens as it rises
      const n = this.rate(key, Math.min(90, 3 + s * 1.5), dt);
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2, d = Math.random() * r, sp = (0.8 + Math.random() * 2) * Math.sqrt(s / 10);
        this.foam.emit(p.x + Math.cos(a) * d, surfY, p.z + Math.sin(a) * d, Math.cos(a) * sp, 0, Math.sin(a) * sp, 15 + Math.random() * 30, 2 + Math.random() * 2.5, 0.25, 0.75);
      }
      const m = this.rate(`${key}s`, Math.min(40, s * 0.5), dt);
      for (let i = 0; i < m; i++) {
        const a = Math.random() * Math.PI * 2, d = Math.random() * r * 0.6;
        this.spray.emit(p.x + Math.cos(a) * d, surfY + 0.2, p.z + Math.sin(a) * d, R() * 2, (1 + Math.random() * 2.5) * Math.sqrt(Math.min(s, 60) / 10), R() * 2, 0.8 + Math.random(), 0.6 + Math.random() * 0.8, 0.8, 0.55);
      }
    }
  }

  /** Draw a pool that is not one of its own, as the camera saw things in the last update. */
  presentPool(p: ParticlePool) { p.present(this.eye); }

  private rate(key: string, perSec: number, dt: number): number {
    const a = (this.emitAcc.get(key) ?? 0) + perSec * dt * this.particleScale;
    const n = Math.floor(a);
    this.emitAcc.set(key, a - n);
    return n;
  }

  /**
   * Cavitation: where a blade tip goes fast enough for its depth the water boils in the vortex off it, and the bubbles
   * are left along the helix it has drawn and carried astern by the race. Deeper, slower or shorter: less. A torn edge
   * starts it sooner [E].
   */
  private cavitate(dt: number, screws: readonly ScrewNow[], toWorld: (x: number, y: number, z: number) => THREE.Vector3,
    surf: (x: number, z: number) => number, av: { x: number; y: number; z: number }, fwd: THREE.Vector3) {
    const R = () => Math.random() - 0.5, step = Math.min(dt, 0.05);
    for (const s of screws) {
      if (!s.share || Math.abs(s.omega) < 0.2) continue;
      const hub = toWorld(s.at.x, s.at.y, s.at.z), depth = surf(hub.x, hub.z) - hub.y;
      if (depth < -s.at.diameter / 2 || depth > 250) continue;
      const dir = Math.sign(s.rpm), race = dir * (1.5 + 3.5 * s.load);
      s.tips.forEach((t, k) => {
        if (!t) return;
        const v = Math.abs(s.omega) * Math.hypot(t.y, t.z);
        // Sample the swept blade at the waterline. An entry drives a trough;
        // a rising blade flings a sheet along its tangent, then sheds droplets.
        if (Math.abs(depth) < s.at.diameter * 0.5 + 0.5 && v > 1) {
          const phase = s.angle - 0.5 * s.omega * step;
          const y = t.y * Math.cos(phase) - t.z * Math.sin(phase);
          const z = t.y * Math.sin(phase) + t.z * Math.cos(phase);
          const p = toWorld(s.at.x + t.x, s.at.y + y, s.at.z + z);
          const tangent = toWorld(s.at.x + t.x, s.at.y + y - z * s.omega, s.at.z + z + y * s.omega).sub(p);
          const line = surf(p.x, p.z), band = 0.38 + Math.abs(tangent.y) * step / 2;
          const contact = Math.max(0, 1 - Math.abs(p.y - line) / band);
          if (contact > 0) {
            const lift = Math.min(13, Math.abs(tangent.y) * (tangent.y > 0 ? 0.47 : 0.26));
            const n = this.rate('blade' + s.key + k, 330 * contact * Math.min(1, v / 12), step);
            if (n) this.onDisturb?.(p.x, p.z, 2.6, Math.sign(tangent.y) * Math.min(0.32, lift * step) * contact);
            for (let j = 0; j < n; j++) {
              const vx = av.x * 0.7 + tangent.x * 0.27 - fwd.x * race + R() * 5;
              const vz = av.z * 0.7 + tangent.z * 0.27 - fwd.z * race + R() * 5;
              const rise = 1 + lift * (0.4 + Math.random() * 0.6);
              this.spray.emit(p.x + R(), line + 0.14, p.z + R(), vx, rise, vz, rise * 0.23 + 0.1, 0.22 + Math.random() * 0.42, 0.42, 0.85);
              if (j % 3 === 0) this.foam.emit(p.x, line, p.z, vx * 0.65, 0, vz * 0.65, 2 + Math.random(), 0.6, 0.65, 0.78);
            }
          }
        }
        const cav = smooth(0.2, 1.8, ((v * v) / (2 * 9.81 * (10 + Math.max(0, depth)))) * (s.torn ? 1.6 : 1));
        if (cav <= 0) return;
        for (let n = this.rate(`tip${s.key}${k}`, 75 * cav, step); n > 0; n--) {
          // Anywhere along the arc it has swept since the last frame.
          const a = s.angle - s.omega * step * Math.random(), c = Math.cos(a), q = Math.sin(a), f = 0.88 + 0.14 * Math.random();
          const w = toWorld(s.at.x + t.x - dir * Math.random() * 0.4, s.at.y + (t.y * c - t.z * q) * f, s.at.z + (t.y * q + t.z * c) * f);
          if (w.y > surf(w.x, w.z) - 0.2) continue;
          this.churn.emit(w.x, w.y, w.z, av.x * 0.15 - fwd.x * race + R() * 0.5, -fwd.y * race + R() * 0.5, av.z * 0.15 - fwd.z * race + R() * 0.5,
            1.1 + Math.random() * 1.5, 0.22 + Math.random() * 0.3, 0.45, 0.45 + 0.4 * cav);
        }
      });
    }
  }

  /** The ocean's visual clock (set each frame from main): what the foam's eddies turn on. */
  visualTime = 0;
  private readonly eye: Eye = { p: new THREE.Vector3(), right: new THREE.Vector3(), up: new THREE.Vector3(), fwd: new THREE.Vector3(), f: 1, aspect: 1 };

  update(dt: number, simTime: number, phys: ShipPhysics, toWorld: (x: number, y: number, z: number) => THREE.Vector3,
    camera: THREE.PerspectiveCamera, wind: { speed: number; fromDeg: number }, night: number, frameDt = dt) {
    this.phys = phys;
    this.simulate(dt, simTime, phys, toWorld, camera, wind, night, frameDt);
    const e = this.eye, q = camera.quaternion;
    e.p.copy(camera.position);
    e.right.set(1, 0, 0).applyQuaternion(q); e.up.set(0, 1, 0).applyQuaternion(q); e.fwd.set(0, 0, -1).applyQuaternion(q);
    e.f = 1 / Math.tan((camera.getEffectiveFOV() * Math.PI) / 360); e.aspect = camera.aspect || 1;
    for (const p of this.pools) p.present(e);
  }

  private simulate(dt: number, simTime: number, phys: ShipPhysics, toWorld: (x: number, y: number, z: number) => THREE.Vector3,
    camera: THREE.PerspectiveCamera, wind: { speed: number; fromDeg: number }, night: number, frameDt = dt) {
    const light = 1 - 0.94 * night;
    this.foam.setLight(light); this.bowFoam.setLight(light); this.smoke.setLight(light); this.steam.setLight(light);
    // The flash fades in real time, so a blast set off while paused doesn't stay lit.
    if (this.ownFlash) this.flash.intensity *= Math.exp(-frameDt * 9);
    camRight.value.set(1, 0, 0).applyQuaternion(camera.quaternion);
    camUp.value.set(0, 1, 0).applyQuaternion(camera.quaternion);
    if (dt <= 0) return;
    // Once she has broken, the screws and the stem are on different pieces, each with its own motion.
    const aft = phys.segments[phys.segments.length - 1].body, ar = aft.rotation(), av = aft.linvel();
    const aftFwd = new THREE.Vector3(1, 0, 0).applyQuaternion(new THREE.Quaternion(ar.x, ar.y, ar.z, ar.w));
    const v = phys.main.body.linvel();
    const rot = phys.main.body.rotation();
    const fwd = new THREE.Vector3(1, 0, 0).applyQuaternion(new THREE.Quaternion(rot.x, rot.y, rot.z, rot.w));
    const extra = this.surfaceExtra;
    const surf = extra ? (x: number, z: number) => this.waves.height(x, z, simTime) + extra(x, z) : (x: number, z: number) => this.waves.height(x, z, simTime);
    /** Velocity of the piece holding ship-frame x. */
    const velAt = (x: number) => phys.segmentAt(x).body.linvel();
    const keelUp = 1 - 2 * (rot.x * rot.x + rot.z * rot.z);   // 1 upright, −1 bottom up

    // ---- Propeller wash: each screw its own, while it turns and has blades to do it with ----
    const screws = this.screws();
    if (this.detail >= 0.5) this.cavitate(dt, screws, toWorld, surf, av, aftFwd);
    if (this.drawnSea) for (const s of screws) {
      const load = (Math.abs(s.rpm) / machinery.maxRpm) * Math.sqrt(s.share);
      if (load < 0.02) continue;
      const hub = toWorld(s.at.x, s.at.y, s.at.z);
      const depth = surf(hub.x, hub.z) - hub.y;
      if (depth > 18 || depth < -s.at.diameter / 2) continue;   // too deep to break the surface (sinking stern), or out of the water
      const vis = clamp(1.2 - depth / 14, 0, 1) * wetDisk(depth, s.at.diameter * 0.5 * Math.sqrt(Math.max(0, 1 - aftFwd.y ** 2)));      // shallower → whiter
      const dir = Math.sign(s.rpm);
      const jet = (2 + 6 * load) * dir;               // slipstream speed relative to the ship
      const n = this.rate(s.key, 45 * load * vis, dt);
      for (let i = 0; i < n; i++) {
        const back = dir > 0 ? -(4 + Math.random() * 10) : 6 + Math.random() * 14;
        // Each race as wide as its screw, spreading slowly: they run together only well astern.
        const lat = (Math.random() - 0.5) * s.at.diameter * 1.1, out = (Math.random() - 0.5) * (1 + 2 * load) + Math.sign(s.at.z) * 0.3 * load;
        const w = toWorld(s.at.x + back, 0, s.at.z + lat);
        const jx = -aftFwd.x * jet * 0.6 - aftFwd.z * out, jz = -aftFwd.z * jet * 0.6 + aftFwd.x * out;
        this.foam.emit(w.x, 0, w.z, av.x * 0.2 + jx, 0, av.z * 0.2 + jz, 38 + Math.random() * 46, 3 + Math.random() * 3 * load + s.at.diameter * 0.25, 0.25 + 0.2 * Math.random(), 0.75 * vis);
      }
    }
    // ---- Bow wave ----
    // The stem pushes the water aside: a white crest piles up against both bows (∝ speed²), spray
    // is thrown up at the stem at speed (∝ speed³), and the broken water is shed outward at about a
    // third of the ship's speed, which leaves the diverging Kelvin lines (≈19.5°) behind her.
    const u = v.x * fwd.x + v.z * fwd.z;               // speed ahead through the water
    const sp = clamp((u - 0.8) / 10.5, 0, 1.5);        // 0 below ~1.5 kn, 1 at 22 kn
    const L = phys.p.lengthBP;
    const stem = toWorld(L - 1, 10.5, 0);
    const stemDepth = surf(stem.x, stem.z) - stem.y;   // the stem's waterline still at the surface?
    if (sp > 0 && Math.abs(stemDepth) < 4 && keelUp > 0.7) {
      const latX = -fwd.z, latZ = fwd.x;               // starboard in the world (ship +z)
      // (A simulated sea raises and whitens the crest itself: only its lip is left to these.)
      const crestN = this.rate('bow', (this.drawnSea ? 260 : 80) * sp * sp, dt);
      for (let i = 0; i < crestN; i++) {
        const side = i % 2 ? 1 : -1;
        const along = Math.pow(Math.random(), 1.8);     // densest right at the stem
        const x = L - 1.5 - along * 38;
        const w = toWorld(x, 10.5, side * phys.hull.halfBreadth(x, 10.5) * (1.02 + Math.random() * 0.06));
        const out = side * u * (0.28 + 0.14 * Math.random()) * (1 - 0.5 * along);
        // The crest is pushed along by the bow (it stands with the ship), then falls behind as it
        // spreads: carried at part of her speed, slowing in the water.
        const carry = u * (0.55 - 0.35 * along);
        this.bowFoam.emit(w.x, 0, w.z, latX * out + fwd.x * carry, 0, latZ * out + fwd.z * carry,
          5 + Math.random() * 10 * (1 - along * 0.5), 3 + Math.random() * 3 + 3 * sp * (1 - along), 0.5, 1 - 0.3 * along);
      }
      // Shoulder wash: a lighter line of broken water down the sides.
      const sideN = this.rate('shoulder', 40 * sp * sp, dt);
      for (let i = 0; i < sideN; i++) {
        const side = i % 2 ? 1 : -1;
        const x = L * (0.35 + 0.5 * Math.random());
        const w = toWorld(x, 10.5, side * phys.hull.halfBreadth(x, 10.5) * 1.04);
        const out = side * u * (0.08 + 0.08 * Math.random());
        this.bowFoam.emit(w.x, 0, w.z, latX * out, 0, latZ * out, 6 + Math.random() * 8, 1.5 + Math.random() * 1.5, 0.3, 0.45);
      }
      // The crest itself: broken water standing up against the bow (≈2–3 m at 22 kn), carried
      // with the ship so it stays at the bow; seen from the side, not just from above.
      const wallN = this.rate('bowWall', 280 * sp * sp * this.detail, dt);
      for (let i = 0; i < wallN; i++) {
        const side = i % 2 ? 1 : -1;
        const along = Math.pow(Math.random(), 1.4);
        const x = L - 2 - along * 30;
        const hb = phys.hull.halfBreadth(x, 10.5);
        const w = toWorld(x, 10.5, side * (hb + 0.6 + Math.random() * 1.2));
        const outS = side * u * (0.06 + 0.08 * Math.random());
        const rise = (0.8 + 1.6 * Math.random()) * sp * (1 - 0.6 * along);
        this.spray.emit(w.x, surf(w.x, w.z) + 0.3, w.z, v.x * 0.55 + latX * outS, rise, v.z * 0.55 + latZ * outS,
          0.7 + Math.random() * 0.8, 2.2 + Math.random() * 2 + 1.5 * sp, 1.5, 0.8 - 0.35 * along);
      }
      // Spray thrown up and forward at the stem.
      const sprayN = this.rate('stem', 70 * sp * sp * sp * this.detail, dt);
      for (let i = 0; i < sprayN; i++) {
        const side = i % 2 ? 1 : -1;
        const x = L - 1 - Math.random() * 6;
        const w = toWorld(x, 10.8 - stemDepth * 0.2, side * phys.hull.halfBreadth(x, 10.5));
        const outS = side * u * (0.25 + 0.2 * Math.random());
        const upS = (1.5 + 3 * Math.random()) * sp;
        this.spray.emit(w.x, surf(w.x, w.z) + 0.4, w.z, v.x * 0.5 + latX * outS, upS, v.z * 0.5 + latZ * outS,
          0.7 + Math.random() * 0.8, 0.8 + Math.random() * 1.2, 1.4, 0.55);
      }
    }
    // ---- Waves slapping the hull ----
    // Water rising fast against the side (a crest meeting the hull, or the hull pitching and rolling
    // into the sea) is thrown up as spray, ∝ the excess relative speed. Sampled along the waterline.
    if (dt > 1e-4 && this.detail >= 0.5) {                 // paused: no time has passed, nothing rises (far off: none seen)
      const N = 22, xa = -phys.hull.counterLength + 6, xb = phys.hull.LBP - 4, wl = 10.5;
      for (let i = 0; i < N; i++) {
        const x = xa + ((i + 0.5) / N) * (xb - xa);
        const hb = phys.hull.halfBreadth(x, wl);
        for (const side of [1, -1]) {
          const k = i * 2 + (side > 0 ? 0 : 1);
          const w = toWorld(x, wl, side * hb);
          const px = w.x, py = w.y, pz = w.z;
          const o = toWorld(x, wl, side * (hb + 1));
          const ox = o.x - px, oz = o.z - pz;
          const rel = surf(px, pz) - py;                  // water above the design waterline here
          const prev = this.slap[k];
          this.slap[k] = rel;
          // Slow mean of the local water level, so loading, trim and heel don't read as "slap".
          const m = this.slapMean[k] ?? rel;
          this.slapMean[k] = m + (rel - m) * Math.min(1, dt * 0.25);
          if (prev === undefined || Math.abs(rel - m) > 5 || rel > 8) continue;
          const rise = Math.min(8, (rel - prev) / dt);    // m/s, water climbing the side (capped: a sea-state change is not a slap)
          const n = this.rate(`slap${k}`, Math.min(6, Math.max(0, rise - 0.8)) * 75, dt);
          const pv = n > 0 ? velAt(x) : v;
          for (let j = 0; j < n; j++) {
            // A sheet runs up the plating and breaks: many fine, thin puffs along the whole stretch, most of them low.
            const high = Math.random() ** 2, up = 1.2 + rise * (0.8 + 2.6 * high);
            const out = 0.5 + Math.random() * 1.8;
            const dx = (Math.random() + Math.random() - 1) * (xb - xa) / N;
            const fx = fwd.x * dx, fz = fwd.z * dx;
            // (Thrown out and up, and left behind by the hull: it has no business keeping up with her as a cloud at her side.)
            this.spray.emit(px + fx + ox * 0.3, surf(px, pz) + 0.2, pz + fz + oz * 0.3, pv.x * 0.25 + ox * out, up, pv.z * 0.25 + oz * out,
              0.7 + Math.random() * 0.9 + high * 0.6, 0.5 + Math.random() * 0.8, 2.4, 0.2 + 0.25 * Math.random());
          }
        }
      }
    }
    // The foam lies on the sea and goes where its surface goes: the wind's drag and the slow eddies (the same field the
    // simulated sea carries its own wake by), so a wake drifts, meanders and breaks into patches instead of standing still.
    const flowT = this.visualTime % FLOW_PERIOD, wdr = (wind.fromDeg * Math.PI) / 180, drag = 0.035 * wind.speed;
    const driftX = -Math.cos(wdr) * drag, driftZ = -Math.sin(wdr) * drag;
    const onSurface = (x: number, z: number, out: { x: number; z: number }) => { surfaceFlow(x, z, flowT, out); out.x += driftX; out.z += driftZ; };
    this.bowFoam.update(dt, (t) => (t < 0.03 ? t / 0.03 : Math.pow(1 - t, 0.9)), surf, 0.35, { x: 0, z: 0 }, 0, onSurface);
    this.foam.update(dt, (t) => (t < 0.05 ? t / 0.05 : Math.pow(1 - t, 1.6)), surf, 0.25, { x: 0, z: 0 }, 0, onSurface);

    this.splashBudget = 280;
    // ---- Funnel smoke (funnels 1–3) ----
    const wd = (wind.fromDeg * Math.PI) / 180;
    const windV = { x: -Math.cos(wd) * wind.speed, z: -Math.sin(wd) * wind.speed };
    const pr = phys.propulsion, firing = (0.12 + 0.88 * pr.firing) * pr.steamAvailable;
    phys.p.funnels.forEach((f, idx) => {
      // Each funnel smokes only while the fires in its own two boiler rooms burn.
      const fired = firing * (pr.fires[idx] ?? 1);
      if (!f.smoke || fired < 0.02 || this.funnelGone[idx]) return;
      const top = phys.p.funnelTopHeight;
      const w = toWorld(f.x, top - 2, 0); // funnels[].x is already the raked top centre
      const n = this.rate(`funnel${idx}`, 16 * fired, dt);
      const fv = velAt(f.x);
      for (let i = 0; i < n; i++) {
        this.smoke.emit(w.x + (Math.random() - 0.5) * 3, w.y, w.z + (Math.random() - 0.5) * 3,
          fv.x * 0.9, 3 + 2 * fired, fv.z * 0.9, 30 + Math.random() * 25, 8 + Math.random() * 3, 1.0 + Math.random() * 0.6,
          0.35 + 0.3 * fired);
      }
    });
    this.smoke.update(dt, (t) => (t < 0.008 ? t / 0.008 : Math.pow(1 - t, 1.3)), null, 0.35, windV, 0.6);

    // ---- Whistle steam (white plume while the valve is open) ----
    if (this.whistleOn && !this.funnelGone[0]) {
      const f = phys.p.funnels[0];
      const w = toWorld(f.x + 4.8, phys.p.funnelTopHeight - 5, 0); // whistle on the forward face
      const n = this.rate('whistle', 40, dt);
      for (let i = 0; i < n; i++) this.steam.emit(w.x, w.y, w.z, v.x + (Math.random() - 0.5) * 2, 6 + Math.random() * 3, v.z + (Math.random() - 0.5) * 2, 3 + Math.random() * 2, 1, 2.2, 0.8);
    }
    this.steam.update(dt, (t) => Math.pow(1 - t, 1.5), null, 1.2, windV, 1);
    this.fire.setLight(1);
    this.fire.update(dt, (t) => Math.pow(1 - t, 2), null, 2.5, windV, 3);
    this.spray.setLight(light);
    this.sprayGravity(dt, simTime);
    this.spray.update(dt, (t) => (t < 0.05 ? t / 0.05 : Math.pow(1 - t, 1.2)), null, 0.9, windV, -6);
  }

  /** What drifts under water, lit as the water there is (`light` 0…1). Call before update, which draws it. */
  updateUnderwater(dt: number, light: number) {
    for (const p of this.underPools) p.setLight(light);
    if (dt <= 0) return;
    const b = this.bubbles;
    b.update(dt, (t) => (t < 0.06 ? t / 0.06 : Math.pow(1 - t, 1.4)), null, 0.5, STILL, 1.6);
    this.wake.update(dt, (t) => (t < 0.15 ? t / 0.15 : Math.pow(1 - t, 1.2)), null, 0.4, STILL, 0.15);
    const c = this.churn;
    c.update(dt, (t) => (t < 0.04 ? t / 0.04 : Math.pow(1 - t, 1.3)), null, 0.6, STILL, 0.9);
    for (let i = 0; i < c.count; i++) if (c.py[i] > -0.3) c.age[i] = c.life[i];
    this.silt.update(dt, (t) => (t < 0.025 ? t / 0.025 : Math.pow(1 - t, 1.1)), null, 0.14, STILL, 0.05);
    // (Bubbles that reach the surface are gone.)
    for (let i = 0; i < b.count; i++) if (b.py[i] > -0.5) b.age[i] = b.life[i];
  }

  /** Water thrown up falls back (the pool's 'rise' handles terminal velocity; this adds gravity). */
  private sprayGravity(dt: number, t: number) {
    const s = this.spray;
    for (let i = 0; i < s.count; i++) {
      s.vy[i] -= 9.81 * dt * 0.6;
      // Back in the sea: gone (it used to go on falling as white puffs under water).
      if (s.vy[i] < 0 && s.py[i] < 4 && s.py[i] < this.waves.height(s.px[i], s.pz[i], t) - 0.4) s.age[i] = s.life[i];
    }
  }

  set visible(v: boolean) { this.group.visible = v; }
}
