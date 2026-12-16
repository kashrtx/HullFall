import { Quaternion, Vector3 } from 'three/webgpu';
import type { HullSegment, ShipPhysics } from '../ship/ShipPhysics';

// Each physics host owns its own world. Exchange impulses at a common world
// point so the player's worker and the other ships see the same collision.
function stations(ship: ShipPhysics, piece: HullSegment) {
  const rot = new Quaternion().copy(piece.body.rotation()), pos = piece.body.translation();
  const low = Math.max(-ship.hull.counterLength, piece.xa), high = Math.min(ship.p.lengthBP, piece.xb);
  const n = Math.max(1, Math.ceil((high - low) / 4));
  const out = [];
  for (let i = 0; i < n; i++) {
    const x = low + (high - low) * (i + 0.5) / n;
    const y = x < 0 ? 17 : 10;
    const r = Math.min(x - low, high - x, Math.max(1.8, ship.hull.halfBreadth(x, y)));
    out.push({ p: new Vector3(x, y, 0).applyQuaternion(rot).add(pos), r });
  }
  return out;
}

function local(piece: HullSegment, at: Vector3) {
  return at.clone().sub(piece.body.translation()).applyQuaternion(new Quaternion().copy(piece.body.rotation()).invert());
}

// Include the lever arm. A glancing blow far from midships turns the ship
// much more readily than a blow through her centre of mass.
function inverseMass(s: HullSegment, at: Vector3, n: Vector3) {
  const m = s.massProps, rot = new Quaternion().copy(s.body.rotation()).invert();
  const a = local(s, at).sub(m.com).cross(n.clone().applyQuaternion(rot));
  return 1 / m.mass + a.x ** 2 / m.inertia.x + a.y ** 2 / m.inertia.y + a.z ** 2 / m.inertia.z;
}

export function contactShips(a: ShipPhysics, b: ShipPhysics, time: number, impact: (at: Vector3, energy: number) => void) {
  for (const sa of a.segments) for (const sb of b.segments) {
    const center = (s: HullSegment) => new Vector3((s.xa + s.xb) / 2, 10, 0).applyQuaternion(s.body.rotation()).add(s.body.translation());
    if (center(sa).distanceTo(center(sb)) > (sa.xb - sa.xa + sb.xb - sb.xa) / 2 + 36) continue;
    const left = stations(a, sa), right = stations(b, sb);
    let depth = 0;
    const normal = new Vector3(), at = new Vector3();
    for (const u of left) for (const v of right) {
      const d2 = u.p.distanceToSquared(v.p);
      if (d2 >= (u.r + v.r) ** 2 || d2 < 1e-10) continue;
      const d = Math.sqrt(d2), overlap = u.r + v.r - d;
      if (overlap <= depth) continue;
      depth = overlap;
      normal.subVectors(v.p, u.p).divideScalar(d);
      at.copy(u.p).addScaledVector(normal, u.r - depth / 2);
    }
    if (!depth) continue;
    const closing = new Vector3().copy(sa.body.velocityAtPoint(at)).sub(sb.body.velocityAtPoint(at)).dot(normal);
    const mu = 1 / (inverseMass(sa, at, normal) + inverseMass(sb, at, normal));
    const impulse = mu * (closing + Math.min(1.5, depth * 2));
    if (!(impulse > 0)) continue;
    const energy = 0.5 * mu * Math.max(0, closing) ** 2;
    const strike = (ship: ShipPhysics, s: HullSegment, sign: number) => {
      const p = local(s, at), d = normal.clone().multiplyScalar(sign).applyQuaternion(new Quaternion().copy(s.body.rotation()).invert());
      p.x = Math.max(s.xa + 0.01, Math.min(s.xb - 0.01, p.x));
      ship.applyImpulseAt(p, d, impulse);
      if (energy < 2e6) return;
      p.y = Math.max(1, Math.min(18, p.y));
      p.z = Math.sign(p.z || -d.z || 1) * ship.hull.halfBreadth(p.x, p.y);
      const radius = Math.min(12, 2 + Math.sqrt(energy / 5e7));
      ship.damage.impact(p, energy / 2, radius, time);
      ship.damage.crush({ x: p.x, y: p.y, z: p.z, dx: d.x, dy: d.y, dz: d.z,
        depth: Math.min(10, Math.sqrt(energy / 4e7)), radius, xa: s.xa, xb: s.xb });
    };
    strike(a, sa, -1);
    strike(b, sb, 1);
    if (energy >= 2e6) impact(at, energy);
  }
}
