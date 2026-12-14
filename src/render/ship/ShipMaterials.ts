import * as THREE from 'three/webgpu';
import { bentNormal, bentPosition } from './ShipBend';
import * as TSL from 'three/tsl';

// TSL's TypeScript typings fight generic shader code; the node graph is checked when it compiles.
const {
  abs, attribute, clamp, color, float, floor, fract, fwidth, hash, length, materialOpacity, max, min, mix, faceDirection, normalLocal, positionGeometry,
  select, smoothstep, uniform, vec2,
} = TSL as any;

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Materials of the procedural ship. Small details (windows, portholes, deck planks) are drawn by
 * the shaders from per-vertex parameters instead of geometry, so the model stays cheap to draw.
 *
 * Colours from contemporary descriptions and colour photographs of Olympic-class paintwork:
 * white superstructure, buff ("White Star buff") funnels and ventilators with black tops,
 * pine/teak deck planking, black hull, red-brown antifouling.
 */

/** 1 while the main camera is above the sea (then the water's mirror pass must not show what is under it). */
export const mainCameraAbove = uniform(1);

/**
 * Mask for the ship's materials: in the sea's planar-reflection pass (a mirrored camera below the
 * surface) the parts of the ship under water are dropped, or the mirror would show the submerged hull.
 */
export function reflectionMask(): any {
  const { cameraPosition, positionWorld } = TSL as any;
  return cameraPosition.y.lessThan(0).and(mainCameraAbove.greaterThan(0.5)).and(positionWorld.y.lessThan(0)).not();
}

/** 1 when the ship's lights are on (the electric plant is running), 0 when they fail. */
export const shipLights = uniform(1);
/** 0 by day … 1 at night: lit windows only show up once it is dark enough. */
export const darkness = uniform(0);

const WARM = color(0xffd9a0);

/**
 * Window/porthole mask from the `win` attribute (see GeoBuilder). Returns 0…1 coverage,
 * anti-aliased with fwidth so distant windows fade to an average instead of shimmering.
 */
export function windowMask(): any {
  const win = attribute('win', 'vec4') as any;
  const spacing = win.x, width = win.y, sill = win.z, h = win.w;
  // Along-wall coordinate: x on side walls, z on end walls.
  const along = select(abs(normalLocal.x).greaterThan(0.5), positionGeometry.z, positionGeometry.x);
  const cell = fract(along.div(max(spacing, 1e-3))).sub(0.5).mul(spacing); // metres from the opening centre
  const y = positionGeometry.y;
  const aa = max(fwidth(along), fwidth(y)).mul(0.75).add(1e-4);
  // Rectangular window
  const rx = smoothstep(width.mul(0.5).add(aa), width.mul(0.5).sub(aa), abs(cell));
  const ry = smoothstep(sill.sub(aa), sill.add(aa), y).mul(smoothstep(sill.add(h).add(aa), sill.add(h).sub(aa), y));
  // Round porthole (h < 0): diameter |h| centred at sill + |h|/2
  const d = abs(h);
  const r = length(vec2(cell, y.sub(sill.add(d.mul(0.5)))));
  const round = smoothstep(d.mul(0.5).add(aa), d.mul(0.5).sub(aa), r);
  // Large windows are divided by a white mullion and transom (casement frames).
  const big = width.greaterThan(0.75).and(h.greaterThan(0.75));
  const mull = smoothstep(float(0.035).add(aa), float(0.035).sub(aa).max(0), abs(cell));
  const tr = smoothstep(float(0.03).add(aa), float(0.03).sub(aa).max(0), abs(y.sub(sill.add(h.mul(0.68)))));
  const frame = select(big, max(mull, tr), float(0)).mul(clamp(float(1).sub(aa.mul(12)), 0, 1));
  const m = select(h.lessThan(0), round, rx.mul(ry).mul(float(1).sub(frame)));
  return select(spacing.greaterThan(0), m, float(0));
}

function glassMix(base: any, mask: any, lit = 0.9): { colorNode: any; emissiveNode: any } {
  const glass = color(0x0e1316);
  return {
    colorNode: mix(base, glass, mask),
    emissiveNode: WARM.mul(mask.mul(shipLights).mul(darkness).mul(lit * 1.6)),
  };
}

/**
 * Plain paints and finishes: one colour, gloss and metalness over the whole part (and, for lamps and
 * lit glass, a glow while the dynamos run). They differ only in these numbers, so GeoBuilder writes
 * them into the vertices and merges all such parts into one or two draws; each used to be a draw of
 * its own in every pass, for every piece of a broken hull.
 */
