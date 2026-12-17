import { RHO_SEA, clamp } from '../core/math';
import { machinery, propellersFor, type OrderKey } from '../ship/titanic/machinery';

export type EngineSide = 'port' | 'starboard';

export interface EngineState {
  /** Order rung on the bridge telegraph. */
  order: OrderKey;
  /** Order acknowledged by the engine room (the reply pointer). */
  answered: OrderKey;
  /** Time the current order was rung (sim seconds). */
  rungAt: number;
  rpm: number;
  /** Seconds spent at zero during a reversal. */
  reversalTimer: number;
  /** Direction the engine last turned (+1 ahead, −1 astern, 0 never). */
  lastDir: number;
}

export interface PropulsionLoads {
  /** Body-frame forces applied at body-frame points. */
  forces: { fx: number; fy: number; fz: number; px: number; py: number; pz: number }[];
}

/** Share of working pressure under which the engines stall, and how fast they run down without steam (rpm/s) [E]. */
const STALL_PRESSURE = 0.08, RUN_DOWN = 8;

const orderRpm = (k: OrderKey) => machinery.orders.find((o) => o.key === k)!.rpm;

/**
 * Engines, turbine, propellers and rudder.
 *
 * - Two triple-expansion reciprocating engines drive the wing propellers, ahead and astern.
 * - The low-pressure turbine runs on their exhaust and drives the centre propeller, AHEAD ONLY:
 *   it is engaged at Half Ahead or above and bypassed whenever going astern.
 * - Propeller thrust: T = ρ n² D⁴ K_T(J), K_T linear in advance ratio J = Va/(nD), zero at J ≈ P/D.
 * - Rudder: normal force ½ ρ A C_N(α) V_R², with V_R including the centre propeller's slipstream —
 *   so when the centre screw stops (e.g. wing engines reversed) the rudder loses grip.
 * - Steam: flooded boiler rooms reduce the power available, capping rpm.
 */
export class Propulsion {
  engines: Record<EngineSide, EngineState>;
  turbineRpm = 0;
  /** Commanded rudder angle, degrees; + = right rudder (bow to starboard). */
  helmCommand = 0;
  rudderAngle = 0;
  /** 0..1 share of boiler power still available. */
  steamAvailable = 1;
  /**
   * Why the machinery can't run (null: it can). Worked out from the ship's state whenever asked, never stored, so
   * the bridge's copy of the ship and the physics always give the same answer to an order.
   */
  fault: () => string | null = () => null;
  /** Fires still burning under each funnel's boilers (0..1, funnels 1–3; uptakes from two boiler rooms each). */
  fires = [1, 1, 1];
  /** Thrust in N for display / effects. */
  thrust = { port: 0, starboard: 0, centre: 0 };
  /** Instant telegraph response (settings option). */
  instantResponse = false;
  /** Global thrust calibration factor (fitted so Full Ahead ≈ 22.15 kn — see calibrate()). */
  kt0 = 0.43;
  /** Rudder normal-force slope (C_N = k·sin α), calibrated against the 2-points-in-37-s trial. */
  rudderCN = 3.2;
  /** Share of the local cross-flow at the rudder (drift + yaw) that reaches it after hull straightening. */
  rudderFlowFactor = 1.0;

  /** Share left of each screw's blades and of the rudder (the tools can cut them off). */
  readonly intact = { port: 1, starboard: 1, centre: 1, rudder: 1 };
  wreck(what: 'port' | 'starboard' | 'centre' | 'rudder', share: number) { this.intact[what] = clamp(share, 0, 1); }

  readonly screws: ReturnType<typeof propellersFor>;

  constructor(name = 'RMS Titanic') {
    this.screws = propellersFor(name);
    const e = (): EngineState => ({ order: 'STOP', answered: 'STOP', rungAt: 0, rpm: 0, reversalTimer: 0, lastDir: 0 });
    this.engines = { port: e(), starboard: e() };
  }

  ring(side: EngineSide, order: OrderKey, simTime: number) {
    const e = this.engines[side];
    if (e.order === order) return;
    e.order = order;
    e.rungAt = simTime;
  }

