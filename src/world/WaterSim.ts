import type * as THREE from 'three/webgpu';

/**
 * Where a simulation of the water round the ship plugs in (PLAN.md, "Fluid water"). world/water/WaveGrid.ts is it.
 *
 * The sea far off stays what it is, the waves of WaveField that the physics and the shader both know. A simulation works
 * out what is added to them in a square about the ship: the bow wave and wash she pushes up, waves thrown back off her
 * side, foam they and the screws leave behind. `ocean.attach(sim)` is all it takes to show it: the sea is raised by it,
 * lit and whitened by it, and the drawn-on bow wave and wake (ShipWater's `staticWater`) give way.
 */
export interface WaterSim {
  /** R: height (m) added to the waves. G: foam, 0…1. B, A: its slopes along x and z. Linear filtering; its edges must have died down to 0. */
  readonly texture: THREE.Texture;
  /** World x, z of its middle, and the length of its side (m). */
  readonly centre: THREE.Vector2;
  readonly size: number;
  /** Once a frame, before the sea is drawn; `dt` is simulated seconds (0 while paused), `hulls` each piece of her and the part of her length it is. */
  step(dt: number, t: number, hulls: readonly { m: THREE.Matrix4; xa: number; xb: number }[]): void;
  /** What the wind drags the surface along at (m/s, world), if it carries foam: set each frame by the sea. */
  readonly surfaceDrift?: THREE.Vector2;
  /** The clock of the surface's eddies (s): the ocean's visual clock, which runs no faster than a few times real time. */
  visualClock?: number;
  /** Its height at world x, z as far as the CPU knows it (along her waterline), for the spray. */
  heightAt(x: number, z: number): number;
  /** The world's origin has moved by this much (see main's shiftOrigin). */
  shiftOrigin(dx: number, dz: number): void;
  dispose(): void;
}
