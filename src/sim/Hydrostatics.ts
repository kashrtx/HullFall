import { G, RHO_SEA, rotate, v3, type Quat, type Vec3 } from '../core/math';
import type { TriMesh } from '../ship/HullMesh';

/** Anything that can report pressure head (p/ρg in metres; > 0 means submerged) at a world point. */
export interface PressureField {
  head(x: number, y: number, z: number): number;
}

export const stillWater: PressureField = { head: (_x, y) => -y };

export interface Pose { pos: Vec3; rot: Quat }

/**
 * Optional longitudinal binning: per station, the buoyancy along the ship's own up axis (N),
 * so the hull girder can integrate shear and bending moment.
 */
export interface StationBins {
  x0: number;          // ship-frame x of the aft edge of bin 0
  dx: number;          // bin length (m)
  out: Float64Array;   // accumulated force per bin (N); cleared by compute()
}

export interface HydroResult {
  /** Total pressure force, world frame (N). */
  force: Vec3;
  /** Pressure torque about the reference point, world frame (N·m). */
  torque: Vec3;
  /** Equivalent displaced volume = vertical force / ρg (m³). */
  volume: number;
  /** Wetted surface area (m²). */
  wettedArea: number;
}

/**
 * Exact pressure integration over a closed triangle mesh.
 *
 * Each triangle is clipped against the free surface (pressure head = 0). On every submerged
 * piece the pressure varies linearly, so both the force (p at the centroid × area) and the
 * moment (closed-form first moment of a linear field over a triangle) are integrated exactly.
 * With a still surface this reproduces Archimedes to machine precision for any shape and any
 * attitude — heel, trim, capsized or upside down. With waves it includes the Froude–Krylov
 * wave pressure, so long swells lift and pitch the ship while short chop barely moves her.
 */
export class HydrostaticSolver {
  private head: Float64Array;
  private world: Float64Array;
  private px = new Float64Array(4); private py = new Float64Array(4); private pz = new Float64Array(4); private ph = new Float64Array(4);
  rho = RHO_SEA;
  g = G;

  constructor(readonly mesh: TriMesh) {
    const n = mesh.positions.length / 3;
    this.head = new Float64Array(n);
    this.world = new Float64Array(n * 3);
  }

