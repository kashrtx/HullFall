import { rotate, rotateInv, v3, type Quat } from '../core/math';
import type { ShipPhysics } from '../ship/ShipPhysics';
import type { MineSpec } from './Obstacles';

/**
 * 21 November 1916, a little after 08:00: HMHS Britannic, outward bound for Mudros to embark the wounded, steams up the
 * Kea Channel at about 20 knots. At 08:12 a mine laid by U-73 goes off against her starboard bow. Captain Bartlett turns
 * her for Kea to beach her, and stops when her screws, lifting clear as she goes down by the head, draw in the boats
 * being lowered. Her lower-deck ports had been opened to air the wards: as she lists to starboard the sea comes in at
 * them, and she rolls over and is gone at 09:07, 55 minutes after the mine. Her bow, 269 m of her in 120 m of water,
 * strikes the bottom while her stern is still above the surface.
 *
 * Steered by the same physics as ever; the mine is met where it lay, and what it opened is set down beforehand
 * (DAMAGE_1916), so that she founders as she did. Take the wheel or the telegraphs and the script leaves them to you.
 */
export const MORNING = {
  speedKn: 20,
  /** Clock at the start (h), and the depth of the channel (m). */
  startHour: 8 + 10 / 60, depth: 120,
  /** Day of the year (21 November) and latitude of the channel, for the sun. */
  dayOfYear: 326, latitude: 37.6,
  /** After the blast: seconds to the turn for Kea, and to the boats lowered too soon reaching her screws. */
  turnAfter: 20, stopAfter: 1500,
  /** How far she was turned for Kea (°): once round so far, the helm goes amidships and she holds on for the beach. */
  turnBy: 35,
} as const;

/**
 * The mine (map; she starts at the origin heading +x): a moored contact mine some 6 m down, off her starboard bow's
 * track so that it goes off against the plating forward, between holds 2 and 3. It goes off when it is touched (its
 * horns stand out 0.4 m): set off from 3.6 m, it took a ship that had steered clear of it.
 */
export const MINE_1916: MineSpec = { id: 'm1916', kind: 'mine', x: 460, z: 9.5, depth: 6, charge: 120, trigger: 0.4, historic: true, auto: true };

export type MorningEvent = 'mine' | 'turn' | 'boats' | 'stop' | 'missed' | 'sunk';

/** The bridge as saved: seconds since the mine, what comes next, the helm it ordered, the turn for Kea it is in. */
export interface Watch1916 { since: number | null; next: MorningEvent; helm: number; turnFrom: number | null; ports: boolean }

/** Runs the bridge that morning. */
export class Morning1916 {
  running = false;
  private blastAt: number | null = null;
  private next: MorningEvent = 'mine';
  private helm = 0;
  /** Her heading as the turn for Kea began (rad), until she is steadied on her new course. */
  private turnFrom: number | null = null;
  onEvent: ((e: MorningEvent) => void) | null = null;

  constructor(private phys: ShipPhysics) {}

  /** She has been reset, and the mine is in the sea. Her ward ports are opened, as they were. */
  private historicalPorts = true;
  start(ports=true) {
    this.historicalPorts=ports;
    this.blastAt = null;
    this.next = 'mine';
    this.running = true;
    this.phys.setWardPorts(ports);
    this.phys.flooding.setDoors(true);
    this.phys.propulsion.setImmediate('FULL_AHEAD');
    this.phys.setForwardSpeed(MORNING.speedKn);
    this.steer(0);
  }
  stop() { this.running = false; }
  /** Where the bridge had got to, for a saved voyage; and taken up again from there. */
  save(simTime: number): Watch1916 | null {
    return this.running ? { since: this.blastAt === null ? null : simTime - this.blastAt, next: this.next, helm: this.helm, turnFrom: this.turnFrom, ports: this.historicalPorts } : null;
  }
  skip(seconds: number) {
    if (this.blastAt === null) return;
    this.blastAt -= seconds;
    // The jump places her stopped. Do not replay the turn and premature launches.
    this.next = 'sunk';
    this.turnFrom = null;
    this.steer(0);
  }
  resume(w: Watch1916, simTime: number) {
    this.phys.setWardPorts(w.ports);
    this.blastAt = w.since === null ? null : simTime - w.since;
    this.next = w.next; this.helm = w.helm; this.turnFrom = w.turnFrom; this.historicalPorts = w.ports;
    this.running = true;
    this.phys.propulsion.helmCommand = w.helm;
  }
  /** When the mine went off (sim time), or null. */
  get blast() { return this.blastAt; }

  private steer(deg: number) { this.helm = deg; this.phys.propulsion.helmCommand = deg; }
  private heading() { const f = rotate(this.phys.main.body.rotation() as Quat, v3(1, 0, 0)); return Math.atan2(f.z, f.x); }

  /** The mine as she sees it: how far ahead of her stern post it lies (m), or null once it has gone off. */
  private mineAhead(): number | null {
    const m = this.phys.obstacles.mines.find((o) => o.spec.historic);
    if (!m) return null;
    const body = this.phys.main.body, t = body.translation();
    return rotateInv(body.rotation() as Quat, v3(m.x - t.x, 0, m.z - t.z)).x;
  }

  update(simTime: number) {
    if (!this.running) return;
    const pr = this.phys.propulsion, mine = Math.abs(pr.helmCommand - this.helm) < 0.5;
    if (this.next === 'mine') {
      // (Hit is the mine gone and she holed: not holed by whatever else while it still lies there.)
      if (this.phys.flooding.damageTime !== null && this.mineAhead() === null) {
        this.blastAt = simTime;
        // The watertight doors are closed from the bridge at once (all but the one the blast had jammed).
        this.phys.flooding.setDoors(false);
        this.next = 'turn';
        this.onEvent?.('mine');
      } else {
        const ahead = this.mineAhead();
        if (ahead !== null && ahead < -40) { this.running = false; this.onEvent?.('missed'); }
      }
      return;
    }
    const since = simTime - (this.blastAt ?? simTime);
    if (this.next === 'turn' && since >= MORNING.turnAfter) {
      // For Kea, three miles off to starboard of her course, to put her on the beach.
      if (mine) { this.steer(20); this.turnFrom = this.heading(); }
      this.next = 'boats';
      this.onEvent?.('turn');
    }
    // Round as far as Kea: helm amidships, and on for the beach (not round and round).
    if (this.turnFrom !== null) {
      let d = Math.abs(this.heading() - this.turnFrom);
      if (d > Math.PI) d = 2 * Math.PI - d;
      if (d >= (MORNING.turnBy * Math.PI) / 180) { if (mine) this.steer(0); this.turnFrom = null; }
    }
    // Her engines kept on for the beach: two boats lowered without orders drift aft into her turning screws.
    if(this.next==='boats' && since>=MORNING.stopAfter-44){
      this.next='stop';
      if(this.historicalPorts && mine && pr.engines.port.order==='FULL_AHEAD' && pr.engines.port.rpm>8) this.onEvent?.('boats');
    }
    if (this.next === 'stop' && since >= MORNING.stopAfter) {
      this.next = 'sunk';
      for(const side of ['port','starboard'] as const) if(pr.engines[side].order==='FULL_AHEAD') pr.ring(side,'STOP',simTime);
      this.onEvent?.('stop');
    }
    if (this.phys.founderedAt !== null) { this.running = false; this.onEvent?.('sunk'); }
  }
}
