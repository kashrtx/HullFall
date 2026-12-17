import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { playerShader } from './ShipBend';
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

export function buildExterior(hull: ParametricHull, ex: Exterior, mats: ShipMaterials, name = 'RMS Titanic', shader = playerShader) {
  const olympic = name === 'RMS Olympic', hospital = name === 'HMHS Britannic';
  const prof = new HullProfile(hull, ex);
  const B = new GeoBuilder();
  const L = hull.LBP, xStern = -hull.counterLength;
  const s = (x: number) => prof.sheer(x);

  /** A bar from a to b (ship frame), square section t. */
  const bar = (key: string, a: number[], b: number[], t: number) => {
    const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]), len = d.length();
    const g = new THREE.BoxGeometry(len, t, t);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), d.normalize()));
    B.add(key, g.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2));
  };
  const guard = (a: number, z: number, b: number, w: number, y: number) => {
    B.panel('rail', a, z, b, w, y, y + 1.03, [0, 0, y, 1.03]);
    bar('varnish', [a, y + 1.03, z], [b, y + 1.03, w], 0.065);
  };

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
  deckStrip(e.bridgeDeck.xAft, e.bridgeDeck.aftProm.x1, (x) => e.deck.B + s(x), 0.015, 24);
  deckStrip(e.bridgeDeck.aftProm.x0, e.aDeck.xFwd, (x) => prof.aDeckY(x), 0.012, 100);    // A deck (promenade floor)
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
    const yC = e.deck.C + s(x), yB = e.deck.B + s(x);
    const w = prof.hb(x, yC) - 0.02;
    B.panel('white', x, -w, x, w, yC, yB, [5.2, 0.9, yC + 0.05, 1.95]);
  };
  endBulkhead(e.forecastle.xAft, e.deck.C + s(e.forecastle.xAft), e.deck.B + s(e.forecastle.xAft));
  houseEnd(e.bridgeDeck.xAft);
  // The house end's centre stands out into the well, corners cut off, its top part of the open B deck.
  {
    const t = e.houseTail, xa = e.bridgeDeck.xAft, yC = e.deck.C + s(t.x), yB = e.deck.B + s(t.x);
    const outline: [number, number][] = [[t.x, -t.half], [xa, -t.halfAtEnd], [xa, t.halfAtEnd], [t.x, t.half]];
    B.lift = (x) => s(x) - s(t.x);
    B.begin('House end');
    B.prism('white', outline, yC, yB, [5.2, 0.9, yC + 0.05, 1.95], true, 'deck');
    B.box('buff', t.x - 0.02, t.x, yC, yC + 0.9, -t.half + 0.05, t.half - 0.05);
    // Rail round its open edge.
    if (!hospital) for (const i of [0, 2, 3]) {
      const [ax, az] = outline[i], [bx, bz] = outline[(i + 1) % 4], g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute([ax, yB, az, bx, yB, bz, bx, yB + 1.07, bz, ax, yB, az, bx, yB + 1.07, bz, ax, yB + 1.07, az], 3));
      g.computeVertexNormals();
      B.add('rail', g, [0, 0, yB, 1.07]);
    }
    B.end();
  }
  B.lift = null;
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
  if (!hospital) railRun(e.poop.xFwd + 0.3, e.bridgeDeck.xAft - 0.3, (x) => e.deck.C + e.bulwark + s(x));
  // Forecastle / poop front rails across the ship (break of the forecastle, break of the poop).
  // Leave a gate at each ladder landing.
  const landingRail = (x: number, inset: number) => {
    const y = e.deck.B + s(x), w = prof.hb(x, y) - 0.05, opening = w + 0.05 - inset;
    B.begin('Landing rail', 'thin');
    for (const [a, b] of [[-w, -opening - 0.55], [-opening + 0.55, opening - 0.55], [opening + 0.55, w]]) {
      guard(x, a, x, b, y);
    }
    B.end();
  };
  landingRail(e.forecastle.xAft, 1.4);
  if (!hospital) landingRail(e.poop.xFwd, 2.2);
  else {
    // Britannic carried B deck across the after well. Keep the C-deck walk
    // behind the rounded openings, with a deep reveal under the deck edge.
    const from = e.poop.xFwd, to = e.bridgeDeck.xAft;
    const roof = (x: number) => e.deck.B + s(x);
    const sill = (x: number) => e.deck.C + e.bulwark + s(x);
    deckStrip(from, to, roof, 0.02, 24);
    railRun(from, to, roof);
    for (const side of [-1, 1]) {
      const edge = (x: number) => side * (prof.hb(x, roof(x)) - 0.07);
      B.begin('Covered C deck promenade');
      B.pierced('white', from, to, sill, roof, (x,y) => side * prof.hb(x,y),
        { x0: from + 0.3, x1: to - 0.3, y0: sill, y1: x => roof(x) - 0.32,
          r: [[1.85,1.17], 0.13, 0.13, [1.85,1.17]] });
      for (let i = 1; i < 6; i++) {
        const x = from + i * (to - from) / 6, z = edge(x);
        B.cylinder('white', x, z, sill(x), roof(x) - 0.1, 0.072);
        bar('white', [x,roof(x)-0.16,z], [x,roof(x)-0.16,side*5], 0.19);
      }
      B.lift = s;
      // Underside of the shelter, stopping just inside the curved shell.
      for (let i = 0; i < 12; i++) {
        const x = from + i * (to - from) / 12, end = from + (i + 1) * (to - from) / 12;
        const z = side * (Math.min(prof.hb(x, roof(x)), prof.hb(end, roof(end))) - 0.04);
        B.box('whiteShade', x, end, e.deck.B - 0.12, e.deck.B - 0.02, Math.min(side*6.6,z), Math.max(side*6.6,z));
      }
      B.panel('whiteShade', from, side*6.6, to, side*6.6, e.deck.C, e.deck.B, [2.5,0.75,e.deck.C+0.88,0.9]);
      B.lift = null;
      B.end();
    }
  }
  // The open A deck over the after end of the B-deck house, railed along the sides and across its end.
  B.lift = s;
  for (const side of [-1, 1]) {
    const a = e.bridgeDeck.aftProm.x0, b = e.aDeck.xAft;
    const za = side * (prof.hb(a, e.deck.A) - 0.18), zb = side * (prof.hb(b, e.deck.A) - 0.18);
    B.begin('Crane deck bulwark');
    B.panel('white', a, za, b, zb, e.deck.A, e.deck.A + 0.95);
    bar('varnish', [a, e.deck.A + 0.98, za], [b, e.deck.A + 0.98, zb], 0.06);
  }
  B.end();
  B.lift = null;


  // ---------- A-deck promenade: inner house wall, boat-deck slab overhead, open sides ----------
  const aY = (x: number) => prof.aDeckY(x);
  const boatY = (x: number) => prof.boatDeckY(x);
  // The A-deck house, boat deck and everything on it are laid out level at their midships height and then
  // lifted onto the sheer by GeoBuilder.lift (walls, windows and rails rise smoothly toward the bow).
  const xMidBoat = (e.boatDeck.xFwd + e.boatDeck.xAft) / 2;
  const sheerLift = (x: number) => s(x) - s(xMidBoat);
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
    // Recessed Verandah Café lights visible through the open aft promenade.
    // Use individual round heads and muntins here instead of the cabin repeat.
    const cafeEnd = 68;
    const start = x0 + 1;
    const fascia = (x: number) => prof.hb(x, e.deck.A) - promWidth;
    B.begin('Verandah café');
    B.panel('whiteShade', start, -fascia(start), start, fascia(start), yA, yA + 2.54, [1.9, 0.9, yA + 0.95, 1.2]);
    for (const side of [-1, 1]) {
      B.panel('whiteShade', start, side * fascia(start), cafeEnd, side * fascia(cafeEnd), yA, yA + 2.54);
      for (const x of [59.5, 61.3, 63.1, 64.9, 66.7]) {
        const z = side * (fascia(x) + 0.06), y = yA + 1.65;
        for (const [key, r, d] of [['varnish', 0.65, 0], ['glass', 0.585, 0.025]] as const) {
          const plane = z + side * d;
          B.panel(key, x - r, plane, x + r, plane, yA + 0.46 + d, y);
          const head = new THREE.CircleGeometry(r, 18, 0, Math.PI);
          if (side < 0) head.rotateY(Math.PI);
          B.add(key, head.translate(x, y, plane));
        }
        const face = z + side * 0.045;
        bar('whitePlain', [x - 0.6, y, face], [x + 0.6, y, face], 0.04);
        for (const dx of [-0.31, 0.31]) bar('whitePlain', [x + dx, yA + 0.46, face], [x + dx, y + 0.52, face], 0.035);
      }
    }
    B.end();
    // A-deck house: window rows (1st-class rooms and public rooms). Sheer is small over this span.
    B.prism('whiteShade', houseOutline(cafeEnd, x1 - e.bridgeDeck.aInset, e.deck.A, promWidth, 30), yA, boatY((x0 + x1) / 2) - 0.02,
      [1.9, 0.9, yA + 0.95, 1.2], false);
    // Boat deck slab (roof over the promenade), full width.
    B.begin('Boat deck', 'deck');
    const slab = houseOutline(x0, x1 - e.bridge.plateBack, e.deck.A, 0.12, 30);   // the bridge plate carries on forward
    const yb = boatY(xMidBoat);
    B.prism('white', slab, yb - 0.35, yb, undefined, false);
    // Triangulate across the beam at each station. A single polygon can bridge the
    // entire sheer with one chord, lifting the deck clear of the house below.
    for (let i = 0; i < 30; i++) {
      const bay = [slab[i], slab[i + 1], slab[60 - i], slab[61 - i]];
      B.add('white', B.cap(bay, yb - 0.35, false));
      B.add('deck', B.cap(bay, yb, true));
    }
    const endW = prof.hb(x0, yb) - 0.2;
    for (const [a, b] of [[-endW, -6.78], [-5.62, 5.62], [6.78, endW]]) guard(x0, a, x0, b, yb);
    B.end();
    // Promenade: open after part with stanchions at their measured places; the forward part enclosed
    // by Titanic's screen, a white wall with windows on an even pitch [D].
    // British Wreck Commissioner's report, Decks and Accommodation, A Deck.
    const xs = name === 'RMS Titanic' ? e.aDeck.screenTo - 192 * 0.3048 : e.aDeck.enclosedTo;
    const bays = Math.round((e.aDeck.screenTo - xs) / e.aDeck.windowPitch);
    const pitch = (e.aDeck.screenTo - xs) / bays;
    for (const side of [-1, 1]) {
      // Recessed sliding lights with a separate transom and a projecting sill.
      for (let i = 0; i < bays; i++) {
        const a = xs + i * pitch, b = a + pitch, mid = (a + b) / 2;
        const edge = (x: number) => side * (prof.hb(x, e.deck.A) - 0.18);
        const yaw = -Math.atan2(edge(b) - edge(a), pitch);
        const frame = (key: string, w: number, lo: number, hi: number, d: number, offset: number) => {
          const g = new THREE.BoxGeometry(w, hi - lo, d).rotateY(yaw);
          B.add(key, g.translate(mid, (hi + lo) / 2, edge(mid) + side * offset));
        };
        if (olympic) {
          // Olympic as built had a continuous open promenade forward.
          frame('whitePlain', pitch + 0.01, yA, yA + 0.95, 0.14, 0);
          frame('varnish', pitch, yA + 0.95, yA + 1.01, 0.16, 0);
          if (i % 2 === 0) B.box('white', a - 0.09, a + 0.09, yA, yb - 0.3, edge(a) - 0.09, edge(a) + 0.09);
          continue;
        }
        B.begin('Promenade screen');
        frame('whitePlain', pitch + 0.01, yA, yA + 0.85, 0.14, 0);
        frame('whitePlain', pitch + 0.01, yA + 2.18, yb - 0.34, 0.14, 0);
        frame('whitePlain', pitch + 0.01, yA + 1.90, yA + 1.99, 0.13, 0);
        frame('glass', pitch - 0.28, yA + 0.85, yA + 2.18, 0.035, -0.045);
        frame('whitePlain', pitch + 0.01, yA + 0.80, yA + 0.85, 0.22, 0.025);
        for (const x of [a, b]) B.box('whitePlain', x - 0.145, x + 0.145, yA + 0.85, yA + 2.18, edge(x) - 0.07, edge(x) + 0.07);
      }
      B.end();
    }
    for (const side of [1, -1]) {
      for (const x of e.aDeck.posts) {
        const z = side * (prof.hb(x, e.deck.A) - 0.25);
        B.box('white', x - 0.11, x + 0.11, yA, yb - 0.3, z - 0.11, z + 0.11);
      }
      // The screen sweeps into the last open bay in a quarter ellipse.
      if (!olympic) B.pierced('white', xs - 2.6, xs, () => yA + 0.95, () => yb - 0.35,
        x => side * (prof.hb(x, e.deck.A) - 0.18),
        { x0: xs - 3, x1: xs, y0: yA + 0.95, y1: yb - 0.35, r: [0, 0, 0, [2.6, yb - yA - 1.3]] });
      for (let i = 0; i < 32; i++) {
        const a = x0 + (xs - x0) * i / 32, b = x0 + (xs - x0) * (i + 1) / 32;
        const z = (x: number) => side * (prof.hb(x, e.deck.A) - 0.18);
        B.panel('white', a, z(a), b, z(b), yA, yA + 0.95);
        B.panel('varnish', a, z(a), b, z(b), yA + 0.95, yA + 1.01);
      }
    }
    B.lift = null;
  }

  // ---------- Front of the bridge-deck house ----------
  // Scale elevation [D] and photographs: the B and A promenades end at the house front on
  // stanchions, the storey walls inset behind them; the B deck runs on 3.05 m ahead of the front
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
    // B-deck storey behind the projecting terrace, six
    // windows with a round sidelight between the 2nd/3rd and 4th/5th; at the corners the open
    // promenades come round behind waist-high bulwarks, the storey's side walls inset.
    const wI = prof.hb(xE, yB) - ins;
    B.begin('Forward B deck bulwark');
    B.box('white', xC - 0.12, xC, yBc, yBc + 0.8, -wC, wC);
    B.box('varnish', xC - 0.15, xC + 0.01, yBc + 0.8, yBc + 0.86, -wC, wC);
    B.begin('Forward A deck bulwark');
    const waFront = prof.hb(xE, yA) - 0.17;
    B.box('white', xE - 0.12, xE, yA, yA + 0.81, -waFront, waFront);
    B.box('varnish', xE - 0.14, xE + 0.02, yA + 0.81, yA + 0.87, -waFront, waFront);
    B.begin('B deck house front');
    B.panel('white', xE, -wI, xE, wI, yB, yA - 0.25);
    for (const z of [-7.7, -5.1, -2.1, 2.1, 5.1, 7.7]) {
      if (Math.abs(z) > wI - 0.5) continue;
      B.box('varnish', xE, xE + 0.05, yB + 0.85, yB + 1.85, z - 0.42, z + 0.42);
      B.box('glass', xE + 0.05, xE + 0.07, yB + 0.92, yB + 1.78, z - 0.35, z + 0.35);
    }
    for (const z of [-3.85, 3.85]) {
      B.add('brass', new THREE.CircleGeometry(0.34, 16).rotateY(Math.PI / 2).translate(xE + 0.035, yB + 1.35, z));
      B.add('glass', new THREE.CircleGeometry(0.27, 16).rotateY(Math.PI / 2).translate(xE + 0.04, yB + 1.35, z));
    }
    B.end();
    for (const side of [1, -1]) {
      // Storey side wall, inset and in shade behind the opening, so the opening reads as open.
      B.lift = (x) => s(x) - s(xE);
      const spans = 1;
      for (let j = 0; j < spans; j++) {
        const a = xO + j * (xE - xO) / spans, b = xO + (j + 1) * (xE - xO) / spans;
        B.panel('whiteShade', a, side * wI, b, side * wI, yB, yA - 0.25, [2.6, 0.82, yB + 0.95, 0.9]);
      }
      B.panel('whiteShade', xO, side * wI, xO, side * (prof.hb(xO, yB) - 0.05), yB, yA - 0.25);
      B.lift = null;
      // The ship's side plating carried up to A deck round the promenade opening: a long opening
      // from the bulwark to just under A deck; at its after end the plating fills the lower corner in
      // a quarter ellipse falling from the top of the opening to the sill (Brady elevation); open at the
      // front, where the sill continues to the outer edge of the terrace.
      const yBb = (x: number) => e.deck.B + 0.8 + s(x);
      const top = (x: number) => prof.aDeckY(x) - 0.29;
      B.pierced('white', xO, xE, (x) => Math.min(prof.topY(x), yBb(x)), (x) => prof.aDeckY(x), (x, y) => side * (prof.hb(x, y) + 0.004),
        { x0: xO, x1: xE + 1, y0: (x) => Math.min(prof.topY(x), yBb(x)), y1: top, r: [[2.3, top(xO) - yBb(xO)], 0, 0, 0] });
      const zEdge = (x: number) => side * (prof.hb(x, yBb(x)) - 0.035);
      for (let a = xO + 2.3; a < xC; a += 3.05) {
        const b = Math.min(xC, a + 3.05);
        bar('varnish', [a, yBb(a), zEdge(a)], [b, yBb(b), zEdge(b)], 0.065);
      }
      B.begin('Bridge side grille');
      const gx = xE - 2.26, gz = side * (prof.hb(gx, e.deck.A) - 0.21), gy = prof.aDeckY(gx);
      B.box('varnish', gx - 0.38, gx + 0.38, gy + 0.12, gy + 0.68, gz - 0.12, gz + 0.12);
      for (let j = -3; j <= 3; j++) {
        const x = gx + 0.085 * j;
        bar('ironwork', [x, gy + 0.15, gz + side * 0.12], [x, gy + 0.65, gz + side * 0.12], 0.025);
      }
      B.end();
      // Slim stanchions in the opening (one at the corner) carrying the A deck at the promenade's outer edge.
      // Stanchions at Brady's places: at the corner, 3.0 m and 4.75 m abaft it (where the quarter round ends).
      for (const x of [xE - 0.15, xE - 3.0, xE - 4.75]) {
        const z = side * (prof.hb(x, yB) - 0.12);
        B.cylinder('white', x, z, yBb(x), top(x), 0.065);
      }
    }
    // A-deck storey front, inset deep under the boat deck: ten divided lights under the bridge.
    {
      const xa = xE - bd.aInset + 0.03, wa = prof.hb(xa, e.deck.A) - promWidth;
      const yBt = boatY(xa), yA = prof.aDeckY(xa);
      B.begin('A deck house front');
      B.panel('whiteShade', xa, -wa, xa, wa, yA, yBt - 0.36);
      // Paired inner lights, a high transom and a narrow timber sill.
      for (const side of [-1, 1]) for (const offset of [1.05, 2.72, 3.91, 6.06, 7.84]) {
        const z = side * offset * wa / 9.6, sill = yA + 1.03, head = yBt - 0.51;
        B.box('varnish', xa, xa + 0.065, sill, head, z - 0.39, z + 0.39);
        B.box('glass', xa + 0.065, xa + 0.075, sill + 0.055, head - 0.055, z - 0.335, z + 0.335);
        B.box('varnish', xa + 0.075, xa + 0.1, sill, head, z - 0.02, z + 0.02);
        B.box('varnish', xa + 0.075, xa + 0.1, head - 0.37, head - 0.325, z - 0.39, z + 0.39);
        B.box('varnish', xa, xa + 0.14, sill - 0.045, sill, z - 0.42, z + 0.42);
      }
      B.end();
    }
    // A deck overhead of that promenade (a slab, seen from below) out to the front.
    const slab = houseOutline(xO, xE, e.deck.A, 0.02, 6);
    B.begin('A deck', 'deck');
    B.lift = (x) => s(x) - s(xE);
    B.prism('white', slab, yA - 0.28, yA, undefined, false);
    B.add('white', B.cap(slab, yA - 0.28, false));
    B.lift = null;
    B.end();
    // A deck: open across the front, the storey's window wall inset behind it (reference render).
    // Stanchions under the bridge: across the front where it is straight, and at the side under the
    // boat deck and the wing cabs (elevation).
    const yTop = boatY(xE) - 0.35;
    for (const z of [-3.35, 0, 3.35]) B.box('white', xE - 0.35, xE - 0.15, yA, yTop, z - 0.1, z + 0.1);
    // A-deck sides forward of the screen: the plating runs up to the boat deck with one long opening
    // cut out of it: waist-high sill; at the after end the plating sweeps from the top of the opening down to
    // the sill in a long quarter ellipse filling the lower corner (Brady elevation); open at the front.
    {
      const xs = e.aDeck.screenTo, sill = (x: number) => prof.aDeckY(x) + 0.8;
      // At the side the bridge's curved edge stands back to the cabs' fronts (xW): the plating with
      // its opening ends under it, and a waist-high bulwark carries the side on to the front.
      const xW = xE - e.bridge.cab.front, xa = xs, x1 = xW + 1, yT = (x: number) => boatY(x) - 0.35;
      for (const side of [1, -1]) {
        // The sill rises with the sheer like the deck, so the stanchions stand on it.
        B.pierced('white', xs, xW, (x) => prof.aDeckY(x), (x) => boatY(x) - 0.35, (x) => side * (prof.hb(x, e.deck.A) - 0.18),
          { x0: xa, x1, y0: sill, y1: yT, r: [[2.58, yT(xa) - sill(xa)], 0, 0, 0] });
        B.pierced('white', xW - 0.05, xE, (x) => prof.aDeckY(x), sill, (x) => side * (prof.hb(x, e.deck.A) - 0.18),
          { x0: xE + 5, x1: xE + 6, y0: sill, y1: yT, r: [0, 0, 0, 0] });
        for (const x of [xW - 0.1, xE - 4.75, xE - 7.45]) {
          const z = side * (prof.hb(x, e.deck.A) - 0.18);
          B.cylinder('white', x, z, sill(x), boatY(x) - 0.34, 0.065);
        }
      }
    }
    // Forward electric cranes in the well just ahead of the C-deck front (elevation, photographs):
    // round pedestals with a buff lower band, a tall post with a rounded head, the jibs stowed
    // across the ship, meeting on a trestle on the centreline.
    const xc = xC + 2.15, yJ = yC + 2.62;
    for (const side of [1, -1]) {
      const z = side * 6.0;
      B.begin('Electric crane');
      B.cylinder('buff', xc, z, yC, yC + 1.2, 1.55, 1.55, 24);
      B.cylinder('white', xc, z, yC + 1.2, yC + 1.8, 1.55, 1.55, 24);
      B.box('white', xc - 0.8, xc + 0.8, yC + 1.8, yC + 4.7, z - 0.7, z + 0.7);
      const face = z + side * 0.72;
      B.panel('roof', xc - 0.65, face, xc + 0.65, face, yC + 2.0, yC + 2.8);
      for (const dx of [-0.6, 0.6]) bar('white', [xc + dx, yC + 2, face], [xc - dx, yC + 2.8, face], 0.055);
      B.add('machinery', new THREE.CylinderGeometry(0.44, 0.44, 0.28, 16).rotateX(Math.PI / 2).translate(xc, yC + 3.45, face));
      B.add('roof', new THREE.CylinderGeometry(0.31, 0.31, 0.32, 16).rotateX(Math.PI / 2).translate(xc, yC + 3.45, face));
      B.add('white', new THREE.CylinderGeometry(0.5, 0.5, 1.4, 12, 1, false, 0, Math.PI).rotateX(Math.PI / 2).rotateY(Math.PI / 2).translate(xc, yC + 4.7, z));
      B.box('machinery', xc - 0.55, xc + 0.55, yC + 1.8, yC + 2.5, z - side * 0.7 - 0.5, z - side * 0.7);   // motor house
      // Each jib seats separately on the shared crutch. Use the same four
      // chord endpoints for the lattice so every diagonal meets a rail.
      const foot = z - side * 0.7, tip = side * 0.19;
      const joint = (dx: number, t: number, upper: boolean) => [
        xc + dx, yJ + 0.32 * (1 - t) + (upper ? 0.56 - 0.34 * t : 0), foot + (tip - foot) * t,
      ];
      for (const dx of [-0.21, 0.21]) {
        for (const upper of [false, true]) {
          bar('white', joint(dx, 0, upper), joint(dx, 1, upper), 0.075);
          for (let i = 0; i < 7; i++) {
            bar('whitePlain', joint(dx, i / 7, upper), joint(dx, (i + 1) / 7, !upper), 0.032);
          }
        }
        bar('ironwork', [xc + dx, yC + 4.78, foot], joint(dx, 1, true), 0.019);
      }
      for (const t of [0, 0.5, 1]) bar('white', joint(-0.21, t, false), joint(0.21, t, false), 0.075);
      B.add('ironwork', new THREE.CylinderGeometry(0.14, 0.14, 0.34, 12)
        .rotateZ(Math.PI / 2).translate(xc, yJ + 0.11, tip));
    }
    B.begin('Crane trestle');
    for (const dx of [-0.42, 0.42]) {
      bar('white', [xc + dx * 1.5, yC, 0], [xc + dx, yJ - 0.14, 0], 0.09);
    }
    B.box('white', xc - 0.53, xc + 0.53, yJ - 0.16, yJ - 0.035, -0.38, 0.38);
    B.end();
  }

  // ---------- Open second-class promenade at the after end of B deck (Brady's rear elevation) ----------
  // The side plating carried up to A deck with one long opening over a waist-high bulwark, its forward
  // lower corner filled in a quarter round; stanchions in the opening; the house wall set back in shade
  // with small windows; the A deck overhead.
  {
    const ap = e.bridgeDeck.aftProm;
    const yBx = (x: number) => e.deck.B + s(x), sill = (x: number) => e.deck.B + 0.8 + s(x);
    const top = (x: number) => prof.aDeckY(x) - 0.29;
    // Narrow centre extension round the mainmast, opening into two broad
    // terraces on B. The crane deck projects out over both walks at x0.
    const tail = e.bridgeDeck.xAft, base = e.deck.B, roof = e.deck.A;
    const wIn = (x: number) => x <= 44 ? 4.6 : x < 47
      ? 4.6 + (x - 44) * (prof.hb(47, yBx(47)) - ap.width - 4.6) / 3
      : prof.hb(x, yBx(x)) - ap.width;
    const cuts = [tail, 42, 44, 47, ap.x0, 51, 54, 57, ap.x1];
    B.lift = s;
    B.begin('After promenade canopy', 'deck');
    B.panel('white', tail, -4.6, tail, 4.6, base, roof, [1.75, 0.82, base + 0.95, 0.85]);
    // The aft lip overhangs the little B-deck landing around the mainmast.
    const lip = e.houseTail.x, half = e.houseTail.half;
    const canopy: [number, number][] = [[lip, -half], [tail, -4.6], [tail, 4.6], [lip, half]];
    B.add('deck', B.cap(canopy, roof, true));
    B.add('white', B.cap(canopy, roof - 0.29, false));
    B.panel('white', lip, -half, lip, half, roof - 0.29, roof);
    guard(lip, -half, lip, half, roof);
    for (const side of [-1, 1]) {
      B.panel('white', lip, side * half, tail, side * 4.6, roof - 0.29, roof);
      guard(lip, side * half, tail, side * 4.6, roof);
      for (const z of [1.85, half - 0.12]) B.cylinder('white', lip + 0.1, side * z, base, roof - 0.28, 0.055);
    }
    for (let i = 1; i < cuts.length; i++) {
      const a = cuts[i - 1], b = cuts[i], narrow = b <= ap.x0;
      const width = (x: number) => narrow ? wIn(x) : prof.hb(x, prof.aDeckY(x)) - 0.01;
      const plan: [number, number][] = [[a, -width(a)], [b, -width(b)], [b, width(b)], [a, width(a)]];
      B.add('white', B.cap(plan, roof - 0.29, false));
      if (narrow) B.add('deck', B.cap(plan, roof, true));
      for (const side of [-1, 1]) {
        B.panel('whiteShade', a, side * wIn(a), b, side * wIn(b), base, roof - 0.28);
        if (narrow) {
          B.panel('white', a, side * width(a), b, side * width(b), roof - 0.29, roof);
          B.panel('rail', a, side * width(a), b, side * width(b), roof, roof + 1.07, [0, 0, roof, 1.07]);
        }
      }
    }
    B.lift = null;
    B.begin('B deck promenade (second class)');
    for (const side of [1, -1]) {
      const w = prof.hb(ap.x0, prof.aDeckY(ap.x0)) - 0.02;
      B.panel('white', ap.x0, side * wIn(ap.x0), ap.x0, side * w, top(ap.x0), prof.aDeckY(ap.x0));
      B.panel('rail', ap.x0, side * wIn(ap.x0), ap.x0, side * w, prof.aDeckY(ap.x0), prof.aDeckY(ap.x0) + 1.07, [0, 0, prof.aDeckY(ap.x0), 1.07]);
      // Closed forward only: aft it runs on open toward the stern.
      B.panel('whiteShade', ap.x1, side * wIn(ap.x1), ap.x1, side * (prof.hb(ap.x1, yBx(ap.x1)) - 0.05), yBx(ap.x1), prof.aDeckY(ap.x1) - 0.25);
      // The house wall's windows and doors at Brady's places.
      for (const x of ap.windows) {
        if (x > 44 && x < 47) {
          const dz = (wIn(x + 0.16) - wIn(x)) * side;
          B.panel('glass', x - 0.16, side * (wIn(x) + 0.05) - dz, x + 0.16, side * (wIn(x) + 0.05) + dz, yBx(x) + 0.96, yBx(x) + 1.8);
          continue;
        }
        const z = side * (wIn(x) + 0.03), y = yBx(x);
        B.box('varnish', x - 0.36, x + 0.36, y + 0.95, y + 1.85, z - 0.03, z + 0.03);
        B.box('glass', x - 0.3, x + 0.3, y + 1.01, y + 1.79, z + side * 0.04 - 0.01, z + side * 0.04 + 0.01);
      }
      for (const x of ap.doors) {
        const z = side * (wIn(x) + 0.03), y = yBx(x);
        B.box('varnish', x - 0.42, x + 0.42, y, y + 2.05, z - 0.03, z + 0.03);
        B.add('glass', new THREE.CircleGeometry(0.14, 12).translate(x, y + 1.5, z + side * 0.04).rotateY(0));
      }
      B.pierced('white', ap.x0, ap.x1, (x) => Math.min(prof.topY(x), sill(x)), (x) => prof.aDeckY(x), (x, y) => side * (prof.hb(x, y) + 0.004),
        { x0: ap.x0 - 0.5, x1: ap.x1, y0: sill, y1: top, r: [0, 0, 0.25, [1.6, top(ap.x1) - sill(ap.x1)]] });
      bar('varnish', [tail, sill(tail), side * (prof.hb(tail, yBx(tail)) - 0.04)],
        [ap.x1 - 1.6, sill(ap.x1 - 1.6), side * (prof.hb(ap.x1 - 1.6, yBx(ap.x1 - 1.6)) - 0.04)], 0.065);
      for (const x of [ap.x0 + 0.08, ...ap.posts]) {
        const z = side * (prof.hb(x, yBx(x)) - 0.12);
        B.box('white', x - 0.09, x + 0.09, sill(x), top(x), z - 0.09, z + 0.09);
      }
    }
    B.end();
  }

  // ---------- Boat-deck houses ----------
  const yBoat = boatY(xMidBoat);
  B.lift = sheerLift;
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
    B.prism('white', outline, y0, y1, win, false);
    // Drip edge stands proud of the wall and casts a fine shadow across the lights.
    const lip = outline.map(([x, z]): [number, number] => [
      x + Math.sign(x - (h.x0 + h.x1) / 2) * 0.085, z + Math.sign(z - h.zOff) * 0.085,
    ]);
    B.prism('whitePlain', lip, y1 - 0.10, y1 + 0.04, undefined, true, 'roof');
    if (h.dome) {
      // The decorative staircase domes were inside the ship. The weather
      // lights over them read as rectangular gridded lanterns in plan.
      const { x, rx, rz } = h.dome;
      const curb = y1 + 0.36;
      B.box('white', x - rx, x + rx, y1, curb, -rz, rz);
      if (x > 150 && !hospital) {
        // The forward entrance roof on both plans has five rows of nine
        // lights with a round fitting in the middle of the centre row.
        const rise = 0.78, radius = (rz * rz + rise * rise) / (2 * rise);
        const height = (z: number) => curb + rise - radius + Math.sqrt(radius * radius - z * z);
        for (let row = -2; row <= 2; row++) {
          const z = row * 2 * rz / 5, dz = rz / 5;
          const lo = height(z - dz), hi = height(z + dz);
          const pitch = -Math.atan2(hi - lo, 2 * dz), span = Math.hypot(2 * dz, hi - lo);
          const y = (lo + hi) / 2;
          B.add('whitePlain', new THREE.BoxGeometry(2 * rx, 0.085, span).rotateX(pitch).translate(x, y, z));
          for (let col = -4; col <= 4; col++) {
            if (!row && !col) {
              B.cylinder('white', x, 0, y, y + 0.18, 0.29);
              B.cylinder('brass', x, 0, y + 0.18, y + 0.22, 0.21);
              continue;
            }
            const pane = new THREE.BoxGeometry(2 * rx / 9 * 0.68, 0.05, span * 0.69);
            B.add('glass', pane.rotateX(pitch).translate(x + col * 2 * rx / 9, y + 0.061, z));
          }
          for (const end of [x-rx, x+rx]) {
            const g = new THREE.BufferGeometry();
            g.setAttribute('position', new THREE.Float32BufferAttribute([
              end,curb,z-dz, end,lo,z-dz, end,hi,z+dz,
              end,curb,z-dz, end,hi,z+dz, end,curb,z+dz], 3));
            B.add('whitePlain', g);
          }
        }
      } else for (const side of [-1, 1]) {
        const ridge = curb + 0.64;
        const pitch = Math.atan2(0.64, rz);
        const pane = new THREE.BoxGeometry(2 * rx, 0.06, Math.hypot(rz, 0.64));
        B.add('glass', pane.rotateX(side * pitch).translate(x, curb + 0.32, side * rz / 2));
        for (let k = -4; k <= 4; k++) {
          const xx = x + k * rx / 4;
          bar('whitePlain', [xx, ridge + 0.035, 0], [xx, curb + 0.035, side * rz], 0.085);
        }
        for (let k = 0; k <= 3; k++) {
          const y = ridge - 0.64 * k / 3, z = side * rz * k / 3;
          bar('whitePlain', [x - rx, y + 0.035, z], [x + rx, y + 0.035, z], 0.085);
        }
        const xx = x + side * rx;
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute([xx, curb, -rz, xx, ridge, 0, xx, curb, rz], 3));
        B.add('whitePlain', g);
      }
    }
    if (h.name === 'secondEntrance') {
      const x = (h.x0 + h.x1) / 2;
      for (const side of [-1, 1]) {
        guard(h.x0, side * hw, h.x1, side * hw, y1);
        guard(x + side * (h.x1 - x), -hw, x + side * (h.x1 - x), hw, y1);
        const z = side * 2.55;
        B.box('white', x - 1.8, x + 1.8, y1, y1 + 2.35, z - 1.07, z + 1.07);
        B.box('roof', x - 1.86, x + 1.86, y1 + 2.35, y1 + 2.45, z - 1.13, z + 1.13);
        B.panel('ironwork', x - 1.81, z - 0.94, x - 1.81, z + 0.94, y1 + 0.28, y1 + 2.14);
        for (let k = 1; k < 10; k++) {
          const y = y1 + 0.28 + k * 0.185;
          B.box('roof', x - 1.87, x - 1.8, y, y + 0.065, z - 0.94, z + 0.94);
        }
      }
    }
  }
  B.end();

  // Paired forced-draught intakes and low fan trunks beside the uptake casings.
  for (const [x, z, level] of [[188.8, 1.9, 2.55], [155.9, 3.6, 2.9], [142.7, 2, 2.5],
    [116.8, 2, 2.5], [106.5, 2, 2.5], [81.9, 2, 2.5], [71.3, 2, 2.5]]) {
    for (const side of [-1, 1]) {
      const y = yBoat + level, zz = side * z;
      B.begin('Fan intake');
      B.box('white', x - 0.92, x + 0.92, y, y + 1.02, zz - 0.93, zz + 0.93);
      B.add('white', new THREE.CylinderGeometry(0.92, 0.92, 1.86, 18).rotateX(Math.PI / 2).translate(x, y + 1.02, zz));
      B.add('ironwork', new THREE.CylinderGeometry(0.69, 0.69, 0.08, 18).rotateX(Math.PI / 2).translate(x, y + 1.02, zz + side * 0.94));
      for (let k = -3; k <= 3; k++) {
        const r = Math.sqrt(0.69 ** 2 - (k * 0.18) ** 2);
        bar('roof', [x - r, y + 1.02 + k * 0.18, zz + side], [x + r, y + 1.02 + k * 0.18, zz + side], 0.052);
      }
    }
  }
  B.end();

  // The centre is straight across the wheelhouse. A single continuous
  // curve, tangent at both ends, carries each wing back to the cab front.
  {
    const br = e.bridge, xE = e.bridgeDeck.xFwd, y0 = yBoat;
    const xc0 = xE - br.cab.back, xc1 = xE - br.cab.front;
    const W = prof.hb(xc1, e.deck.A) + (olympic ? 0 : br.wingProjection), zIn = W - br.cab.width;
    const wh = br.wheelhouse, hw = wh.halfWidth, top = y0 + br.bulwark;
    const bx = (z: number) => {
      const t = THREE.MathUtils.clamp((Math.abs(z) - hw) / (zIn - hw), 0, 1);
      return xE - br.cab.front * t * t * (3 - 2 * t);
    };
    const front: [number, number][] = [];
    const n = 24;
    for (const side of [-1, 1]) for (let i = 0; i <= n; i++) {
      const z = side * (hw + (zIn - hw) * (side < 0 ? 1 - i / n : i / n));
      front.push([bx(z), z]);
    }
    const xBack = xE - br.plateBack, edge = prof.hb(xBack, e.deck.A) - 0.12;
    const plate: [number, number][] = [[xBack, -edge], [xc1, -edge], ...front, [xc1, edge], [xBack, edge]];
    B.begin('Bridge deck', 'deck');
    B.add('deck', B.cap(plate, y0, true));
    B.prism('white', plate, y0 - br.fascia, y0, undefined, false);
    B.add('white', B.cap(plate, y0 - br.fascia, false));
    B.begin('Navigating bridge front');
    for (let i = 1; i < front.length; i++) {
      const [x, z] = front[i - 1], [xx, zz] = front[i];
      B.panel('whitePlain', x, z, xx, zz, y0, top);
      if (z < 0 && zz > 0) continue; // no rail crossing the wheelhouse face
      bar('varnish', [x, top, z], [xx, top, zz], 0.065);
    }
    for (const side of [1, -1]) {
      const outer = side * W, inner = side * zIn;
      const low = Math.min(inner, outer), high = Math.max(inner, outer);
      const yRoof = y0 + br.height, sill = top + 0.06, head = yRoof - 0.16;
      const mid = (low + high) / 2, xx = (xc0 + xc1) / 2;
      B.begin(side > 0 ? 'Starboard wing cab' : 'Port wing cab');
      // The projecting portion has its own soffit. The inboard floor
      // continues over the main slab without doubling its top surface.
      const foot = side * (edge - 0.04);
      B.box('white', xc0, xc1, y0 - br.fascia, y0, Math.min(foot, outer), Math.max(foot, outer));
      B.box('whitePlain', xc1 - 0.105, xc1, y0, sill, low, high);
      B.box('whitePlain', xc0, xc1, y0, sill, outer - 0.05, outer + 0.05);
      B.box('whitePlain', xc0, xc0 + 0.105, y0, yRoof, low, high);
      // One square light per face, with a recessed pane and solid reveals.
      for (const [a, b] of [[low, mid - 0.48], [mid + 0.48, high]]) {
        B.box('whitePlain', xc1 - 0.105, xc1, sill, head, a, b);
      }
      B.box('glassDark', xc1 - 0.085, xc1 - 0.065, sill, head, mid - 0.48, mid + 0.48);
      B.box('whitePlain', xc1 - 0.105, xc1, head, yRoof, low, high);
      for (const [a, b] of [[xc0, xx - 0.46], [xx + 0.46, xc1]]) {
        B.box('whitePlain', a, b, sill, head, outer - 0.05, outer + 0.05);
      }
      B.box('glassDark', xx - 0.46, xx + 0.46, sill, head, outer - 0.012, outer + 0.012);
      B.box('whitePlain', xc0, xc1, head, yRoof, outer - 0.05, outer + 0.05);
      B.box('roof', xc0 - 0.09, xc1 + 0.09, yRoof, yRoof + 0.09, low - 0.09, high + 0.09);
      // Concave return where the front rises into the wing shelter.
      for (let j = 0; j < 10; j++) {
        const point = (k: number) => {
          const z = inner - side * 0.54 * (1 - k / 10);
          return [bx(z), top + 0.94 * (1 - Math.sqrt(1 - (k / 10) ** 2)), z];
        };
        const a = point(j), b = point(j + 1);
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute([
          a[0], top, a[2], b[0], top, b[2], ...b, a[0], top, a[2], ...b, ...a,
        ], 3));
        B.add('whitePlain', g);
      }
      const lamp = outer + side * 0.14;
      B.box('black', xx - 0.56, xx + 0.56, y0 + 0.12, y0 + 0.86, outer - 0.14, outer + 0.14);
      B.box('ironwork', xx - 0.47, xx + 0.47, y0 + 0.19, y0 + 0.79, lamp - 0.025, lamp + 0.025);
      B.cylinder(side > 0 ? 'lampGreen' : 'lampRed', xx + 0.29, lamp, y0 + 0.21, y0 + 0.76, 0.135);
      for (const y of [y0 + 0.21, y0 + 0.76]) B.cylinder('brass', xx + 0.29, lamp, y - 0.03, y + 0.03, 0.15);
      // The short solid side screen carries back past the emergency cutter.
      const aft = xE - 16.6;
      const zAt = (x: number) => side * (prof.hb(x, e.deck.A) - 0.15);
      for (let j = 0; j < 6; j++) {
        const x = aft + (xc0 - aft) * j / 6, xx = aft + (xc0 - aft) * (j + 1) / 6;
        B.panel('whitePlain', x, zAt(x), xx, zAt(xx), y0, y0 + 1.0);
        bar('varnish', [x, y0 + 1.01, zAt(x)], [xx, y0 + 1.01, zAt(xx)], 0.055);
      }
    }
    B.end();
    // Wind screens across the open bridge either side of the wheelhouse.
    for (const side of [1, -1]) {
      const z = side * br.screens.z, xf = bx(z) - 0.05;
      B.box('white', xf - br.screens.length, xf, y0, top, z - 0.04, z + 0.04);
    }
    // Wheelhouse: nine wood-framed windows across its front, three down each side.
    const wx1 = xE, wx0 = xE - wh.back;
    B.begin('Wheelhouse');
    B.box('white', wx0, wx1 - 0.12, y0, y0 + br.height, -hw, hw);
    B.box('whitePlain', wx1 - 0.12, wx1, top, y0 + br.height, -hw, hw);
    for (const z of [-hw, hw]) B.panel('whitePlain', wx1 - 0.12, z, wx1, z, y0, top);
    B.box('roof', wx0 - 0.1, wx1 + 0.1, y0 + br.height, y0 + br.height + 0.1, -hw - 0.1, hw + 0.1);
    for (let i = 0; i < 9; i++) {
      const z = -hw + (i + 0.5) * ((2 * hw) / 9);
      B.box('varnish', wx1, wx1 + 0.022, y0 + 1.3, y0 + 2.39, z - 0.36, z + 0.36);
      B.box('glassDark', wx1 + 0.022, wx1 + 0.035, y0 + 1.35, y0 + 2.34, z - 0.307, z + 0.307);
    }
    for (const side of [1, -1]) for (let i = 0; i < 3; i++) {
      const x = wx1 - 0.6 - i * 0.85;
      B.box('glassDark', x - 0.28, x + 0.28, y0 + 1.37, y0 + 2.13, side * hw - 0.01, side * hw + 0.01);
    }
    // Engine telegraphs on the open bridge either side of the wheelhouse and out at the wings
    // (brass on white pedestals).
    for (const z of [-10.9, -3.98, 3.98, 10.9]) {
      const x = bx(z) - 0.9;
      B.begin('Engine telegraph');
      B.cylinder('white', x, z, y0, y0 + 0.95, 0.13);
      B.cylinder('brass', x, z, y0 + 0.95, y0 + 1.25, 0.22, 0.22, 12);
    }
  }

  B.end();

  B.lift = null;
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
    // Open docking bridge. The side elevation puts the walkway roughly
    // 2.25 m above the poop. The wheel stands between the two telegraphs.
    const gallery = yP + 2.6;
    const w = prof.hb(xd, yP) + 0.25, walk = (hospital ? gallery : yP) + 2.25;
    if (hospital) {
      const a = xd - 5.8, b = xd + 3.1, half = prof.hb(a, yP) - 0.2;
      B.begin('After shelter deck');
      B.box('white', a, b, gallery - 0.28, gallery, -half, half);
      B.box('deck', a, b, gallery, gallery + 0.025, -half, half);
      guard(a, -half, a, 2.75, gallery);
      guard(a, 3.65, a, half, gallery);
      guard(b, -half, b, half, gallery);
      for (const side of [-1, 1]) {
        guard(a, side*half, b, side*half, gallery);
        for (const x of [a+0.1,xd-2,xd+0.3,b-0.1]) {
          for (const z of [half-0.15,half*0.54])
            B.cylinder('white', x, side*z, e.deck.B+s(x), gallery-0.25, 0.085);
        }
        B.panel('white', a, side*2.1, xd, side*2.1, yP, gallery-0.28, [1.8,0.7,yP+1,0.84]);
      }
      B.panel('white', a, -2.1, a, 2.1, yP, gallery-0.28, [1.1,0.75,yP+1,0.84]);
      B.end();
    }
    const aft = xd - 1.25, fore = xd + 1.25;
    B.begin('Docking bridge');
    B.box('white', aft, fore, walk - 0.16, walk, -w, w);
    B.box('deck', aft, fore, walk, walk + 0.025, -w, w);
    guard(fore, -w, fore, w, walk);
    guard(aft, -w, aft, 3.93, walk);
    guard(aft, 4.87, aft, w, walk);
    for (const side of [-1, 1]) {
      guard(aft, side * w, fore, side * w, walk);
      for (const dz of [2, 7, w - 1.4]) {
        const z = side * dz;
        for (const x of [aft + 0.15, fore - 0.15]) {
          B.cylinder('white', x, z, hospital && dz <= 7 ? gallery : e.deck.B + s(x) - 0.04, walk - 0.14, 0.085);
          bar('white', [x, walk - 0.16, z], [2 * xd - x, hospital ? gallery : yP, z], 0.075);
        }
      }
      for (const dz of [5.8, 9.5]) {
        B.add('white', new THREE.TorusGeometry(0.32, 0.062, 8, 32).rotateY(Math.PI / 2)
          .translate(aft - 0.055, walk + 0.68, side * dz));
      }
      const z = side * 2.15;
      B.cylinder('brass', xd + 0.62, z, walk, walk + 1.08, 0.12, 0.075);
      B.add('brass', new THREE.CylinderGeometry(0.34, 0.34, 0.19, 20).rotateX(Math.PI / 2).translate(xd + 0.62, walk + 1.08, z));
      B.add('ironwork', new THREE.CylinderGeometry(0.29, 0.29, 0.21, 20).rotateX(Math.PI / 2).translate(xd + 0.62, walk + 1.08, z));
      bar('brass', [xd + 0.62, walk + 1.08, z], [xd + 0.36, walk + 1.56, z], 0.05);
    }
    B.cylinder('varnish', xd + 0.26, 0, walk, walk + 1.03, 0.18, 0.11);
    bar('brass', [xd - 0.09, walk + 1, 0], [xd + 0.36, walk + 1, 0], 0.1);
    B.add('varnish', new THREE.TorusGeometry(0.47, 0.042, 8, 40).rotateY(Math.PI / 2).translate(xd, walk + 1, 0));
    for (let i = 0; i < 8; i++) {
      const a = i * Math.PI / 4;
      bar('varnish', [xd, walk + 1, 0], [xd, walk + 1 + 0.61 * Math.sin(a), 0.61 * Math.cos(a)], 0.032);
    }
    B.cylinder('white', aft, 0, walk, walk + 1.12, 0.085);
    B.cylinder('lampWhite', aft, 0, walk + 1.1, walk + 1.45, 0.14);
    B.end();
    const stern = tip(e.deck.B + s(xStern), true) + 0.55;
    const foot = e.deck.B + s(stern);
    B.begin('Ensign staff');
    bar('varnish', [stern, foot - 0.04, 0], [stern - 2.6, foot + 5.8, 0], 0.125);
    ensign(B, stern - 2.6, foot + 5.74, 2.6 / 5.8, 'blue');
    B.cylinder('brass', stern - 2.6, 0, foot + 5.74, foot + 5.87, 0.1);
    B.end();
  }

  B.lift = sheerLift;
  // Standard compass platform on the lounge roof (raised, railed) [D].
  {
    const xc = e.compassPlatform.x, lounge = (e.houses as readonly House[]).find((h) => h.name === 'lounge');
    const y0 = yBoat + (lounge ? lounge.height : 0);
    B.begin('Compass platform');
    for (const side of [-1, 1]) {
      for (const dx of [-1, 1]) bar('varnish', [xc + dx * 2.3, y0, side * 1.25], [xc + dx, y0 + 2.1, side], 0.12);
      guard(xc - 1.2, side * 1.2, xc + 1.2, side * 1.2, y0 + 2.2);
      guard(xc + side * 1.2, -1.2, xc + side * 1.2, 1.2, y0 + 2.2);
    }
    B.box('varnish', xc - 1.2, xc + 1.2, y0 + 2.05, y0 + 2.2, -1.2, 1.2);
    B.cylinder('brass', xc, 0, y0 + 2.2, y0 + 3.1, 0.35, 0.3, 10);
  }

  B.lift = null;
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

  B.lift = sheerLift;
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
      // The cut of the lip and the cap band is normal to the raked axis.
      .multiply(new THREE.Matrix4().makeShear(Math.tan(rake), 0, 0, 0, 0, 0))
      .multiply(new THREE.Matrix4().makeScale(f.a, 1, f.b));
    B2.add('funnelBuff', funnelGeo(0, H - f.blackTop, false), undefined, m);
    B2.add(hospital ? 'funnelBuff' : 'black', funnelGeo(H - f.blackTop, H, true), undefined, m);
    // Rolled lip and reinforcing bands belong to the moving funnel.
    for (const y of [H - f.blackTop, H - 0.09]) {
      const ring = new THREE.TorusGeometry(1, 0.017, 6, 48).rotateX(Math.PI / 2);
      B2.add('black', ring.scale(1, 4.5, 1).translate(0, y, 0), undefined, m);
    }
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
    B.begin('Funnel casing');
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
      for (let y = 3; y < hTop; y += 2.4) {
        ladder(new THREE.BoxGeometry(0.58, 0.055, 0.08).translate(-0.15, y, 0));
        ladder(new THREE.BoxGeometry(0.58, 0.055, 0.08).translate(-0.15, y, -1.3));
      }
      for (let y = 1.3; y < hTop; y += 0.4) ladder(new THREE.BoxGeometry(0.5, 0.05, 0.05).translate(0.35, y, 0));
    }
    tops.push({ x: fx - Math.tan(rake) * H, y: f.top });
  });

  B.end();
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

  ensign(MB[1], mainX(e.masts.main.top - 0.26), e.masts.main.top - 0.26, Math.tan(e.masts.rakeDeg * D2R), 'star');
  ensign(MB[0], foreX(e.masts.fore.top - 0.26), e.masts.fore.top - 0.26, Math.tan(e.masts.rakeDeg * D2R), hospital ? 'hospital' : 'stripes');

  // ---------- Rigging: one line batch (funnel guys, shrouds, stays, wireless aerial) ----------


  {
    // Funnel guy wires: three each side from the band below the black top to the boat-deck edge.
    const H = f.top - funnelBase;
    f.xs.forEach((fx, fi) => {
      const yA = funnelBase + H * 0.72;
      const xA = fx - Math.tan(rake) * (yA - funnelBase);
      for (const side of [1, -1]) {
        for (const dx of [-9, -1.5, 7]) {
          const xb = fx + dx, zb = side * (prof.hb(xb, e.deck.A) - 0.3);
          funnelRig[fi].push(xA + Math.sign(dx) * f.a * 0.6, yA, side * f.b * 0.8, xb, boatY(xb), zb);
        }
      }
    });
    // Rope ladders up the after face of each mast, attached to its own rig.
    for (const [i, mast, at] of [[0, e.masts.fore, foreX], [1, e.masts.main, mainX]] as const) {
      const bottom = prof.deckY(mast.x), end = bottom + (mast.top - bottom) * 0.55;
      const x = (y: number) => at(end) - 0.15 + (end - y) * 0.13;
      mastRig[i].push(at(end), end, 0, x(end), end, -0.35, at(end), end, 0, x(end), end, 0.35);
      for (const z of [-0.35, 0.35]) mastRig[i].push(x(bottom), bottom, z, x(end), end, z);
      for (let y = bottom + 0.3; y <= end; y += 0.38) mastRig[i].push(x(y), y, -0.35, x(y), y, 0.35);
    }
    // Foremast: shrouds to the forecastle sides, forestay to the stem head.
    const fy0 = prof.deckY(e.masts.fore.x), fyS = fy0 + (e.masts.fore.top - fy0) * 0.55;
    for (const side of [1, -1]) for (const dx of [-4, -1, 2]) {
      const xb = e.masts.fore.x + dx;
      mastRig[0].push(foreX(fyS), fyS, 0, xb, prof.deckY(xb), side * (prof.hb(xb, prof.deckY(xb)) - 0.2));
    }
    mastRig[0].push(foreX(e.masts.fore.top - 6), e.masts.fore.top - 6, 0, L - 0.5, e.deck.B + s(L - 0.5), 0);
    // Mainmast: shrouds to the after well / poop sides, backstay to the stern.
    const my0 = prof.deckY(e.masts.main.x), myS = my0 + (e.masts.main.top - my0) * 0.55;
    for (const side of [1, -1]) for (const dx of [-2.5, -1, 1]) {
      const xb = e.masts.main.x + dx;
      mastRig[1].push(mainX(myS), myS, 0, xb, e.deck.B + s(xb), side * (prof.hb(xb, e.deck.B) - 0.2));
    }
    mastRig[1].push(mainX(e.masts.main.top - 6), e.masts.main.top - 6, 0, xStern + 1.5, e.deck.B + s(xStern + 1.5), 0);
    // Wireless aerial: four wires between the mast heads on 30 ft spreaders, lead-in to the Marconi room.
    const ya = e.masts.main.top - 3, yb = e.masts.fore.top - 3;
    const aerialAt = (t: number, z: number) => [
      mainX(ya) * (1 - t) + foreX(yb) * t, ya * (1 - t) + yb * t - 20 * t * (1 - t), z,
    ];
    for (const z of [-4.2, -1.4, 1.4, 4.2]) {
      for (let i = 0; i < 32; i++) aerialRig.push(...aerialAt(i / 32, z), ...aerialAt((i + 1) / 32, z));
    }
    mastRig[0].push(foreX(yb), yb, -4.6, foreX(yb), yb, 4.6);
    mastRig[1].push(mainX(ya), ya, -4.6, mainX(ya), ya, 4.6);
    const leadX = e.houses[0].x0 - 2;
    aerialRig.push(...aerialAt(21 / 32, 1.4), leadX, boatY(leadX) + 2.9, 1.4);
  }

  // Boat-deck edge railing, forward to the after end of the bridge's wing cabs.
  railRun(e.boatDeck.xAft, e.boatDeck.xFwd - 16.6, () => yBoat, 1.0, 8, 0.2);
  {
    // Crow's nest: a small round cage on the foremast.
    const y = e.masts.fore.crowsNest;
    const g = new THREE.CylinderGeometry(0.85, 0.85, 1.2, 12, 1, true).translate(foreX(y), y + 0.6, 0);
    MB[0].add('white', g);
    MB[0].add('white', new THREE.CircleGeometry(0.85, 12).rotateX(-Math.PI / 2).translate(foreX(y), y, 0));
  }

  const rig: number[] = [];
  // ---------- Lifeboats in Welin davits ----------
  // 14 × 30 ft lifeboats and 2 × 25 ft emergency cutters [P]: white hulls, varnished gunwales, canvas
  // covers on a ridge pole, on chocks just inboard of their davits.
  const boat = lifeboatParts(9.14, 2.77, 1.22);           // 30 ft × 9 ft 1 in × 4 ft [P]
  const cutter = lifeboatParts(7.62, 2.13, 0.91);         // 25 ft cutter [P]
  // Hospital identification lamps mounted on the outside of the promenade fascia.
  if (hospital) for (const side of [-1, 1]) {
    for (let x = 58; x < 202; x += 2.4) {
      const y = e.deck.A + s(xMidBoat) + 0.36, z = side * (prof.hb(x, y) + 0.06);
      B.add('lampGreen', new THREE.SphereGeometry(0.155, 8, 6).translate(x, y, z));
    }
    for (const x of [82, 168]) {
      const y = yBoat + 0.45, z = side * (prof.hb(x, e.deck.A) + 0.12);
      B.begin('Hospital cross');
      // Narrow enamel rim follows the whole silhouette. The red lenses stand proud.
      for (const [key, arm, half, depth] of [['white', 1.6, 0.57, 0.08], ['lampRed', 1.49, 0.46, 0.115]] as const) {
        B.box(key, x - half, x + half, y - arm, y + arm, z - depth, z + depth);
        for (const d of [-1, 1]) {
          const from = x + d * half, to = x + d * arm;
          B.box(key, Math.min(from, to), Math.max(from, to), y - half, y + half, z - depth, z + depth);
        }
      }
      B.end();
    }
  }
  // Britannic's high gantry davits with boats stowed in tiers.
  const gantries = [12, 62.1, 81.7, 179.6];
  if (hospital) for (const x of gantries) for (const side of [-1, 1]) {
    const aft = x < e.poop.xFwd;
    const base = aft ? e.deck.B + s(xMidBoat) : yBoat;
    const z = side * (aft ? prof.hb(x - 4.8, prof.deckY(x - 4.8)) - 1.9 : prof.hb(x, e.deck.A) - 1.6);
    B.begin('Gantry davit');
    for (const dx of [-4.8, 4.8]) {
      const a = x + dx, foot = z - 1.75 * side, top = base + 7.6;
      B.box('white', a - 0.32, a + 0.32, base, top, foot - 0.4, foot + 0.4);
      // Motor housing, winding drum and paired hoist falls.
      B.box('whitePlain', a - 0.53, a + 0.53, top - 1.5, top - 0.55, foot - 0.75, foot + 0.75);
      const drum = new THREE.CylinderGeometry(0.33, 0.33, 0.86, 16).rotateZ(Math.PI / 2);
      B.add('ironwork', drum.translate(a, top + 0.35, foot));
      for (const off of [-0.2, 0.2]) bar('ironwork', [a + off, top + 0.5, foot], [a + off, top + 0.25, z + side * 2.5], 0.04);
      const jib = [new THREE.Vector3(a, top, foot), new THREE.Vector3(a, top + 0.55, z),
        new THREE.Vector3(a, top + 0.4, z + side * 1.7), new THREE.Vector3(a, top, z + side * 2.5)];
      B.add('varnish', new THREE.TubeGeometry(new THREE.CatmullRomCurve3(jib), 12, 0.24, 8, false));
      bar('white', [a, top - 2.8, foot], [a, top, z + side * 2.5], 0.22);
      for (const dz of [-1, 1]) bar('ironwork', [a, top, z + dz], [a, base + 1, z + dz], 0.05);
    }
    for (const dy of (aft ? [1.55, 3.15, 4.75] : [3.15, 4.75])) {
      B.begin('Gantry boat');
      const m = new THREE.Matrix4().makeTranslation(x, base + dy, z);
      B.add('whitePlain', boat.hull.clone(), undefined, m);
      B.add('varnish', boat.gunwale.clone(), undefined, m);
      B.add('canvas', boat.cover.clone(), undefined, m);
    }
    B.end();
  }
  for (const lb of e.lifeboats) {
    const parts = lb.cutter ? cutter : boat;
    for (const side of [1, -1]) {
      const z = side * (prof.hb(lb.x, e.deck.A) - 1.6) + (lb.cutter ? side * 1.4 : 0);
      // Swung out, the cutters' keels just clear the deck edge (Brady's forward elevation, fitted in the designer).
      const y = yBoat + (lb.cutter ? 1.98 : 1.55);
      const m = new THREE.Matrix4().makeTranslation(lb.x, y, z);
      B.begin(lb.cutter ? 'Emergency cutter' : 'Lifeboat');
      B.add('whitePlain', parts.hull.clone(), undefined, m);
      B.add('varnish', parts.gunwale.clone(), undefined, m);
      B.add('canvas', parts.cover.clone(), undefined, m);
      B.begin('Keel chocks');
      if (!lb.cutter) for (const dx of [-2.6, 2.6]) B.box('ironwork', lb.x + dx - 0.15, lb.x + dx + 0.15, yBoat, y - 1.0, z - 0.5, z + 0.5);
      if (hospital && gantries.includes(lb.x)) continue;
      // Welin double-acting quadrant davits (boat-deck photographs): at the deck edge a cast frame
      // carrying a toothed quadrant, worked by a crank through a worm; a straight tapering arm stands on
      // the quadrant, leaning inboard in the stowed position so its head is over the boat, the falls
      // running down to the boat's lifting hooks.
      const half = lb.cutter ? 3.0 : 3.8;
      for (const dx of [-half, half]) {
        const xd = lb.x + dx, yp = yBoat + 0.62;
        // The cutter's pivot sits inboard of the solid return, even on the
        // narrowing forward side. Its whole quadrant must clear the plate.
        const zp = side * (prof.hb(xd, e.deck.A) - (lb.cutter ? 1.02 : 0.56));
        B.begin('Davit');
        B.box('machinery', xd - 0.22, xd + 0.22, yBoat, yp - 0.05, zp - side * 0.36 - 0.61, zp - side * 0.36 + 0.61);   // frame
        B.box('machinery', xd - 0.32, xd + 0.32, yBoat, yBoat + 0.12, zp - side * 0.3 - 0.65, zp - side * 0.3 + 0.65); // foot plate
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
        B.box('ironwork', xd - 0.12, xd + 0.12, tip.y - 0.45, tip.y - 0.05, tip.z - 0.1, tip.z + 0.1);
        const yHook = y + 0.15;
        for (const offset of [-0.05, 0.05]) {
          const dy = sheerLift(xd + offset);
          rig.push(xd + offset, tip.y - 0.44 + dy, tip.z, xd + offset, yHook + dy, z);
        }
      }
    }
  }
  // Engelhardt collapsibles: C and D on deck inboard of the cutters, A and B on the officers' house roof [P].
  {
    const cl = (x: number, y: number, z: number) => {
      B.begin('Collapsible boat');
      const collapsible = lifeboatParts(8.36, 2.44, 0.45);
      const m = new THREE.Matrix4().makeTranslation(x, y + 0.44, z);
      B.add('whitePlain', collapsible.hull, undefined, m);
      B.add('varnish', collapsible.gunwale, undefined, m);
      B.add('canvas', collapsible.cover, undefined, m);
    };
    const cut = e.lifeboats.find((b) => b.cutter);
    if (cut) for (const side of [1, -1]) cl(cut.x, yBoat, side * 10.35);
    const off = (e.houses as readonly House[]).find((h) => h.name === 'officers');
    if (off) for (const side of [1, -1]) cl(off.x0 + 4.5, yBoat + off.height, side * 5.2);
  }

  B.end();

  // ---------- Ventilator cowls: a vertical trunk, a 90° bend and a bell mouth (white outside, black throat) ----------
  // (A cowl that comes up inside a deckhouse stands on its roof.)
  const roofAt = (x: number, z: number) => Math.max(0, ...(e.houses as readonly House[])
    .filter((h) => x > h.x0 && x < h.x1 && Math.abs(z - h.zOff) < h.halfWidth).map((h) => h.height));
  for (const v of e.vents) {
    B.lift = v.deck === 'boat' ? sheerLift : null;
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
    for (const c of e.cranes) {
      const covered = hospital && c.tall;
      const y0 = covered ? e.deck.B + s(c.x) : prof.deckY(c.x);
      const yPed = c.tall && !covered ? e.deck.B + s(c.x) + 0.3 : y0 + 1.6;    // top of the pedestal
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
          const yd = covered ? e.deck.B + s(tx) : prof.deckY(tx);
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
      B.lift = (xx) => s(xx) - s(x);
      B.box('ironwork', x - lx / 2, x + lx / 2, y0, y0 + 0.75, -lz / 2, lz / 2);
      const top = new THREE.BoxGeometry(lx - 0.1, 0.12, lz - 0.1).translate(x, y0 + 0.81, 0);
      B.add('tarp', top);
      // Battens along the sides.
      for (const zz of [-lz / 2, lz / 2]) B.box('ironwork', x - lx / 2, x + lx / 2, y0 + 0.55, y0 + 0.65, zz - 0.06, zz + 0.06);
    };
    hatch(L - 24, 5.5, 5.2);
    hatch(213.7, 5.4, 5.5);
    B.lift = null;
    // Cargo winches in the forward well, a pair each side of No. 2 hatch (black, reference render).
    {
      const xh = 213.7;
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
      for (const side of [-1, 1]) B.box('machinery', x - 0.26, x + 0.26, y0 + 0.32, y0 + 0.88, side * 0.56 - 0.06, side * 0.56 + 0.06);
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
      B.begin('Hawse bolster');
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
      B.begin('Bower anchor');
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
      const yLo = 5.5, yHi = e.deck.B + s(L), yPaint = prof.blackTopY(L), N = 26;
      B.begin('Stem bar');
      const bar = (key: string, a: number, b: number, n: number) => {
        for (let i = 0; i < n; i++) {
          const y0 = a + ((b - a) * i) / n, y1 = a + ((b - a) * (i + 1)) / n, x0 = tip(y0, false), x1 = tip(y1, false);
          const r = (y: number) => 0.012 + 0.148 * THREE.MathUtils.smoothstep(y, yLo, 10);
          const g = new THREE.CylinderGeometry(r(y1), r(y0), Math.hypot(x1 - x0, y1 - y0) + 0.02, 10, 1, i + 1 < n).rotateZ(-Math.atan2(x1 - x0, y1 - y0));
          B.add(key, g.translate((x0 + x1) / 2 - 0.02, (y0 + y1) / 2, 0));
        }
      };
      bar('antifouling', yLo, e.livery.bootTop, 14);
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
          for (const t of [0, 0.5, 1]) {
            const x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t;
            B.cylinder('white', x, z + dz, y, y + 0.96, 0.027, 0.027, 6);
          }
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
      if (!hospital) for (const side of [1, -1]) ladder(xp + 3.0, yW, xp + 0.05, yP, side * (prof.hb(xp, yP) - 2.2));
      // House end: a ladder each side from the after well up to the open B-deck promenade.
      const xh = e.bridgeDeck.xAft, yB = e.deck.B + s(xh);
      if (!hospital) for (const side of [1, -1]) ladder(xh - 3.0, e.deck.C + s(xh - 3), xh + 0.05, yB, side * (prof.hb(xh, yB) - e.bridgeDeck.aftProm.width / 2));
      // Up to the docking bridge from the poop, from aft (Brady's stern elevation).
      {
        const xd = e.dockingBridge.x, yPd = e.deck.B + s(xd);
        const base = hospital ? yPd + 2.6 : yPd;
        if (hospital) ladder(xd - 8.5, e.deck.B + s(xd - 8.5), xd - 5.8, base, 3.2, 0.8);
        ladder(xd - 3.15, hospital ? base : e.deck.B + s(xd - 3.15), xd - 1.25, base + 2.25, 4.4, 0.8);
      }
      for (const side of [-1, 1]) {
        const xf = e.forecastle.xAft;
        ladder(xf - 2.6, prof.deckY(xf - 2.6), xf, prof.deckY(xf), side * (prof.hb(xf, prof.deckY(xf)) - 1.4));
        ladder(54, prof.aDeckY(54), e.boatDeck.xAft, boatY(e.boatDeck.xAft), side * 6.2);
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
        for (let i = 0; i < 5; i++) {
          const d = z - 0.25 + i * 0.1, h = y0 + 0.49 + i * 0.09;
          B.box('varnish', x - len / 2, x + len / 2, y0 + 0.42, y0 + 0.48, d, d + 0.086);
          const back = z + side * 0.245;
          B.box('varnish', x - len / 2, x + len / 2, h, h + 0.076, back - 0.02, back + 0.02);
        }
        for (const dx of [-len / 2 + 0.1, len / 2 - 0.1]) {
          const back = z + side * 0.26;
          bar('ironwork', [x + dx, y0 + 0.39, back], [x + dx, y0 + 0.92, back], 0.028);
        }
        for (const dx of [-len / 2 + 0.1, len / 2 - 0.1]) B.box('ironwork', dx + x - 0.03, dx + x + 0.03, y0, y0 + 0.5, z - 0.25, z + 0.25);
      };
      // Deck plan: a long bench each side abaft the cranes, and two back to back on the centreline.
      for (const side of [1, -1]) bench(12.4, side * 4.2, 4.0);
      for (const x of [0.9, 11.0, 16.0]) for (const side of [1, -1]) bench(x, side * 0.3, 3.0, -side);
      for (const side of [-1, 1]) {
        B.lift = sheerLift;
        for (const x of [121, 125, 135, 139]) {
          const z = side * 6.45;
          B.begin('Promenade bench');
          for (const dx of [-1.05, 1.05]) {
            B.box('ironwork', x + dx - 0.04, x + dx + 0.04, yBoat, yBoat + 0.48, z - 0.28, z + 0.28);
            B.cylinder('ironwork', x + dx, z - side * 0.25, yBoat, yBoat + 0.95, 0.04);
          }
          for (let j = 0; j < 4; j++) {
            const y = yBoat + 0.52 + j * 0.115;
            B.box('varnish', x - 1.25, x + 1.25, y, y + 0.085, z - side * 0.24 - 0.03, z - side * 0.24 + 0.03);
          }
          B.box('varnish', x - 1.25, x + 1.25, yBoat + 0.43, yBoat + 0.48, z - 0.26, z + 0.26);
        }
        B.lift = null;
      }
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
      B.box('brass', xw - 0.65, xw + 0.2, yw - 0.1, yw + 0.04, -0.63, 0.63);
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
  }

  const materials: Record<string, THREE.Material> = {
    deck: mats.deck, white: mats.white, whiteShade: mats.whiteShade, whiteScreen: mats.whiteScreen, rail: mats.rail, paint: mats.paint, paintBoth: mats.paintBoth,
  };
  const castShadow = new Set(['white', 'whiteScreen', 'buff', 'funnelBuff', 'black', 'whitePlain', 'roof', 'canvas', 'machinery', 'ironwork', 'tarp', 'varnish']);
  const group = B.build(materials, { castShadow });
  group.name = 'exterior';

  const rigMat = new THREE.LineBasicNodeMaterial({ color: 0x2a2826, transparent: true, depthWrite: false });
  rigMat.positionNode = shader.bentPosition();
  // A line is never thinner than a pixel, so wire is faded by the share of one it would cover: no cage round her from afar.
  const metresAPixel = positionView.z.negate().mul(2).div(cameraProjectionMatrix.element(1).y.mul(screenSize.y));
  rigMat.opacityNode = clamp(float(0.08).div(metresAPixel), 0.3, 0.92).mul(materialOpacity);
  const rigGeo = new THREE.BufferGeometry();
  rigGeo.setAttribute('position', new THREE.Float32BufferAttribute(rig, 3));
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
export function lifeboatParts(len: number, beam: number, depth: number) {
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

// Small, double-sided flags in the same moving part as their staff. All
// colours share the same folds so the design stays on the cloth from aft.
function ensign(builder: GeoBuilder, x: number, y: number, rake: number, kind: 'star' | 'stripes' | 'blue' | 'hospital') {
  const length = kind === 'blue' ? 3.45 : 2.25, height = length / 2;
  const point = (u: number, v: number) => {
    const notch = kind === 'star' ? 0.43 * (1 - Math.abs(v * 2 - 1)) : 0;
    const d = u * (1 - notch);
    return [x + rake * v * height - length * d, y - height * v - 0.18 * d, d * 0.3 * Math.sin(10 * d + v)];
  };
  const faces = new Map<string, number[]>();
  const cols = 36, rows = kind === 'stripes' ? 13 : 20;
  for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
    const u = i / cols, v = j / rows, a = (i + 1) / cols, b = (j + 1) / rows;
    const du = (u + a) / 2, dv = (v + b) / 2;
    let key = 'buntingRed';
    if (kind === 'blue') {
      key = 'buntingBlue';
      if (du < 0.5 && dv < 0.5) {
        const cross = Math.min(Math.abs(du - 0.25) * 2, Math.abs(dv - 0.25));
        if (Math.min(Math.abs(du - dv), Math.abs(du + dv - 0.5)) < 0.045 || cross < 0.09) key = 'whitePlain';
        if (cross < 0.052) key = 'buntingRed';
      }
    } else if (kind === 'hospital') {
      const dx = Math.abs(du - 0.5) * 2, dy = Math.abs(dv - 0.5);
      key = Math.max(dx, dy) < 0.33 && Math.min(dx, dy) < 0.11 ? 'buntingRed' : 'whitePlain';
    } else if (kind === 'stripes') {
      key = du < 0.4 && j < 7 ? 'buntingBlue' : j % 2 ? 'whitePlain' : 'buntingRed';
    } else {
      const dx = du * 2 - 0.57, dy = dv - 0.5;
      if (Math.hypot(dx, dy) < 0.21 + 0.085 * Math.cos(5 * Math.atan2(dx, -dy))) key = 'whitePlain';
    }
    const vertices = faces.get(key) ?? [];
    vertices.push(...point(u, v), ...point(a, v), ...point(a, b), ...point(u, v), ...point(a, b), ...point(u, b));
    faces.set(key, vertices);
  }
  for (const [key, vertices] of faces) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    builder.add(key, g);
    // Reuse the unused window channel of plain paint. Negative x marks cloth.
    const attr = g.getAttribute('win');
    for (let i = 0; i < vertices.length; i += 3) {
      const v = (y - vertices[i + 1] - 0.18 * (x - vertices[i]) / length) / (height * (1 + rake * 0.18 / length));
      const distance = x + rake * height * v - vertices[i];
      attr.setXYZW(i / 3, -1, Math.max(0, distance), v, length);
    }
  }
}
