import * as THREE from 'three/webgpu';
import type { ShipEntity } from '../ship/ShipEntity';
import type { Effects } from './Effects';
import type { WaveField } from '../world/Waves';
import type { Opening } from '../sim/Flooding';

/**
 * Watches the deck edge of each hull piece. Where a stretch of deck goes under the surface while the
 * ship is sinking, the air trapped in the spaces below is forced out: an eruption of water and spray
 * whose size follows how fast that part of the hull is going down. The break and the parting of the
 * two halves throw up larger bursts.
 */
export class SinkingFx {
  private prev = new Map<string, number>();
  private v = new THREE.Vector3();

  constructor(private ship: ShipEntity, private effects: Effects, private waves: WaveField) {
    ship.phys.onBreak.push((b, stage) => {
      this.v.set(b.x, ship.phys.hull.top(b.x), 0);
      ship.groupAt(b.x).localToWorld(this.v);
      // Far under water nothing of it reaches the surface.
      const reach = Math.exp(Math.min(0, this.v.y) / 25);
      if (reach < 0.15) return;
      this.v.y = Math.max(0, this.v.y);
      effects.airBurst(this.v, (stage === 'hinge' ? 1.5 : 3) * reach);
    });
  }

  update(dt: number, simTime: number) {
    if (dt <= 0) return;
    const ship = this.ship, phys = ship.phys;
    if (phys.flooding.damageTime === null && !phys.broken) { this.prev.clear(); return; }
    this.ventAir(dt, simTime);
    const step = 12;
    const pieces = ship.pieceRefs();
    phys.segments.forEach((sg, k) => {
      const g = pieces[k]?.g ?? ship.group;
      for (let x = sg.xa + 4; x < sg.xb - 2; x += step) {
        const y = phys.profile.topY(x);
        const hb = phys.hull.halfBreadth(x, Math.min(y, phys.hull.top(x))) * 0.8;
        for (const zf of [-1, 0, 1]) {
          this.v.set(x, y, hb * zf);
          g.localToWorld(this.v);
          const h = this.v.y - this.waves.height(this.v.x, this.v.z, simTime);
          const key = `${k}:${x.toFixed(0)}:${zf}`;
          const was = this.prev.get(key);
          this.prev.set(key, h);
          if (was === undefined || !(was > 0 && h <= 0)) continue;
          const speed = (was - h) / dt; // m/s going down
          if (speed < 0.01) continue;
          this.v.y = 0;
          this.effects.airBurst(this.v, Math.min(2.5, 0.25 + speed * 0.6));
        }
      }
    });
  }

  reset() { this.prev.clear(); }

  /**
   * Every flooding compartment breathes out the air its water displaces, through its deck openings
   * (see Effects.airVent). Rates come straight from the flooding model.
   */
  private ventAir(dt: number, simTime: number) {
    const ship = this.ship, phys = ship.phys, fl = phys.flooding;
    if (!this.vents) {
      this.vents = phys.compartments.map((_c, i) => fl.openings.find((o) => o.kind === 'deck' && o.compartment === i) ?? null);
    }
    for (let i = 0; i < fl.state.length; i++) {
      const q = fl.state[i].netRate; // m³/s of water in = air out
      const o = this.vents[i];
      if (!o || q < 1) continue;
      const pieces = ship.pieceRefs();
      const g = pieces[Math.min(fl.segOf?.[i] ?? 0, pieces.length - 1)].g;
      this.v.set(o.pos.x, o.pos.y, o.pos.z);
      g.localToWorld(this.v);
      const surfY = this.waves.height(this.v.x, this.v.z, simTime);
      this.effects.airVent(`vent${i}`, this.v, q, o.area, surfY - this.v.y, surfY, dt);
    }
  }
  private vents: (Opening | null)[] | null = null;
}