  /** Set both engines to an order immediately (scenario setup). */
  setImmediate(order: OrderKey) {
    if (orderRpm(order) && this.fault()) return;
    for (const e of Object.values(this.engines)) { e.order = e.answered = order; e.rpm = orderRpm(order); e.reversalTimer = 0; e.lastDir = Math.sign(e.rpm); }
    const avg = (this.engines.port.rpm + this.engines.starboard.rpm) / 2;
    this.turbineRpm = avg >= machinery.turbineMinRpm ? avg * machinery.turbineRatio : 0;
  }

  get turbineEngaged() { return !this.fault() && this.exhaustAvailable(); }

  private exhaustAvailable() {
    const p = this.engines.port.rpm, s = this.engines.starboard.rpm;
    return p > 0 && s > 0 && (p + s) / 2 >= machinery.turbineMinRpm;
  }

  step(dt: number, simTime: number) {
    const dead = this.fault() !== null;
    // (Below the pressure that overcomes their own friction they stop: the cube root alone still gave 20 rpm on 2 % steam.)
    const steam = this.steamAvailable < STALL_PRESSURE ? 0 : clamp(this.steamAvailable, 0, 1);
    const maxRpm = machinery.maxRpm * Math.cbrt(steam); // power ∝ rpm³
    for (const e of Object.values(this.engines)) {
      if (dead) {
        // Nobody answers the telegraph, and with no steam behind them the engines run down.
        e.rpm = this.instantResponse ? 0 : Math.sign(e.rpm) * Math.max(0, Math.abs(e.rpm) - RUN_DOWN * dt);
        e.reversalTimer = 0;
        continue;
      }
      if (e.answered !== e.order && (this.instantResponse || simTime - e.rungAt >= machinery.engineerResponse)) e.answered = e.order;
      const target = clamp(orderRpm(e.answered), -maxRpm, maxRpm);
      if (this.instantResponse) { e.rpm = target; continue; }
      const reversing = e.rpm !== 0 && Math.sign(target) !== Math.sign(e.rpm) && target !== 0;
      if (Math.abs(e.rpm) < 1e-6 && target !== 0) {
        // At zero: reversing the valve gear takes time when the new direction differs from the last.
        e.reversalTimer += dt;
        if (e.reversalTimer < machinery.reversalPause && e.lastDir !== 0 && e.lastDir !== Math.sign(target)) continue;
      }
      const goal = reversing ? 0 : target;
      const d = goal - e.rpm;
      const step = machinery.rpmRate * dt;
      e.rpm = Math.abs(d) <= step ? goal : e.rpm + Math.sign(d) * step;
      if (e.rpm !== 0) { e.lastDir = Math.sign(e.rpm); e.reversalTimer = 0; }
    }
    // Turbine: exhaust steam from the reciprocating engines, ahead only.
    const p = this.engines.port.rpm, s = this.engines.starboard.rpm;
    const engaged = !dead && this.exhaustAvailable();
    const tTarget = engaged ? ((p + s) / 2) * machinery.turbineRatio : 0;
    const dT = tTarget - this.turbineRpm, stepT = machinery.turbineRate * dt * (engaged ? 1 : 2.5);
    this.turbineRpm = Math.abs(dT) <= stepT ? tTarget : this.turbineRpm + Math.sign(dT) * stepT;
    if (this.instantResponse) this.turbineRpm = tTarget;

    // Rudder follows the helm at the steering-gear rate.
    const maxR = machinery.rudder.maxAngleDeg;
    const cmd = clamp(this.helmCommand, -maxR, maxR);
    const dr = cmd - this.rudderAngle, sr = machinery.rudder.rateDegPerSec * dt;
    // (The steering gear is steam too: without it the rudder stays where it was.)
    if (!dead) this.rudderAngle = Math.abs(dr) <= sr ? cmd : this.rudderAngle + Math.sign(dr) * sr;
  }

