import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { bentPosition } from './ShipBend';
import type { ParametricHull } from '../../ship/HullForm';
import type { Exterior, House } from '../../ship/titanic/exterior';
import { HullProfile } from '../../ship/HullProfile';
import { GeoBuilder, type Win } from './GeoBuilder';
import type { ShipMaterials } from './ShipMaterials';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { cameraProjectionMatrix, clamp, float, materialOpacity, positionView, screenSize } = TSL as any;

/**
 * Procedural exterior of the ship above the hull shell: decks, superstructure, funnels, masts,
 * lifeboats and deck fittings, all generated from the data in ship/titanic/exterior.ts and merged
 * into one mesh per material (≈ 10 draw calls for the whole model).
 */

const D2R = Math.PI / 180;

export function buildExterior(hull: ParametricHull, ex: Exterior, mats: ShipMaterials) {
  const prof = new HullProfile(hull, ex);
  const B = new GeoBuilder();
  const L = hull.LBP, xStern = -hull.counterLength;
  const s = (x: number) => prof.sheer(x);

  // ---------- Weather decks: planked strips following sheer and hull outline ----------
  /** Where the hull's outline comes to its after end (or fore end) at height y. */
  const tip = (y: number, aft: boolean) => {
    let out = aft ? xStern - 3 : L + 4, inn = aft ? 5 : L - 10;
    for (let k = 0; k < 40; k++) { const m = (out + inn) / 2; if (prof.hb(m, y) > 1e-3) inn = m; else out = m; }
    return inn;
  };
  /** Stations from x0 to x1, closing up round the ends of the ship so what is built on them follows the curve. */
  const stations = (x0: number, x1: number, n: number, yAt: (x: number) => number) => {
    const xa = tip(yAt(xStern), true), xf = tip(yAt(L), false), a = Math.max(x0, xa), b = Math.min(x1, xf), out: number[] = [];
    for (let i = 0; i <= n; i++) out.push(a + ((b - a) * i) / n);
    if (a < xa + 14) for (let k = 1; k < 30; k++) out.push(xa + 16 * (k / 30) ** 2);
    if (b > xf - 10) for (let k = 1; k < 10; k++) out.push(xf - 10 * (k / 10) ** 2);
    return out.filter((x) => x >= a && x <= b).sort((p, q) => p - q).filter((x, i, l) => i === 0 || x - l[i - 1] > 1e-3);
  };
  const deckStrip = (x0: number, x1: number, yAt: (x: number) => number, inset = 0.05, n = 40) => {
    const pos: number[] = [];
    let prev: number[] | null = null;
    for (const x of stations(x0, x1, n, yAt)) {
      const y = yAt(x);
      const w = Math.max(0, prof.hb(x, y) - inset);
      const cur = [x, y, w];
      if (prev && (prev[2] > 0.01 || w > 0.01)) {
        const [ax, ay, aw] = prev;
        pos.push(ax, ay, aw, x, y, -w, ax, ay, -aw, ax, ay, aw, x, y, w, x, y, -w);
      }
      prev = cur;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    // Make sure every triangle faces up.
    const p = g.attributes.position.array as Float32Array;
    for (let i = 0; i < p.length; i += 9) {
      const ax = p[i], az = p[i + 2], bx = p[i + 3], bz = p[i + 5], cx = p[i + 6], cz = p[i + 8];
      const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      if (ny < 0) for (let k = 0; k < 3; k++) { const t = p[i + 3 + k]; p[i + 3 + k] = p[i + 6 + k]; p[i + 6 + k] = t; }
    }
    g.computeVertexNormals();
    B.add('deck', g);
  };
  const e = ex;
  deckStrip(e.forecastle.xAft, L + 2, (x) => e.deck.B + s(x), 0.05, 30);           // forecastle deck
  deckStrip(e.bridgeDeck.xFwd + e.bridgeDeck.bForward, e.forecastle.xAft, (x) => e.deck.C + s(x), 0.05, 8); // forward well
  deckStrip(e.bridgeDeck.xAft, e.aDeck.xFwd, (x) => prof.aDeckY(x), 0.05, 60);    // A deck (promenade floor)
  deckStrip(e.bridgeDeck.xFwd - e.bridgeDeck.bPromOpen, e.bridgeDeck.xFwd + e.bridgeDeck.bForward, (x) => e.deck.B + s(x), 0.05, 6); // B promenade and the deck ahead of the face
  deckStrip(e.poop.xFwd, e.bridgeDeck.xAft, (x) => e.deck.C + s(x), 0.05, 8);       // after well
  deckStrip(xStern - 0.5, e.poop.xFwd, (x) => e.deck.B + s(x), 0.05, 20);          // poop deck

  // Transverse bulkheads closing the islands at the wells (white, with doors drawn as windows).
  // Ends of the islands facing the well decks: a few doors at well-deck level; on the bridge-deck
  // house front and back, the B-deck storey above has a row of square windows (photographs).
  const endBulkhead = (x: number, yLo: number, yHi: number, key = 'white') => {
    const w = prof.hb(x, yLo) - 0.02;
    B.panel(key, x, -w, x, w, yLo, yHi, [5.2, 0.9, yLo + 0.05, 1.95]);
  };
  const houseEnd = (x: number) => {
    const yC = e.deck.C + s(x), yB = e.deck.B + s(x), yA = prof.aDeckY(x);
    const w = prof.hb(x, yC) - 0.02;
    B.panel('white', x, -w, x, w, yC, yB, [5.2, 0.9, yC + 0.05, 1.95]);
    // The B-deck storey only across the house: the promenades either side run out open aft.
    const wi = prof.hb(x + e.bridgeDeck.aftProm.width, yB) - e.bridgeDeck.aftProm.width;
    B.panel('white', x + 0.3, -wi, x + 0.3, wi, yB, yA, [1.75, 0.82, yB + 0.95, 0.85]);
  };
  endBulkhead(e.forecastle.xAft, e.deck.C + s(e.forecastle.xAft), e.deck.B + s(e.forecastle.xAft));
  houseEnd(e.bridgeDeck.xAft);
  // The house end's centre stands out into the well, corners cut off, its top part of the open B deck.
  {
    const t = e.houseTail, xa = e.bridgeDeck.xAft, yC = e.deck.C + s(t.x), yB = e.deck.B + s(t.x);
    const outline: [number, number][] = [[t.x, -t.half], [xa, -t.halfAtEnd], [xa, t.halfAtEnd], [t.x, t.half]];
    B.begin('House end');
    B.prism('white', outline, yC, yB, [5.2, 0.9, yC + 0.05, 1.95], true, 'deck');
    B.box('buff', t.x - 0.02, t.x, yC, yC + 0.9, -t.half + 0.05, t.half - 0.05);
    // Rail round its open edge.
    for (let i = 0; i < 3; i++) {
      const [ax, az] = outline[i], [bx, bz] = outline[i + 1], g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute([ax, yB, az, bx, yB, bz, bx, yB + 1.07, bz, ax, yB, az, bx, yB + 1.07, bz, ax, yB + 1.07, az], 3));
      g.computeVertexNormals();
      B.add('rail', g, [0, 0, yB, 1.07]);
    }
    B.end();
  }
  endBulkhead(e.poop.xFwd, e.deck.C + s(e.poop.xFwd), e.deck.B + s(e.poop.xFwd));

  // ---------- Railings along every open deck edge ----------
  const railRun = (x0: number, x1: number, yAt: (x: number) => number, h = 1.07, seg = 6, inset = 0.08) => {
    const xs = stations(x0, x1, Math.max(1, Math.ceil(Math.abs(x1 - x0) / seg)), yAt).filter((x) => prof.hb(x, yAt(x)) >= inset);
    // Round the stern and at the stem the two sides meet.
    const zAt = (x: number, i: number) => ((i === 0 && x < xStern + 2) || (i === xs.length - 1 && x > L - 2) ? 0 : prof.hb(x, yAt(x)) - inset);
    for (const side of [1, -1]) {
      let run = Infinity;
      for (let i = 0; i + 1 < xs.length; i++) {
        const xa = xs[i], xb = xs[i + 1];
        const ya = yAt(xa), yb = yAt(xb);
        const za = side * zAt(xa, i), zb = side * zAt(xb, i + 1);
        // Lengths of a few metres are one part each (for the tools), however finely they are bent.
        if ((run += Math.hypot(xb - xa, zb - za)) > 3) { run = 0; B.begin('Railing', 'thin'); }
        const slope = (yb - ya) / (xb - xa || 1);
        const win: Win = [0, slope, ya - slope * xa, h];
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(
          [xa, ya, za, xb, yb, zb, xb, yb + h, zb, xa, ya, za, xb, yb + h, zb, xa, ya + h, za], 3));
        g.computeVertexNormals();
        B.add('rail', g, win);
      }
      B.end();
    }
  };
  railRun(e.forecastle.xAft, L + 2, (x) => e.deck.B + s(x));
  railRun(xStern - 2, e.poop.xFwd, (x) => e.deck.B + s(x));
  // The forward well has a plain plated bulwark (no rail on top); the after well keeps its rail.
  railRun(e.poop.xFwd + 0.3, e.bridgeDeck.xAft - 0.3, (x) => e.deck.C + e.bulwark + s(x));
  // Forecastle / poop front rails across the ship (break of the forecastle, break of the poop).
  const crossRail = (x: number, y: number) => {
    const w = prof.hb(x, y) - 0.05;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([x, y, -w, x, y, w, x, y + 1.07, w, x, y, -w, x, y + 1.07, w, x, y + 1.07, -w], 3));
    g.computeVertexNormals();
    B.add('rail', g, [0, 0, y, 1.07]);
  };
  crossRail(e.forecastle.xAft - 0.05, e.deck.B + s(e.forecastle.xAft));
  crossRail(e.poop.xFwd + 0.05, e.deck.B + s(e.poop.xFwd));
  // The open A deck over the after end of the B-deck house, railed along the sides and across its end.
  railRun(e.bridgeDeck.xAft + 0.1, e.aDeck.xAft, (x) => prof.aDeckY(x));
  crossRail(e.bridgeDeck.xAft + 0.1, prof.aDeckY(e.bridgeDeck.xAft));

  // ---------- A-deck promenade: inner house wall, boat-deck slab overhead, open sides ----------
  const aY = (x: number) => prof.aDeckY(x);
  const boatY = (x: number) => prof.boatDeckY(x);
  // The A-deck house, boat deck and everything on it are laid out level at their midships height and then
  // lifted onto the sheer by GeoBuilder.lift (walls, windows and rails rise smoothly toward the bow).
  const xMidBoat = (e.boatDeck.xFwd + e.boatDeck.xAft) / 2;
  const sheerLift = (x: number) => (x >= e.boatDeck.xAft - 2 && x <= e.boatDeck.xFwd + 3 ? s(x) - s(xMidBoat) : 0);
  const promWidth = 3.0; // promenade width each side [E]
  const houseOutline = (x0: number, x1: number, yRef: number, inset: number, n = 24, roundFwd = 0) => {
    const pts: [number, number][] = [];
    for (let i = 0; i <= n; i++) {
      const x = x0 + ((x1 - x0) * i) / n;
      pts.push([x, prof.hb(x, yRef) - inset]);
    }
    // Rounded forward end (house fronts were curved).
    if (roundFwd > 0) {
      const xr = x1, wr = pts[pts.length - 1][1];
      for (let k = 1; k < 8; k++) {
        const a = (k / 8) * Math.PI;
        pts.push([xr + Math.sin(a) * roundFwd, Math.cos(a) * wr]);
      }
    }
    for (let i = n; i >= 0; i--) pts.push([pts[i][0], -pts[i][1]]);
    return pts;
  };
  {
    B.lift = sheerLift;
    const x0 = e.aDeck.xAft, x1 = e.aDeck.xFwd, yA = aY(xMidBoat);
    // A-deck house: window rows (1st-class rooms and public rooms). Sheer is small over this span.
    B.prism('whiteShade', houseOutline(x0 + 1, x1 - e.bridgeDeck.aInset, e.deck.A, promWidth, 30), yA, boatY((x0 + x1) / 2) - 0.02,
      [1.9, 0.9, yA + 0.95, 1.2], false);
    // Boat deck slab (roof over the promenade), full width.
    B.begin('Boat deck', 'deck');
    const slab = houseOutline(x0, x1 - e.bridge.plateBack, e.deck.A, 0.12, 30);   // the bridge plate carries on forward
    const yb = boatY(xMidBoat);
    B.prism('white', slab, yb - 0.35, yb, undefined, false);
    B.add('white', B.cap(slab, yb - 0.35, false));   // its underside, the promenade's ceiling
    B.add('deck', B.cap(slab, yb + 0.002, true));
    B.end();
    // Promenade: open after part with stanchions at their measured places; the forward part enclosed
    // by Titanic's screen, a white wall with windows on an even pitch [D].
    const xs = e.aDeck.enclosedTo;
    for (const side of [1, -1]) {
      for (const x of e.aDeck.posts) {
        const z = side * (prof.hb(x, e.deck.A) - 0.25);
        B.box('white', x - 0.11, x + 0.11, yA, yb - 0.3, z - 0.11, z + 0.11);
      }
      const n = 20;
      for (let i = 0; i < n; i++) {
        const xa = x0 + ((x1 - x0) * i) / n, xb = x0 + ((x1 - x0) * (i + 1)) / n;
        const za = side * (prof.hb(xa, e.deck.A) - 0.18), zb = side * (prof.hb(xb, e.deck.A) - 0.18);
        // Split the panel at the start of the screen so the open part ends exactly there.
        const xe2 = e.aDeck.screenTo;
        let cuts = [[xa, xb]];
        for (const xc of [xs, xe2]) cuts = cuts.flatMap(([p, q]) => (p < xc && q > xc ? [[p, xc], [xc, q]] : [[p, q]]));
        for (const [ca, cb] of cuts) {
          if (ca >= xe2 - 0.01) continue;   // forward of the screen: the arched opening, built below
          const zA = ca === xa ? za : side * (prof.hb(ca, e.deck.A) - 0.18);
          const zB = cb === xb ? zb : side * (prof.hb(cb, e.deck.A) - 0.18);
          const enclosed = ca >= xs - 0.01 && cb <= xe2 + 0.01;
          B.panel(enclosed ? 'whiteScreen' : 'white', ca, zA, cb, zB, yA, enclosed ? yb - 0.35 : yA + (ca >= xe2 - 0.01 ? 1.1 : 0.95),
            enclosed ? [e.aDeck.windowPitch, 0.9, yA + 0.85, 1.3] : undefined);
        }
      }
    }
    B.lift = null;
  }

  // ---------- Front of the bridge-deck house ----------
  // Scale elevation [D] and photographs: the B and A promenades end at the house front on
  // stanchions, the storey walls inset behind them; the B deck runs on 3.4 m ahead of the front
  // behind a waist-high bulwark and ends over the C-deck front (doors, buff dado, round sidelights).
  {
    const bd = e.bridgeDeck, xE = bd.xFwd, xO = xE - bd.bPromOpen, ins = bd.inset, xC = xE + bd.bForward;
    const yC = e.deck.C + s(xC), yBc = e.deck.B + s(xC), yB = e.deck.B + s(xE), yA = prof.aDeckY(xE);
    // C-deck front at the well: doors, buff dado and round sidelights; capped at B deck.
    const wC = prof.hb(xC, yC) - 0.02;
    B.begin('C deck house front');
    B.panel('white', xC, -wC, xC, wC, yC, yBc, [7.4, 0.95, yC + 0.05, 1.95]);
    B.box('buff', xC - 0.02, xC + 0.03, yC, yC + 1.45, -wC, wC);                                   // buff dado (photographs)
    for (const z of [-9.6, -6.2, -2.0, 2.0, 6.2, 9.6]) {
      if (Math.abs(z) > wC - 0.6) continue;
      B.add('brass', new THREE.CircleGeometry(0.36, 16).rotateY(Math.PI / 2).translate(xC + 0.035, yC + 2.15, z));
      B.add('glass', new THREE.CircleGeometry(0.29, 16).rotateY(Math.PI / 2).translate(xC + 0.04, yC + 2.15, z));
    }
    B.box('varnish', xC - 0.05, xC + 0.08, yBc - 0.04, yBc + 0.04, -wC, wC);                      // B-deck line
    // B-deck storey: its front stands out flush over the C-deck front (reference render), six
    // windows with a round sidelight between the 2nd/3rd and 4th/5th; at the corners the open
    // promenades come round behind waist-high bulwarks, the storey's side walls inset.
    const wI = prof.hb(xE - ins, yB) - ins;
    B.begin('B deck house front');
    B.panel('white', xE, -wI, xE, wI, yB, yA - 0.25);
    for (const z of [-9.6, -6.0, -1.7, 1.7, 6.0, 9.6]) {
      if (Math.abs(z) > wI - 0.5) continue;
      B.box('varnish', xE, xE + 0.05, yB + 0.55, yB + 1.45, z - 0.42, z + 0.42);
      B.box('glass', xE + 0.05, xE + 0.07, yB + 0.62, yB + 1.38, z - 0.35, z + 0.35);
    }
    for (const z of [-3.85, 3.85]) {
      B.add('brass', new THREE.CircleGeometry(0.34, 16).rotateY(Math.PI / 2).translate(xE + 0.035, yB + 1.0, z));
      B.add('glass', new THREE.CircleGeometry(0.27, 16).rotateY(Math.PI / 2).translate(xE + 0.04, yB + 1.0, z));
    }
    B.end();
    for (const side of [1, -1]) {
      // Storey side wall, inset and in shade behind the opening, so the opening reads as open.
      B.panel('whiteShade', xO, side * wI, xE, side * wI, yB, yA - 0.25, [2.6, 0.82, yB + 0.95, 0.9]);
      B.panel('whiteShade', xO, side * wI, xO, side * (prof.hb(xO, yB) - 0.05), yB, yA - 0.25);
      // The ship's side plating carried up to A deck round the promenade opening: a long opening
      // from the bulwark to just under A deck; at its after end the plating fills the lower corner in
      // a quarter ellipse falling from the top of the opening to the sill (Brady elevation); open at the
      // front, where the bulwark curves down to the deck.
      const yBb = (x: number) => e.deck.B + 0.8 + s(x);
      const top = yA - 0.29;
      B.pierced('white', xO, xE, (x) => Math.min(prof.topY(x), yBb(x)), (x) => prof.aDeckY(x), (x, y) => side * (prof.hb(x, y) + 0.004),
        { x0: xO, x1: xE + 1, y0: (x) => Math.min(prof.topY(x), yBb(x)), y1: top, r: [[2.3, top - yBb(xO)], 0, 0, 0] });
      // Slim stanchions in the opening (one at the corner) carrying the A deck at the promenade's outer edge.
      // Stanchions at Brady's places: at the corner, 3.0 m and 4.75 m abaft it (where the quarter round ends).
      for (const x of [xE - 0.15, xE - 3.0, xE - 4.75]) {
        const z = side * (prof.hb(x, yB) - 0.12);
        B.box('white', x - 0.09, x + 0.09, yBb(x), top, z - 0.09, z + 0.09);
      }
    }
    // A-deck storey front, inset deep under the boat deck: nine windows (reference render).
    {
      const xa = xE - bd.aInset + 0.03, wa = prof.hb(xa, e.deck.A) - promWidth;
      const yBt = boatY(xa);
      B.begin('A deck house front');
      B.panel('whiteShade', xa, -wa, xa, wa, yA, yBt - 0.36);
      for (let i = 0; i < 9; i++) {
        const z = -wa + ((i + 0.5) * 2 * wa) / 9;
        B.box('varnish', xa, xa + 0.05, yA + 0.45, yA + 1.45, z - 0.5, z + 0.5);
        B.box('glass', xa + 0.05, xa + 0.07, yA + 0.52, yA + 1.38, z - 0.43, z + 0.43);
      }
      B.end();
    }
    // A deck overhead of that promenade (a slab, seen from below) out to the front.
    const slab = houseOutline(xO, xE, e.deck.A, 0.02, 6);
    B.begin('A deck', 'deck');
    B.prism('white', slab, yA - 0.28, yA, undefined, false);
    B.add('white', B.cap(slab, yA - 0.28, false));
    B.end();
    // A deck: open across the front, the storey's window wall inset behind it (reference render).
    // Stanchions under the bridge: across the front where it is straight, and at the side under the
    // boat deck and the wing cabs (elevation).
    const yTop = boatY(xE) - 0.35;
    for (const z of [-3.3, -1.1, 1.1, 3.3]) B.box('white', xE - 0.35, xE - 0.15, yA, yTop, z - 0.1, z + 0.1);
    // A-deck sides forward of the screen: the plating runs up to the boat deck with one long opening
    // cut out of it: waist-high sill; at the after end the plating sweeps from the top of the opening down to
    // the sill in a long quarter ellipse filling the lower corner (Brady elevation); open at the front.
    {
      const xs = e.aDeck.screenTo, yb = boatY(xE) - 0.35, sill = (x: number) => prof.aDeckY(x) + 0.8;
      // At the side the bridge's curved edge stands back to the cabs' fronts (xW): the plating with
      // its opening ends under it, and a waist-high bulwark carries the side on to the front.
      const xW = xE - e.bridge.cab.front, xa = xE - 7.6, x1 = xW + 1, yT = yb - 0.05;
      for (const side of [1, -1]) {
        // The sill rises with the sheer like the deck, so the stanchions stand on it.
        B.pierced('white', xs, xW, (x) => prof.aDeckY(x), (x) => boatY(x) - 0.35, (x) => side * (prof.hb(x, e.deck.A) - 0.18),
          { x0: xa, x1, y0: sill, y1: yT, r: [[3.0, yT - sill(xa)], 0, 0, 0] });
        B.pierced('white', xW - 0.05, xE, (x) => prof.aDeckY(x), sill, (x) => side * (prof.hb(x, e.deck.A) - 0.18),
          { x0: xE + 5, x1: xE + 6, y0: sill, y1: yT, r: [0, 0, 0, 0] });
        for (const x of [xW - 0.1, xE - 4.75]) {
          const z = side * (prof.hb(x, e.deck.A) - 0.18);
          B.box('white', x - 0.08, x + 0.08, sill(x), boatY(x) - 0.34, z - 0.08, z + 0.08);
        }
      }
    }
    // Forward electric cranes in the well just ahead of the C-deck front (elevation, photographs):
    // round pedestals with a buff lower band, a tall post with a rounded head, the jibs stowed level
    // across the ship, meeting on a trestle on the centreline.
    // Brady's forward elevation [D]: the crane stands 4.4 m ahead of the front, a low pedestal and a
    // braced house â‰ˆ2.9 m tall (top â‰ˆ4.7 m over the well deck); the stowed jib is hidden behind it.
    const xc = xC + 4.4, yJ = yC + 3.9;
    for (const side of [1, -1]) {
      const z = side * 6.0;
      B.begin('Electric crane');
      B.cylinder('buff', xc, z, yC, yC + 1.2, 1.55, 1.55, 24);
      B.cylinder('white', xc, z, yC + 1.2, yC + 1.8, 1.55, 1.55, 24);
      B.box('white', xc - 0.8, xc + 0.8, yC + 1.8, yC + 4.7, z - 0.7, z + 0.7);
      B.add('white', new THREE.CylinderGeometry(0.5, 0.5, 1.4, 12, 1, false, 0, Math.PI).rotateX(Math.PI / 2).rotateY(Math.PI / 2).translate(xc, yC + 4.7, z));
      B.box('machinery', xc - 0.55, xc + 0.55, yC + 1.8, yC + 2.5, z - side * 0.7 - 0.5, z - side * 0.7);   // motor house
      const z0 = z - side * 0.7, z1 = 0;
      B.box('white', xc - 0.18, xc + 0.18, yJ - 0.2, yJ + 0.2, Math.min(z0, z1), Math.max(z0, z1));     // jib, stowed
      B.box('white', xc - 0.18, xc + 0.18, yJ - 0.75, yJ - 0.5, Math.min(z0, z1), Math.max(z0, z1));  // lower chord
    }
    B.begin('Crane trestle');
    for (const dx of [-0.6, 0.6]) B.box('white', xc + dx - 0.05, xc + dx + 0.05, yC, yJ - 0.75, -0.05, 0.05);
    B.box('white', xc - 0.7, xc + 0.7, yJ - 0.95, yJ - 0.75, -0.25, 0.25);
    B.end();
  }

  // ---------- Open second-class promenade at the after end of B deck (Brady's rear elevation) ----------
  // The side plating carried up to A deck with one long opening over a waist-high bulwark, its forward
  // lower corner filled in a quarter round; stanchions in the opening; the house wall set back in shade
  // with small windows; the A deck overhead.
  {
    const ap = e.bridgeDeck.aftProm;
    const yBx = (x: number) => e.deck.B + s(x), sill = (x: number) => e.deck.B + 0.8 + s(x);
    const xm = (ap.x0 + ap.x1) / 2, top = prof.aDeckY(xm) - 0.29;
    const wIn = (x: number) => prof.hb(x, yBx(x)) - ap.width;
    B.begin('B deck promenade (second class)');
    for (const side of [1, -1]) {
      const n = 10;
      for (let i = 0; i < n; i++) {
        const xa = ap.x0 + ((ap.x1 - ap.x0) * i) / n, xb = ap.x0 + ((ap.x1 - ap.x0) * (i + 1)) / n, yb = yBx((xa + xb) / 2);
        B.panel('whiteShade', xa, side * wIn(xa), xb, side * wIn(xb), yb, prof.aDeckY((xa + xb) / 2) - 0.25);
        B.box('white', xa, xb, prof.aDeckY((xa + xb) / 2) - 0.27, prof.aDeckY((xa + xb) / 2) - 0.05,
          Math.min(side * wIn(xa), side * prof.hb(xa, top)), Math.max(side * wIn(xa), side * prof.hb(xa, top)));   // A deck overhead
      }
      // Closed forward only: aft it runs on open toward the stern.
      B.panel('whiteShade', ap.x1, side * wIn(ap.x1), ap.x1, side * (prof.hb(ap.x1, yBx(ap.x1)) - 0.05), yBx(ap.x1), prof.aDeckY(ap.x1) - 0.25);
      // The house wall's windows and doors at Brady's places.
      for (const x of ap.windows) {
        const z = side * (wIn(x) + 0.03), y = yBx(x);
        B.box('varnish', x - 0.36, x + 0.36, y + 0.95, y + 1.85, z - 0.03, z + 0.03);
        B.box('glass', x - 0.3, x + 0.3, y + 1.01, y + 1.79, z + side * 0.02 - 0.01, z + side * 0.02 + 0.01);
      }
      for (const x of ap.doors) {
        const z = side * (wIn(x) + 0.03), y = yBx(x);
        B.box('varnish', x - 0.42, x + 0.42, y, y + 2.05, z - 0.03, z + 0.03);
        B.add('glass', new THREE.CircleGeometry(0.14, 12).translate(x, y + 1.5, z + side * 0.04).rotateY(0));
      }
      B.pierced('white', ap.x0, ap.x1, (x) => Math.min(prof.topY(x), sill(x)), (x) => prof.aDeckY(x), (x, y) => side * (prof.hb(x, y) + 0.004),
        { x0: ap.x0 - 0.5, x1: ap.x1, y0: sill, y1: top, r: [0, 0, 0.25, [1.6, top - sill(ap.x1)]] });
      for (const x of ap.posts) {
        const z = side * (prof.hb(x, yBx(x)) - 0.12);
        B.box('white', x - 0.09, x + 0.09, sill(x), top, z - 0.09, z + 0.09);
      }
    }
    B.end();
  }

  // ---------- Boat-deck houses ----------
  const yBoat = boatY(xMidBoat);
  B.lift = sheerLift;   // until the vents (funnels and masts have their own builders)
  for (const h of e.houses as readonly House[]) {
    const y0 = yBoat;
    const y1 = y0 + h.height;
    const outline: [number, number][] = [];
    const hw = h.halfWidth;
    if (h.round) {
      // Rounded forward corners (house fronts on the boat deck were radiused).
      const r = Math.min(h.round, hw), cx = h.x1 - r;
      outline.push([h.x0, -hw + h.zOff]);
      for (let k = 0; k <= 6; k++) { const a = -Math.PI / 2 + (k / 6) * (Math.PI / 2); outline.push([cx + Math.cos(a) * r, -hw + r + Math.sin(a) * r + h.zOff]); }
      for (let k = 0; k <= 6; k++) { const a = (k / 6) * (Math.PI / 2); outline.push([cx + Math.cos(a) * r, hw - r + Math.sin(a) * r + h.zOff]); }
      outline.push([h.x0, hw + h.zOff]);
    } else {
      outline.push([h.x0, -hw + h.zOff], [h.x1, -hw + h.zOff], [h.x1, hw + h.zOff], [h.x0, hw + h.zOff]);
    }
    const win: Win = [h.win[0], h.win[1], y0 + h.win[2], h.win[3]];
    B.begin(`Deckhouse (${h.name})`);
    B.prism('white', outline, y0, y1, win, true, 'roof');
    if (h.dome) {
      // Glass dome over the grand staircase: a shallow ellipsoid of flat panes in a wrought-iron frame (ribs from the curb to
      // a crown, rings between the tiers of panes), on a raised curb.
      const { x: dx, rx, rz, h: dh } = h.dome, yb = y1 + 0.35, BAYS = 16, TIERS = 4;
      const glass = new THREE.SphereGeometry(1, BAYS, TIERS, 0, Math.PI * 2, 0, Math.PI / 2).toNonIndexed();
      glass.deleteAttribute('normal');   // (each pane flat: the dome is faceted, not a bubble)
      glass.scale(rx, dh, rz);
      glass.translate(dx, yb, 0);
      B.box('white', dx - rx - 0.2, dx + rx + 0.2, y1, yb, -rz - 0.2, rz + 0.2);
      B.add('glass', glass);
      // On the dome (the panes lie between the sphere's corners: a hair out from those).
      const at = (a: number, t: number) => new THREE.Vector3(dx + 1.02 * rx * Math.cos(t) * Math.cos(a), yb + 1.02 * dh * Math.sin(t), -1.02 * rz * Math.cos(t) * Math.sin(a));
      for (let i = 0; i < BAYS; i++) {
        const a = (i / BAYS) * Math.PI * 2, pts: THREE.Vector3[] = [];
        for (let k = 0; k <= 8; k++) pts.push(at(a, (k / 8) * (Math.PI / 2 - 0.12)));
        B.add('ironwork', new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 8, 0.05, 4, false));
      }
      for (let k = 0; k < TIERS; k++) {
        const t = (k / TIERS) * (Math.PI / 2), pts: THREE.Vector3[] = [];
        for (let i = 0; i < BAYS * 2; i++) pts.push(at((i / (BAYS * 2)) * Math.PI * 2, t));
        B.add('ironwork', new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, true), BAYS * 2, k ? 0.045 : 0.08, 4, true));
      }
      const crown = new THREE.SphereGeometry(0.28, 8, 4);
      crown.scale(rx / rz, 0.6, 1);
      crown.translate(dx, yb + dh * 1.02, 0);
      B.add('ironwork', crown);
    }
  }
  B.end();

  // Navigating bridge (photographs of the bridge front, Brady elevation [D]): a solid front straight
  // across the full width at boat-deck level, flush with the house front below and plated down over
  // the deck edge; enclosed wing cabs flush at the ends, projecting past the ship's side; the
  // wheelhouse front flush against the bridge front, its after end let into the officers' house,
  // with short wind screens either side.
  {
    const br = e.bridge, W = br.wingHalfWidth, xE = e.bridgeDeck.xFwd, y0 = yBoat;
    const tbl = br.setback;
    const setback = (z: number) => {
      const a = Math.abs(z);
      if (a >= tbl[tbl.length - 1][0]) return tbl[tbl.length - 1][1];
      let i = 1; while (tbl[i][0] < a) i++;
      const [z0, s0] = tbl[i - 1], [z1, s1] = tbl[i], t = (a - z0) / (z1 - z0);
      return s0 + (s1 - s0) * t * t * (3 - 2 * t);
    };
    const bx = (z: number) => xE - setback(z);
    const zIn = br.cab.zIn, top = y0 + br.bulwark, N = 72;
    const front: [number, number][] = [];
    for (let i = 0; i <= N; i++) { const z = -zIn + (2 * zIn * i) / N; front.push([bx(z), z]); }
    // Bulwark: one quad strip along the curve, the deck's edge plating carried down under it, and a
    // teak capping on top.
    const wallP: number[] = [], capP: number[] = [];
    for (let i = 0; i < N; i++) {
      const [xa, za] = front[i], [xb2, zb] = front[i + 1];
      const yf = y0 - Math.min(br.fascia, 0.3);   // the deck runs on ahead of it: kept inside the deck's thickness
      wallP.push(xa, yf, za, xb2, yf, zb, xb2, top, zb, xa, yf, za, xb2, top, zb, xa, top, za);
      capP.push(xa - 0.12, top, za, xb2 - 0.12, top, zb, xb2 + 0.06, top + 0.06, zb, xa - 0.12, top, za, xb2 + 0.06, top + 0.06, zb, xa + 0.06, top + 0.06, za);
    }
    for (let k = 0, n = capP.length; k < n; k += 9) capP.push(capP[k], capP[k + 1], capP[k + 2], capP[k + 6], capP[k + 7], capP[k + 8], capP[k + 3], capP[k + 4], capP[k + 5]);
    B.begin('Navigating bridge front');
    for (const [P, key] of [[wallP, 'whitePlain'], [capP, 'varnish']] as const) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
      g.computeVertexNormals();
      B.add(key, g);
    }
    // Bridge deck: from just inside the boat deck's end straight out to the house front, the whole
    // breadth (it roofs the A-deck promenade to its end); the curved front stands on it.
    const xBack = xE - br.plateBack;
    const plate: [number, number][] = [];
    // Its edge is the curved front, carried out to the ship's side along the cabs' fronts.
    const xW = xE - br.cab.front, eW = (x: number) => prof.hb(x, e.deck.A) - 0.12;
    plate.push([xBack, -eW(xBack)], [xW, -eW(xW)], ...front, [xW, eW(xW)], [xBack, eW(xBack)]);
    B.begin('Bridge deck', 'deck');
    B.add('deck', B.cap(plate, y0 + 0.003, true));
    B.prism('white', plate, y0 - 0.35, y0, undefined, false);
    B.add('white', B.cap(plate, y0 - 0.35, false));
    // Wing cabs at the ends, behind the front, out past the ship's side: windows forward and
    // outboard, the sidelight screens on their outer faces (green starboard, red port).
    const xc0 = xE - br.cab.back, xc1 = xE - br.cab.front;
    for (const side of [1, -1]) {
      const za = side * zIn, zb = side * W;
      B.begin(`${side > 0 ? 'Starboard' : 'Port'} wing cab`);
      const cabFloor: [number, number][] = [[xc0 - 0.3, za], [xc1, za], [xc1, zb], [xc0 - 0.3, zb]];
      B.prism('white', cabFloor, y0 - br.fascia, y0, undefined, false);
      B.add('white', B.cap(cabFloor, y0 - br.fascia, false));
      B.box('whiteScreen', xc0, xc1, y0, y0 + br.height, Math.min(za, zb), Math.max(za, zb), [0.95, 0.62, y0 + 1.2, 0.85]);   // dark at night
      B.box('roof', xc0 - 0.05, xc1 + 0.05, y0 + br.height, y0 + br.height + 0.08, Math.min(za, zb) - 0.05, Math.max(za, zb) + 0.05);
      B.box('black', xc0 + 0.35, xc0 + 1.5, y0 + 0.2, y0 + 1.0, zb - side * 0.02, zb + side * 0.12);
      B.box(side > 0 ? 'lampGreen' : 'lampRed', xc0 + 0.75, xc0 + 1.1, y0 + 0.45, y0 + 0.8, zb + side * 0.1, zb + side * 0.16);
    }
    B.end();
    // Wind screens across the open bridge either side of the wheelhouse.
    for (const side of [1, -1]) {
      const z = side * br.screens.z, xf = bx(z) - 0.05;
      B.box('white', xf - br.screens.length, xf, y0, top, z - 0.04, z + 0.04);
    }
    // Wheelhouse: nine wood-framed windows across its front, three down each side.
    // Its front stands flush against the bridge front (just behind the bulwark at its outer corners).
    const wh = br.wheelhouse, hw = wh.halfWidth, wx1 = bx(hw) - wh.front, wx0 = xE - wh.back;
    B.begin('Wheelhouse');
    B.box('white', wx0, wx1, y0, y0 + br.height, -hw, hw);
    B.box('roof', wx0 - 0.1, wx1 + 0.1, y0 + br.height, y0 + br.height + 0.1, -hw - 0.1, hw + 0.1);
    for (let i = 0; i < 9; i++) {
      const z = -hw + (i + 0.5) * ((2 * hw) / 9);
      B.box('varnish', wx1, wx1 + 0.05, y0 + 1.3, y0 + 2.2, z - 0.3, z + 0.3);
      B.box('glassDark', wx1 + 0.05, wx1 + 0.07, y0 + 1.37, y0 + 2.13, z - 0.24, z + 0.24);
    }
    for (const side of [1, -1]) for (let i = 0; i < 3; i++) {
      const x = wx1 - 0.6 - i * 0.85;
      B.box('glassDark', x - 0.28, x + 0.28, y0 + 1.37, y0 + 2.13, side * hw - 0.01, side * hw + 0.01);
    }
    // Engine telegraphs on the open bridge either side of the wheelhouse and out at the wings
    // (brass on white pedestals).
    for (const z of [-11.2, -3.7, 3.7, 11.2]) {
      const x = bx(z) - 0.9;
      B.begin('Engine telegraph');
      B.cylinder('white', x, z, y0, y0 + 0.95, 0.13);
      B.cylinder('brass', x, z, y0 + 0.95, y0 + 1.25, 0.22, 0.22, 12);
    }
  }

  B.end();

  // ---------- Poop: steering-gear house and the docking bridge spanning the ship ----------
  {
    const xd = e.dockingBridge.x, yP = e.deck.B + s(xd);
    // Steering-gear skylights just forward of the docking bridge, one each side of the centreline (deck plan).
    for (const side of [1, -1]) {
      const sx = xd + 2.4, z0 = side * 1.2, z1 = side * 4.4, y1 = e.deck.B + s(sx);
      B.begin('Skylight');
      B.box('white', sx - 1.0, sx + 1.0, y1, y1 + 0.7, Math.min(z0, z1), Math.max(z0, z1));
      B.box('roof', sx - 1.05, sx + 1.05, y1 + 0.7, y1 + 0.76, Math.min(z0, z1) - 0.05, Math.max(z0, z1) + 0.05);
      B.add('glass', new THREE.BoxGeometry(1.6, 0.03, 2.6).translate(sx, y1 + 0.775, side * 2.8));
    }
    const w = prof.hb(xd, e.deck.B) + 0.3;
    B.begin('Docking bridge');
    B.box('white', xd - 0.6, xd + 0.9, yP + 3.4, yP + 3.6, -w, w);                          // walkway
    B.box('white', xd + 0.8, xd + 0.9, yP + 3.6, yP + 4.6, -w, w);                          // front screen
    for (const z of [-w + 0.4, -3, 3, w - 0.4]) B.box('white', xd - 0.1, xd + 0.15, yP, yP + 3.4, z - 0.12, z + 0.12);
    for (const side of [1, -1]) B.box('white', xd - 1.0, xd + 0.9, yP + 3.6, yP + 5.6, side * (w - 1.0), side * w, [1.0, 0.6, yP + 4.5, 0.7]); // wing cabs
  }

  // Standard compass platform on the lounge roof (raised, railed) [D].
  {
    const xc = e.compassPlatform.x, lounge = (e.houses as readonly House[]).find((h) => h.name === 'lounge');
    const y0 = yBoat + (lounge ? lounge.height : 0);
    B.begin('Compass platform');
    B.box('white', xc - 1.2, xc + 1.2, y0, y0 + 2.2, -1.2, 1.2);
    B.cylinder('brass', xc, 0, y0 + 2.2, y0 + 3.1, 0.35, 0.3, 10);
  }

  // Centre-anchor crane on the forecastle head: a post and a raked jib [Photos].
  {
    const xa = L - 6, ya = e.deck.B + s(xa);
    B.begin('Anchor crane');
    B.cylinder('white', xa, 0, ya, ya + 3.2, 0.35, 0.3, 10);
    const jib = new THREE.CylinderGeometry(0.12, 0.18, 7, 6).translate(0, 3.5, 0);
    jib.rotateZ(-1.05);
    jib.translate(xa, ya + 2.6, 0);
    B.add('white', jib);
    B.end();
  }

  // ---------- Funnels (elliptical, raked; black tops; 4th a dummy with no smoke) ----------
  const f = e.funnel;
  const rake = f.rakeDeg * D2R;
  const funnelBase = yBoat;
  // Rings every 0.6 m or so: a funnel is dented and folded when it is hit (render/FunnelShape.ts).
  const funnelGeo = (y0: number, y1: number, open: boolean) => {
    const g = new THREE.CylinderGeometry(1, 1, y1 - y0, 40, Math.ceil((y1 - y0) / 0.6), open);
    g.translate(0, (y0 + y1) / 2, 0);
    return g;
  };
  const tops: { x: number; y: number }[] = [];
  // Each funnel is built on its own (its own meshes, its own guy wires and whistles) so that it can
  // come down on its own when it is torn off (render/FunnelFall.ts); only the casing stays on the deck.
  const FB = f.xs.map((_, i) => { const b = new GeoBuilder(); b.begin(`Funnel No. ${i + 1}`); return b; });
  const funnelRig: number[][] = f.xs.map(() => []);
  f.xs.forEach((fx, fi) => {
    const H = f.top - funnelBase;
    const B2 = FB[fi];
    const m = new THREE.Matrix4().makeTranslation(fx, funnelBase, 0)
      .multiply(new THREE.Matrix4().makeShear(0, 0, -Math.tan(rake), 0, 0, 0)) // rake aft without tilting the base
      .multiply(new THREE.Matrix4().makeScale(f.a, 1, f.b));
    B2.add('funnelBuff', funnelGeo(0, H - f.blackTop, false), undefined, m);
    B2.add('black', funnelGeo(H - f.blackTop, H, true), undefined, m);
    // Inside of the black top, visible from above.
    const inner = funnelGeo(H - 2.5, H, true);
    inner.scale(0.97, 1, 0.97);
    const ip = inner.attributes.normal.array as Float32Array;
    for (let i = 0; i < ip.length; i++) ip[i] = -ip[i];
    const idx = inner.index!.array as Uint16Array | Uint32Array;
    for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; }
    B2.add('black', inner, undefined, m);
    // Soot-dark cap inside so the funnel doesn't look hollow from above.
    const cap = new THREE.CircleGeometry(1, 32).rotateX(-Math.PI / 2).translate(0, H - 2.5, 0);
    B2.add('black', cap, undefined, m);
    // Funnel casing at the base.
    B.box('white', fx - f.a - 1.2, fx + f.a + 1.2, funnelBase, funnelBase + 1.0, -f.b - 1.0, f.b + 1.0);
    // Steam pipes up the after face.
    for (const z of [-1.1, 0, 1.1]) {
      const x0p = fx - f.a * 0.92 - 0.25;
      const gp = new THREE.CylinderGeometry(0.18, 0.18, H - 1.0, 6, Math.ceil(H / 0.6));
      gp.translate(0, (H - 1.0) / 2, 0);
      const mp = new THREE.Matrix4().makeTranslation(x0p, funnelBase, z).multiply(new THREE.Matrix4().makeShear(0, 0, -Math.tan(rake), 0, 0, 0));
      B2.add('funnelBuff', gp, undefined, mp);
    }
    // Up the forward face (Brady elevation): a steam pipe and an iron ladder, both from the casing to just
    // under the black top.
    {
      const hTop = H - f.blackTop - 0.3, xf = fx + f.a + 0.22;
      const shear = new THREE.Matrix4().makeShear(0, 0, -Math.tan(rake), 0, 0, 0);
      const pipe = new THREE.CylinderGeometry(0.2, 0.2, hTop - 1.0, 6, Math.ceil(hTop / 0.6)).translate(0, (hTop + 1.0) / 2, 0);
      B2.add('funnelBuff', pipe, undefined, new THREE.Matrix4().makeTranslation(xf, funnelBase, -0.9).multiply(shear));
      // The ladder stands out from the face fore-and-aft, so its rungs show in the side elevation.
      const ladder = (g: THREE.BufferGeometry) => B2.add('white', g, undefined, new THREE.Matrix4().makeTranslation(xf, funnelBase, 0.4).multiply(shear));
      for (const dx of [0.1, 0.6]) ladder(new THREE.BoxGeometry(0.08, hTop - 1.0, 0.08).translate(dx, (hTop + 1.0) / 2, 0));
      for (let y = 1.3; y < hTop; y += 0.4) ladder(new THREE.BoxGeometry(0.5, 0.05, 0.05).translate(0.35, y, 0));
    }
    tops.push({ x: fx - Math.tan(rake) * H, y: f.top });
  });

  // ---------- Masts (raked like the funnels) ----------
  // The masts, like the funnels, are built on their own so they can be shot or cut down.
  const MB = ['Foremast', 'Mainmast'].map((n) => { const b = new GeoBuilder(); b.begin(n); return b; });
  const mastRig: number[][] = [[], []];
  const aerialRig: number[] = [];
  const mastAt = (MBk: GeoBuilder, mx: number, top: number, r0: number, r1: number) => {
    const y0 = prof.deckY(mx);
    const g = new THREE.CylinderGeometry(r1, r0, top - y0, 10);
    g.translate(0, (top - y0) / 2, 0);
    const m = new THREE.Matrix4().makeTranslation(mx, y0, 0).multiply(new THREE.Matrix4().makeShear(0, 0, -Math.tan(e.masts.rakeDeg * D2R), 0, 0, 0));
    MBk.add('varnish', g, undefined, m);
    return (y: number) => mx - Math.tan(e.masts.rakeDeg * D2R) * (y - y0);
  };
  const foreX = mastAt(MB[0], e.masts.fore.x, e.masts.fore.top, 0.5, 0.2);
  const mainX = mastAt(MB[1], e.masts.main.x, e.masts.main.top, 0.45, 0.2);

  // ---------- Rigging: one line batch (funnel guys, shrouds, stays, wireless aerial) ----------
  const rig: number[] = [];
  const line = (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => rig.push(ax, ay, az, bx, by, bz);
  {
    // Funnel guy wires: three each side from the band below the black top to the boat-deck edge.
    const H = f.top - funnelBase;
    f.xs.forEach((fx, fi) => {
      const yA = funnelBase + H * 0.72;
      const xA = fx - Math.tan(rake) * (yA - funnelBase);
      for (const side of [1, -1]) {
        for (const dx of [-9, -1.5, 7]) {
          const xb = fx + dx, zb = side * (prof.hb(xb, e.deck.A) - 0.3);
          funnelRig[fi].push(xA + Math.sign(dx) * f.a * 0.6, yA, side * f.b * 0.8, xb, boatY(xb) + 0.2, zb);
        }
      }
    });
    // Foremast: shrouds to the forecastle sides, forestay to the stem head.
    const fy0 = prof.deckY(e.masts.fore.x), fyS = fy0 + (e.masts.fore.top - fy0) * 0.55;
    for (const side of [1, -1]) for (const dx of [-4, -1, 2]) {
      const xb = e.masts.fore.x + dx;
      mastRig[0].push(foreX(fyS), fyS, 0, xb, prof.deckY(xb) + 1.0, side * (prof.hb(xb, e.deck.B) - 0.2));
    }
    mastRig[0].push(foreX(e.masts.fore.top - 6), e.masts.fore.top - 6, 0, L - 0.5, e.deck.B + s(L) + 1.2, 0);
    // Mainmast: shrouds to the after well / poop sides, backstay to the stern.
    const my0 = prof.deckY(e.masts.main.x), myS = my0 + (e.masts.main.top - my0) * 0.55;
    for (const side of [1, -1]) for (const dx of [-5, -2, 1]) {
      const xb = e.masts.main.x + dx;
      mastRig[1].push(mainX(myS), myS, 0, xb, prof.deckY(xb) + 1.0, side * (prof.hb(xb, e.deck.B) - 0.2));
    }
    mastRig[1].push(mainX(e.masts.main.top - 6), e.masts.main.top - 6, 0, xStern + 1.5, e.deck.B + s(xStern) + 1.2, 0);
    // Wireless aerial: four wires between the mast heads on 30 ft spreaders, lead-in to the Marconi room.
    const ya = e.masts.main.top - 3, yb = e.masts.fore.top - 3;
    for (const z of [-4.2, -1.4, 1.4, 4.2]) aerialRig.push(mainX(ya), ya, z, foreX(yb), yb, z);
    mastRig[0].push(foreX(yb), yb, -4.6, foreX(yb), yb, 4.6);
    mastRig[1].push(mainX(ya), ya, -4.6, mainX(ya), ya, 4.6);
    const leadX = e.houses[0].x0 - 2;
    aerialRig.push(leadX + 25, (ya + yb) / 2 + 2, 0, leadX, boatY(leadX) + 2.9, 0);
  }

  // Boat-deck edge railing, forward to the after end of the bridge's wing cabs.
  railRun(e.boatDeck.xAft, e.boatDeck.xFwd - e.bridge.cab.back, () => yBoat, 1.0, 8, 0.2);
  {
    // Crow's nest: a small round cage on the foremast.
    const y = e.masts.fore.crowsNest;
    const g = new THREE.CylinderGeometry(0.85, 0.85, 1.2, 12, 1, true).translate(foreX(y), y + 0.6, 0);
    MB[0].add('white', g);
    MB[0].add('white', new THREE.CircleGeometry(0.85, 12).rotateX(-Math.PI / 2).translate(foreX(y), y, 0));
  }

  // ---------- Lifeboats in Welin davits ----------
  // 14 × 30 ft lifeboats and 2 × 25 ft emergency cutters [P]: white hulls, varnished gunwales, canvas
  // covers on a ridge pole, on chocks just inboard of their davits.
  const boat = lifeboatParts(9.14, 2.77, 1.22);           // 30 ft × 9 ft 1 in × 4 ft [P]
  const cutter = lifeboatParts(7.62, 2.13, 0.91);         // 25 ft cutter [P]
  for (const lb of e.lifeboats) {
    const parts = lb.cutter ? cutter : boat;
    for (const side of [1, -1]) {
      const z = side * (prof.hb(lb.x, e.deck.A) - 1.6) + (lb.cutter ? side * 1.4 : 0);
      // Swung out, the cutters' keels just clear the deck edge (Brady's forward elevation, fitted in the designer).
      const y = yBoat + (lb.cutter ? 1.1 : 1.55);
      const m = new THREE.Matrix4().makeTranslation(lb.x, y, z);
      B.begin(lb.cutter ? 'Emergency cutter' : 'Lifeboat');
      B.add('whitePlain', parts.hull.clone(), undefined, m);
      B.add('varnish', parts.gunwale.clone(), undefined, m);
      B.add('canvas', parts.cover.clone(), undefined, m);
      // Keel chocks on the deck.
      if (!lb.cutter) for (const dx of [-2.6, 2.6]) B.box('ironwork', lb.x + dx - 0.15, lb.x + dx + 0.15, yBoat, y - 1.15, z - 0.5, z + 0.5);
      // Welin double-acting quadrant davits (boat-deck photographs): at the deck edge a cast frame
      // carrying a toothed quadrant, worked by a crank through a worm; a straight tapering arm stands on
      // the quadrant, leaning inboard in the stowed position so its head is over the boat, the falls
      // running down to the boat's lifting hooks.
      const half = lb.cutter ? 3.0 : 3.8;
      const zp = side * (prof.hb(lb.x, e.deck.A) - 0.45);                 // pivot near the deck edge
      for (const dx of [-half, half]) {
        const xd = lb.x + dx, yp = yBoat + 0.62;
        B.begin('Davit');
        B.box('machinery', xd - 0.22, xd + 0.22, yBoat, yp - 0.05, zp - side * 0.75 - 0.22, zp + 0.25);   // frame
        B.box('machinery', xd - 0.32, xd + 0.32, yBoat, yBoat + 0.12, zp - side * 0.95, zp + side * 0.35); // foot plate
        const quad = new THREE.CylinderGeometry(0.78, 0.78, 0.07, 10, 1, false, side > 0 ? Math.PI : Math.PI * 1.5, Math.PI / 2)
          .rotateZ(Math.PI / 2).translate(xd, yp, zp);
        B.add('machinery', quad);
        B.cylinder('machinery', xd + 0.3, zp - side * 0.5, yp - 0.35, yp - 0.25, 0.09);              // crank boss
        // Arm: from the pivot to the head over the boat.
        const head = new THREE.Vector3(xd, yBoat + (lb.cutter ? 3.8 : 4.35), z + side * 0.15);
        const foot = new THREE.Vector3(xd, yp, zp);
        const len = head.distanceTo(foot);
        const arm = new THREE.CylinderGeometry(0.085, 0.15, len, 8);
        arm.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), head.clone().sub(foot).normalize()));
        arm.translate((foot.x + head.x) / 2, (foot.y + head.y) / 2, (foot.z + head.z) / 2);
        B.add('whitePlain', arm);
        // Head: a short outboard-curving tip with the sheave block; falls down to the boat.
        const tip = new THREE.Vector3(xd, head.y + 0.25, head.z + side * 0.45);
        B.add('whitePlain', new THREE.TubeGeometry(new THREE.CatmullRomCurve3([head, new THREE.Vector3(xd, head.y + 0.2, head.z + side * 0.2), tip]), 4, 0.085, 6, false));
        B.box('ironwork', xd - 0.12, xd + 0.12, tip.y - 0.45, tip.y - 0.12, tip.z - 0.1, tip.z + 0.1);
        const yHook = y + 0.15;
        line(xd - 0.05, tip.y - 0.45, tip.z, xd - 0.05, yHook, z);
        line(xd + 0.05, tip.y - 0.45, tip.z, xd + 0.05, yHook, z);
      }
    }
  }
  // Engelhardt collapsibles: C and D on deck inboard of the cutters, A and B on the officers' house roof [P].
  {
    const cl = (x: number, y: number, z: number) => {
      B.begin('Collapsible boat');
      B.box('whitePlain', x - 4.18, x + 4.18, y, y + 0.42, z - 1.22, z + 1.22);
      B.box('canvas', x - 4.0, x + 4.0, y + 0.42, y + 0.47, z - 1.1, z + 1.1);
    };
    const cut = e.lifeboats.find((b) => b.cutter);
    if (cut) for (const side of [1, -1]) cl(cut.x, yBoat + 0.05, side * (prof.hb(cut.x, e.deck.A) - 4.6));
    const off = (e.houses as readonly House[]).find((h) => h.name === 'officers');
    if (off) for (const side of [1, -1]) cl(off.x0 + 3.5, yBoat + off.height + 0.02, side * 5.2);
  }

  B.end();

  // ---------- Ventilator cowls: a vertical trunk, a 90° bend and a bell mouth (white outside, black throat) ----------
  // (A cowl that comes up inside a deckhouse stands on its roof.)
  const roofAt = (x: number, z: number) => Math.max(0, ...(e.houses as readonly House[])
    .filter((h) => x > h.x0 && x < h.x1 && Math.abs(z - h.zOff) < h.halfWidth).map((h) => h.height));
  for (const v of e.vents) {
    const y0 = v.deck === 'boat' ? yBoat + roofAt(v.x, v.z) : prof.deckY(v.x);
    const dir = v.facing === 'fwd' ? 1 : -1;
    for (const side of [1, -1]) {
      const z = side * v.z;
      B.begin('Ventilator');
      const yTop = y0 + v.h;
      B.cylinder('white', v.x, z, y0, yTop, v.r, v.r, 12);
      const R = v.r * 1.3; // bend radius
      const bend = new THREE.TorusGeometry(R, v.r, 8, 10, Math.PI / 2);
      // Torus arc starts at (R,0) going to (0,R) in its XY plane; place it so it rises then turns toward `dir`.
      bend.translate(-R, 0, 0);
      if (dir > 0) bend.rotateY(Math.PI); // as built it turns toward −x (rotate, not mirror, to keep the winding)
      bend.translate(v.x, yTop, z);
      B.add('white', bend);
      const mouth = new THREE.CylinderGeometry(v.r * 1.55, v.r, v.r * 0.9, 14, 1, true);
      mouth.rotateZ(-dir * Math.PI / 2);
      mouth.translate(v.x + dir * (R + v.r * 0.45), yTop + R, z);
      B.add('whitePlain', mouth);
      B.add('black', new THREE.CircleGeometry(v.r * 1.0, 12).rotateY(dir * Math.PI / 2).translate(v.x + dir * R, yTop + R, z));
    }
  }

  B.lift = null;
  // ---------- Cargo cranes (well decks), anchor gear, capstans ----------
  // Stothert & Pitt electric cranes: a round pedestal (buff foot), the slewing house with its rounded
  // head turned toward the stowed jib, and the lattice jib (two chords, zigzag bracing) lying on a
  // crutch post or, for the poop pair, on a trestle on the centreline where the two meet.
  {
    /** A bar from a to b (ship frame), square section t. */
    const bar = (key: string, a: number[], b: number[], t: number) => {
      const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]), len = d.length();
      const g = new THREE.BoxGeometry(len, t, t);
      g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), d.normalize()));
      B.add(key, g.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2));
    };
    for (const c of e.cranes) {
      const y0 = prof.deckY(c.x);
      const yPed = c.tall ? e.deck.B + s(c.x) + 0.3 : y0 + 1.6;    // top of the pedestal
      const trestle = Math.abs(c.tip[1]) < 1;
      for (const side of [1, -1]) {
        const z = side * c.z, tx = c.tip[0], tz = side * c.tip[1];
        const yaw = Math.atan2(-(tz - z), tx - c.x);                  // house turned toward the jib
        const ux = Math.cos(yaw), uz = -Math.sin(yaw);
        B.begin('Cargo crane');
        B.cylinder('buff', c.x, z, y0, y0 + 1.0, 1.45, 1.45, 24);
        B.cylinder('white', c.x, z, y0 + 1.0, yPed, 1.4, 1.4, 24);
        B.cylinder('white', c.x, z, yPed - 0.08, yPed, 1.5, 1.5, 24);  // cap ring
        // Slewing house: 1.8 long (toward the jib), 1.25 wide, 1.9 tall, rounded over the top.
        const hx = c.x - ux * 0.3, hz = z - uz * 0.3, yH = yPed + 1.9;
        B.add('white', new THREE.BoxGeometry(1.8, 1.9, 1.25).rotateY(yaw).translate(hx, yPed + 0.95, hz));
        B.add('white', new THREE.CylinderGeometry(0.625, 0.625, 1.8, 14, 1, false, 0, Math.PI).rotateZ(Math.PI / 2).rotateY(yaw).translate(hx, yH, hz));
        B.add('glassDark', new THREE.BoxGeometry(0.06, 0.5, 0.7).translate(0.91, 0.35, 0).rotateY(yaw).translate(hx, yPed + 0.95, hz));   // driver's window
        // Jib: foot pinned low on the front of the house, lying down to its rest.
        const yFoot = yPed + 0.9, foot = [c.x + ux * 0.65, yFoot, z + uz * 0.65];
        const yTip = trestle ? yFoot : Math.max(y0 + 2.4, yFoot - 1.2);
        const tip = [tx, yTip, tz];
        const nz = [-uz, 0, ux], dY = 0.62;                             // across the jib; chord spacing
        const off = (p: number[], k: number, dy: number) => [p[0] + nz[0] * k, p[1] + dy, p[2] + nz[2] * k];
        for (const k of [-0.26, 0.26]) {
          bar('white', off(foot, k, 0), off(tip, k, 0), 0.13);               // lower chords
          bar('white', off(foot, k, dY), off(tip, k, dY * 0.35), 0.13);      // upper chords, tapering to the head
          const n = Math.max(4, Math.round(Math.hypot(tx - foot[0], tz - foot[2]) / 0.9));
          for (let i = 0; i < n; i++) {
            const t0 = i / n, t1 = (i + 1) / n, lerp = (t: number) => [foot[0] + (tx - foot[0]) * t, yFoot + (yTip - yFoot) * t, foot[2] + (tz - foot[2]) * t];
            const h = (t: number) => dY * (1 - 0.65 * t);
            bar('white', off(lerp(t0), k, i % 2 ? h(t0) : 0), off(lerp(t1), k, i % 2 ? 0 : h(t1)), 0.07);   // zigzag
          }
        }
        B.cylinder('ironwork', tx, tz, yTip - 0.05, yTip + 0.35, 0.22, 0.22, 10);     // jib-head sheave
        // Rest: a crutch post from the deck (the poop pair share a trestle, built once below).
        if (!trestle) {
          const yd = prof.deckY(tx);
          B.box('white', tx - 0.09, tx + 0.09, yd, yTip - 0.07, tz - 0.09, tz + 0.09);
          B.box('white', tx - 0.25, tx + 0.25, yTip - 0.12, yTip - 0.06, tz - 0.4, tz + 0.4);
          B.box('ironwork', tx - 0.3, tx + 0.3, yd, yd + 0.05, tz - 0.3, tz + 0.3);
        }
      }
      if (trestle) {
        const yT = yPed + 0.9 - 0.07, xc = c.x;
        B.begin('Crane trestle');
        for (const dx of [-0.5, 0.5]) for (const dz of [-0.6, 0.6]) bar('white', [xc + dx * 1.6, y0, dz * 1.8], [xc + dx, yT, dz], 0.1);
        B.box('white', xc - 0.65, xc + 0.65, yT - 0.12, yT, -0.75, 0.75);
      }
    }
    B.end();
  }

  // ---------- Deck fittings: hatches, bollards, anchor gear, whistles, navigation lights ----------
  {
    // Cargo hatches: black coamings with tarred tarpaulins (No. 1 forecastle, No. 2 forward well,
    // No. 5 after well, No. 6 poop) [P layout; E sizes].
    const hatch = (x: number, lx: number, lz: number) => {
      B.begin('Cargo hatch');
      const y0 = prof.deckY(x);
      B.box('ironwork', x - lx / 2, x + lx / 2, y0, y0 + 0.75, -lz / 2, lz / 2);
      const top = new THREE.BoxGeometry(lx - 0.1, 0.12, lz - 0.1).translate(x, y0 + 0.81, 0);
      B.add('tarp', top);
      // Battens along the sides.
      for (const zz of [-lz / 2, lz / 2]) B.box('ironwork', x - lx / 2, x + lx / 2, y0 + 0.55, y0 + 0.65, zz - 0.06, zz + 0.06);
    };
    hatch(L - 24, 5.5, 5.2);
    hatch((e.forecastle.xAft + e.bridgeDeck.xFwd) / 2, 6, 5.5);
    // Cargo winches in the forward well, a pair each side of No. 2 hatch (black, reference render).
    {
      const xh = (e.forecastle.xAft + e.bridgeDeck.xFwd) / 2;
      for (const x of [xh - 4.6, xh + 4.6]) for (const side of [1, -1]) {
        const z = side * 3.2, y0 = prof.deckY(x);
        B.begin('Cargo winch');
        B.box('machinery', x - 0.7, x + 0.7, y0, y0 + 0.35, z - 1.1, z + 1.1);
        B.add('machinery', new THREE.CylinderGeometry(0.42, 0.42, 1.2, 16).rotateX(Math.PI / 2).translate(x, y0 + 0.85, z));
        for (const dz of [-0.75, 0.75]) B.add('machinery', new THREE.CylinderGeometry(0.62, 0.62, 0.08, 18).rotateX(Math.PI / 2).translate(x, y0 + 0.85, z + dz));
        for (const dz of [-1.3, 1.3]) B.add('ironwork', new THREE.CylinderGeometry(0.22, 0.3, 0.45, 12).rotateX(Math.PI / 2).translate(x, y0 + 0.85, z + dz));
        B.box('machinery', x - 0.45, x + 0.45, y0 + 0.35, y0 + 1.15, z - 1.05, z - 0.95);
        B.box('machinery', x - 0.45, x + 0.45, y0 + 0.35, y0 + 1.15, z + 0.95, z + 1.05);
      }
    }
    // After well: two hatches with light board covers on white coamings (deck plan, model photographs).
    for (const [xa, xb, hw] of e.afterHatches) {
      B.begin('Cargo hatch');
      const x = (xa + xb) / 2, y0 = prof.deckY(x);
      B.box('white', xa, xb, y0, y0 + 0.7, -hw, hw);
      B.box('roof', xa + 0.05, xb - 0.05, y0 + 0.7, y0 + 0.8, -hw + 0.05, hw - 0.05);
      for (let k = 1; k < 4; k++) B.box('ironwork', xa + ((xb - xa) * k) / 4 - 0.04, xa + ((xb - xa) * k) / 4 + 0.04, y0 + 0.8, y0 + 0.83, -hw + 0.05, hw - 0.05);
    }
    // Steam winch on the centreline in the well between the hatches.
    {
      const x = (e.afterHatches[0][1] + e.afterHatches[1][0]) / 2 + 0.6, y0 = prof.deckY(x);
      B.begin('Cargo winch');
      B.box('machinery', x - 1.2, x + 1.2, y0, y0 + 0.35, -0.7, 0.7);
      B.add('machinery', new THREE.CylinderGeometry(0.4, 0.4, 1.2, 16).rotateX(Math.PI / 2).translate(x, y0 + 0.8, 0));
    }
    // Mooring bollards in pairs along both sides of the forecastle, wells and poop.
    const bollards = (x: number) => {
      const y0 = prof.deckY(x);
      for (const side of [1, -1]) {
        const z = side * (prof.hb(x, y0) - 1.0);
        B.begin('Bollards');
        B.box('ironwork', x - 0.6, x + 0.6, y0, y0 + 0.06, z - 0.3, z + 0.3);
        for (const dx of [-0.35, 0.35]) B.cylinder('ironwork', x + dx, z, y0, y0 + 0.6, 0.19, 0.17, 10);
      }
    };
    for (const x of [L - 8, L - 17, L - 33, (e.forecastle.xAft + e.bridgeDeck.xFwd) / 2 + 4, e.poop.xFwd + 6, e.poop.xFwd - 4, e.poop.xFwd - 16, xStern + 4]) bollards(x);
    // Anchor gear on the forecastle head: windlass and its gypsies, capstans, three cables to the
    // deck pipes (two bower anchors and the centre anchor) [Photos].
    const yf = e.deck.B + s(L - 17);
    B.begin('Windlass');
    B.box('machinery', L - 17.5, L - 15.5, yf, yf + 0.9, -2.4, 2.4);
    for (const [z, xp] of [[-1.7, L - 9.5], [0, L - 4.5], [1.7, L - 9.5]]) {
      // Cable from the gypsy to its deck pipe, well inside the rails, following the rise of the deck.
      const yp = e.deck.B + s(xp), len = xp - (L - 15.5);
      B.cylinder('machinery', L - 16.5, z, yf + 0.2, yf + 1.1, 0.55, 0.55, 12);
      B.add('ironwork', new THREE.BoxGeometry(Math.hypot(len, yp - yf), 0.12, 0.3).rotateZ(Math.atan2(yp - yf, len)).translate(xp - len / 2, (yp + yf) / 2 + 0.06, z));
      B.cylinder('ironwork', xp, z, yp - 0.05, yp + 0.25, 0.4, 0.45, 12);   // deck pipe
    }
    B.end();
    // Bower anchors, housed: the shank up the hawse pipe, the head and flukes lying against the plating.
    for (const hp of e.hawse) for (const side of [1, -1]) {
      const h = (x: number, y: number) => prof.hb(x, y), d = 0.5;
      const zAx = new THREE.Vector3(-(h(hp.x + d, hp.y) - h(hp.x - d, hp.y)) / (2 * d), -(h(hp.x, hp.y) - h(hp.x, hp.y - d)) / d, 1).normalize();
      const xAx = new THREE.Vector3(1, 0, 0).addScaledVector(zAx, -zAx.x).normalize(), yAx = new THREE.Vector3().crossVectors(zAx, xAx);
      const M = new THREE.Matrix4().makeBasis(xAx, yAx, zAx).setPosition(hp.x, hp.y, h(hp.x, hp.y));
      B.begin('Bower anchor');
      const put = (key: string, g: THREE.BufferGeometry) => {
        g.applyMatrix4(M);
        if (side < 0) {
          // Port: the mirror image, with its faces turned back the right way round.
          const m = (g.index ? g.toNonIndexed() : g), p = m.attributes.position.array as Float32Array;
          for (let i = 0; i < p.length; i += 9) for (let c = 0; c < 3; c++) { const t = p[i + 3 + c]; p[i + 3 + c] = p[i + 6 + c]; p[i + 6 + c] = t; }
          for (let i = 2; i < p.length; i += 3) p[i] = -p[i];
          m.deleteAttribute('normal');
          m.computeVertexNormals();
          g = m;
        }
        B.add(key, g);
      };
      put('ironwork', new THREE.TorusGeometry(1, 0.15, 8, 28).scale(hp.rx * 1.12, hp.ry * 1.18, 1.1));        // bolster round the pipe
      put('ironwork', new THREE.CylinderGeometry(0.2, 0.26, 1.1, 10).rotateX(0.95).translate(0, -0.25, 0.1));  // shank
      put('anchor', new THREE.CylinderGeometry(0.34, 0.34, 2.1, 12).rotateZ(Math.PI / 2).translate(0, -0.62, 0.36));   // head
      put('anchor', new THREE.BoxGeometry(0.9, 0.7, 0.5).translate(0, -0.66, 0.36));
      for (const f of [-1, 1]) {
        const fl = new THREE.CylinderGeometry(0.05, 0.42, 1.75, 4).rotateY(Math.PI / 4).scale(1, 1, 0.42).translate(f * 0.74, 0.3, 0.34);   // flukes
        put('anchor', fl);
      }
      B.end();
    }
    // Stem bar up the cutwater, with the hawse for the centre anchor at its head.
    {
      const yLo = 8.5, yHi = e.deck.B + s(L), yPaint = prof.blackTopY(L), N = 26;
      B.begin('Stem bar');
      const bar = (key: string, a: number, b: number, n: number) => {
        for (let i = 0; i < n; i++) {
          const y0 = a + ((b - a) * i) / n, y1 = a + ((b - a) * (i + 1)) / n, x0 = tip(y0, false), x1 = tip(y1, false);
          const g = new THREE.CylinderGeometry(0.16, 0.16, Math.hypot(x1 - x0, y1 - y0) + 0.02, 10, 1, i + 1 < n).rotateZ(-Math.atan2(x1 - x0, y1 - y0));
          B.add(key, g.translate((x0 + x1) / 2 - 0.02, (y0 + y1) / 2, 0));
        }
      };
      bar('antifouling', yLo, e.livery.bootTop, 4);
      bar('black', e.livery.bootTop, yPaint - e.livery.giltWidth, N);
      bar('gilt', yPaint - e.livery.giltWidth, yPaint, 1);
      bar('whitePlain', yPaint, yHi, 4);
      const ya = yPaint - 1.35, xa = tip(ya, false);
      B.begin('Centre anchor hawse');
      // Flush with the cutwater: a lipped ring let into the stem bar, nothing standing proud of the line.
      B.add('ironwork', new THREE.TorusGeometry(0.22, 0.06, 8, 22).rotateY(Math.PI / 2).scale(1, 1.25, 0.9).translate(xa + 0.1, ya, 0));
      B.add('black', new THREE.CircleGeometry(0.21, 20).rotateY(Math.PI / 2).scale(1, 1.25, 0.9).translate(xa + 0.12, ya, 0));
      B.end();
    }
    for (const z of [-4.2, 4.2]) {
      B.begin('Capstan');
      B.cylinder('machinery', L - 20, z, yf, yf + 0.55, 0.6, 0.6, 12);
      B.cylinder('machinery', L - 20, z, yf + 0.55, yf + 0.95, 0.45, 0.5, 12);
    }
    B.end();
    // Steam whistles on the forward face of funnels 1–3 (the fourth was a dummy) [P].
    // The after decks as they were used (Brady's stern elevation, Ristović's reconstruction, the deck
    // plan): ladders between the levels, capstans and benches on the poop, mushroom ventilators.
    {
      /** A steep ship's ladder from (x0, y0) up to (x1, y1) at z: two stringers and treads. */
      const ladder = (x0: number, y0: number, x1: number, y1: number, z: number, w = 1.0) => {
        const len = Math.hypot(x1 - x0, y1 - y0), ang = Math.atan2(y1 - y0, x1 - x0);
        B.begin('Ladder');
        for (const dz of [-w / 2, w / 2]) {
          B.add('varnish', new THREE.BoxGeometry(len, 0.22, 0.06).rotateZ(ang).translate((x0 + x1) / 2, (y0 + y1) / 2 + 0.11, z + dz));
          B.add('whitePlain', new THREE.BoxGeometry(len, 0.04, 0.04).rotateZ(ang).translate((x0 + x1) / 2, (y0 + y1) / 2 + 0.95, z + dz));   // handrail
        }
        const n = Math.max(3, Math.round((y1 - y0) / 0.23));
        for (let i = 1; i < n; i++) {
          const t = i / n;
          B.box('varnish', x0 + (x1 - x0) * t - 0.13, x0 + (x1 - x0) * t + 0.13, y0 + (y1 - y0) * t, y0 + (y1 - y0) * t + 0.04, z - w / 2, z + w / 2);
        }
      };
      const xp = e.poop.xFwd, yW = e.deck.C + s(xp + 2), yP = e.deck.B + s(xp);
      // Poop front: a ladder each side from the after well up to the poop.
      for (const side of [1, -1]) ladder(xp + 3.0, yW, xp + 0.05, yP, side * (prof.hb(xp, yP) - 2.2));
      // House end: a ladder each side from the after well up to the open B-deck promenade.
      const xh = e.bridgeDeck.xAft, yB = e.deck.B + s(xh);
      for (const side of [1, -1]) ladder(xh - 3.0, e.deck.C + s(xh - 3), xh + 0.05, yB, side * (prof.hb(xh, yB) - e.bridgeDeck.aftProm.width / 2));
      // Up to the docking bridge from the poop, from aft (Brady's stern elevation).
      {
        const xd = e.dockingBridge.x, yPd = e.deck.B + s(xd);
        ladder(xd - 3.4, e.deck.B + s(xd - 3.4), xd - 0.6, yPd + 3.4, 4.4, 0.8);
      }
      // Capstans on the poop: a pair at the after end and a pair abreast the docking bridge.
      for (const [x, z] of [[-2.0, 4.4], [-2.0, -4.4], [6.7, 6.3], [6.7, -6.3]]) {
        const y0 = prof.deckY(x);
        B.begin('Capstan');
        B.cylinder('ironwork', x, z, y0, y0 + 0.12, 0.95, 0.95, 18);
        B.cylinder('ironwork', x, z, y0 + 0.12, y0 + 0.75, 0.55, 0.62, 16);
        B.cylinder('brass', x, z, y0 + 0.75, y0 + 0.9, 0.62, 0.62, 16);
      }
      // Teak benches along the poop, facing inboard.
      const bench = (x: number, z: number, len = 2.4, side = Math.sign(z)) => {
        const y0 = prof.deckY(x);
        B.begin('Bench');
        B.box('varnish', x - len / 2, x + len / 2, y0 + 0.42, y0 + 0.48, z - 0.25, z + 0.25);
        B.box('varnish', x - len / 2, x + len / 2, y0 + 0.5, y0 + 0.9, z + side * 0.25, z + side * 0.3);
        for (const dx of [-len / 2 + 0.1, len / 2 - 0.1]) B.box('ironwork', dx + x - 0.03, dx + x + 0.03, y0, y0 + 0.5, z - 0.25, z + 0.25);
      };
      // Deck plan: a long bench each side abaft the cranes, and two back to back on the centreline.
      for (const side of [1, -1]) bench(12.4, side * 4.2, 4.0);
      for (const x of [11.0, 16.0]) for (const side of [1, -1]) bench(x, side * 0.3, 3.0, -side);
      // Mushroom-top ventilators on the poop and in the after well.
      for (const [x, z] of [[9.2, 4.6], [9.2, -4.6], [8.0, 0], [13.6, 0], [22.6, 2.4], [22.6, -2.4], [28.6, 0]]) {
        const y0 = prof.deckY(x);
        B.begin('Ventilator');
        B.cylinder('white', x, z, y0, y0 + 0.9, 0.22, 0.22, 10);
        B.add('white', new THREE.SphereGeometry(0.45, 14, 6, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.55, 1).translate(x, y0 + 0.9, z));
        B.cylinder('white', x, z, y0 + 0.86, y0 + 0.9, 0.45, 0.45, 14);
      }
    }
    const Hf = f.top - funnelBase;
    f.xs.slice(0, 3).forEach((fx, fi) => {
      const B = FB[fi];
      const yw = funnelBase + Hf - f.blackTop - 1.2;
      const xw = fx + f.a + 0.25 - Math.tan(rake) * (yw - funnelBase);
      B.cylinder('brass', xw, -0.45, yw, yw + 1.25, 0.21, 0.21, 10);
      B.cylinder('brass', xw, 0.0, yw, yw + 1.0, 0.16, 0.16, 10);
      B.cylinder('brass', xw, 0.45, yw, yw + 0.8, 0.12, 0.12, 10);
      B.cylinder('brass', xw - 0.2, 0, yw - 3.0, yw, 0.1, 0.1, 6);
    });
    // Navigation lights: masthead light on the foremast, red (port) and green (starboard) sidelights
    // in screens at the bridge-wing ends, stern light on the docking bridge [Regs 1910].
    const ym = e.masts.fore.top - 24;
    MB[0].box('lampWhite', foreX(ym) + 0.45, foreX(ym) + 0.85, ym, ym + 0.55, -0.22, 0.22);
    // (The sidelights themselves are built with the wing cabs, above.)
    const ys = e.deck.B + s(e.dockingBridge.x) + 4.7;
    B.box('lampWhite', e.dockingBridge.x - 1.2, e.dockingBridge.x - 0.9, ys, ys + 0.45, -0.2, 0.2);
  }

  const materials: Record<string, THREE.Material> = {
    deck: mats.deck, white: mats.white, whiteShade: mats.whiteShade, whiteScreen: mats.whiteScreen, rail: mats.rail, paint: mats.paint, paintBoth: mats.paintBoth,
  };
  const castShadow = new Set(['white', 'whiteScreen', 'buff', 'funnelBuff', 'black', 'whitePlain', 'roof', 'canvas', 'machinery', 'ironwork', 'tarp', 'varnish']);
  const group = B.build(materials, { castShadow });
  group.name = 'exterior';
  const rigGeo = new THREE.BufferGeometry();
  rigGeo.setAttribute('position', new THREE.Float32BufferAttribute(rig, 3));
  const rigMat = new THREE.LineBasicNodeMaterial({ color: 0x2a2826, transparent: true, depthWrite: false });
  rigMat.positionNode = bentPosition();
  // A line is never thinner than a pixel, so wire is faded by the share of one it would cover: no cage round her from afar.
  const metresAPixel = positionView.z.negate().mul(2).div(cameraProjectionMatrix.element(1).y.mul(screenSize.y));
  rigMat.opacityNode = clamp(float(0.08).div(metresAPixel), 0.3, 0.92).mul(materialOpacity);
  const rigging = new THREE.LineSegments(rigGeo, rigMat);
  rigging.name = 'rigging';
  group.add(rigging);
  // The funnels, one group each in the ship's frame, with the base centre (the pivot it falls about)
  // and its height kept in userData.
  const funnels = FB.map((fb, fi) => {
    const g = fb.build(materials, { castShadow });
    g.name = `funnel${fi}`;
    const guys = new THREE.BufferGeometry();
    guys.setAttribute('position', new THREE.Float32BufferAttribute(funnelRig[fi], 3));
    const gl = new THREE.LineSegments(guys, rigMat);
    gl.name = 'guys';
    g.add(gl);
    g.userData = { kind: 'funnel', index: fi, label: `Funnel No. ${fi + 1}`, x: f.xs[fi], baseY: funnelBase, height: f.top - funnelBase, rake, radius: f.b, long: f.a, strength: 1 };
    group.add(g);
    return g;
  });
  const mastRake = e.masts.rakeDeg * D2R;
  const masts = MB.map((mb, mi) => {
    const g = mb.build(materials, { castShadow });
    const m = mi === 0 ? e.masts.fore : e.masts.main;
    g.name = mi === 0 ? 'foremast' : 'mainmast';
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(mastRig[mi], 3));
    const gl = new THREE.LineSegments(geo, rigMat);
    gl.name = 'guys';
    g.add(gl);
    const y0 = prof.deckY(m.x);
    // Masts are stayed by heavier shrouds than the funnels' guys: they hold on to a steeper angle.
    g.userData = { kind: 'mast', index: mi, label: mi === 0 ? 'Foremast' : 'Mainmast', x: m.x, baseY: y0, height: m.top - y0, rake: mastRake, radius: 0.5, strength: 1.35 };
    group.add(g);
    return g;
  });
  const aerialGeo = new THREE.BufferGeometry();
  aerialGeo.setAttribute('position', new THREE.Float32BufferAttribute(aerialRig, 3));
  const aerial = new THREE.LineSegments(aerialGeo, rigMat);
  aerial.name = 'aerial';
  group.add(aerial);
  return { group, profile: prof, funnelTops: tops, funnels, masts };
}

