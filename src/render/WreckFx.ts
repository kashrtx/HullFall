import * as THREE from 'three/webgpu';
import type { ShipPhysics } from '../ship/ShipPhysics';
import type { PieceRef } from './FunnelFall';
import type { ParticlePool } from './Effects';
import { clamp, smoothstep } from '../core/math';

/** Stations along a piece at which its meeting with the sea floor is worked out. */
const STATIONS = 9;
/** Depth (m) over which most of the air in her has gone: the wake is white bubbles at first, then mostly stirred water. */
const AIR_GONE = 700;
/** Height over the ground (m) at which she has touched, and slowest she stirs up silt (m/s). */
const TOUCH = 2.5, STIRS = 0.8;
/** Most sim time (s) a frame's wake is strung out over (high time scales). */
const LONGEST_STEP = 3;

interface Piece { low: boolean; fell: number; since: number; bubbles: number; wake: number; silt: number }

/**
 * What a sinking piece does to the water and the sea floor: bubbles and torn-up water streaming off her as she plunges,
 * and the cloud of silt thrown out from under her when she lands, rolling outward along the bottom and hanging there.
 * All of it comes from her drawn pose and her speed; nothing feeds back into the physics.
 */
export class WreckFx {
  private readonly was = new Map<THREE.Object3D, Piece>();
  private readonly q = new THREE.Vector3();
  private readonly mid = new THREE.Vector3();
  private readonly side = new THREE.Vector3();

  constructor(private bubbles: ParticlePool, private wake: ParticlePool, private silt: ParticlePool) {}

  reset() {
    this.was.clear();
    for (const p of [this.bubbles, this.wake, this.silt]) p.clear();
  }

  shiftOrigin(dx: number, dz: number) {
    for (const p of [this.bubbles, this.wake, this.silt]) p.shift(dx, dz);
  }

