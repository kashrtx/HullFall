import * as THREE from 'three/webgpu';
import type { ShipEntity } from '../ship/ShipEntity';

const RHO = 1025;
/** Fastest the water is drawn or thrown at (m/s): the screws' own induced speed is a few m/s. */
const MOST = 7;
/** Beyond this from a screw (m) nothing is felt. */
const REACH = 220;
/** How far the jet spreads for each metre astern (momentum jets spread about a tenth of the way). */
const SPREAD = 0.1;
/** How far astern the race still pulls and throws what is in it, and abeam the hull's pull (m). */
const RACE_DECAY = 150, HULL_DECAY = 14;

interface Screw {
  /** Hub, world. */
  x: number; y: number; z: number;
  /** The way she points, level, as a unit vector. */
  fx: number; fz: number;
  radius: number;
  /** Speed through the disc, from momentum theory (m/s), signed + ahead. */
  ud: number;
}

/**
 * The water the ship moves about her, for whatever floats near her to be carried by: the draw of her screws (as a
 * sink drawing water in ahead of each disc, and the jet it throws astern, which entrains the sea beside it), and the
 * low pressure along her side as she passes (drawing things in), with the push off the bow.
 *
 * It is velocity, never force: a lifeboat or a deck chair takes the water's speed, a ship of 50,000 t takes nothing
 * from it (the pull between ships is worked out on their masses in ShipContact), so her sisters are not drawn in.
 *
 * Call `update` once a frame, then ask `at` for any place.
 */
export class Slipstream {
  private screws: Screw[] = [];
  private active = false;
  private ship: ShipEntity | null = null;
  private speed = 0;
  private fx = 1; private fz = 0;
  private length = 270;
  private broken = false;
  private readonly local = new THREE.Vector3();
  private readonly hub = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();

  update(ship: ShipEntity, sea: (x: number, z: number) => number) {
    this.ship = ship;
    this.screws.length = 0;
    this.broken = ship.broken;
    const phys = ship.phys, v = phys.main.body.linvel();
    // Her way, along her own length.
    const f = this.dir.set(1, 0, 0).transformDirection(ship.group.matrixWorld), flat = Math.hypot(f.x, f.z) || 1;
    this.fx = f.x / flat; this.fz = f.z / flat;
    this.speed = v.x * this.fx + v.z * this.fz;
    this.length = phys.p.lengthBP;
    for (const s of ship.screws()) {
      const thrust = phys.propulsion.thrust[s.key];
      // (Not turning, cut off, or racing in the air: no water to move.)
      if (s.share < 0.1 || Math.abs(thrust) < 2e4) continue;
      const frame = ship.groupAt(s.at.x), hub = this.hub.set(s.at.x, s.at.y, s.at.z).applyMatrix4(frame.matrixWorld);
      const radius = (s.at.diameter / 2) * Math.sqrt(s.share);
      if (hub.y > sea(hub.x, hub.z) - 0.4 * radius) continue;
      const g = this.dir.set(1, 0, 0).transformDirection(frame.matrixWorld), k = Math.hypot(g.x, g.z) || 1;
      // Momentum theory: T = 2 ρ A u_d² (static), so u_d = sqrt(T / 2ρA).
      const ud = Math.sign(thrust) * Math.min(MOST / 2, Math.sqrt(Math.abs(thrust) / (2 * RHO * Math.PI * radius * radius)));
      this.screws.push({ x: hub.x, y: hub.y, z: hub.z, fx: g.x / k, fz: g.z / k, radius, ud });
    }
    this.active = this.screws.length > 0 || (Math.abs(this.speed) > 0.5 && !this.broken);
  }

  /**
   * Water velocity (m/s, world, level) the ship makes at a place, added into `out`. Returns whether any (cheap when far off).
   */
  at(x: number, y: number, z: number, out: THREE.Vector3): boolean {
    if (!this.active || !this.ship) return false;
    let any = false;
    for (const s of this.screws) {
      const dx = x - s.x, dz = z - s.z, d2 = dx * dx + dz * dz;
      if (d2 > REACH * REACH) continue;
      // Along her way (+ ahead of the disc) and across it.
      const a = dx * s.fx + dz * s.fz, l = -dx * s.fz + dz * s.fx, R = s.radius, ahead = Math.sign(s.ud);
      if (a * ahead >= 0) {
        // Drawn in: a sink at the disc, Q = u_d·A, so u = u_d R² / 4r² (not closer than the disc itself).
        const r = Math.max(R * 1.2, Math.sqrt(d2 + (y - s.y) ** 2));
        const u = (Math.abs(s.ud) * R * R) / (4 * r * r), n = Math.sqrt(d2) || 1;
        out.x -= (dx / n) * u; out.z -= (dz / n) * u;
        any = true;
      } else {
        // Thrown: the jet astern, twice u_d at the disc, spreading and slowing as it goes, drawing the sea beside it in.
        const back = Math.abs(a), rj = R + SPREAD * back, core = (R / rj) * (R / rj), fade = Math.exp(-back / RACE_DECAY);
        const across = l / rj, inside = Math.exp(-(across * across) / 1.44);
        const jet = 2 * Math.abs(s.ud) * core * fade * inside;
        out.x -= ahead * s.fx * jet; out.z -= ahead * s.fz * jet;
        const pull = 0.18 * 2 * Math.abs(s.ud) * core * fade * (1 - Math.exp(-across * across)) * Math.exp(-(across * across) / 16);
        // (Toward the axis: the side's unit vector is (−fz, fx).)
        out.x += -Math.sign(l) * (-s.fz) * pull; out.z += -Math.sign(l) * s.fx * pull;
        any = true;
      }
    }
    // Along her side: the sea she passes is drawn in toward her (the low pressure of the flow along the hull), most amidships and at
    // the quarter under the screws' draw, and pushed off the bow.
    if (!this.broken && Math.abs(this.speed) > 0.5) {
      const p = this.local.set(x, y, z);
      this.ship.group.worldToLocal(p);
      const L = this.length, u = p.x / L;
      if (u > -0.12 && u < 1.15 && Math.abs(p.y) < 40) {
        const half = this.ship.phys.hull.halfBreadth(Math.max(0, Math.min(L, p.x)), 8);
        const gap = Math.max(0.5, Math.abs(p.z) - half);
        if (gap < 5 * HULL_DECAY) {
          const shape = u > 0.88 ? -0.7 : u < 0.2 ? 1.3 : 1;
          const w = 0.05 * Math.abs(this.speed) * Math.exp(-gap / HULL_DECAY) * shape;
          // Toward her centreline, in her frame: back to the world's through her own axes.
          const side = -Math.sign(p.z) || 1;
          out.x += -this.fz * side * w; out.z += this.fx * side * w;
          any = true;
        }
      }
    }
    return any;
  }

  /** Whether a boat at (x, y, z) is among the blades of a screw that is turning (it is struck, as a boat was in the Kea Channel). */
  strikes(x: number, y: number, z: number, hull = 1.4): boolean {
    for (const s of this.screws) {
      if (Math.hypot(x - s.x, z - s.z) < 3 && s.y + s.radius > y - hull) return true;
    }
    return false;
  }

  get drawing(): boolean { return this.screws.length > 0; }
}
