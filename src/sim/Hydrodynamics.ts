import { RHO_SEA, clamp, rotate, rotateInv, v3, type Quat, type Vec3 } from '../core/math';

/**
 * Reduced-order hydrodynamic loads that pure pressure integration does not capture:
 *  - radiation/viscous damping in heave, roll and pitch (tuned as fractions of critical damping)
 *  - hull resistance in surge (ITTC-style total resistance coefficient)
 *  - cross-flow drag along the hull for sway and yaw (strip method)
 * All loads scale with how much of the hull is in the water, so a ship lifted out of the sea or
 * a sunken wreck section behaves sensibly.
 */
export interface HydroDynParams {
  lengthBP: number;
  draft: number;
  xMin: number; // aft extremity (ship frame x)
  xMax: number; // forward extremity
  wettedSurface: number; // m² at design draft
  designVolume: number;
  /** Mean breadth of the hull as seen from below (m); from the design volume if not given. */
  breadth?: number;
  ct: number;   // surge resistance coefficient
  cdLateral: number;
  zeta: { heave: number; roll: number; pitch: number };
  /** Restoring stiffnesses at design condition (N/m, N·m/rad). */
  stiffness: { heave: number; roll: number; pitch: number };
  /**
   * Linear manoeuvring derivatives (Clarke et al. 1983 regressions, standard ship axes: x fwd, y stbd,
   * z down; non-dimensional on ½ρL²U² / ½ρL³U²), about midship.
   */
  clarke: { yv: number; yr: number; nv: number; nr: number };
  /** Scale on the linear derivatives (calibration knob, 1 = Clarke). */
  clarkeScale: number;
  /** Sway added mass (kg) used for the X = m_y·v·r speed-loss term in turns. */
  swayAddedMass: number;
  /** Height above keel at which hull lateral force acts (≈ T/2). */
  lateralForceY: number;
}

export class Hydrodynamics {
  constructor(public p: HydroDynParams) {}

