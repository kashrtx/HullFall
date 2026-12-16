import { G, RHO_SEA, clamp } from '../core/math';

/**
 * When a screw's blade tips cavitate, and what a screw near the surface loses.
 *
 * Cavitation number at a tip: σ = (p₀ + ρgh − p_v) / (½ρV²). The suction peak at a loaded tip is of the order of
 * the dynamic pressure, so vapour starts as σ falls toward 1 and the tip is wholly in it by about a quarter
 * [E; Burrill's chart uses the same number, taken at 0.7 R].
 */

const P_ATMOS = 101_325, P_VAPOUR = 1_200;    // water at about 10 °C
const SIGMA_STARTS = 0.95, SIGMA_FULL = 0.27;

/**
 * How far a blade tip cavitates, 0 to 1.
 * @param depth of the tip below the surface (m)
 * @param speed of the tip through the water (m/s)
 */
export function tipCavitation(depth: number, speed: number, torn = false): number {
  if (speed < 0.5 || depth < 0) return 0;
  // (A torn edge starts it sooner.)
  const sigma = ((P_ATMOS + RHO_SEA * G * depth - P_VAPOUR) / (0.5 * RHO_SEA * speed * speed)) * (torn ? 0.6 : 1);
  const t = clamp((SIGMA_STARTS - sigma) / (SIGMA_STARTS - SIGMA_FULL), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Share of a screw's thrust left as it draws air and lifts clear, by its hub's depth in radii (after Minsaas's
 * thrust diminution: whole while the tips are well covered, about a third left with the hub at the surface).
 * At her designed draught every screw is whole, a five-degree heel in a hard turn included.
 */
export function surfaceLoss(depth: number, radius: number): number {
  const h = depth / radius;
  if (h >= 1) return 1;
  if (h <= -1) return 0;
  return h >= 0 ? 0.35 + 0.65 * Math.sqrt(h * (2 - h)) : 0.35 * (1 + h) ** 2;
}
