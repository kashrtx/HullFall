import type { ShipPhysics } from '../ship/ShipPhysics';
import { rotate, v3 } from '../core/math';

// Sandbox estimates for one bow anchor. Rode length in metres and forces in N.
const CHAIN = 330, HOLD = 1.25e6;

export class Anchor {
  deployed = false;
  length = 0;
  status = 'Stowed';
  constructor(readonly side = -1) {}
  snapshot() { return { length:this.length, deployed:this.deployed, status:this.status, bed:this.bed && {...this.bed} }; }
  bed: { x: number; z: number; depth: number } | null = null;

  reset() {
    this.bed = null;
    this.deployed = false;
    this.length = 0;
    this.status = 'Stowed';
  }

  // Store the touchdown point in map coordinates so origin shifts preserve tension.
  step(ship: ShipPhysics, dt: number) {
    if (!this.deployed && !this.length) return;
    const {x,y} = ship.p.exterior.hawse[0], body = ship.segmentAt(x).body;
    const p = rotate(body.rotation(), v3(x, y, this.side * ship.profile.hb(x,y))), pos = body.translation();
    p.x += pos.x; p.y += pos.y; p.z += pos.z;
    const v = body.velocityAtPoint(p), speed = Math.hypot(v.x, v.z);
    const depth = Math.max(0, -ship.groundY(p.x, p.z));
    const origin = ship.ground.origin, mx = p.x + origin.x, mz = p.z + origin.z;
    if (!this.deployed) {
      this.bed = null;
      this.length = Math.max(0, this.length - 2 * dt);
      if (!this.length) return this.reset();
      this.status = 'Weighing';
    } else {
      const bottom = this.bed?.depth ?? depth;
      this.length = Math.min(CHAIN, Math.max(this.length, Math.min(this.length + 6 * dt, Math.max(bottom * 4 + 10, p.y + bottom + 3))));
      if (!this.bed && this.length >= depth + Math.max(0, p.y)) this.bed = { x: mx, z: mz, depth };
      this.status = this.length >= CHAIN ? 'Beyond reach' : 'Lowering';
    }
    // Quadratic drag while suspended. No fictitious seabed grip in deep ocean.
    const wet = Math.max(0, this.length - Math.max(0, p.y));
    const drag = Math.min(4e5, (2200 + 28 * wet) * speed ** 2) * Math.min(1, wet / 3);
    let fx = -drag * v.x / (speed || 1), fz = -drag * v.z / (speed || 1);
    if (this.bed) {
      const dx = mx - this.bed.x, dz = mz - this.bed.z, distance = Math.hypot(dx, dz);
      const vertical = Math.max(0, p.y + this.bed.depth);
      const reach = Math.sqrt(Math.max(0, this.length ** 2 - vertical ** 2));
      const nx = dx / (distance || 1), nz = dz / (distance || 1);
      const extension = distance - reach;
      const limit = HOLD * Math.min(1, reach / Math.max(1, 2 * vertical));
      const demand = extension > 0 ? Math.max(0, extension * 2e5 + (v.x * nx + v.z * nz) * 8e5) : 0;
      const tension = Math.min(limit, demand);
      fx -= nx * tension; fz -= nz * tension;
      this.status = extension <= 0 ? 'Slack' : demand > limit ? 'Dragging' : 'Holding';
      if (demand > limit) {
        const slip = Math.max(0, extension - limit / 2e5);
        this.bed.x += nx * slip; this.bed.z += nz * slip;
        this.bed.depth = Math.max(0,-ship.groundY(this.bed.x-origin.x,this.bed.z-origin.z));
        if (this.bed.depth+p.y > this.length) this.bed=null;
      }
    }
    body.addForceAtPoint(v3(fx, 0, fz), p, true);
  }
}
