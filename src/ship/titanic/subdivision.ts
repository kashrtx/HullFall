import { FT } from '../../core/math';

/**
 * RMS Titanic watertight subdivision.
 *
 * SOURCES
 *  [BWC] British Wreck Commissioner's Inquiry report, "Watertight Compartments" table
 *        https://www.titanicinquiry.org/BOTInq/BOTReport/botRepWC.php
 *        — compartment lengths (sum = 850 ft = LBP exactly), contents, deck each bulkhead reached.
 *  [ET]  Encyclopedia Titanica, analysis of watertight doors — bulkhead D at frame 78F, 192 ft from stem
 *        (our lengths put D at 193 ft: consistent).
 *  [USS] US Senate Inquiry report — bulkhead 1 to C deck; 2 and 10–15 to D; 3–9 to E (same as BWC).
 *  Heights of decks are partly estimated (marked) — see PLAN.md research rule.
 */

export type DeckName = 'C' | 'D' | 'E';

/** Compartment lengths in feet, from the bow (FP) aft. [BWC] */
const COMPARTMENTS_FT: { name: string; lengthFt: number; contents: string; permeability: number }[] = [
  { name: 'Forepeak',         lengthFt: 46, contents: 'Forepeak tank, forepeak storeroom',                  permeability: 0.95 },
  { name: 'No. 1 hold',       lengthFt: 45, contents: 'Cargo; firemen\'s quarters above',                  permeability: 0.60 },
  { name: 'No. 2 hold',       lengthFt: 51, contents: 'Cargo; 3rd class accommodation above',              permeability: 0.60 },
  { name: 'No. 3 hold',       lengthFt: 51, contents: 'Coal/cargo, luggage & mails, squash court',        permeability: 0.60 },
  { name: 'Boiler room 6',    lengthFt: 54, contents: '4 double-ended boilers, coal bunkers',              permeability: 0.80 },
  { name: 'Boiler room 5',    lengthFt: 57, contents: '5 double-ended boilers, bunkers, swimming bath',   permeability: 0.80 },
  { name: 'Boiler room 4',    lengthFt: 57, contents: '5 double-ended boilers, coal bunkers',              permeability: 0.80 },
  { name: 'Boiler room 3',    lengthFt: 57, contents: '5 double-ended boilers, coal bunkers',              permeability: 0.80 },
  { name: 'Boiler room 2',    lengthFt: 60, contents: '5 double-ended boilers, coal bunkers',              permeability: 0.80 },
  { name: 'Boiler room 1',    lengthFt: 36, contents: '5 single-ended boilers, coal bunkers',              permeability: 0.80 },
  { name: 'Reciprocating engine room', lengthFt: 69, contents: '2 triple-expansion engines, auxiliaries', permeability: 0.85 },
  { name: 'Turbine room',     lengthFt: 57, contents: 'LP turbine, condensers, thrust blocks',             permeability: 0.85 },
  { name: 'Electric engine room', lengthFt: 63, contents: 'Main dynamos',                                  permeability: 0.85 },
  { name: 'Tunnel (fwd)',     lengthFt: 54, contents: 'Shaft tunnel, cargo',                               permeability: 0.85 },
  { name: 'Tunnel (aft)',     lengthFt: 57, contents: 'Shaft tunnel, cargo',                               permeability: 0.85 },
  { name: 'Afterpeak',        lengthFt: 36, contents: 'After peak trimming tank, steering gear above',     permeability: 0.95 },
];

/** Bulkhead letters from forward aft (there is no "I"). Deck each reached. [BWC] */
const BULKHEADS: { letter: string; reaches: DeckName; door: boolean }[] = [
  { letter: 'A', reaches: 'C', door: false },
  { letter: 'B', reaches: 'D', door: false },
  { letter: 'C', reaches: 'E', door: false },
  { letter: 'D', reaches: 'E', door: true },
  { letter: 'E', reaches: 'E', door: true },
  { letter: 'F', reaches: 'E', door: true },
  { letter: 'G', reaches: 'E', door: true },
  { letter: 'H', reaches: 'E', door: true },
  { letter: 'J', reaches: 'E', door: true },
  { letter: 'K', reaches: 'D', door: true },
  { letter: 'L', reaches: 'D', door: true },
  { letter: 'M', reaches: 'D', door: true },
  { letter: 'N', reaches: 'D', door: true },
  { letter: 'O', reaches: 'D', door: true },
  { letter: 'P', reaches: 'D', door: false },
];

/**
 * Deck heights above keel amidships (m). Decks follow the sheer toward the ends.
 *  C: moulded depth 64 ft 6 in — published.
 *  D: "21 ft above the level of the load waterline" (emergency dynamos on D deck) [BWC] → 34′7″ + 21′.
 *  E, F, G, Orlop: estimates at ≈ 9 ft spacing. Tank top: 5 ft 3 in double bottom — published.
 */
export const DECK_HEIGHTS = {
  C: 64.5 * FT,
  D: (34 + 7 / 12 + 21) * FT,
  E: 14.2,
  F: 11.5,
  G: 8.8,
  orlop: 6.1,
  tankTop: (5 + 3 / 12) * FT,
} as const;

