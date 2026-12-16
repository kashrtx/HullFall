import { FT, LONG_TON, RHO_SEA } from '../../core/math';
import { exterior } from './exterior';

/** Funnel top centres (the funnels rake aft 1 in 6), used for smoke and the whistle. */
const funnelTops = exterior.funnel.xs.map((x, i) => ({
  x: x - Math.tan((exterior.funnel.rakeDeg * Math.PI) / 180) * (exterior.funnel.top - exterior.deck.boat),
  smoke: i < 3, // No. 4 was a dummy (ventilation), no smoke
}));

/**
 * RMS Titanic principal particulars.
 *
 * Ship frame: origin at the aft perpendicular (AP, rudder post) on the keel baseline, centreline.
 * +x forward, +y up, +z starboard. Units: metres, kilograms.
 *
 * `confidence`:
 *   'published' — widely published builder/inquiry figure
 *   'estimate'  — reconstructed / derived; to be refined from the deck plans and lines plan (see PLAN.md §4)
 */
export const titanic = {
  name: 'RMS Titanic',
  lengthOverall: 882.75 * FT,           // 269.06 m — published
  lengthBP: 850 * FT,                   // 259.08 m — published
  beam: 92.5 * FT,                      // 28.19 m — published (moulded)
  designDraft: (34 + 7 / 12) * FT,      // 10.54 m mean — published
  displacementKg: 52310 * LONG_TON,     // 52,310 long tons at design draft — published
  waterDensity: RHO_SEA,

  // --- Hull form (estimates, fitted so the displacement above is reproduced exactly) ---
  mouldedDepthC: 64.5 * FT,             // 19.66 m keel → C (shelter) deck at side — published
  hullSideTop: 22.5,                    // keel → top of black side plating (≈ B deck), amidships — estimate
  sheerForward: 1.9,                    // rise of deck at FP above midship — estimate
  sheerAft: 0.9,                        // rise of deck at AP — estimate
  bilgeRadius: 2.4,                     // estimate
  counterKnuckleHeight: 10.9,           // where the counter stern starts overhanging — estimate
  parallelMidbodyAft: 0.33,             // fraction of LBP from AP — estimate
  parallelMidbodyFwd: 0.6,              // fraction of LBP from AP — estimate

  // --- Loading condition (estimates) ---
  /** Metacentric height at departure. Contemporary reconstructions put it around 2–3 ft. */
  targetGM: 0.76,
  /** Radii of gyration as fractions of beam / length, typical for liners of the period. */
  rollGyrationFactor: 0.38,
  pitchGyrationFactor: 0.25,
  yawGyrationFactor: 0.25,
  /** Rotational added inertia from surrounding water (multipliers on dry inertia). */
  addedInertia: { roll: 1.2, pitch: 1.9, yaw: 1.4 },

  // --- Exterior arrangement (decks, superstructure, funnels, masts): see exterior.ts ---
  exterior,
  funnels: funnelTops,
  funnelTopHeight: exterior.funnel.top,
} as const;

export type ShipParticulars = Omit<typeof titanic, 'name'> & {
  portsOpen?: boolean;
  name: 'RMS Titanic' | 'RMS Olympic' | 'HMHS Britannic';
};

export const liners = ['RMS Titanic', 'RMS Olympic', 'HMHS Britannic'] as const;
export type Liner = typeof liners[number];

export function linerSpec(name: string | null, portsOpen = false): ShipParticulars {
  if (name === 'RMS Olympic') return { ...titanic, name, exterior: {
    ...exterior, bridgeDeck: { ...exterior.bridgeDeck, bPromOpen: exterior.bridgeDeck.xFwd - 91 },
  } };
  if (name === 'HMHS Britannic') {
    const beam = 94 * FT;
    // Keep the class lines and design draft. Scale displacement with moulded breadth.
    return { ...titanic, name, beam, portsOpen, displacementKg: titanic.displacementKg * beam / titanic.beam };
  }
  return titanic;
}