/**
 * A double-ended ship's lifeboat in its own frame (origin at the gunwale amidships, x along the boat):
 * a round-bilged hull whose sheer rises toward both ends, a varnished gunwale rail, and the canvas
 * cover laced over a ridge pole.
 */
function lifeboatParts(len: number, beam: number, depth: number) {
  const nx = 20, nr = 10;
  const sheer = (u: number) => 0.22 * depth * (2 * u - 1) ** 2;          // ends ≈ 1 ft higher
  const half = (u: number) => (beam / 2) * Math.pow(Math.max(0, 1 - (2 * u - 1) ** 2), 0.55);
  const draft = (u: number) => depth * (0.55 + 0.45 * Math.pow(Math.max(0, 1 - (2 * u - 1) ** 2), 0.35));
  const pt = (i: number, j: number): [number, number, number] => {
    const u = i / nx, a = (j / nr) * Math.PI;                             // 0 = starboard gunwale … π = port
    const w = half(u), d = draft(u);
    // Round bilge, fairly flat floor.
    const c = Math.cos(a), sn = Math.sin(a);
    return [(u - 0.5) * len, sheer(u) - d * Math.pow(sn, 0.6), w * Math.sign(c) * Math.pow(Math.abs(c), 0.8)];
  };
  const pos: number[] = [];
  for (let i = 0; i < nx; i++) for (let j = 0; j < nr; j++) {
    const a = pt(i, j), b = pt(i + 1, j), c = pt(i + 1, j + 1), d = pt(i, j + 1);
    pos.push(...a, ...b, ...c, ...a, ...c, ...d);
  }
  const hull = new THREE.BufferGeometry();
  hull.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  rounded(hull);
  const ring: THREE.Vector3[] = [];
  for (let i = 0; i <= nx; i++) ring.push(new THREE.Vector3((i / nx - 0.5) * len, sheer(i / nx) + 0.03, half(i / nx) + 0.02));
  for (let i = nx - 1; i > 0; i--) ring.push(new THREE.Vector3((i / nx - 0.5) * len, sheer(i / nx) + 0.03, -half(i / nx) - 0.02));
  const gunwale = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(ring, true), 64, 0.06, 5, true);
  // Cover: a shallow tent from gunwale to a ridge pole along the centreline.
  const cp: number[] = [];
  for (let i = 0; i < nx; i++) {
    const q = (k: number, side: number): [number, number, number] => {
      const u = k / nx, w = half(u), r = 0.3 * Math.pow(Math.max(0, 1 - (2 * u - 1) ** 2), 0.5);
      return side === 0 ? [(u - 0.5) * len, sheer(u) + r + 0.04, 0] : [(u - 0.5) * len, sheer(u) + 0.05, side * w];
    };
    for (const side of [1, -1]) {
      const a = q(i, side), b = q(i + 1, side), c = q(i + 1, 0), d = q(i, 0);
      cp.push(...a, ...b, ...c, ...a, ...c, ...d);
    }
  }
  const cover = new THREE.BufferGeometry();
  cover.setAttribute('position', new THREE.Float32BufferAttribute(cp, 3));
  rounded(cover);
  return { hull, gunwale, cover };
}

/** Lit as one curved skin: every corner takes the average lean of the faces that meet there. */
function rounded(g: THREE.BufferGeometry) {
  g.computeVertexNormals();
  const p = g.attributes.position, n = g.attributes.normal, sums = new Map<string, THREE.Vector3>(), v = new THREE.Vector3();
  const key = (i: number) => `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
  for (let i = 0; i < p.count; i++) {
    let s = sums.get(key(i));
    if (!s) sums.set(key(i), (s = new THREE.Vector3()));
    s.add(v.fromBufferAttribute(n, i));
  }
  for (let i = 0; i < p.count; i++) { v.copy(sums.get(key(i))!).normalize(); n.setXYZ(i, v.x, v.y, v.z); }
}
