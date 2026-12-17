import { rotate, v3 } from '../core/math';
import type { ShipPhysics } from '../ship/ShipPhysics';

/** Short straight-course forecast for the music only. The body origin is the stern post. */
export function closingHazard(ship: ShipPhysics, draft: number): boolean {
  const { mines, bergs } = ship.obstacles;
  if (!mines.length && !bergs.length) return false;
  const body = ship.main.body, origin = body.translation(), velocity = body.linvel();
  const forward = rotate(body.rotation(), v3(1, 0, 0));
  const length = ship.p.lengthBP, halfBeam = ship.p.beam / 2;
  // Intersect the relative track with the hull envelope, expanded for ice or fuse radius.
  function closing(x: number, z: number, radius: number, vx = 0, vz = 0) {
    const dx = x - origin.x, dz = z - origin.z;
    const u = velocity.x - vx, v = velocity.z - vz;
    const along = dx * forward.x + dz * forward.z;
    const across = dz * forward.x - dx * forward.z;
    const a = u * forward.x + v * forward.z;
    const b = v * forward.x - u * forward.z;
    const width = halfBeam + radius;
    const gap = along - Math.max(0, Math.min(length, along));
    const side = across - Math.max(-halfBeam, Math.min(halfBeam, across));
    if (gap * a + side * b <= 0 || u*u + v*v < 0.25) return false;
    let enter = 0, leave = 16;
    if (Math.abs(a) < 0.001) {
      if (Math.abs(gap) > radius) return false;
    } else {
      const t1 = (along - length - radius) / a, t2 = (along + radius) / a;
      enter = Math.max(enter, Math.min(t1, t2));
      leave = Math.min(leave, Math.max(t1, t2));
    }
    if (Math.abs(b) < 0.001) return enter <= leave && Math.abs(across) <= width;
    const t1 = (across - width) / b, t2 = (across + width) / b;
    return Math.max(enter, Math.min(t1, t2)) <= Math.min(leave, Math.max(t1, t2));
  }
  return mines.some(m => m.spec.depth <= draft + m.spec.trigger + 1 && closing(m.x, m.z, m.spec.trigger + 1))
    || bergs.some(b => closing(b.x, b.z, b.shape.waist * b.size, b.vx, b.vz));
}
