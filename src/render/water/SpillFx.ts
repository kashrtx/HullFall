import * as THREE from 'three/webgpu';
import { ParticlePool, softTexture } from '../Effects';
import { G } from '../../core/math';
import type { Inlet } from '../../sim/FloodFlows';

/** Particles a second for all the streams together at full particle density, and how many jets' drops live at once. */
const BUDGET = 900, JET_DROPS = 1500, BOIL_PUFFS = 900, AIR_BUBBLES = 1100, FROTH = 700;

/**
 * Water coming into her: a jet from each hole as hard as its head of water drives it, falling as a jet does and
 * bursting where it lands; a curtain over a bulkhead; a boil where the hole is drowned; and outside, the sea drawn
 * to the hole. The air it drives out of her, and what it carries in with it, rises in bubbles: outside to burst in
 * froth on the sea, inside to the water's surface. Seen in the cutaway and through whatever is open.
 */
export class SpillFx {
  readonly group = new THREE.Group();
  private readonly jet = new ParticlePool(JET_DROPS, softTexture('smoke'), new THREE.Color(0.7, 0.86, 0.9), { flat: false });
  private readonly boil = new ParticlePool(BOIL_PUFFS, softTexture('foam'), new THREE.Color(0.75, 0.9, 0.93), { flat: false });
  private readonly air = new ParticlePool(AIR_BUBBLES, softTexture('foam'), new THREE.Color(0.85, 0.96, 1), { flat: false });
  private readonly froth = new ParticlePool(FROTH, softTexture('foam'), new THREE.Color(0.93, 0.97, 0.98), { flat: true, lift: 0.15 });
  readonly pools = [this.jet, this.boil, this.air, this.froth];
  /** Where each bubble bursts: the inner water's level, or NaN for the sea's surface. */
  private readonly burst = new Float32Array(AIR_BUBBLES);
  /** The height each drop of a jet lands at. */
  private readonly land = new Float32Array(JET_DROPS);
  private readonly owed: number[] = [];
  private readonly a = new THREE.Vector3();
  private readonly d = new THREE.Vector3();

  constructor() {
    this.froth.mesh.renderOrder = 2;
    for (const p of this.pools) this.group.add(p.mesh);
    this.jet.track(this.land);
    this.air.track(this.burst);
  }

  shiftOrigin(dx: number, dz: number) { for (const p of this.pools) p.shift(dx, dz); }
  clear() { for (const p of this.pools) p.clear(); }

  /**
   * @param dt real seconds (0 while paused): falling water is shown at its own pace at any time scale
   * @param frame the group of the piece that holds a space
   * @param drift that piece's velocity per second of `dt` (so the streams stay with her at any time scale)
   */
  update(dt: number, inlets: readonly Inlet[], frame: (compartment: number) => THREE.Object3D, drift: { x: number; y: number; z: number }, density: number, light: number,
    sea: (x: number, z: number) => number, level: (compartment: number) => number) {
    for (const p of this.pools) p.setLight(light);
    if (dt <= 0) return;
    let total = 0;
    for (const o of inlets) total += 14 + 26 * Math.sqrt(o.q);
    const share = density * Math.min(1, BUDGET / Math.max(total, 1));
    for (let k = 0; k < inlets.length; k++) {
      const o = inlets[k];
      let owe = (this.owed[k] ?? Math.random()) + (14 + 26 * Math.sqrt(o.q)) * share * dt;
      for (; owe >= 1; owe--) {
        const m = frame(o.into).matrixWorld;
        this.drop(o, m, drift);
        this.bubble(o, m, drift, sea, level(o.into));
      }
      this.owed[k] = owe;
    }
    const { jet, boil, land } = this, R = () => Math.random() - 0.5;
    for (let i = 0; i < jet.count; i++) {
      jet.vy[i] -= G * dt;
      if (jet.py[i] >= land[i] || jet.age[i] >= jet.life[i]) continue;
      // It lands: thrown up white, and spreading.
      if (Math.random() < 0.6) {
        boil.emit(jet.px[i], land[i] + 0.1, jet.pz[i], drift.x + R() * 4, drift.y + 0.5 + Math.random() * 1.4, drift.z + R() * 4,
          0.35 + Math.random() * 0.4, jet.size0[i], 0.7, 0.5);
      }
      jet.age[i] = jet.life[i];
    }
    const { air, froth, burst } = this;
    for (let i = 0; i < air.count; i++) {
      // (They waver as they rise.)
      air.vx[i] += R() * 6 * dt; air.vz[i] += R() * 6 * dt;
      if (air.age[i] >= air.life[i]) continue;
      const outside = Number.isNaN(burst[i]), top = outside ? sea(air.px[i], air.pz[i]) : burst[i];
      if (air.py[i] < top - 0.1) continue;
      if (outside && Math.random() < 0.5) {
        froth.emit(air.px[i], top, air.pz[i], drift.x + R() * 1.6, 0, drift.z + R() * 1.6, 2.5 + Math.random() * 3, 0.6 + Math.random() * 0.9, 0.35, 0.8);
      } else if (!outside && Math.random() < 0.2) {
        boil.emit(air.px[i], top, air.pz[i], drift.x + R() * 2, drift.y + 0.6, drift.z + R() * 2, 0.5, 0.5, 1, 0.5);
      }
      air.age[i] = air.life[i];
    }
    air.update(dt, (t) => (t < 0.08 ? t / 0.08 : 1 - 0.6 * t), null, 1.5, drift, drift.y + 1.8);
    froth.update(dt, (t) => (t < 0.1 ? t / 0.1 : (1 - t) ** 1.4), sea, 0.25, drift);
    jet.update(dt, (t) => (t < 0.05 ? t / 0.05 : 1 - 0.5 * t), null, 0.05, drift, drift.y);
    boil.update(dt, (t) => (t < 0.1 ? t / 0.1 : (1 - t) ** 1.2), null, 1.4, drift, drift.y + 0.2);
  }

