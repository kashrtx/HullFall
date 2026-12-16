import { FT } from '../../core/math';

/**
 * RMS Titanic propulsion & steering data.
 *
 * SOURCES
 *  [SR]  S. Halpern, "Speed and Revolutions", titanicology.com — rpm/speed table, turbine behaviour, propellers,
 *        telegraphs (J. W. Ray & Co., 20-inch dials, eleven orders, Stand By on both sides of Stop).
 *  [2P]  S. Halpern, "She Turned Two Points in 37 Seconds", titanicology.com — Wilding's Olympic trials data:
 *        2 points (22.5°) in 37 s from the helm order at ~21.5 kn; tactical diameter ≈ 3,850 ft;
 *        speed in a full turn 22.5 → ≈17.4 kn; steady heel ≈ 6°; rudder 402 sq ft underwater, 40° hard over,
 *        ≈ 423 tons at 22.5 kn; ≈ 4 turns of the wheel / ~10 s to put the helm hard over.
 */
export const machinery = {
  // ---- Engine order telegraph (eleven orders) [SR] ----
  // rpm for each order (reciprocating engines). Full Ahead 75 rpm = the night of 14 April (≈22.15 kn) [SR].
  orders: [
    { key: 'FULL_ASTERN', label: 'Full Astern', rpm: -60 },
    { key: 'HALF_ASTERN', label: 'Half Astern', rpm: -45 },
    { key: 'SLOW_ASTERN', label: 'Slow Astern', rpm: -30 },
    { key: 'DEAD_SLOW_ASTERN', label: 'Dead Slow Astern', rpm: -20 },
    { key: 'STAND_BY_ASTERN', label: 'Stand By', rpm: 0 },
    { key: 'STOP', label: 'Stop', rpm: 0 },
    { key: 'STAND_BY_AHEAD', label: 'Stand By', rpm: 0 },
    { key: 'DEAD_SLOW_AHEAD', label: 'Dead Slow Ahead', rpm: 20 },
    { key: 'SLOW_AHEAD', label: 'Slow Ahead', rpm: 35 },
    { key: 'HALF_AHEAD', label: 'Half Ahead', rpm: 50 },
    { key: 'FULL_AHEAD', label: 'Full Ahead', rpm: 75 },
  ],
  maxRpm: 80, // "She works up to 80" (Ismay) [SR]

  /** Reference speeds, turbine engaged (Titanic, Appendix A) [SR] — used to check the calibration. */
  speedTable: [[50, 15.71], [60, 18.33], [70, 20.89], [75, 22.15], [80, 23.39]] as [number, number][],

  // ---- Machinery response (estimates) ----
  engineerResponse: 4,      // s from bell to the engine room answering the telegraph
  rpmRate: 2.5,             // rpm/s a reciprocating engine changes speed
  reversalPause: 12,        // s at zero rpm while the valve gear is reversed
  turbineRatio: 2.22,       // turbine rpm / reciprocating rpm [SR]
  turbineMinRpm: 45,        // engaged only at Half Ahead (≈50 rpm) or above, going ahead [SR]
  turbineRate: 4,           // rpm/s

  // ---- Propellers [SR] ----
  wakeFraction: 0.176,      // Taylor wake X [SR]
  propellers: {
    port:      { x: 12, y: 5.6, z: -9.9, diameter: 23.5 * FT, pitch: 35 * FT, blades: 3 },
    starboard: { x: 12, y: 5.6, z: 9.9,  diameter: 23.5 * FT, pitch: 35 * FT, blades: 3 },
    centre:    { x: 1.4, y: 3.7, z: 0,   diameter: 17 * FT,   pitch: 14.5 * FT, blades: 3 },   // in the aperture, measured off [D]
  },

  // ---- Rudder [2P] ----
  rudder: {
    area: 402 * FT * FT,    // 37.3 m² underwater
    x: -2.5, y: 5.5,        // centre of pressure (ship frame) — estimate
    maxAngleDeg: 40,
    rateDegPerSec: 4,       // 4 turns of the wheel / 40° in ≈10 s (helmsman + telemotor + steam steering gear)
  },
} as const;

export type OrderKey = (typeof machinery.orders)[number]['key'];

export function bladeCount(name: string, key: keyof typeof machinery.propellers) {
  if (key === 'centre' && (name === 'RMS Olympic' || name === 'HMHS Britannic')) return 4;
  return machinery.propellers[key].blades;
}