  compute(pose: Pose, field: PressureField, ref: Vec3, bins?: StationBins): HydroResult {
    const P = this.mesh.positions, idx = this.mesh.indices;
    const n = P.length / 3;
    const W = this.world, H = this.head;
    const X = rotate(pose.rot, v3(1, 0, 0)), Y = rotate(pose.rot, v3(0, 1, 0)), Z = rotate(pose.rot, v3(0, 0, 1));
    const { x: ox_, y: oy_, z: oz_ } = pose.pos, rx = ref.x, ry = ref.y, rz = ref.z;
    for (let i = 0, j = 0; i < n; i++, j += 3) {
      const a = P[j], b = P[j + 1], c = P[j + 2];
      const x = X.x * a + Y.x * b + Z.x * c + ox_, y = X.y * a + Y.y * b + Z.y * c + oy_, z = X.z * a + Y.z * b + Z.z * c + oz_;
      W[j] = x - rx; W[j + 1] = y - ry; W[j + 2] = z - rz; // relative to ref
      H[i] = field.head(x, y, z);
    }

    let fx = 0, fy = 0, fz = 0, tx = 0, ty = 0, tz = 0, wet = 0;
    // Ship axes in the world (for binning): x along the length, u = ship "up".
    let ex = 0, ey = 0, ez = 0, ux_ = 0, uy_ = 0, uz_ = 0, ox = 0, oy = 0, oz = 0, nb = 0;
    if (bins) {
      bins.out.fill(0);
      nb = bins.out.length;
      const e = rotate(pose.rot, v3(1, 0, 0)), u = rotate(pose.rot, v3(0, 1, 0));
      ex = e.x; ey = e.y; ez = e.z; ux_ = u.x; uy_ = u.y; uz_ = u.z;
      ox = pose.pos.x - ref.x; oy = pose.pos.y - ref.y; oz = pose.pos.z - ref.z;
    }
    // Clipped polygon buffers (max 4 vertices after clipping a triangle by one plane).
    const { px, py, pz, ph } = this;
    const out = bins?.out ?? this.ph, binX0 = bins?.x0 ?? 0, binInv = 1 / (bins?.dx ?? 1);

    for (let t = 0; t < idx.length; t += 3) {
      const ia = idx[t], ib = idx[t + 1], ic = idx[t + 2];
      const ha = H[ia], hb = H[ib], hc = H[ic];
      if (ha <= 0 && hb <= 0 && hc <= 0) continue;
      if (ha > 0 && hb > 0 && hc > 0) {
        // Wholly under water (most of a floating hull's wetted shell, all of a sunk one's): no clipping.
        const a = ia * 3, b = ib * 3, c = ic * 3;
        const x0 = W[a], y0 = W[a + 1], z0 = W[a + 2], x1 = W[b], y1 = W[b + 1], z1 = W[b + 2], x2 = W[c], y2 = W[c + 1], z2 = W[c + 2];
        const ux = x1 - x0, uy = y1 - y0, uz = z1 - z0, wx = x2 - x0, wy = y2 - y0, wz = z2 - z0;
        const ax = 0.5 * (uy * wz - uz * wy), ay = 0.5 * (uz * wx - ux * wz), az = 0.5 * (ux * wy - uy * wx);
        wet += Math.sqrt(ax * ax + ay * ay + az * az);
        const sd = ha + hb + hc, pf = sd / 3, sx = x0 + x1 + x2, sy = y0 + y1 + y2, sz = z0 + z1 + z2;
        fx -= pf * ax; fy -= pf * ay; fz -= pf * az;
        if (nb) {
          const lx = (sx / 3 - ox) * ex + (sy / 3 - oy) * ey + (sz / 3 - oz) * ez;
          out[Math.min(nb - 1, Math.max(0, Math.floor((lx - binX0) * binInv)))] -= pf * (ax * ux_ + ay * uy_ + az * uz_);
        }
        const qx = (sd * sx + ha * x0 + hb * x1 + hc * x2) / 12;
        const qy = (sd * sy + ha * y0 + hb * y1 + hc * y2) / 12;
        const qz = (sd * sz + ha * z0 + hb * z1 + hc * z2) / 12;
        tx -= qy * az - qz * ay;
        ty -= qz * ax - qx * az;
        tz -= qx * ay - qy * ax;
        continue;
      }

      // Sutherland–Hodgman clip of (a,b,c) against head >= 0, preserving winding.
      let m = 0;
      for (let e = 0; e < 3; e++) {
        const i0 = e === 0 ? ia : e === 1 ? ib : ic, i1 = e === 0 ? ib : e === 1 ? ic : ia;
        const h0 = H[i0], h1 = H[i1];
        if (h0 > 0) {
          px[m] = W[i0 * 3]; py[m] = W[i0 * 3 + 1]; pz[m] = W[i0 * 3 + 2]; ph[m] = h0; m++;
        }
        if ((h0 > 0) !== (h1 > 0)) {
          const s = h0 / (h0 - h1);
          px[m] = W[i0 * 3] + (W[i1 * 3] - W[i0 * 3]) * s;
          py[m] = W[i0 * 3 + 1] + (W[i1 * 3 + 1] - W[i0 * 3 + 1]) * s;
          pz[m] = W[i0 * 3 + 2] + (W[i1 * 3 + 2] - W[i0 * 3 + 2]) * s;
          ph[m] = 0; m++;
        }
      }

      // Fan-triangulate the clipped polygon and integrate.
      for (let k = 1; k + 1 < m; k++) {
        const x0 = px[0], y0 = py[0], z0 = pz[0], d0 = ph[0];
        const x1 = px[k], y1 = py[k], z1 = pz[k], d1 = ph[k];
        const x2 = px[k + 1], y2 = py[k + 1], z2 = pz[k + 1], d2 = ph[k + 1];
        const ux = x1 - x0, uy = y1 - y0, uz = z1 - z0;
        const wx = x2 - x0, wy = y2 - y0, wz = z2 - z0;
        // Vector area (outward normal × area)
        const ax = 0.5 * (uy * wz - uz * wy);
        const ay = 0.5 * (uz * wx - ux * wz);
        const az = 0.5 * (ux * wy - uy * wx);
        const area = Math.sqrt(ax * ax + ay * ay + az * az);
        if (area < 1e-12) continue;
        wet += area;
        const sd = d0 + d1 + d2;
        // Force: -∫ p n dA = -ρg (mean head) A⃗
        const pf = sd / 3;
        fx -= pf * ax; fy -= pf * ay; fz -= pf * az;
        if (nb) {
          const cxr = (x0 + x1 + x2) / 3 - ox, cyr = (y0 + y1 + y2) / 3 - oy, czr = (z0 + z1 + z2) / 3 - oz;
          const lx = cxr * ex + cyr * ey + czr * ez;
          const b = Math.min(nb - 1, Math.max(0, Math.floor((lx - bins!.x0) / bins!.dx)));
          bins!.out[b] -= pf * (ax * ux_ + ay * uy_ + az * uz_);
        }
        // Exact first moment of a linear field over a triangle, divided by area:
        // Q = [ (Σd)(Σr) + Σ dᵢ rᵢ ] / 12
        const qx = (sd * (x0 + x1 + x2) + d0 * x0 + d1 * x1 + d2 * x2) / 12;
        const qy = (sd * (y0 + y1 + y2) + d0 * y0 + d1 * y1 + d2 * y2) / 12;
        const qz = (sd * (z0 + z1 + z2) + d0 * z0 + d1 * z1 + d2 * z2) / 12;
        // τ = -Q × A⃗
        tx -= qy * az - qz * ay;
        ty -= qz * ax - qx * az;
        tz -= qx * ay - qy * ax;
      }
    }
    const k = this.rho * this.g;
    if (nb) for (let b = 0; b < nb; b++) bins!.out[b] *= k;
    return {
      force: v3(fx * k, fy * k, fz * k),
      torque: v3(tx * k, ty * k, tz * k),
      volume: fy,
      wettedArea: wet,
    };
  }
}