  /** Air going out past the water coming in, and what it carries down with it inside. */
  private bubble(o: Inlet, m: THREE.Matrix4, drift: { x: number; y: number; z: number }, sea: (x: number, z: number) => number, inner: number) {
    const { a, d, air, burst } = this, R = () => Math.random() - 0.5, size = 0.14 + Math.random() * Math.random() * Math.min(0.7, 0.2 + 0.1 * Math.sqrt(o.q));
    if (o.kind === 'sea' && Math.random() < 0.7) {
      // Out of the hole, off along the plating, and up.
      a.set(o.x + R() * 1.5, o.y + R() * 1.2, o.z + R()).applyMatrix4(m);
      d.set(-o.nx, -o.ny, -o.nz).transformDirection(m);
      a.addScaledVector(d, 0.8);
      const top = sea(a.x, a.z);
      if (a.y < top - 0.15) {
        const v = 1 + Math.random() * 2.5, life = Math.min(14, 1.5 + (top - a.y) / 1.4);
        const i = air.emit(a.x, a.y, a.z, drift.x + d.x * v + R() * 2, drift.y + Math.random() * 2, drift.z + d.z * v + R() * 2, life, size, 0.06, 0.75);
        burst[i] = NaN;
      } else if (Math.random() < 0.6) {
        // At the waterline it seethes round the hole.
        this.froth.emit(a.x, top, a.z, drift.x + d.x * 2 + R() * 2.5, 0, drift.z + d.z * 2 + R() * 2.5, 2 + Math.random() * 3, 0.8 + Math.random(), 0.45, 0.85);
      }
    }
    a.set(o.fall > 0.15 ? o.landX : o.x + o.nx * 1.5, o.y, o.fall > 0.15 ? o.landZ : o.z + o.nz * 1.5).applyMatrix4(m);
    if (!(inner > -Infinity)) return;
    const y = (o.fall > 0.15 ? inner : Math.min(a.y, inner)) - 0.5 - Math.random() * 1.5;
    const i = air.emit(a.x + R() * 2, y, a.z + R() * 2, drift.x + R() * 2, drift.y, drift.z + R() * 2, Math.min(10, 1.5 + (inner - y) / 1.4), size, 0.05, 0.7);
    burst[i] = inner;
  }

  private drop(o: Inlet, m: THREE.Matrix4, drift: { x: number; y: number; z: number }) {
    const { a, d } = this, R = () => Math.random() - 0.5;
    const wide = o.kind === 'weir' ? o.width : Math.min(1.2, o.width), high = o.kind === 'weir' ? 0.15 : wide;
    const speed = Math.min(o.speed, 16) * (0.8 + 0.3 * Math.random()), size = Math.min(1.5, 0.22 + 0.2 * Math.sqrt(o.q));
    // Spread over the opening, whichever way it faces.
    const sx = o.nx ? 0 : R() * wide, sy = o.ny ? 0 : R() * high, sz = o.nz ? 0 : R() * wide;
    a.set(o.x + sx + o.nx * 0.5, o.y + sy + o.ny * 0.5, o.z + sz + o.nz * 0.5).applyMatrix4(m);
    d.set(o.nx, o.ny, o.nz).transformDirection(m);
    if (o.fall < 0.15) {
      const v = speed * 0.5;
      this.boil.emit(a.x, a.y, a.z, drift.x + d.x * v + R() * 2, drift.y + d.y * v + Math.random() * 1.5, drift.z + d.z * v + R() * 2,
        0.7 + Math.random(), size, size * 1.4, 0.45);
    } else {
      const life = Math.min(3, 0.35 + Math.sqrt((2 * o.fall) / G) + (d.y > 0.5 ? 1 : 0));
      // (Small and quick: as big soft puffs they hung before the hole as glowing balls.)
      const i = this.jet.emit(a.x, a.y, a.z, drift.x + d.x * speed + R() * 0.8, drift.y + d.y * speed + R() * 0.8, drift.z + d.z * speed + R() * 0.8,
        life, size * 0.35, size * 0.5, 0.6);
      this.land[i] = a.y - o.fall;
    }
    if (o.kind === 'sea' && o.nz && Math.random() < 0.3) {
      // The sea outside, drawn to the hole.
      a.set(o.x + R() * 3, o.y + R() * 3, o.z - o.nz * (1.2 + 2 * Math.random())).applyMatrix4(m);
      if (a.y > -0.6) return;
      d.set(o.x, o.y, o.z).applyMatrix4(m).sub(a).multiplyScalar(1.6);
      this.boil.emit(a.x, a.y, a.z, drift.x + d.x, drift.y + d.y, drift.z + d.z, 0.6, 0.15, 0.1, 0.4);
    }
  }
}