  /**
   * @param linVel world linear velocity of COM
   * @param angVel world angular velocity
   * @param rot body rotation
   * @param comLocal COM in ship frame
   * @param mass, inertia current mass properties (inertia: roll, yaw, pitch)
   * @param submergence displaced volume / design volume
   * @param dt step (s): drag may at most stop the motion it acts on within the step (0 = no limit)
   */
  compute(
    linVel: Vec3, angVel: Vec3, rot: Quat, comLocal: Vec3,
    mass: number, inertia: Vec3, submergence: number, dt = 0,
  ): { force: Vec3; torque: Vec3 } {
    const s = clamp(submergence, 0, 1.6);
    if (s <= 0) return { force: v3(), torque: v3() };
    const p = this.p;
    const v = rotateInv(rot, linVel);   // surge x, heave y, sway z
    const w = rotateInv(rot, angVel);   // roll x, yaw y, pitch z

    const crit = (k: number, m: number) => 2 * Math.sqrt(Math.max(k, 0) * m);
    // Translational added mass in heave ≈ the ship's own mass for a long slender hull.
    const cHeave = p.zeta.heave * crit(p.stiffness.heave, mass * 2);
    const cRoll = p.zeta.roll * crit(p.stiffness.roll, inertia.x);
    const cPitch = p.zeta.pitch * crit(p.stiffness.pitch, inertia.z);

    const f = v3();
    const t = v3();
    // Drag and damping are worked out from the velocity before the step. On a light piece, or at a long
    // step, one could overshoot and throw the piece back faster than it came. Resistance can stop a
    // motion, never reverse it. A ship is far from the limit, so it changes nothing there.
    const stop = (load: number, vel: number, m: number) => {
      const most = dt > 0 ? (m * Math.abs(vel)) / dt : Infinity;
      return Math.abs(load) > most ? Math.sign(load) * most : load;
    };
    // Surge resistance: R = ½ ρ S Ct u|u|  (+ small linear term so the ship comes to rest)
    // Ct rises with speed as wave-making grows: R ∝ V^≈2.4 (with the screw curve) reproduces the Olympic-class trials
    // exponent V ∝ rpm^0.847 (Halpern, "Speed and Revolutions"); Ct is the value at 22.15 kn.
    const S = p.wettedSurface * Math.min(s, 1);
    const ctV = p.ct * Math.pow(Math.max(Math.abs(v.x), 0.5) / 11.4, 0.5);
    let dragX = 0.5 * RHO_SEA * S * ctV * v.x * Math.abs(v.x) + 2e3 * v.x * s;

    // Sway & yaw, linear part: Clarke derivatives about midship (lift on the hull as a low-aspect wing).
    const L = p.lengthBP;
    const xm = L / 2 - comLocal.x;           // midship relative to COM
    const vStd = v.z - w.y * xm;             // sway at midship, + starboard
    const rStd = -w.y;                       // yaw rate, + bow to starboard
    const U = Math.hypot(v.x, v.z);
    const sl = Math.min(s, 1) * p.clarkeScale;
    const c = p.clarke;
    const Ylin = 0.5 * RHO_SEA * L * L * U * (c.yv * vStd + c.yr * L * rStd) * sl;
    const Nlin = 0.5 * RHO_SEA * L * L * L * U * (c.nv * vStd + c.nr * L * rStd) * sl;
    let fz = Ylin, myaw = -Nlin - xm * Ylin;
    // Induced resistance in a turn (sway added mass, X = m_y·v·r).
    f.x += p.swayAddedMass * Math.min(s, 1) * v.z * rStd;

    // Nonlinear part: strip cross-flow drag along the length (dominates at large drift / low speed).
    const N = 24;
    const dx = (p.xMax - p.xMin) / N;
    const T = p.draft * Math.min(s, 1.2);
    // Small drift: flow stays attached (lift is in the Clarke terms). Beam-on: bluff-body separation.
    const sinB = Math.abs(v.z) / Math.max(Math.hypot(v.x, v.z), 1e-6);
    const cd = p.cdLateral + (0.9 - p.cdLateral) * sinB * sinB;
    let cz = 0, cyaw = 0;
    for (let i = 0; i < N; i++) {
      const xr = p.xMin + (i + 0.5) * dx - comLocal.x;
      const vl = v.z - w.y * xr; // lateral velocity of the strip
      const df = -0.5 * RHO_SEA * cd * T * dx * vl * Math.abs(vl) - 300 * T * dx * vl;
      cz += df;
      cyaw -= xr * df;
    }
    if (dt > 0) {
      // Sway and yaw drag act together: the most they may take is what leaves the least motion.
      const work = -(cz * v.z + cyaw * w.y), stiff = dt * ((cz * cz) / mass + (cyaw * cyaw) / inertia.y);
      if (stiff > 0 && work < stiff) { const k = Math.max(0, work / stiff); cz *= k; cyaw *= k; }
    }
    fz += cz;
    myaw += cyaw;
    f.z += fz;
    t.y += myaw;
    // The lateral force acts low on the hull, not at the COM: a turning ship heels outward.
    t.x += (p.lateralForceY - comLocal.y) * fz;
    // Roll and pitch damping: linear (radiation) + quadratic (bilge keels, eddy-making) for large-angle motion.
    // The quadratic coefficient is an estimate, to be calibrated against roll-decay data (PLAN.md §12).
    t.x -= stop((cRoll * w.x + 2.0 * inertia.x * w.x * Math.abs(w.x)) * s, w.x, inertia.x);

    // Bluff-body drag of the hull moving through the water broadside, vertically or end-on, and when
    // it tumbles. Negligible for a ship under way; it sets the sinking speed of a foundering hull
    // (Titanic's bow is estimated to have struck the seabed at ≈ 12–15 m/s).
    {
      const Ls = p.xMax - p.xMin;
      const B = p.breadth ?? p.designVolume / (p.draft * Ls * 0.7);
      const D = p.draft * 1.8;              // hull depth
      const sub = Math.min(s, 1);
      const deep = clamp((s - 1) / 0.5, 0, 1); // fully under water
      const q = 0.5 * RHO_SEA * sub;
      // Heave: radiation damping and flat-plate drag.
      // (Radiation is waves made: none are, deep down.)
      const waves = s * (1 - 0.9 * deep);
      f.y -= stop(cHeave * v.y * waves + q * 1.0 * Ls * B * v.y * Math.abs(v.y), v.y, mass);
      dragX += q * 0.6 * B * D * deep * v.x * Math.abs(v.x);
      f.x -= stop(dragX, v.x, mass);
      // Tumbling: the length sweeps water aside, and so do the breadth and depth. The latter are lost next
      // to the length of a ship, but they are most of it for a short slice cut off her.
      const L4 = Ls ** 4;
      t.z -= stop(cPitch * w.z * waves + (q * 1.0 * B * (L4 + D ** 4) / 32) * w.z * Math.abs(w.z), w.z, inertia.z);
      t.y -= stop((q * 1.0 * D * (L4 + B ** 4) / 32) * deep * w.y * Math.abs(w.y), w.y, inertia.y);
    }


    return { force: rotate(rot, f), torque: rotate(rot, t) };
  }
}
