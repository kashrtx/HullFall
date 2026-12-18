import { rotateInv, v3, type Quat } from '../core/math';
import type { ShipPhysics } from '../ship/ShipPhysics';
import type { BergSpec } from './Obstacles';

/**
 * 14 April 1912, 23:40. She comes on at 22½ knots; the berg is sighted right ahead and the wheel is put hard over.
 * She has swung some two points to port when it takes her along the starboard bow. As her bow goes by, the helm is
 * put hard over the other way ("port around") so her stern swings clear of it; Barrett in boiler room 6 saw the
 * telegraph go to Stop just before the crash.
 *
 * She is steered and the ice is met by the same physics as ever. Only what it opens in her is set down beforehand
 * (the breaches worked out from how fast she is known to have filled: see DAMAGE_1912), compartment by compartment as
 * the ice goes by, so that she founders as she did.
 *
 * The orders go by how near the ice is, not by the clock, so they come when they should whatever the time step.
 */
export const NIGHT = {
  speedKn: 22.5,
  /** Seconds from the start: three bells from the crow's nest, then the helm order. */
  sighted: 3, order: 5,
  /** Gap from her stem to the ice (m) at which the helm goes hard over the other way, and the engines are stopped. */
  portRange: 120, stopRange: 25,
  /** Seconds after the helm order by which she has met it, if she ever does. */
  struckAbout: 45,
} as const;

/**
 * Where it lay (map; she starts at the origin, heading +x) and what it was like: 60–100 ft high by most accounts,
 * nearly right ahead, so that the two points she swung took her bow past and her side along it.
 */
export const BERG_1912: BergSpec = { id: 'b1912', kind: 'berg', ice: 'pinnacle', height: 27, x: 600, z: -16, yaw: 1.9, seed: 14, shelf: 0.6, historic: true, auto: true };

export type NightEvent = 'sighted' | 'order' | 'port' | 'struck' | 'passed' | 'missed';

/** The watch as saved: seconds into it, what comes next, the helm it ordered, whether it rang Stop. */
export interface Watch1912 { since: number; next: NightEvent; helm: number; stopped: boolean }

/** Runs the watch on the bridge. Take the wheel or the telegraphs yourself, and it leaves them to you. */
export class Night1912 {
  running = false;
  private t0 = 0;
  private next: NightEvent = 'sighted';
  private helm = 0;
  private stopped = false;
  onEvent: ((e: NightEvent) => void) | null = null;
  /** For tuning: overrides of NIGHT. */
  tune: { portRange?: number; stopRange?: number } = {};

  constructor(private phys: ShipPhysics) {}

  /** She has been reset, and the berg is in the sea. */
  start(simTime: number) {
    this.t0 = simTime;
    this.next = 'sighted';
    this.running = true;
    this.stopped = false;
    this.phys.flooding.setDoors(true);
    this.phys.propulsion.setImmediate('FULL_AHEAD');
    this.phys.setForwardSpeed(NIGHT.speedKn);
    this.steer(0);
  }
  stop() { this.running = false; }
  /** Where the watch had got to, for a saved voyage; and taken up again from there. */
  save(simTime: number): Watch1912 | null {
    return this.running ? { since: simTime - this.t0, next: this.next, helm: this.helm, stopped: this.stopped } : null;
  }
  resume(w: Watch1912, simTime: number) {
    this.t0 = simTime - w.since; this.next = w.next; this.helm = w.helm; this.stopped = w.stopped;
    this.running = true;
    this.phys.propulsion.helmCommand = w.helm;
  }

  private steer(deg: number) { this.helm = deg; this.phys.propulsion.helmCommand = deg; }
  private tell(e: NightEvent, next: NightEvent) { this.next = next; this.onEvent?.(e); }

  /** The berg of 1912 as she sees it: the gap from her stem to its side (m), and how far ahead of her stern post it is. */
  private ice(): { range: number; ahead: number; size: number } | null {
    const b = this.phys.obstacles.bergs.find((o) => o.spec.historic);
    if (!b) return null;
    const body = this.phys.main.body, t = body.translation(), q = body.rotation() as Quat;
    const l = rotateInv(q, v3(b.x - t.x, 0, b.z - t.z)), size = b.shape.waist * b.size, L = this.phys.p.lengthBP;
    return { range: Math.hypot(l.x - L, l.z) - size, ahead: l.x, size };
  }

  update(simTime: number) {
    if (!this.running) return;
    const t = simTime - this.t0, pr = this.phys.propulsion;
    if (t < -1) { this.running = false; return; }
    // Someone else has the wheel.
    const mine = Math.abs(pr.helmCommand - this.helm) < 0.5;
    const ice = this.ice(), portRange = this.tune.portRange ?? NIGHT.portRange, stopRange = this.tune.stopRange ?? NIGHT.stopRange;
    if (this.next === 'sighted' && t >= NIGHT.sighted) this.tell('sighted', 'order');
    if (this.next === 'order' && t >= NIGHT.order) {
      if (mine) this.steer(-40);   // "Hard a-starboard": the tiller, so her head goes to port
      this.tell('order', 'port');
    }
    if (!this.stopped && this.next !== 'sighted' && this.next !== 'order' && ice && ice.range < stopRange) {
      this.stopped = true;
      for (const side of ['port', 'starboard'] as const) if (pr.engines[side].order === 'FULL_AHEAD') pr.ring(side, 'STOP', simTime);
    }
    const struck = this.phys.obstacles.struck1912 !== null || this.phys.flooding.damageTime !== null;
    if (this.next === 'port' && !struck && ice && ice.ahead < -ice.size) {
      // Steered wide of it: astern of her without ever having been near.
      if (mine) this.steer(0);
      this.running = false;
      this.onEvent?.('missed');
      return;
    }
    if (this.next === 'port' && ((ice && ice.range < portRange) || struck)) {
      if (mine) this.steer(40);   // "Hard a-port", to swing her stern clear of it
      this.tell('port', 'struck');
    }
    if (this.next === 'struck') {
      if (struck) {
        this.phys.flooding.setDoors(false);
        this.tell('struck', 'passed');
      // (Cleared is astern of her. Come on slowly, or stopped short of it, she may meet it yet, however long that takes.)
      } else if (ice ? ice.ahead < -ice.size : t > NIGHT.struckAbout + 60) { this.running = false; this.onEvent?.('missed'); }
    }
    // Midships once the ice is astern of her (or she has run on long enough).
    if (this.next === 'passed' && (!ice || ice.ahead < -ice.size - 10 || t > NIGHT.struckAbout + 90)) {
      if (mine) this.steer(0);
      this.running = false;
      this.onEvent?.('passed');
    }
  }
}