  /** Propeller thrust (N, + ahead) for one screw. */
  private propThrust(rpm: number, D: number, pitch: number, va: number): number {
    const n = rpm / 60;
    if (Math.abs(n) < 1e-4) return 0;
    const jmax = pitch / D;
    const D4 = D ** 4;
    if (n > 0) {
      const J = va / (n * D);
      return RHO_SEA * n * n * D4 * this.kt0 * Math.max(-0.3, 1 - J / jmax);
    }
    // Astern: less efficient blades, and an ahead-moving ship makes them bite harder.
    const J = va / (-n * D);
    return -RHO_SEA * n * n * D4 * this.kt0 * 0.7 * (1 + Math.max(0, J) / jmax);
  }

  /**
   * Loads in the ship frame.
   * @param u surge speed (m/s, ship frame), @param vz sway (+stbd), @param yawRate (+ = bow to port, rad/s)
   * @param comX longitudinal centre of mass (for the flow angle at the rudder)
   */
  loads(u: number, vz: number, yawRate: number, comX: number, submergence: number, covered = { port: 1, starboard: 1, centre: 1 }): PropulsionLoads {
    const m = machinery;
    const forces: PropulsionLoads['forces'] = [];
    const sub = clamp(submergence, 0, 1);
    // A screw running down with nothing driving it pushes nothing.
    const on = this.fault() ? 0 : 1, driven = (w: keyof typeof covered) => on * Math.min(sub, covered[w]);
    const va = u * (1 - m.wakeFraction);
    const P = this.screws;
    this.thrust.port = this.propThrust(this.engines.port.rpm, P.port.diameter, P.port.pitch, va) * driven('port') * this.intact.port;
    this.thrust.starboard = this.propThrust(this.engines.starboard.rpm, P.starboard.diameter, P.starboard.pitch, va) * driven('starboard') * this.intact.starboard;
    this.thrust.centre = this.propThrust(this.turbineRpm, P.centre.diameter, P.centre.pitch, va) * driven('centre') * this.intact.centre;
    forces.push({ fx: this.thrust.port, fy: 0, fz: 0, px: P.port.x, py: P.port.y, pz: P.port.z });
    forces.push({ fx: this.thrust.starboard, fy: 0, fz: 0, px: P.starboard.x, py: P.starboard.y, pz: P.starboard.z });
    forces.push({ fx: this.thrust.centre, fy: 0, fz: 0, px: P.centre.x, py: P.centre.y, pz: P.centre.z });

    // Rudder: inflow = wake-reduced ship speed + centre-propeller slipstream (momentum theory).
    const Ac = (Math.PI * P.centre.diameter ** 2) / 4;
    const slip = Math.max(0, this.thrust.centre) / (RHO_SEA * Ac);
    const uR = va;
    const vR2 = uR * uR + slip;
    const r = m.rudder;
    const delta = (this.rudderAngle * Math.PI) / 180;
    // Local lateral flow at the rudder reduces/increases its angle of attack (with flow straightening).
    const vzR = vz - yawRate * (r.x - comX);
    const flowAngle = Math.abs(uR) > 0.3 ? Math.atan2(vzR, Math.abs(uR)) * this.rudderFlowFactor : 0;
    let alpha = delta + flowAngle;
    if (uR < 0) alpha = -alpha; // going astern the rudder works backwards
    const stall = (45 * Math.PI) / 180; // in the screw race a ship rudder holds lift to hard over
    const cn = this.rudderCN * Math.sin(clamp(alpha, -stall, stall)) * (Math.abs(alpha) > stall ? 0.7 : 1);
    const FN = 0.5 * RHO_SEA * r.area * this.intact.rudder * cn * vR2 * sub;
    // Normal to the rudder plate: (−sin δ, 0, −cos δ)
    forces.push({ fx: -FN * Math.sin(delta), fy: 0, fz: -FN * Math.cos(delta), px: r.x, py: r.y, pz: 0 });
    return { forces };
  }

  /** Mean rpm of the wing engines, for smoke/sound intensity. */
  get firing(): number {
    const p = Math.abs(this.engines.port.rpm) + Math.abs(this.engines.starboard.rpm);
    return clamp(p / (2 * machinery.maxRpm), 0, 1);
  }
}
