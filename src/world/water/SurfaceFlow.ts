/**
 * The slow, large eddies of the sea's surface (m/s): the water is never still, and a wake, a patch of foam or a drift of
 * mist is carried off and stretched by it, so a trail meanders and tears into patches as it ages instead of lying ruler
 * straight. The same field is in sea.wgsl (`surfaceFlow`), which moves the wake's foam in the simulated sea: the particles
 * (foam, spray) use this one, so all of it goes the same way together.
 *
 * @param t simulated seconds, wrapped (`FLOW_PERIOD`) the same on both sides
 * @param k scale (1 for the sea's surface)
 */
export const FLOW_PERIOD = 600;

export function surfaceFlow(x: number, z: number, t: number, out: { x: number; z: number }, k = 1): void {
  out.x = 0.22 * k * (Math.sin(0.043 * z + 0.37 * t) + 0.6 * Math.sin(0.113 * x - 0.29 * t + 2));
  out.z = 0.22 * k * (Math.cos(0.051 * x - 0.41 * t) + 0.6 * Math.cos(0.127 * z + 0.33 * t + 1));
}
