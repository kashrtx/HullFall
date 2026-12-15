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
    const bd = e.bridgeDeck, Bb = e.deck.B + 1.1 + s, Cb = e.deck.C + e.bulwark + s;
    // Forward end of the bridge-deck house: the B-deck promenade opening (waist-high bulwark; the
    // plating round the opening, with its rounded corners, is built with the superstructure), then
    // full-height plating aft.
    const xC = bd.xFwd + bd.bForward;   // C-deck front at the well
    if (x < xC && x >= bd.xFwd - bd.bPromOpen) {
      // Over the last 1.6 m the bulwark curves down in a quarter round to the B deck at the front.
      const d = xC - x, r = 1.6, sill = 0.8, Bo = e.deck.B + sill + s;
      if (d >= r) return Bo;
      const t = (r - d) / r;
      return Bo - sill * (1 - Math.sqrt(1 - t * t));
    }
    // The open second-class promenade aft: waist-high bulwark (the plating over it is built with the superstructure).
    if (x >= bd.aftProm.x0 && x < bd.aftProm.x1) return e.deck.B + 0.8 + s;
    if (x < bd.xFwd && x >= bd.xAft) return this.aDeckY(x);
    // Past the forward end of the B deck the side plating sweeps down in a quarter round to the well bulwark.
    if (x >= xC && x < xC + bd.frontSweep) {
      const t = (x - xC) / bd.frontSweep;
      return Cb + (Bb - 1.1 - Cb) * Math.sqrt(1 - t * t);   // from B deck level at the front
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
    for (const x of [e.bridgeDeck.xFwd + e.bridgeDeck.bForward, e.bridgeDeck.xAft, e.bridgeDeck.aftProm.x0, e.bridgeDeck.aftProm.x1]) out.push(x - 0.04, x + 0.04);
    return out;
  }

  /** Half-breadth of the hull at x, height y (the same outline as the shell mesh, so decks and rails meet its edge). */
  hb(x: number, y: number) { return this.hull.halfBreadth(x, y); }
}

