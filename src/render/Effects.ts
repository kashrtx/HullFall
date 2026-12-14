import * as THREE from 'three/webgpu';
import { instancedBufferAttribute, texture, uv, float, uniform } from 'three/tsl';
import type { WaveField } from '../world/Waves';
import type { ShipPhysics } from '../ship/ShipPhysics';
import { machinery } from '../ship/titanic/machinery';
import { clamp, rng } from '../core/math';

function softTexture(kind: 'foam' | 'smoke'): THREE.Texture {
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

/** Pool of camera-facing or sea-lying quads with per-instance opacity. */
class ParticlePool {
  readonly mesh: THREE.InstancedMesh;
  readonly alpha: Float32Array;
  private alphaAttr: THREE.InstancedBufferAttribute;
  readonly px: Float32Array; readonly py: Float32Array; readonly pz: Float32Array;
  readonly vx: Float32Array; readonly vy: Float32Array; readonly vz: Float32Array;
  readonly age: Float32Array; readonly life: Float32Array; readonly size0: Float32Array; readonly grow: Float32Array;
  readonly a0: Float32Array; readonly spin: Float32Array;
  readonly flat: boolean;
  private next = 0;
  private base: THREE.Color;
  /** Unlit particles: colour is scaled by the scene's light level each frame. */
  readonly tint = uniform(new THREE.Color());
  setLight(l: number) { (this.tint.value as THREE.Color).copy(this.base).multiplyScalar(l); }
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private s = new THREE.Vector3();
  private p = new THREE.Vector3();
  private flatQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
  private zq = new THREE.Quaternion();
  private Z = new THREE.Vector3(0, 0, 1);

  /** Height kept above the sea surface by flat particles (m): clears the shader's fine ripples. */
  readonly lift: number;

  constructor(readonly n: number, tex: THREE.Texture, color: THREE.Color, opts: { flat: boolean; blending?: THREE.Blending; lift?: number }) {
    const geo = new THREE.PlaneGeometry(1, 1);
    this.alpha = new Float32Array(n);
    this.alphaAttr = new THREE.InstancedBufferAttribute(this.alpha, 1);
    this.alphaAttr.setUsage(THREE.DynamicDrawUsage);
    const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: true });
    const tx = texture(tex, uv());
    const a = instancedBufferAttribute(this.alphaAttr, 'float') as unknown as ReturnType<typeof float>;
    this.base = color.clone();
    mat.colorNode = this.tint;
    mat.opacityNode = tx.a.mul(a);
    if (opts.blending !== undefined) mat.blending = opts.blending;
    this.mesh = new THREE.InstancedMesh(geo, mat, n);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.flat = opts.flat;
    this.lift = opts.lift ?? 0.12;
    const f = () => new Float32Array(n);
    this.px = f(); this.py = f(); this.pz = f(); this.vx = f(); this.vy = f(); this.vz = f();
    this.age = f().fill(1); this.life = f(); this.size0 = f(); this.grow = f(); this.a0 = f(); this.spin = f();
    this.m.makeScale(0, 0, 0);
    for (let i = 0; i < n; i++) this.mesh.setMatrixAt(i, this.m);
  }

  get material() { return this.mesh.material as THREE.MeshBasicNodeMaterial; }

  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number, grow: number, a0: number) {
    const i = this.next;
    this.next = (this.next + 1) % this.n;
    this.px[i] = x; this.py[i] = y; this.pz[i] = z;
    this.vx[i] = vx; this.vy[i] = vy; this.vz[i] = vz;
    this.age[i] = 0; this.life[i] = life; this.size0[i] = size; this.grow[i] = grow; this.a0[i] = a0;
    this.spin[i] = Math.random() * Math.PI * 2;
  }

  shift(dx: number, dz: number) {
    for (let i = 0; i < this.n; i++) { this.px[i] -= dx; this.pz[i] -= dz; }
  }

  /** Remove every live particle at once. */
  clear() {
    this.age.fill(1); this.life.fill(0); this.alpha.fill(0);
    this.alphaAttr.needsUpdate = true;
  }

  /**
   * Integrate and write instance data. `surface(x,z)` pins flat particles to the sea; `force` is a
   * per-particle acceleration hook (drag, buoyancy, wind).
   */
  update(dt: number, camQ: THREE.Quaternion, alphaCurve: (t: number) => number,
    surface: ((x: number, z: number) => number) | null, drag: number, wind: { x: number; z: number }, rise = 0) {
    const k = Math.exp(-drag * dt);
    for (let i = 0; i < this.n; i++) {
      if (this.age[i] >= this.life[i]) { this.alpha[i] = 0; continue; }
      this.age[i] += dt;
      const t = this.age[i] / this.life[i];
      // Velocity relaxes toward the ambient flow (still water / wind) — particles stay in the world frame.
      this.vx[i] = wind.x + (this.vx[i] - wind.x) * k;
      this.vz[i] = wind.z + (this.vz[i] - wind.z) * k;
      this.vy[i] = rise + (this.vy[i] - rise) * k;
      this.px[i] += this.vx[i] * dt; this.pz[i] += this.vz[i] * dt;
      this.py[i] = surface ? surface(this.px[i], this.pz[i]) + this.lift + (i % 7) * 0.012 : this.py[i] + this.vy[i] * dt;
      const size = this.size0[i] + this.grow[i] * this.age[i];
      this.alpha[i] = this.a0[i] * alphaCurve(t);
      this.p.set(this.px[i], this.py[i], this.pz[i]);
      this.s.set(size, size, size);
      if (this.flat) {
        this.zq.setFromAxisAngle(this.Z, this.spin[i]);
        this.q.copy(this.flatQ).multiply(this.zq);
      } else {
        this.zq.setFromAxisAngle(this.Z, this.spin[i] + this.age[i] * 0.05);
        this.q.copy(camQ).multiply(this.zq);
      }
      this.m.compose(this.p, this.q, this.s);
      this.mesh.setMatrixAt(i, this.m);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.alphaAttr.needsUpdate = true;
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
  readonly flash = new THREE.PointLight(0xffb060, 0, 600, 1.6);
  private emitAcc = new Map<string, number>();
  particleScale = 1;
  whistleOn = false;

  /** Funnels that have come down (no smoke, no whistle steam). */
  funnelGone: readonly boolean[] = [];

  constructor(private waves: WaveField) {
    this.foam = new ParticlePool(5000, softTexture('foam'), new THREE.Color(0.92, 0.96, 0.97), { flat: true });
    this.smoke = new ParticlePool(3000, softTexture('smoke'), new THREE.Color(0.3, 0.28, 0.26), { flat: false });
    this.steam = new ParticlePool(1500, softTexture('smoke'), new THREE.Color(0.95, 0.95, 0.95), { flat: false });
    this.fire = new ParticlePool(400, softTexture('smoke'), new THREE.Color(1.0, 0.55, 0.18), { flat: false, blending: THREE.AdditiveBlending });
    this.spray = new ParticlePool(2500, softTexture('smoke'), new THREE.Color(0.9, 0.93, 0.95), { flat: false });
    this.bowFoam = new ParticlePool(5000, softTexture('foam'), new THREE.Color(0.97, 0.99, 1.0), { flat: true, lift: 0.4 });
    this.foam.mesh.renderOrder = 2;
    this.bowFoam.mesh.renderOrder = 2;
    this.group.add(this.bowFoam.mesh, this.foam.mesh, this.smoke.mesh, this.steam.mesh, this.fire.mesh, this.spray.mesh, this.flash);
  }

  /** Ship reset: clear wake, smoke, spray and fire, and the explosion flash. */
  reset() {
    for (const p of [this.foam, this.bowFoam, this.smoke, this.steam, this.fire, this.spray]) p.clear();
    this.slap = [];
    this.slapMean = [];
    this.emitAcc.clear();
    this.flash.intensity = 0;
  }

  shiftOrigin(dx: number, dz: number) {
    for (const p of [this.foam, this.bowFoam, this.smoke, this.steam, this.fire, this.spray]) p.shift(dx, dz);
    this.flash.position.x -= dx; this.flash.position.z -= dz;
  }

  /**
   * One-off bursts for the damage tools.
   *  - explosion: fireball + smoke in air; below the surface a white water column, a foam ring and a
   *    flash under the water (column height ∝ W^⅓ — rough figure).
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
        const top = new THREE.Vector3(p.x, Math.max(p.y, 0) + 1, p.z);
        const N = Math.min(160, 30 + 18 * W3);
        for (let i = 0; i < N; i++) {
          const up = (10 + 14 * W3) * (0.4 + Math.random() * 0.8);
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
      for (let i = 0; i < 6; i++) {
        const v = n.clone().multiplyScalar(1 + Math.random() * 3).add(new THREE.Vector3(R() * 2, Math.random() * 2, R() * 2));
        this.spray.emit(p.x, p.y, p.z, v.x, v.y, v.z, 1.5 + Math.random(), 0.3 + Math.random() * 0.4, 0.2, 0.9);
      }
    }
  }

  /**
   * Trapped air driven out as a part of the hull goes under: a burst of white water and spray thrown
   * up from the surface, foam spreading on the water and a little mist. `strength` ≈ 0.2 (a porthole row
   * slipping under) … 3 (a whole section plunging, the break, the final plunge).
   */
  airBurst(p: THREE.Vector3, strength: number) {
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

  private rate(key: string, perSec: number, dt: number): number {
    const a = (this.emitAcc.get(key) ?? 0) + perSec * dt * this.particleScale;
    const n = Math.floor(a);
    this.emitAcc.set(key, a - n);
    return n;
  }

  update(dt: number, simTime: number, phys: ShipPhysics, toWorld: (x: number, y: number, z: number) => THREE.Vector3,
    camQ: THREE.Quaternion, wind: { speed: number; fromDeg: number }, night: number, frameDt = dt) {
    const light = 1 - 0.94 * night;
    this.foam.setLight(light); this.bowFoam.setLight(light); this.smoke.setLight(light); this.steam.setLight(light);
    // The flash fades in real time, so a blast set off while paused doesn't stay lit.
    this.flash.intensity *= Math.exp(-frameDt * 9);
    if (dt <= 0) return;
    const pr = phys.propulsion;
    const v = phys.body.linvel();
    const rot = phys.body.rotation();
    const fwd = new THREE.Vector3(1, 0, 0).applyQuaternion(new THREE.Quaternion(rot.x, rot.y, rot.z, rot.w));
    const extra = this.surfaceExtra;
    const surf = extra ? (x: number, z: number) => this.waves.height(x, z, simTime) + extra(x, z) : (x: number, z: number) => this.waves.height(x, z, simTime);
    const P = machinery.propellers;

    // ---- Propeller wash ----
    const screws = [
      { key: 'port', rpm: pr.engines.port.rpm, p: P.port },
      { key: 'stbd', rpm: pr.engines.starboard.rpm, p: P.starboard },
      { key: 'centre', rpm: pr.turbineRpm, p: P.centre },
    ];
    for (const s of screws) {
      const load = Math.abs(s.rpm) / machinery.maxRpm;
      if (load < 0.02) continue;
      const hub = toWorld(s.p.x, s.p.y, s.p.z);
      const depth = surf(hub.x, hub.z) - hub.y;
      if (depth > 18) continue;                       // too deep to break the surface (sinking stern)
      const vis = clamp(1.2 - depth / 14, 0, 1);      // shallower → whiter
      const dir = Math.sign(s.rpm);
      const jet = (2 + 6 * load) * dir;               // slipstream speed relative to the ship
      const n = this.rate(s.key, 70 * load * vis, dt);
      for (let i = 0; i < n; i++) {
        const back = dir > 0 ? -(4 + Math.random() * 10) : 6 + Math.random() * 14;
        const lat = (Math.random() - 0.5) * s.p.diameter * 0.9;
        const w = toWorld(s.p.x + back, 0, s.p.z + lat);
        const jx = -fwd.x * jet * 0.6 + (Math.random() - 0.5) * 1.5, jz = -fwd.z * jet * 0.6 + (Math.random() - 0.5) * 1.5;
        this.foam.emit(w.x, 0, w.z, v.x * 0.2 + jx, 0, v.z * 0.2 + jz, 40 + Math.random() * 70, 3 + Math.random() * 3 * load + s.p.diameter * 0.25, 0.12 + 0.08 * Math.random(), 0.75 * vis);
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
    if (sp > 0 && Math.abs(stemDepth) < 4) {
      const latX = -fwd.z, latZ = fwd.x;               // starboard in the world (ship +z)
      const crestN = this.rate('bow', 260 * sp * sp, dt);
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
      const wallN = this.rate('bowWall', 280 * sp * sp, dt);
      for (let i = 0; i < wallN; i++) {
        const side = i % 2 ? 1 : -1;
        const along = Math.pow(Math.random(), 1.4);
        const x = L - 2 - along * 30;
        const hb = phys.hull.halfBreadth(x, 10.5);
        const w = toWorld(x, 10.5, side * (hb + 0.6 + Math.random() * 1.2));
        const outS = side * u * (0.06 + 0.08 * Math.random());
        const rise = (0.8 + 1.6 * Math.random()) * sp * (1 - 0.6 * along);
        this.spray.emit(w.x, surf(w.x, w.z) + 0.3, w.z, v.x * 0.92 + latX * outS, rise, v.z * 0.92 + latZ * outS,
          0.7 + Math.random() * 0.8, 2.2 + Math.random() * 2 + 1.5 * sp, 1.5, 0.8 - 0.35 * along);
      }
      // Spray thrown up and forward at the stem.
      const sprayN = this.rate('stem', 70 * sp * sp * sp, dt);
      for (let i = 0; i < sprayN; i++) {
        const side = i % 2 ? 1 : -1;
        const x = L - 1 - Math.random() * 6;
        const w = toWorld(x, 10.8 - stemDepth * 0.2, side * phys.hull.halfBreadth(x, 10.5));
        const outS = side * u * (0.25 + 0.2 * Math.random());
        const upS = (1.5 + 3 * Math.random()) * sp;
        this.spray.emit(w.x, surf(w.x, w.z) + 0.4, w.z, v.x * 0.7 + latX * outS, upS, v.z * 0.7 + latZ * outS,
          0.7 + Math.random() * 0.8, 0.8 + Math.random() * 1.2, 1.4, 0.55);
      }
    }
    // ---- Waves slapping the hull ----
    // Water rising fast against the side (a crest meeting the hull, or the hull pitching and rolling
    // into the sea) is thrown up as spray, ∝ the excess relative speed. Sampled along the waterline.
    if (dt > 1e-4) {                                       // paused: no time has passed, nothing rises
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
          const n = this.rate(`slap${k}`, Math.max(0, rise - 0.7) * 55, dt);
          for (let j = 0; j < n; j++) {
            const up = 3 + rise * (1.6 + Math.random() * 1.8);   // sheet runs up the plating, then breaks
            const out = 0.6 + Math.random() * 1.6;
            const dx = (Math.random() - 0.5) * 6;
            const fx = fwd.x * dx, fz = fwd.z * dx;
            this.spray.emit(px + fx + ox * 0.3, surf(px, pz) + 0.2, pz + fz + oz * 0.3, v.x + ox * out, up, v.z + oz * out,
              1.2 + Math.random() * 1.4, 1.0 + Math.random() * 1.5, 2.2, 0.7);
          }
        }
      }
    }
    this.bowFoam.update(dt, camQ, (t) => (t < 0.03 ? t / 0.03 : Math.pow(1 - t, 0.9)), surf, 0.35, { x: 0, z: 0 });
    this.foam.update(dt, camQ, (t) => (t < 0.05 ? t / 0.05 : Math.pow(1 - t, 1.6)), surf, 0.25, { x: 0, z: 0 });

    // ---- Funnel smoke (funnels 1–3) ----
    const wd = (wind.fromDeg * Math.PI) / 180;
    const windV = { x: -Math.cos(wd) * wind.speed, z: -Math.sin(wd) * wind.speed };
    const firing = (0.12 + 0.88 * pr.firing) * pr.steamAvailable;
    phys.p.funnels.forEach((f, idx) => {
      if (!f.smoke || firing < 0.02 || this.funnelGone[idx]) return;
      const top = phys.p.funnelTopHeight;
      const w = toWorld(f.x, top + 1, 0); // funnels[].x is already the raked top centre
      const n = this.rate(`funnel${idx}`, 16 * firing, dt);
      for (let i = 0; i < n; i++) {
        this.smoke.emit(w.x + (Math.random() - 0.5) * 3, w.y, w.z + (Math.random() - 0.5) * 3,
          v.x * 0.9, 3 + 2 * firing, v.z * 0.9, 30 + Math.random() * 25, 8 + Math.random() * 3, 1.0 + Math.random() * 0.6,
          0.35 + 0.3 * firing);
      }
    });
    this.smoke.update(dt, camQ, (t) => (t < 0.008 ? t / 0.008 : Math.pow(1 - t, 1.3)), null, 0.35, windV, 0.6);

    // ---- Whistle steam (white plume while the valve is open) ----
    if (this.whistleOn && !this.funnelGone[0]) {
      const f = phys.p.funnels[0];
      const w = toWorld(f.x + 4.8, phys.p.funnelTopHeight - 5, 0); // whistle on the forward face
      const n = this.rate('whistle', 40, dt);
      for (let i = 0; i < n; i++) this.steam.emit(w.x, w.y, w.z, v.x + (Math.random() - 0.5) * 2, 6 + Math.random() * 3, v.z + (Math.random() - 0.5) * 2, 3 + Math.random() * 2, 1, 2.2, 0.8);
    }
    this.steam.update(dt, camQ, (t) => Math.pow(1 - t, 1.5), null, 1.2, windV, 1);
    this.fire.setLight(1);
    this.fire.update(dt, camQ, (t) => Math.pow(1 - t, 2), null, 2.5, windV, 3);
    this.spray.setLight(light);
    this.sprayGravity(dt);
    this.spray.update(dt, camQ, (t) => (t < 0.05 ? t / 0.05 : Math.pow(1 - t, 1.2)), null, 0.4, windV, -6);
  }

  /** Water thrown up falls back (the pool's 'rise' handles terminal velocity; this adds gravity). */
  private sprayGravity(dt: number) {
    const s = this.spray;
    for (let i = 0; i < s.n; i++) if (s.age[i] < s.life[i]) s.vy[i] -= 9.81 * dt * 0.6;
  }

  set visible(v: boolean) { this.group.visible = v; }
}
