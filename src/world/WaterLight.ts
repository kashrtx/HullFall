import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { causticMap } from '../render/Textures';

/* eslint-disable @typescript-eslint/no-explicit-any */
const { abs, clamp, dot, exp, float, max, min, mix, normalize, positionWorld, select, smoothstep, texture, uniform, vec2 } = TSL as any;

/**
 * What the sea does to the light of the sun or moon, for anything that wants to show it (the hull, the shafts under
 * water; a new material asks for `waterLight`). Set once a frame with `setWaterLight`.
 */
export const lightDir = uniform(new THREE.Vector3(0, 1, 0));
/** Colour × intensity of that light above the water. */
export const lightCol = uniform(new THREE.Vector3());
/** Toward the sun as seen from under the surface: bent toward the vertical (Snell), so never lower than 41°. */
export const lightBent = uniform(new THREE.Vector3(0, 1, 0));
const time = uniform(0), drift = uniform(new THREE.Vector2());

export function setWaterLight(dir: THREE.Vector3, col: THREE.Color, intensity: number, t: number, origin: { x: number; z: number }) {
  lightDir.value.copy(dir);
  lightCol.value.set(col.r, col.g, col.b).multiplyScalar(intensity);
  const h = Math.hypot(dir.x, dir.z), s = h / 1.333;
  lightBent.value.set(h > 1e-4 ? (dir.x / h) * s : 0, Math.sqrt(1 - s * s), h > 1e-4 ? (dir.z / h) * s : 0);
  time.value = t % 3600;
  drift.value.set(origin.x % 374, origin.z % 374);
}

/** The moving net of light at a place on the surface (m), 0…≈1.5, 0.35 on average. `level` for use where there are no pixel derivatives. */
export function caustic(at: any, level?: number): any {
  const p = at.add(drift), tap = (uv: any) => (level === undefined ? texture(causticMap(), uv) : texture(causticMap(), uv).level(level)).r;
  const a = tap(p.div(22).add(vec2(time.mul(0.021), time.mul(0.013)))), b = tap(vec2(p.y, p.x.negate()).div(17).sub(vec2(time.mul(0.017), time.mul(0.023))));
  return min(a, b).mul(2.2).add(a.mul(b).mul(0.6));
}

/**
 * Light the sea throws on a surface, to be multiplied by its colour and given off by it:
 * under water the net of sunlight on whatever faces up, dying out with depth; above it the ripple of light
 * mirrored up onto a ship's side.
 * @param n world normal
 */
export function waterLight(n: any): any {
  const y = positionWorld.y, under = max(y.negate(), 0);
  const entry = positionWorld.xz.add(lightBent.xz.div(lightBent.y).mul(under));
  const net = caustic(select(y.greaterThan(0), positionWorld.xz.add(vec2(y.mul(0.9), y.mul(-0.7))), entry));
  const below = exp(under.negate().div(13)).mul(clamp(dot(n, lightBent), 0, 1)).mul(0.5).mul(smoothstep(0, -0.8, y));
  const toward = clamp(dot(normalize(lightDir.xz.add(vec2(1e-5, 0))), n.xz).mul(1.2).add(0.15), 0, 1);
  // (Never of a depth: e^(depth/5) is past what a float holds from 443 m down, and infinity times nothing is not a number:
  // it painted the whole of a deep wreck's plating black.)
  const above = exp(max(y, 0).negate().div(5)).mul(toward).mul(float(1).sub(clamp(n.y, 0, 1))).mul(smoothstep(0, 0.35, y)).mul(clamp(abs(lightDir.y).mul(1.4), 0.05, 1)).mul(0.16);
  return lightCol.mul(net).mul(mix(below, above, smoothstep(-0.3, 0.3, y))).mul(smoothstep(0.0, 0.08, lightDir.y));
}
