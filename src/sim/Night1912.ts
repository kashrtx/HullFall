import type { ShipPhysics } from '../ship/ShipPhysics';
import type { BergSpec } from './Obstacles';

/**
 * 14 April 1912, 23:40. She comes on at 22½ knots; the berg is sighted right ahead, the wheel is put hard over and the
 * engines are stopped; she has swung some two points to port when it takes her along the starboard bow.
 *
 * She is steered and the ice is met by the same physics as ever. Only what it opens in her is set down beforehand
 * (the breaches worked out from how fast she is known to have filled: see DAMAGE_1912), compartment by compartment as
 * the ice goes by, so that she founders as she did.
 */
export const NIGHT = { speedKn: 22.5, sighted: 3, order: 5, struckAbout: 42 } as const;

/** Where it lay (map; she starts at the origin, heading +x) and what it was like: 60–100 ft high by most accounts. */
export const BERG_1912: BergSpec = { id: 'b1912', kind: 'berg', ice: 'pinnacle', height: 27, x: 600, z: -20.5, yaw: 1.9, seed: 14, shelf: 0.6, historic: true, auto: true };

export type NightEvent = 'sighted' | 'order' | 'struck' | 'passed' | 'missed';

/** Runs the watch on the bridge. Take the wheel or the telegraphs yourself, and it leaves them to you. */
export class Night1912 {
  running = false;
  private t0 = 0;
  private next: NightEvent = 'sighted';
  private helm = 0;
  private struckAt = 0;
  onEvent: ((e: NightEvent) => void) | null = null;

  constructor(private phys: ShipPhysics) {}

  /** She has been reset, and the berg is in the sea. */
  start(simTime: number) {
    this.t0 = simTime;
    this.next = 'sighted';
    this.running = true;
    this.phys.flooding.setDoors(true);
    this.phys.propulsion.setImmediate('FULL_AHEAD');
    this.phys.setForwardSpeed(NIGHT.speedKn);
    this.steer(0);
  }
  stop() { this.running = false; }

  private steer(deg: number) { this.helm = deg; this.phys.propulsion.helmCommand = deg; }
  private tell(e: NightEvent, next: NightEvent) { this.next = next; this.onEvent?.(e); }

  update(simTime: number) {
    if (!this.running) return;
    const t = simTime - this.t0, pr = this.phys.propulsion;
    if (t < -1) { this.running = false; return; }
    // Someone else has the wheel.
    const mine = Math.abs(pr.helmCommand - this.helm) < 0.5;
    if (this.next === 'sighted' && t >= NIGHT.sighted) this.tell('sighted', 'order');
    if (this.next === 'order' && t >= NIGHT.order) {
      if (mine) {
        this.steer(-40);   // "Hard a-starboard": the tiller, so her head goes to port
        for (const side of ['port', 'starboard'] as const) pr.ring(side, 'STOP', simTime);
      }
      this.tell('order', 'struck');
    }
    if (this.next === 'struck') {
      if (this.phys.obstacles.struck1912 !== null || this.phys.flooding.damageTime !== null) {
        this.struckAt = simTime;
        if (mine) this.steer(30);   // "Hard a-port", to swing her stern clear of it
        this.phys.flooding.setDoors(false);
        this.tell('struck', 'passed');
      } else if (t > NIGHT.struckAbout + 60) { this.running = false; this.onEvent?.('missed'); }
    }
    if (this.next === 'passed' && simTime - this.struckAt > 28) {
      if (mine) this.steer(0);
      this.running = false;
      this.onEvent?.('passed');
    }
  }
}
