import type { OffsetTable } from './HullForm';

/** Plain triangle mesh in the ship frame (no three.js, so it can be used in workers/tests). */
export interface TriMesh {
  positions: Float32Array; // xyz
  indices: Uint32Array;
}

/** Signed volume of a closed mesh (positive ⇔ outward-facing winding). */
export function signedVolume(m: TriMesh): number {
  const p = m.positions, idx = m.indices;
  let v = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1])
       - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c])
       + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
}

function flipIfInside(m: TriMesh) {
  if (signedVolume(m) >= 0) return;
  const idx = m.indices;
  for (let t = 0; t < idx.length; t += 3) {
    const tmp = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = tmp;
  }
}

/**
 * Builds closed hull meshes from a table of offsets.
 *  - `shell`: bottom + both sides (smooth-shaded render surface)
 *  - `deck`:  the deck cap (flat, separate vertices so it shades crisply)
 *  - `closed`: shell + deck together, watertight, for hydrostatics
 */
export function buildHullMeshes(table: OffsetTable) {
  const S = table.sections.length;
  const R = table.sections[0].y.length;

  // Shell: per station, a polyline across the bottom and up the starboard side, mirrored to port.
  // Columns: 0 = keel centre, 1..R = (hb_k, y_k)
  const cols = R + 1;
  const shellPos: number[] = [];
  const pushSide = (sign: number) => {
    for (const s of table.sections) {
      shellPos.push(s.x, s.y[0], 0);
      for (let k = 0; k < R; k++) shellPos.push(s.x, s.y[k], sign * s.hb[k]);
    }
  };
  pushSide(1);
  pushSide(-1);
  const shellIdx: number[] = [];
  for (let side = 0; side < 2; side++) {
    const off = side * S * cols;
    for (let i = 0; i < S - 1; i++) {
      for (let j = 0; j < cols - 1; j++) {
        const a = off + i * cols + j, b = a + 1, c = a + cols, d = c + 1;
        if (side === 0) shellIdx.push(a, c, b, b, c, d);
        else shellIdx.push(a, b, c, b, d, c);
      }
    }
  }

  // Deck: strip between port and starboard deck edges.
  const deckPos: number[] = [];
  for (const s of table.sections) {
    const yt = s.y[R - 1], hb = s.hb[R - 1];
    deckPos.push(s.x, yt, hb, s.x, yt, -hb);
  }
  const deckIdx: number[] = [];
  for (let i = 0; i < S - 1; i++) {
    const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
    deckIdx.push(a, c, b, b, c, d);
  }

  // Closed mesh = shell + deck (deck vertices appended).
  const nShell = shellPos.length / 3;
  const closed: TriMesh = {
    positions: new Float32Array([...shellPos, ...deckPos]),
    indices: new Uint32Array([...shellIdx, ...deckIdx.map((i) => i + nShell)]),
  };
  flipIfInside(closed);

  // Re-derive render meshes from the (possibly flipped) closed winding so they face outward too.
  const shell: TriMesh = { positions: new Float32Array(shellPos), indices: closed.indices.slice(0, shellIdx.length) };
  const deck: TriMesh = {
    positions: new Float32Array(deckPos),
    indices: closed.indices.slice(shellIdx.length).map((i) => i - nShell),
  };
  return { shell, deck, closed };
}

/**
 * Closed mesh of one piece of a broken hull: the hull between two stations with flat caps across
 * the cut ends (the torn section, open to the sea through the breach the flooding model adds).
 */
export function buildSegmentMesh(table: OffsetTable): TriMesh {
  const { closed } = buildHullMeshes(table);
  const pos = Array.from(closed.positions), idx = Array.from(closed.indices);
  const R = table.sections[0].y.length;
  const ends = [table.sections[0], table.sections[table.sections.length - 1]];
  ends.forEach((s, e) => {
    if (s.hb.every((h) => h < 1e-3)) return; // already closed (stem / stern point)
    const outward = e === 0 ? -1 : 1;
    // Outline: keel centre, starboard side up, deck to port, port side down.
    const ring: [number, number][] = [[s.y[0], 0]];
    for (let k = 0; k < R; k++) ring.push([s.y[k], s.hb[k]]);
    for (let k = R - 1; k >= 0; k--) ring.push([s.y[k], -s.hb[k]]);
    const base = pos.length / 3;
    let cy = 0;
    for (const [y] of ring) cy += y;
    cy /= ring.length;
    pos.push(s.x, cy, 0);
    for (const [y, z] of ring) pos.push(s.x, y, z);
    // One winding for the whole cap, from the outline's own sense of rotation. Deciding triangle by
    // triangle folds the cap over where the centre does not see all of the outline (the wineglass
    // sections aft): the hull is then not closed, and the net force on it grows with depth.
    let twice = 0;
    for (let k = 0; k < ring.length; k++) {
      const [ya, za] = ring[k], [yb, zb] = ring[(k + 1) % ring.length];
      twice += ya * zb - za * yb;
    }
    const ccw = Math.sign(twice) === outward;
    for (let k = 0; k < ring.length; k++) {
      const a = base + 1 + k, b = base + 1 + ((k + 1) % ring.length);
      if (ccw) idx.push(base, a, b); else idx.push(base, b, a);
    }
  });
  return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
}
