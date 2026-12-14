import { FT } from '../../core/math';

/**
 * Exterior arrangement of RMS Titanic for the procedural visual model.
 * Ship frame: x forward of the aft perpendicular (m), y above the keel underside (m), z to starboard.
 * Heights are amidships at the side (lowest point of sheer); the sheer is added along the length.
 *
 * [P] primary: 1912 British inquiry report (deck table, lengths), Wilding's testimony (H&W),
 *     The Shipbuilder 1911 special number.
 * [S] secondary: Wikipedia, Bob Read's figures from the H&W rigging plan, trmaarchive.com paint notes.
 * [D] measured off a scale profile elevation (Michael Brady, oceanlinerdesigns.com; ≈7 px/m),
 *     stern tip → stem = 269 m.
 * [E] estimate.
 */

const ft = (v: number) => v * FT;

export interface House {
  name: string; x0: number; x1: number; halfWidth: number; zOff: number; height: number; round: number;
  win: readonly [number, number, number, number];
  dome?: { x: number; rx: number; rz: number; h: number };
}

export const exterior = {
  /** Deck heights at the lowest point of sheer, keel-relative (BOT deck table + 34 ft 7 in waterline) [P]. */
  deck: { C: ft(65.1), B: ft(74.1), A: ft(83.1), boat: ft(92.5) },
  /**
   * Sheer: rise of the decks at the stem / stern above the lowest point, and where that lowest point is.
   * Fitted to the paint line measured off the scale profile [D]: lowest from ≈65 to 130 m, +2.85 m at
   * x = 236 m, +1.7 m at x = 1.5 m → ≈13.5 ft at the stem, ≈6.6 ft at the stern.
   */
  sheer: { fwd: ft(13.5), aft: ft(6.6), lowX: ft(330), stemX: ft(852.5), sternX: ft(-30) },
  /** Islands and wells (x, m) from the BOT lengths, stem at 852.5 ft from the AP [P]. */
  forecastle: { xAft: ft(727.5) },                    // 125 ft long, deck at B level
  /**
   * Bridge-deck house front at ≈190 ft from the stem (reference render, photographs, Brady elevation):
   * the C-deck front and the B-deck storey above it stand out flush at the well (B: six windows with
   * a round sidelight between the 2nd/3rd and 4th/5th); the A-deck storey is inset deep under the
   * boat-deck overhang behind an open rail (nine windows); the bridge front curves across the
   * top. The open B promenades run down the sides (7 m) with the storey's side walls inset; past the
   * front the side plating sweeps down in a quarter round to the well bulwark [D]. bForward would let
   * the B deck run on ahead of the face.
   */
  bridgeDeck: { xFwd: ft(662.5), xAft: ft(127.5), bPromOpen: 7.0, inset: 0.9, aInset: 3.2, bForward: 0, frontSweep: 2.0 },
  poop: { xFwd: ft(77.5) },                           // ≈105 ft long, deck at B level
  bulwark: 1.15,                                      // well-deck bulwark above the deck: its top is the paint line [D]
  /** Top of the black paint (gilt line) above the C deck, with sheer: 20.8 m amidships [D]. */
  blackAboveC: 0.96,
  /** A-deck house and boat deck: ≈500 ft from 190 ft abaft the stem [P]; forward 192 ft screened [P]. */
  aDeck: {
    xFwd: ft(662.5), xAft: ft(162),
    // Titanic's screened forward half: windows on a 1.37 m pitch from 133 m to 192 m [D].
    enclosedTo: 133.0, screenTo: 192.0, windowPitch: 1.37,
    // Stanchions of the open after promenade, measured off the profile [D].
    posts: [58.2, 60.9, 63.7, 66.9, 70.2, 72.1, 74.7, 77.5, 80.3, 83.0, 85.8, 88.5, 91.2, 94.5, 97.8, 101.0, 104.3, 107.1, 109.8, 112.6, 115.3, 118.1, 120.8, 123.6, 126.3, 129.6],
  },
  boatDeck: { xFwd: ft(662.5), xAft: ft(162) },
  /**
   * Navigating bridge at boat-deck level (reference render, photographs, Brady elevation [D]): one
   * solid front across the full width, curving back in a gentle arc from the centreline to the wing
   * cabs (setback, m, against |z|), its plating carried down over the boat deck's edge (fascia);
   * enclosed wing cabs at the ends, projecting past the ship's side. Cabs, wheelhouse and officers' house 2.55 m tall; the wheelhouse front
   * stands flush against the bridge front (front = clearance behind the bulwark), its after end let into the officers' house; short wind screens.
   */
  bridge: {
    x: ft(662), wingHalfWidth: ft(92.5) / 2 + 0.55, bulwark: 1.25, fascia: 0.45, height: 2.55,
    setback: [[0, 0], [3, 0.09], [6, 0.35], [9, 0.76], [12.25, 1.4]] as [number, number][],
    cab: { front: 1.4, back: 3.8, zIn: 12.25 },
    plateBack: 2.6,
    wheelhouse: { front: 0.14, back: 7.7, halfWidth: 3.1 },
    screens: { z: 4.3, length: 2.4 },
  },
  funnel: {
    xs: [182.7, 147.3, 111.9, 76.5],                  // centres at the boat deck, ≈35.4 m apart [D]
    a: ft(24.5) / 2,                                  // elliptical, 24 ft 6 in fore-and-aft [P]
    b: ft(19) / 2,                                    // 19 ft athwartships [P]
    top: ft(164.5),                                   // keel → top, 163 ft 8 in – 165 ft 2 in (Read) [S]
    blackTop: ft(15),                                 // [E]
    rakeDeg: 8,                                       // ≈7–8.6° measured [D] (1 in 6 quoted [S])
  },
  masts: {
    fore: { x: 221.4, top: 71.5, crowsNest: ft(130) },  // top scaled from a 1912 photograph ≈71 m [E]; crow's nest ≈95 ft above the waterline [P]
    main: { x: 42, top: 71 },                     // ≈600 ft apart [S]; top scaled from the same photograph [E]
    rakeDeg: 8,
  },
  livery: {
    bootTop: ft(35.6),          // red antifouling to ≈1 ft above the load waterline (a thin band shows) [S/E]
    giltWidth: ft(10.5 / 12),   // yellow-ochre sheer line, ≈10.5 in [S]
  },
  /**
   * Boat-deck houses (x0 < x1 aft→fwd, m). Height above the boat deck; windows as GeoBuilder `win`
   * [spacing, width, sill above the deck, height] (the sill is converted to a ship-frame height).
   */
  houses: [
    // Officers' quarters behind the wheelhouse, front 5.1 m behind the bridge front (plan); aft end clears funnel 1 [D]
    { name: 'officers', x0: 187.0, x1: 196.8, halfWidth: 8.6, zOff: 0, height: 2.55, round: 1.5, win: [1.6, 0.8, 1.0, 0.95] },
    // Forward first-class entrance with the grand-staircase dome, between funnels 1 and 2 [D/E]
    { name: 'fwdEntrance', x0: 163, x1: 176, halfWidth: 5.4, zOff: 0, height: 2.9, round: 0, win: [2.6, 1.0, 1.0, 1.2],
      dome: { x: 169.5, rx: 3.4, rz: 3.0, h: 1.5 } },
    // Gymnasium, starboard, just aft of the forward entrance, large windows [S/E]
    { name: 'gym', x0: 154, x1: 163, halfWidth: 2.8, zOff: 6.2, height: 2.9, round: 0, win: [2.0, 1.4, 0.8, 1.7] },
    // Fan casings round funnels 2 and 3 [E]
    { name: 'casing2', x0: 141, x1: 154, halfWidth: 4.2, zOff: 0, height: 2.5, round: 0, win: [3.0, 0.7, 1.1, 0.8] },
    { name: 'casing3', x0: 105, x1: 118, halfWidth: 4.2, zOff: 0, height: 2.5, round: 0, win: [3.0, 0.7, 1.1, 0.8] },
    // First-class lounge raised roof between funnels 2 and 3, compass platform on top [D/E]
    { name: 'lounge', x0: 118, x1: 140, halfWidth: 6.0, zOff: 0, height: 3.4, round: 0, win: [2.4, 1.3, 1.2, 1.5] },
    // Aft first-class staircase with its dome, between funnels 3 and 4 [D]
    { name: 'aftEntrance', x0: 92, x1: 104, halfWidth: 4.8, zOff: 0, height: 2.9, round: 0, win: [2.6, 1.0, 1.0, 1.2],
      dome: { x: 98, rx: 2.6, rz: 2.4, h: 1.2 } },
    // Casing round No. 4 (the dummy) [E]
    { name: 'casing4', x0: 70, x1: 84, halfWidth: 4.4, zOff: 0, height: 2.5, round: 0, win: [3.0, 0.7, 1.1, 0.8] },
    // Second-class entrance at the after end of the boat deck [D]
    { name: 'secondEntrance', x0: 49.5, x1: 58, halfWidth: 4.5, zOff: 0, height: 2.7, round: 0, win: [2.4, 0.9, 1.0, 1.1] },
  ],
  /** Lifeboats: x of each pair (port and starboard) [E]; cutters forward. 14 × 30 ft + 2 × 25 ft [P]. */
  lifeboats: [
    { x: 190.3, cutter: true },
    { x: 179.6, cutter: false }, { x: 169.6, cutter: false }, { x: 159.6, cutter: false },
    { x: 92.4, cutter: false }, { x: 81.7, cutter: false }, { x: 72.5, cutter: false }, { x: 61.0, cutter: false },
  ],
  /** Cowl ventilators clustered round funnels 1–3 [E]. z is the offset from the centreline (pair). */
  vents: [
    { x: 177.5, z: 4.6, r: 0.55, h: 2.0, deck: 'boat', facing: 'fwd' },
    { x: 153.0, z: 5.4, r: 0.5, h: 1.9, deck: 'boat', facing: 'fwd' },
    { x: 141.5, z: 7.2, r: 0.5, h: 1.9, deck: 'boat', facing: 'aft' },
    { x: 118.0, z: 7.2, r: 0.5, h: 1.9, deck: 'boat', facing: 'fwd' },
    { x: 105.5, z: 5.6, r: 0.45, h: 1.8, deck: 'boat', facing: 'aft' },
    { x: 69.0, z: 4.4, r: 0.45, h: 1.8, deck: 'boat', facing: 'fwd' },
    { x: 213, z: 3.8, r: 0.4, h: 1.7, deck: 'weather', facing: 'fwd' },
    { x: 31, z: 3.8, r: 0.4, h: 1.7, deck: 'weather', facing: 'aft' },
  ],
  /** Electric cranes (pairs), aft only: none stand at the front of the superstructure (references). */
  cranes: [
    { x: 39.5, z: 6.0, facing: 'aft' },
    { x: 29.0, z: 6.0, facing: 'aft' },
    { x: 17.0, z: 6.0, facing: 'aft' },
  ],
  /** Docking bridge across the poop [E]. */
  dockingBridge: { x: 1.5 },   // [D]
  /** Standard compass platform between funnels 2 and 3 [D]. */
  compassPlatform: { x: 131 },
  /** Rows of sidelights (centre height amidships, m; follows sheer) and B-deck windows [P rows; E pitch]. */
  portholes: [
    { name: 'B windows', y: ft(74.1) + 1.4, d: 0.75, h: 0.85, spacing: ft(4.5), x: [[ft(132), ft(672)]] },
    { name: 'C', y: ft(65.1) + 1.25, d: 0.42, h: 0, spacing: ft(3), x: [[ft(-20), ft(75)], [ft(130), ft(675)], [ft(730), ft(830)]] },
    { name: 'D', y: ft(54.6) + 1.25, d: 0.42, h: 0, spacing: ft(3), x: [[ft(-15), ft(840)]] },
    { name: 'E', y: ft(45.6) + 1.2, d: 0.42, h: 0, spacing: ft(3), x: [[ft(10), ft(835)]] },
    { name: 'F', y: ft(37.1) + 1.15, d: 0.40, h: 0, spacing: ft(6), x: [[ft(60), ft(300)], [ft(560), ft(830)]] },
    { name: 'G', y: ft(29.1) + 1.1, d: 0.38, h: 0, spacing: ft(6), x: [[ft(720), ft(825)]] },
  ],
  /** Side anchors in hawse pipes near the stem, about C-deck level (absolute height, sheer included) [E]. */
  hawse: [{ x: ft(826), y: ft(73), rx: 0.95, ry: 0.75 }],
} as const;

export type Exterior = typeof exterior;
