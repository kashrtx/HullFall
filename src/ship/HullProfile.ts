import type { ParametricHull } from './HullForm';
import type { Exterior } from './titanic/exterior';

/**
 * The ship's visible deck-edge line, apart from the physics hull: forecastle and poop
 * "islands", two well decks with bulwarks, and the long bridge-deck house whose shell plating
 * runs up to A deck. Pure data (no three.js), shared by the render model and the shell mesh.
 */
export class HullProfile {
  constructor(readonly hull: ParametricHull, readonly ex: Exterior) {}

  /** Sheer: rise of the decks above their lowest point at x (parabolic each way, BOT-style figures). */
  sheer(x: number) {
    const sh = this.ex.sheer;
    if (x >= sh.lowX) return sh.fwd * Math.min(1.1, (x - sh.lowX) / (sh.stemX - sh.lowX)) ** 2;
    return sh.aft * Math.min(1.1, (sh.lowX - x) / (sh.lowX - sh.sternX)) ** 2;
  }

  /**
   * A deck (roof of the bridge-deck house) and the boat deck above it: both take the hull's full sheer,
   * rising toward the bow like the decks below (Brady's elevations, matched in the ship designer: at the
   * bridge the boat deck stands â‰ˆ1.3 m above its midships height, the A deck â‰ˆ0.8 m higher than the old
   * 45 %-of-sheer fit; amidships nothing moves).
   */
  aDeckY(x: number): number { return this.ex.deck.A + this.sheer(x); }
  boatDeckY(x: number): number { return this.ex.deck.boat + this.sheer(x); }

  /** True over the two well decks. */
  inWell(x: number) {
    const e = this.ex;
    return (x < e.forecastle.xAft && x >= e.bridgeDeck.xFwd + e.bridgeDeck.bForward) || (x < e.bridgeDeck.xAft && x >= e.poop.xFwd);
  }

  /** Height of the weather deck you would stand on at x. */
  deckY(x: number): number {
    const e = this.ex, s = this.sheer(x);
    if (x >= e.forecastle.xAft) return e.deck.B + s;
    if (x >= e.bridgeDeck.xFwd + e.bridgeDeck.bForward) return e.deck.C + s;  // forward well
    if (x >= e.bridgeDeck.xFwd - e.bridgeDeck.bPromOpen) return e.deck.B + s;  // open B deck: promenade and the deck ahead of the face
    if (x >= e.bridgeDeck.xAft) return this.aDeckY(x);  // A deck (roof of the B-deck house)
    if (x >= e.poop.xFwd) return e.deck.C + s;        // after well
    return e.deck.B + s;                               // poop
  }

  /**
   * Top of the visible side at x. Forecastle and poop sides rise to B deck; the well decks have
   * plated bulwarks about a metre high (topped by rails); over the 550 ft bridge-deck house the
   * white side continues flush up to A deck (scale profile [D]).
   */
  topY(x: number): number {
    const e = this.ex, s = this.sheer(x);
    const bd = e.bridgeDeck, Bb = e.deck.B + 0.8 + s, Cb = e.deck.C + e.bulwark + s;
    // Forward end of the bridge-deck house: the B-deck promenade opening (waist-high bulwark; the
    // plating round the opening, with its rounded corners, is built with the superstructure), then
    // full-height plating aft.
    const xC = bd.xFwd + bd.bForward;   // C-deck front at the well
    if (x < xC && x >= bd.xFwd - bd.bPromOpen) return Bb;
    // The open second-class promenade aft: waist-high bulwark (the plating over it is built with the superstructure).
    if (x >= bd.xAft && x < bd.aftProm.x1) return e.deck.B + 0.8 + s;
    if (x < bd.xFwd && x >= bd.xAft) return this.aDeckY(x);
    // Past the forward end of the B deck the side plating sweeps down in a quarter round to the well bulwark.
    if (x >= xC && x < xC + bd.frontSweep) {
      const t = (x - xC) / bd.frontSweep;
      return Bb - (Bb - Cb) * Math.sqrt(1 - (1 - t) ** 2);
    }
    if (this.inWell(x)) return e.deck.C + e.bulwark + s;
    return e.deck.B + s;
  }

  /**
   * Top of the black paint (the gilt line): a metre above C deck with sheer, continuous from stem to
   * stern, so the C-deck sidelights, the forecastle and poop sides above it are white [D, photos].
   */
  blackTopY(x: number): number { return this.ex.deck.C + this.ex.blackAboveC + this.sheer(x); }

  /** x positions of the steps, for extra hull stations. */
  steps(): number[] {
    const e = this.ex, out: number[] = [];
    for (const x of [e.bridgeDeck.xFwd + e.bridgeDeck.bForward, e.bridgeDeck.xAft, e.bridgeDeck.xFwd - e.bridgeDeck.bPromOpen, e.forecastle.xAft, e.poop.xFwd, e.bridgeDeck.aftProm.x1]) out.push(x - 0.04, x + 0.04);
    const bd = e.bridgeDeck;
    for (let i = 0; i <= 16; i++) out.push(bd.xFwd + bd.bForward + bd.frontSweep * (i / 16) ** 2);
    return out;
  }

  /** Half-breadth of the hull at x, height y (the same outline as the shell mesh, so decks and rails meet its edge). */
  hb(x: number, y: number) {
    const b = this.hull.halfBreadth(x, y);
    if (y <= 11 || x < this.hull.LBP - 56) return b;
    const u = (this.hull.xFwdEnd(y) - x) / 54;
    const t = Math.min(1, (y - 11) / 13);
    return u <= 0 || u >= 1 ? b : b + 0.48 * 6.75 * u * (1 - u) ** 2 * t * t * (3 - 2 * t);
  }

  /** Fine skin only. The hydrostatic offsets keep their calibrated keel datum.
   * The sole dips under the turbine screw, rising to the heel and the run forward. */
  visualOffsets() {
    const extra = this.steps();
    for (let i = -8; i <= 56; i++) extra.push(i / 8);
    for (let i = 1; i <= 60; i++) extra.push(this.hull.LBP - i / 10);
    const table = this.hull.toOffsets(360, 56, x => this.topY(x), extra);
    for (const { x, y, hb } of table.sections) {
      if (x < -1 || (x > 20 && x < this.hull.LBP - 56)) continue;
      const t = Math.min(1, Math.max(0, (x - 5) / 15));
      const sole = x < 1.4 ? 0.08 + 0.59 * ((x - 1.4) / 2.4) ** 2
        : x < 5 ? 0.08 + 0.53 * Math.sin((x - 1.4) * Math.PI / 7.2) ** 2
        : 0.61 * (1 - t * t * (3 - 2 * t));
      for (let i = 0; i < y.length; i++) {
        if (y[i] < 0.9) y[i] += sole * (1 - y[i] / 0.9);
        // Ease the underside across the width of the forging as well as in profile.
        const rise = Math.min(1, (y[i] - sole) / 0.28);
        const round = 1 - Math.sqrt(Math.max(0, rise * (2 - rise)));
        hb[i] = this.hb(x, y[i]) * (1 - (1 - t) * round);
      }
    }
    return table;
  }
}