export interface Paint {
  color: number; rough: number; metal?: number;
  /** Thin sheets, seen from both sides. */
  both?: boolean;
  /** Light given off: colour, strength by day, and what darkness adds. */
  glow?: number; day?: number; night?: number;
  /** Sooty patches (0…1: how much darker the worst are). */
  soot?: number;
}
export const PAINTS: Record<string, Paint> = {
  // Plain white for small parts (rails, davits, boat covers) — no window logic.
  whitePlain: { color: 0xece9e0, rough: 0.55, both: true },
  // Roofs of deckhouses: painted canvas-covered steel, slightly grey from soot.
  roof: { color: 0xc5c1b5, rough: 0.85, soot: 0.0825 },
  // Lifeboat covers (canvas).
  canvas: { color: 0xd6d0bf, rough: 0.95, both: true },
  // Dome glazing (wrought-iron and glass): dark glass with a faint sky reflection.
  glass: { color: 0x2b3a40, rough: 0.15, metal: 0.2, glow: 0xffd9a0, night: 0.6 },
  // Funnel / ventilator buff and black tops.
  buff: { color: 0xc08a4a, rough: 0.6 },
  black: { color: 0x0c0c0c, rough: 0.75 },
  // Bare/dark steel fittings (winches, bollards, anchor gear).
  ironwork: { color: 0x1d1f20, rough: 0.5, metal: 0.3 },
  anchor: { color: 0x3a3836, rough: 0.6, metal: 0.25 },
  // The hull's own colours, for what is built onto the shell.
  antifouling: { color: 0x6e2418, rough: 0.85 },
  gilt: { color: 0xc49a3c, rough: 0.5 },
  // Deck machinery (windlass, capstans, winches): dark green enamel, as in colour views of the class.
  machinery: { color: 0x24382d, rough: 0.45, metal: 0.1 },
  // Hatch tarpaulins (tarred canvas) and the coamings' black paint.
  tarp: { color: 0x3a3530, rough: 0.9 },
  // Navigation and deck lamps: the glass glows while the dynamos run, brighter at night.
  lampWhite: { color: 0xfff4dc, rough: 0.2, glow: 0xfff0d0, day: 0.2, night: 6 },
  lampRed: { color: 0x7a0a0a, rough: 0.2, glow: 0xff2010, day: 0.2, night: 6 },
  lampGreen: { color: 0x0a5a1e, rough: 0.2, glow: 0x20ff60, day: 0.2, night: 6 },
  varnish: { color: 0x9a6a3a, rough: 0.45 },   // varnished teak / "mast colour"
  // Brass (whistles, bells).
  brass: { color: 0xb08d4c, rough: 0.35, metal: 0.85 },
  // Interior: painted steel decks and bulkheads seen through holes, the cutaway and the break.
  interior: { color: 0x6b625a, rough: 0.9, both: true },
  interiorDeck: { color: 0x4d4741, rough: 0.95, both: true },
};

/** Material of the merged plain-painted parts (attributes written by GeoBuilder from PAINTS). */
function paintMaterial(side: THREE.Side) {
  const m = new THREE.MeshStandardNodeMaterial({ side });
  const tint = attribute('tint', 'vec4') as any, finish = attribute('finish', 'vec4') as any, glow = attribute('glow', 'vec3') as any;
  const soot = hash(floor(positionGeometry.x.mul(0.35)).add(floor(positionGeometry.z.mul(0.5)).mul(31))).mul(tint.w);
  m.colorNode = tint.xyz.mul(float(1).sub(soot));
  m.roughnessNode = finish.x;
  m.metalnessNode = finish.y;
  m.emissiveNode = glow.mul(shipLights).mul(finish.z.add(darkness.mul(finish.w)));
  return m;
}