export interface BulkheadDef { letter: string; x: number; reaches: DeckName; door: boolean }
export interface CompartmentDef {
  index: number; name: string; contents: string; permeability: number;
  xAft: number; xFwd: number;          // ship frame (AP = 0); peaks extend to the hull ends
  bulkheadAft: string | null; bulkheadFwd: string | null;
  floorOnKeel: boolean;                // peaks have no double bottom under them
}

/** Builds bulkhead positions from the compartment lengths (FP = LBP, measured aft). */
export function titanicSubdivision(lengthBP: number, hullAftEnd: number, hullFwdEnd: number) {
  const bulkheads: BulkheadDef[] = [];
  let x = lengthBP;
  for (let i = 0; i < BULKHEADS.length; i++) {
    x -= COMPARTMENTS_FT[i].lengthFt * FT;
    bulkheads.push({ ...BULKHEADS[i], x });
  }
  // compartments listed bow → stern; we store them stern → bow (index 0 = afterpeak) so x increases with index.
  const fromBow: CompartmentDef[] = COMPARTMENTS_FT.map((c, i) => ({
    index: 0,
    name: c.name,
    contents: c.contents,
    permeability: c.permeability,
    xFwd: i === 0 ? hullFwdEnd : bulkheads[i - 1].x,
    xAft: i === COMPARTMENTS_FT.length - 1 ? hullAftEnd : bulkheads[i].x,
    bulkheadFwd: i === 0 ? null : bulkheads[i - 1].letter,
    bulkheadAft: i === COMPARTMENTS_FT.length - 1 ? null : bulkheads[i].letter,
    floorOnKeel: i === 0 || i === COMPARTMENTS_FT.length - 1,
  }));
  const compartments = fromBow.reverse().map((c, i) => ({ ...c, index: i }));
  return { bulkheads: [...bulkheads].reverse(), compartments };
}

/**
 * The 1912 iceberg damage (starboard side, below the waterline).
 * Compartments opened: forepeak, holds 1–3, boiler room 6, and the forward end of boiler room 5 [BWC, Wilding].
 *
 * CALIBRATED, not measured: the split between compartments is unknown, so the areas were fitted to two
 * historical anchors with Cd = 0.6 orifice flow:
 *   - boiler room 6 water ≈ 14 ft above the keel ~10 min after impact (Wilding)   → sim: 15.1 ft
 *   - foundering 2 h 40 min after the collision                                   → sim: 2 h 39 m
 * Total geometric area ≈ 0.76 m² (8.1 sq ft); Wilding's often-quoted figure is ≈ 12 sq ft.
 * Not fitted, and matching history: flooding order, boiler room 4 taking water ≈ 01:20–01:40,
 * ≈ 4° bow-down trim around 02:00 followed by a rapid final plunge. (`npm run scenario`)
 */
export const DAMAGE_1912: { compartment: string; area: number; height: number }[] = [
  { compartment: 'Forepeak',      area: 0.045, height: 4.0 },
  { compartment: 'No. 1 hold',    area: 0.14,  height: 3.5 },
  { compartment: 'No. 2 hold',    area: 0.17,  height: 3.0 },
  { compartment: 'No. 3 hold',    area: 0.20,  height: 2.8 },
  { compartment: 'Boiler room 6', area: 0.15,  height: 2.6 },
  { compartment: 'Boiler room 5', area: 0.05,  height: 2.5 },
];

/**
 * The mine of 21 November 1916, Kea Channel (Britannic, 08:12): it went off against her starboard bow, between holds 2
 * and 3. The forepeak and holds 1–3 opened to the sea, the firemen's passage carried water aft into boiler room 6, and
 * the watertight door between boiler rooms 6 and 5 (bulkhead E) would not close. She would have floated so; the sea came
 * in at her open lower-deck ports as she went down by the head and listed to starboard, and she was gone in 55 minutes.
 *
 * CALIBRATED, not measured: areas fitted (Cd 0.6) so that Britannic with her ward ports open founders 55 min after the
 * blast (sim: 55 min) and with them shut stays afloat, as the inquiry and later studies judged. `wing`: the water held to
 * starboard in her wing bunkers and the passage (m off the centreline), which is what listed her that way.
 */
export const DAMAGE_1916 = {
  breaches: [
    { compartment: 'Forepeak',      area: 0.05,  height: 3.0 },
    { compartment: 'No. 1 hold',    area: 0.175, height: 3.0 },
    { compartment: 'No. 2 hold',    area: 0.455, height: 3.5, at: 'aft' as const },
    { compartment: 'No. 3 hold',    area: 0.455, height: 3.5, at: 'fwd' as const },
    { compartment: 'Boiler room 6', area: 0.105, height: 2.5 },
  ],
  jammedDoor: 'E',
  wing: [['Boiler room 6', 1.6], ['No. 3 hold', 0.6], ['No. 2 hold', 0.6], ['No. 1 hold', 0.4]] as [string, number][],
  /** Where the mine went off (ship frame: between holds 2 and 3, starboard, below the waterline). */
  blastHeight: 4,
};
