import { v3, type Vec3 } from '../core/math';

/** A weight placed in the ship frame (ballast, cargo, coal, later: floodwater, people…). */
export interface WeightItem {
  id: string;
  label: string;
  massKg: number;
  pos: Vec3; // ship frame
}

export interface MassProperties {
  mass: number;
  com: Vec3;       // ship frame
  inertia: Vec3;   // principal moments about COM along ship axes (roll x, yaw y, pitch z)
}

/**
 * Combines the lightship + loaded condition (a distributed body with given radii of gyration)
 * with discrete weights. Products of inertia from off-axis weights are small for a ship and
 * are neglected; principal axes stay aligned with the ship frame.
 * M2 extends this with per-compartment floodwater whose centroid moves with the free surface.
 */
export class MassModel {
  items: WeightItem[] = [];
  /** Weights that change every step (floodwater). Zero-mass entries are ignored. */
  dynamic: WeightItem[] = [];
  /**
   * Added mass (kg): the water a submerged hull must set moving with it, at its centre of mass. It has inertia and no
   * weight (the caller holds it up), so it slows every change of speed, never the speed itself. Not in compute(): the body carries it on top.
   */
  added = 0;

  constructor(
    public base: { mass: number; com: Vec3; gyration: Vec3 },
    public addedInertia: Vec3 = v3(1, 1, 1),
  ) {}

  compute(): MassProperties {
    const b = this.base;
    let m = b.mass;
    let cx = b.com.x * m, cy = b.com.y * m, cz = b.com.z * m;
    const all = this.items.concat(this.dynamic);
    for (const it of all) {
      if (it.massKg <= 0) continue;
      m += it.massKg;
      cx += it.pos.x * it.massKg; cy += it.pos.y * it.massKg; cz += it.pos.z * it.massKg;
    }
    const com = v3(cx / m, cy / m, cz / m);
    // Base body inertia about its own COM, shifted to the combined COM.
    const dbx = b.com.x - com.x, dby = b.com.y - com.y, dbz = b.com.z - com.z;
    let ix = b.mass * (b.gyration.x ** 2 + dby * dby + dbz * dbz);
    let iy = b.mass * (b.gyration.y ** 2 + dbx * dbx + dbz * dbz);
    let iz = b.mass * (b.gyration.z ** 2 + dbx * dbx + dby * dby);
    for (const it of all) {
      if (it.massKg <= 0) continue;
      const dx = it.pos.x - com.x, dy = it.pos.y - com.y, dz = it.pos.z - com.z;
      ix += it.massKg * (dy * dy + dz * dz);
      iy += it.massKg * (dx * dx + dz * dz);
      iz += it.massKg * (dx * dx + dy * dy);
    }
    const a = this.addedInertia;
    return { mass: m, com, inertia: v3(ix * a.x, iy * a.y, iz * a.z) };
  }
}
