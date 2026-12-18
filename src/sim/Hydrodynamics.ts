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
  /** Centre of the hull's plan (x, ship frame), where the water pushes when it falls flat; mid-length if not given. */
  planX?: number;
  /** Whether its after and forward ends are torn open (a piece of a broken hull): ragged, they drag far more than a hull's own ends. */
  torn?: [boolean, boolean];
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

/** Drag of a foundered hull in any direction, as a share of its plan (length × breadth) at Cd 1. */
const WRECK_DRAG = 0.3;
/**
 * What a broken piece's sideways way through the sea costs it, as a share of its plan at Cd 1: hanging at a slant it is
 * driven along as it falls, but it is no glider (decks peeling, open end, wreckage streaming). The halves of 1912 lie
 * some 600 m apart after falling 3,800 [E].
 */
const GLIDE_DRAG = 2.4;
/** Height (m) of the middle of her side profile, upper works included, over her centre of mass [E]. */
const PROFILE_ARM = 2;
/** Extra drag at a torn end, as a multiple of the plan's own there. */
const TORN_DRAG = 8;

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
   * @param immersed how far she is wholly under (0…1). Unlike `submergence` it stays 0 for a heavily flooded piece still afloat
   * @param swirl rate about the vertical (rad/s) at which the water turns her as she falls through it (a torn stern winds
   *   down like a sycamore seed): all the rotational drag acts on her turning relative to that, so it never fights it
   */
  compute(
    linVel: Vec3, angVel: Vec3, rot: Quat, comLocal: Vec3,
    mass: number, inertia: Vec3, submergence: number, dt = 0, immersed = 0, swirl = 0, freeFall = 0,
  ): { force: Vec3; torque: Vec3 } {
    const s = clamp(submergence, 0, 1.6);
    if (s <= 0) return { force: v3(), torque: v3() };
    const p = this.p;
    const v = rotateInv(rot, linVel);   // surge x, heave y, sway z
    const w = rotateInv(rot, v3(angVel.x, angVel.y - swirl, angVel.z));   // roll x, yaw y, pitch z (through the water)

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
    // The keel resists leeway most in attached flow. Fade the extra
    // damping as the ship enters a turn or presents her broadside.
    const alignment = Math.abs(v.x) / (Math.abs(v.x) + 8 * Math.abs(v.z) + 4 * L * Math.abs(rStd) + 0.01);
    const keel = 0.12 * RHO_SEA * L * p.draft * sl * Math.abs(v.x) * alignment ** 2;
    let fz = Ylin - keel * v.z, myaw = -Nlin - xm * Ylin;
    // Induced resistance in a turn (sway added mass, X = m_y·v·r).
    f.x += p.swayAddedMass * Math.min(s, 1) * v.z * rStd;

    // Nonlinear part: strip cross-flow drag along the length (dominates at large drift / low speed).
    const N = 24;
    const dx = (p.xMax - p.xMin) / N;
    // Its depth in the water; right under, the whole side (hull and upperworks), as the bluff-body drag below counts it.
    const under = clamp((s - 1) / 0.5, 0, 1);
    const T = p.draft * (Math.min(s, 1.2) * (1 - under) + 1.8 * under);
    // Small drift: flow stays attached (lift is in the Clarke terms). Beam-on: bluff-body separation.
    const sinB = Math.abs(v.z) / Math.max(Math.hypot(v.x, v.z), 1e-6);
    const cd = p.cdLateral + (0.9 - p.cdLateral) * sinB * sinB;
    let cz = 0, cyaw = 0;
    for (let i = 0; i < N; i++) {
      const xr = p.xMin + (i + 0.5) * dx - comLocal.x;
      const vl = v.z - w.y * xr; // lateral velocity of the strip
      let df = -0.5 * RHO_SEA * cd * T * dx * vl * Math.abs(vl) - 300 * T * dx * vl;
      if (immersed > 0 && p.torn) {
        // A torn end trailing behind holds her head to her way as a drogue does (else a gliding bow wanders into circles).
        const aft = p.torn[0] && v.x > 0, fore = p.torn[1] && v.x < 0;
        if (aft || fore) {
          const off = aft ? (i + 0.5) * dx : (N - i - 0.5) * dx;
          df -= 0.5 * RHO_SEA * TORN_DRAG * Math.exp(-off / 10) * T * dx * immersed * Math.hypot(v.x, v.y) * vl;
        }
      }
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
    // Wholly under, the water pushes on her whole profile, houses and all: that is above her heavy bottom, so it rights
    // her. (Taken at half her draught, as afloat, it tipped a sinking hull over onto her back.)
    t.x += ((p.lateralForceY - comLocal.y) * (1 - immersed) + PROFILE_ARM * immersed) * fz;
    // Roll and pitch damping: linear (radiation) + quadratic (bilge keels, eddy-making) for large-angle motion.
    // The quadratic coefficient is an estimate, to be calibrated against roll-decay data (PLAN.md §12).
    t.x -= stop((cRoll * w.x + 2.0 * inertia.x * w.x * Math.abs(w.x)) * s, w.x, inertia.x);

    // Bluff-body drag of the hull moving through the water broadside, vertically or end-on, and when
    // it tumbles. Negligible for a ship under way; it sets the sinking speed of a foundering hull.
    // A flooded forebody is treated separately below.
    {
      const Ls = p.xMax - p.xMin;
      const B = p.breadth ?? p.designVolume / (p.draft * Ls * 0.7);
      const D = p.draft * 1.8;              // hull depth
      const sub = Math.min(s, 1);
      const deep = clamp((s - 1) / 0.5, 0, 1); // fully under water
      const q = 0.5 * RHO_SEA * sub;
      // (Radiation damping is waves made: none are, deep down.)
      const waves = s * (1 - 0.9 * deep);
      // Heave and pitch together, strip by strip along the plan: each strip pushes back on its own up-and-down motion
      // (the hull's fall plus its swing). Where the plan is fuller than the mass (a bow's fine end, a stern's heavy engines)
      // the push and the weight are apart: the piece hangs tilted, and falling tilted, the water under it drives it along:
      // it glides. The swing in that same water damps the see-sawing of a falling leaf.
      const NS = 24, dxs = Ls / NS, xm = (p.xMin + p.xMax) / 2;
      const taper = clamp((((p.planX ?? xm) - xm) * 12) / (Ls * Ls), -1.8 / Ls, 1.8 / Ls);
      let fy = -cHeave * v.y * waves, mp = 0;
      for (let i = 0; i < NS; i++) {
        const xs = p.xMin + (i + 0.5) * dxs, xr = xs - comLocal.x, vl = v.y + w.z * xr;
        // (A torn end, decks and plating hanging from it, holds back hardest: a broken bow falls nose first.)
        const rag = (p.torn?.[0] ? Math.exp(-(xs - p.xMin) / 10) : 0) + (p.torn?.[1] ? Math.exp(-(p.xMax - xs) / 10) : 0);
        const df = -q * 1.0 * B * (Math.max(0.1, 1 + taper * (xs - xm)) + TORN_DRAG * rag * deep) * dxs * vl * Math.abs(vl);
        fy += df;
        mp += xr * df;
      }
      if (dt > 0) {
        const work = -(fy * v.y + mp * w.z), stiff = dt * ((fy * fy) / mass + (mp * mp) / inertia.z);
        if (stiff > 0 && work < stiff) { const k = Math.max(0, work / stiff); fy *= k; mp *= k; }
      }
      f.y += fy;
      t.z += mp;
      // End-on, deep down: a blunt hull section pushing through the water, decks, houses and an open end that catches the
      // water like a cup facing the flow (Cd ≈ 1.4–1.6).
      dragX += q * 1.5 * B * D * deep * v.x * Math.abs(v.x);
      f.x -= stop(dragX, v.x, mass);
      // A foundered hull is no clean shape: decks, houses, torn plating and open ends, the water going in and out of her,
      // all drag at her whichever way she goes. Taken as a share of her plan, the same in every direction, it holds a
      // sinking piece to a heavy, steady fall (≈ 8 m/s) and keeps a piece that turns end-down from darting.
      if (deep > 0) {
        const vm = Math.hypot(v.x, v.y, v.z), k = q * 1.0 * WRECK_DRAG * B * Ls * deep * vm;
        f.x -= stop(k * v.x, v.x, mass);
        f.y -= stop(k * v.y, v.y, mass);
        f.z -= stop(k * v.z, v.z, mass);
      }
      // Tumbling: the length sweeps water aside (in the strips above for the pitch), and so do the breadth and depth. The
      // latter are lost next to the length of a ship, but they are most of it for a short slice cut off her.
      const L4 = Ls ** 4;
      t.z -= stop(cPitch * w.z * waves + (q * 1.0 * B * D ** 4 / 32) * w.z * Math.abs(w.z), w.z, inertia.z);
      t.y -= stop((q * 1.0 * D * (L4 + B ** 4) / 32) * deep * w.y * Math.abs(w.y), w.y, inertia.y);
      // Munk moment: a body moving through the water at an angle to its length is turned broadside to its way (the water's
      // added mass is far greater across a long hull than along it). So a sunken piece does not fall like a dart: it
      // planes down at an angle, swinging, and comes down on the bottom near level at a fraction of the speed.
      if (deep > 0) {
        const am = (a: number, b: number, c: number) => RHO_SEA * (Math.PI / 4) * a * b * Math.min(a, b, c);
        const mx = am(B, D, Ls), my = am(Ls, B, D), mz = am(Ls, D, B);
        t.z -= deep * (my - mx) * v.x * v.y;
        t.y += deep * (mz - mx) * v.x * v.z;
      }
    }


    const force = rotate(rot, f);
    if (immersed > 0 && (p.torn?.[0] || p.torn?.[1])) {
      const B = p.breadth ?? p.designVolume / (p.draft * (p.xMax - p.xMin) * 0.7);
      const k = 0.5 * RHO_SEA * GLIDE_DRAG * B * (p.xMax - p.xMin) * immersed * Math.hypot(linVel.x, linVel.y, linVel.z);
      force.x -= stop(k * linVel.x, linVel.x, mass);
      force.z -= stop(k * linVel.z, linVel.z, mass);
    }
    // Only a large detached forebody with its fine entry intact. As it floods
    // through, water passes through its open decks. Reduce vertical resistance
    // progressively, retaining broadside drag when capsized and all angular damping.
    if (immersed > 0 && p.torn?.[0] && !p.torn[1] && p.xMax - p.xMin > 80 &&
        linVel.y < 0 && force.y > 0) {
      const upright = 1 - 2 * (rot.x * rot.x + rot.z * rot.z);
      force.y *= 1 - 0.74 * freeFall * immersed * Math.max(0, upright);
    }
    return { force, torque: rotate(rot, t) };
  }
}