export function makeShipMaterials() {
  // White paint with drawn windows (superstructure, deckhouses).
  const white = new THREE.MeshStandardNodeMaterial({ roughness: 0.6, metalness: 0 });
  {
    const m = windowMask();
    // Slight dirt/streak variation down the walls so large white areas don't look flat.
    const streak = hash(floor(positionGeometry.x.mul(1.3)).add(floor(positionGeometry.z.mul(1.3)).mul(17))).mul(0.04);
    const g = glassMix(color(0xeeebe2).mul(float(0.97).add(streak)), m);
    white.colorNode = g.colorNode;
    white.emissiveNode = g.emissiveNode;
    white.roughnessNode = mix(float(0.55), float(0.04), m);
    white.metalnessNode = m.mul(0.0);
  }

  // The same paint in the shade of a covered promenade (under the deck overhead, ≈45 % of the light
  // reaches the inner wall): reads as the deep shadow of the open A-deck bays, as in every photograph.
  const whiteShade = new THREE.MeshStandardNodeMaterial({ roughness: 0.6, metalness: 0 });
  {
    const m = windowMask();
    const g = glassMix(color(0xeeebe2).mul(0.42), m);
    whiteShade.colorNode = g.colorNode;
    whiteShade.emissiveNode = g.emissiveNode;
    whiteShade.roughnessNode = mix(float(0.6), float(0.04), m);
  }

  // Deck planking: ~5 in wide yellow pine planks with dark caulked seams, staggered butts.
  const deck = new THREE.MeshStandardNodeMaterial({ roughness: 0.85, metalness: 0 });
  {
    const W = 0.127, L = 6.1; // plank width, plank length (m)
    const zq = positionGeometry.z.div(W);
    const plank = floor(zq);
    const xq = positionGeometry.x.add(hash(plank).mul(L)).div(L);
    const aaz = fwidth(zq).add(1e-4), aax = fwidth(xq).add(1e-4);
    const seamZ = smoothstep(float(0.07).add(aaz), float(0.07).sub(aaz).max(0), min(fract(zq), float(1).sub(fract(zq))));
    const seamX = smoothstep(float(0.004).add(aax), float(0).max(float(0.004).sub(aax)), min(fract(xq), float(1).sub(fract(xq))));
    // Fade seams with distance (fwidth large) to the average tone.
    const fade = clamp(float(1).sub(aaz.mul(3)), 0, 1);
    // Holystoned yellow pine: warm tan, plank to plank variation, black pitch in the seams.
    const tone = hash(plank.add(floor(xq).mul(131))).mul(0.22).add(0.86);
    const grain = hash(floor(positionGeometry.x.mul(9)).add(plank.mul(7))).mul(0.06).add(0.97);
    const wood = color(0xa1805a).mul(tone).mul(grain);
    deck.colorNode = mix(wood, color(0x2a2119), max(seamZ, seamX).mul(fade).mul(0.85));
    deck.roughnessNode = float(0.8).add(hash(plank).mul(0.1));
  }

  // Railings: one alpha-tested quad per run, the stanchions and rails drawn by the shader.
  const rail = new THREE.MeshStandardNodeMaterial({ color: 0xece9e0, roughness: 0.55, metalness: 0, side: THREE.DoubleSide });
  {
    const along = select(abs(normalLocal.x).greaterThan(0.5), positionGeometry.z, positionGeometry.x);
    // Rail quads use `win` as (unused, base slope, base intercept, height): base(x) = slope·x + intercept.
    const rw = attribute('win', 'vec4') as any;
    const yRel = positionGeometry.y.sub(rw.y.mul(positionGeometry.x).add(rw.z)).div(max(rw.w, 0.01));
    const aa = fwidth(along).add(1e-4);
    const stanchion = smoothstep(float(0.03).add(aa), float(0.03).sub(aa).max(0), abs(fract(along.div(1.5)).sub(0.5)).mul(1.5));
    const aay = fwidth(yRel).add(1e-4);
    const bar = (c: number, w: number) => smoothstep(float(w).add(aay), float(w).sub(aay).max(0), abs(yRel.sub(c)));
    const rails = max(max(bar(0.97, 0.03), bar(0.62, 0.02)), max(bar(0.33, 0.02), bar(0.05, 0.02)));
    // Distant railings blur to a faint line rather than vanishing or aliasing.
    const far = clamp(aa.mul(4), 0, 1);
    rail.opacityNode = mix(max(stanchion, rails), float(0.35), far).mul(materialOpacity);
    rail.alphaTest = 0.3;
  }

  const all = { white, whiteShade, deck, rail, paint: paintMaterial(THREE.FrontSide), paintBoth: paintMaterial(THREE.DoubleSide) };
  // Everything built in the ship frame follows the hull girder's bending.
  for (const m of Object.values(all)) {
    m.positionNode = bentPosition();
    m.normalNode = bentNormal(normalLocal.mul(faceDirection));
    m.maskNode = reflectionMask();
  }
  return all;
}
export type ShipMaterials = ReturnType<typeof makeShipMaterials>;

/** The same finishes for parts that have been cut open: seen from inside as well. */
export function cutMaterials(m: ShipMaterials): Record<string, THREE.Material> {
  const both = (src: THREE.MeshStandardNodeMaterial) => {
    const c = new THREE.MeshStandardNodeMaterial({ roughness: src.roughness, metalness: src.metalness, side: THREE.DoubleSide });
    for (const k of ['colorNode', 'emissiveNode', 'roughnessNode', 'metalnessNode', 'positionNode', 'normalNode', 'maskNode'] as const) (c as any)[k] = (src as any)[k];
    return c;
  };
  return { white: both(m.white), whiteShade: both(m.whiteShade), deck: both(m.deck), rail: m.rail, paint: m.paintBoth, paintBoth: m.paintBoth };
}
