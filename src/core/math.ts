// Minimal vector/quaternion math for the simulation layer.
// The sim code deliberately avoids three.js so it can move into a Web Worker later.

export interface Vec3 { x: number; y: number; z: number }
export interface Quat { x: number; y: number; z: number; w: number }

export const v3 = (x = 0, y = 0, z = 0): Vec3 => ({ x, y, z });

/** Rotate vector v by unit quaternion q. */
export function rotate(q: Quat, v: Vec3, out: Vec3 = v3()): Vec3 {
  const { x, y, z } = v;
  const qx = q.x, qy = q.y, qz = q.z, qw = q.w;
  // t = 2 * cross(q.xyz, v)
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  out.x = x + qw * tx + (qy * tz - qz * ty);
  out.y = y + qw * ty + (qz * tx - qx * tz);
  out.z = z + qw * tz + (qx * ty - qy * tx);
  return out;
}

/** Rotate by the inverse (conjugate) of q. */
export function rotateInv(q: Quat, v: Vec3, out: Vec3 = v3()): Vec3 {
  return rotate({ x: -q.x, y: -q.y, z: -q.z, w: q.w }, v, out);
}

export function quatFromEuler(roll: number, pitch: number, yaw: number): Quat {
  // Ship frame: x forward (roll axis), y up (yaw axis), z starboard (pitch axis). Order: yaw * pitch * roll.
  const cr = Math.cos(roll / 2), sr = Math.sin(roll / 2);
  const cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2);
  const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2);
  const qr = { x: sr, y: 0, z: 0, w: cr };
  const qp = { x: 0, y: 0, z: sp, w: cp };
  const qy = { x: 0, y: sy, z: 0, w: cy };
  return mulQ(qy, mulQ(qp, qr));
}

export function mulQ(a: Quat, b: Quat): Quat {
  return {
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  };
}

export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smoothstep = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Deterministic PRNG (mulberry32). */
export function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const G = 9.80665;          // m/s²
export const RHO_SEA = 1025;       // kg/m³
export const LONG_TON = 1016.0469; // kg
export const FT = 0.3048;          // m