  update(dt: number, phys: ShipPhysics, pieces: PieceRef[], ground: (x: number, z: number) => number, scale: number) {
    if (dt <= 0) return;
    const hull = phys.hull, L = phys.p.lengthBP, q = this.q, span = Math.min(dt, LONGEST_STEP);
    for (let i = 0; i < pieces.length; i++) {
      const pc = pieces[i], sg = phys.segments[i];
      if (!sg) continue;
      let w = this.was.get(pc.g);
      if (!w) this.was.set(pc.g, (w = { low: false, fell: 0, since: 1e9, bubbles: 0, wake: 0, silt: 0 }));
      w.since += dt;
      const len = pc.xb - pc.xa, m = pc.g.matrixWorld, at = this.mid.set((pc.xa + pc.xb) / 2, 12, 0).applyMatrix4(m), depth = -at.y;
      if (depth < 8) { w.low = false; w.fell = 0; continue; }
      const v = sg.body.linvel(), speed = Math.hypot(v.x, v.y, v.z), size = clamp(len / 140, 0.15, 1.2) * scale;

      // ---- Trail: from where the water leaves her (deck edges, houses, torn ends), strung out along this frame's fall.
      const moving = smoothstep(1, 5, speed) * smoothstep(8, 25, depth);
      if (moving > 0) {
        const air = Math.exp(-depth / AIR_GONE);
        w.bubbles += Math.min(150 * moving * (0.15 + 0.85 * air) * size * span, 250);
        w.wake += Math.min(24 * moving * size * span, 60);
        const tornAft = pc.xa > -hull.counterLength + 1, tornFore = pc.xb < L - 1;
        while (w.bubbles >= 1 || w.wake >= 1) {
          const bubble = w.bubbles >= 1;
          if (bubble) w.bubbles--; else w.wake--;
          const torn = (tornAft || tornFore) && Math.random() < 0.4;
          const x = torn
            ? (tornAft && (!tornFore || Math.random() < 0.5) ? pc.xa + Math.random() * 6 : pc.xb - Math.random() * 6)
            : pc.xa + 3 + Math.random() * Math.max(1, len - 6);
          const c = clamp(x, 0, L - 1), top = hull.top(c), b = hull.halfBreadth(c, top - 1);
          q.set(x, torn ? top * Math.random() : top + 4 * Math.random(), torn ? b * (2 * Math.random() - 1) : (Math.random() < 0.5 ? -b : b)).applyMatrix4(m);
          const back = Math.random() * span, px = q.x - v.x * back, py = q.y - v.y * back, pz = q.z - v.z * back;
          const jx = Math.random() - 0.5, jy = Math.random() - 0.5, jz = Math.random() - 0.5;
          if (bubble) {
            this.bubbles.emit(px, py, pz, 0.35 * v.x + 3 * jx, 0.35 * v.y + 3 * jy, 0.35 * v.z + 3 * jz,
              4 + 7 * Math.random(), (torn ? 1.6 : 0.8) + 1.2 * Math.random(), 0.25, 0.35 + 0.4 * air);
          } else {
            this.wake.emit(px, py, pz, 0.2 * v.x + 2 * jx, 0.2 * v.y + 2 * jy, 0.2 * v.z + 2 * jz,
              9 + 9 * Math.random(), torn ? 9 : 5, 1.1, torn ? 0.16 : 0.1);
          }
        }
      }

      // ---- Landing: the lowest of her against the ground.
      if (depth < 20 || at.y - ground(at.x, at.z) > len) { w.low = false; w.fell = Math.max(w.fell, -v.y); continue; }
      let over = Infinity;
      for (let k = 0; k < STATIONS; k++) {
        const x = clamp(pc.xa + (len * k) / (STATIONS - 1), -hull.counterLength, L - 0.5);
        for (let j = 0; j < 2; j++) {
          q.set(x, j ? hull.top(x) : hull.bottom(x), 0).applyMatrix4(m);
          over = Math.min(over, q.y - ground(q.x, q.z));
        }
      }
      const low = over < TOUCH;
      if (low && !w.low && w.fell > STIRS) {
        w.since = 0;
        this.cloud(pc, phys, ground, clamp(w.fell / 7, 0.2, 1.5), 700 * size);
      } else if (low && w.since < 12 && speed > STIRS) {
        // Still ploughing and settling: more of it boils up from under her.
        w.silt += Math.min(120, 40 * dt) * size;
        const n = Math.floor(w.silt);
        w.silt -= n;
        this.cloud(pc, phys, ground, clamp(speed / 7, 0.15, 0.8), n);
      }
      w.low = low;
      // (The fastest of the last few seconds: by the frame that shows her down, she has already been stopped.)
      w.fell = low ? 0 : Math.max(w.fell * Math.exp(-dt / 8), -v.y);
    }
  }

  /** Silt shot out from under a piece all along its footprint, with the billows that rise behind it. */
  private cloud(pc: PieceRef, phys: ShipPhysics, ground: (x: number, z: number) => number, force: number, n: number) {
    const q = this.q, hull = phys.hull, side = this.side.set(0, 0, 1).transformDirection(pc.g.matrixWorld);
    for (let k = 0; k < n; k++) {
      const x = clamp(pc.xa + Math.random() * (pc.xb - pc.xa), -hull.counterLength, phys.p.lengthBP - 1);
      const s = Math.random() < 0.5 ? -1 : 1, b = Math.max(3, hull.halfBreadth(x, 4));
      q.set(x, 0, s * b * (0.8 + 0.4 * Math.random())).applyMatrix4(pc.g.matrixWorld);
      // (Mostly to the sides, some of it out along her.)
      const a = Math.atan2(side.z * s, side.x * s) + (Math.random() - 0.5) * 2, billow = Math.random() ** 3;
      const out = force * (4 + 14 * Math.random()) * (1 - 0.6 * billow);
      this.silt.emit(q.x, ground(q.x, q.z) + 1 + 3 * Math.random(), q.z,
        Math.cos(a) * out, force * (0.6 + 7 * billow), Math.sin(a) * out,
        35 + 55 * Math.random(), 4 + 6 * Math.random(), 0.35 + 0.45 * Math.random(), 0.22 + 0.25 * Math.random());
    }
  }
}
