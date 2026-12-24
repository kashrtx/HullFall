import * as THREE from 'three/webgpu';
import { attached, playerShader } from './ShipBend';
import { exterior } from '../../ship/titanic/exterior';
import * as TSL from 'three/tsl';
import { noiseMap } from '../Textures';

// TSL's TypeScript typings fight generic shader code; the node graph is checked when it compiles.
const {
  abs, attribute, clamp, color, float, floor, fract, fwidth, hash, length, materialOpacity, max, min, mix, faceDirection, normalLocal, positionGeometry,
  select, smoothstep, step, texture, uniform, vec2, vec3,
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
// Ship-space apparent wind, speed and simulation clock.
export const { flagWind, shipLights } = playerShader;
/** 0 by day … 1 at night: lit windows only show up once it is dark enough. */
export const darkness = uniform(0);
/** Surface water left by rain, shared by the liners in the same weather. */
export const rainFilm = uniform(0);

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

/**
 * Depth for openings that have none (they are drawn on a flat wall): the lintel and the side toward the sun's usual
 * quarter shade the glass, a room or its curtains stand behind it, no two alike, and round it a frame stands proud
 * of the wall, dark under the sill where the rain has run.
 */
function windowLook(): { glass: any; around: any; room: any } {
  const win = attribute('win', 'vec4') as any, p = positionGeometry;
  const along = select(abs(normalLocal.x).greaterThan(0.5), p.z, p.x), at = along.div(max(win.x, 1e-3));
  const cell = fract(at).sub(0.5).mul(win.x), w = max(win.y, 0.05), h = max(abs(win.w), 0.05);
  const u = cell.div(w), v = p.y.sub(win.z).div(h), aa = max(fwidth(along), fwidth(p.y)).add(1e-4);
  const id = floor(at).add(floor(win.z.mul(3)).mul(173)), r1 = hash(id.add(4000)), r2 = hash(id.add(9000));
  // A roller blind part of the way down in some, curtains drawn to the sides in others.
  const blind = smoothstep(0.0, 0.03, v.sub(float(1).sub(r2.mul(0.45)))).mul(float(1).sub(step(0.4, r1)));
  const drape = smoothstep(0.0, 0.04, abs(u).sub(r2.mul(0.18).add(0.22))).mul(step(0.4, r1)).mul(float(1).sub(step(0.85, r1)));
  const folds = fract(u.mul(11)).sub(0.5).abs().mul(0.5).add(0.6);
  let glass: any = mix(color(0x0b1013), color(0x35434b), smoothstep(0, 1, v).mul(r1.mul(0.5).add(0.5)));
  glass = mix(glass, color(0x8c8270).mul(folds), max(blind, drape).mul(0.75));
  // The wall's own thickness.
  const lintel = smoothstep(float(0.11).div(h), 0, float(1).sub(v)), jamb = smoothstep(float(0.08).div(w), 0, u.add(0.5));
  glass = glass.mul(float(1).sub(max(lintel, jamb).mul(0.8)));
  const room = r2.mul(0.5).add(0.55).mul(float(1).sub(max(blind, drape).mul(0.45))).mul(float(1).sub(lintel.mul(0.6)));
  // Outside it: the frame's shadow, and the run below the sill. (Gone before it could shimmer.)
  const square = max(abs(cell).sub(w.mul(0.5)), max(win.z.sub(p.y), p.y.sub(win.z.add(h))));
  const round = length(vec2(cell, p.y.sub(win.z.add(h.mul(0.5))))).sub(h.mul(0.5)), out = select(win.w.lessThan(0), round, square);
  const ring = smoothstep(0.075, 0.03, out).mul(step(-0.01, out)).mul(0.32);
  const below = smoothstep(win.z.sub(0.75), win.z, p.y).mul(step(p.y, win.z)).mul(smoothstep(w.mul(0.55), w.mul(0.25), abs(cell))).mul(0.16);
  const near = clamp(float(1.25).sub(aa.mul(9)), 0.15, 1);
  const around = select(win.x.greaterThan(0), float(1).sub(max(ring, below).mul(near)), float(1));
  return { glass, around, room };
}

function glassMix(shipLights: typeof playerShader.lampPower, base: any, mask: any, lit: any = float(0.9)): { colorNode: any; emissiveNode: any } {
  const W = windowLook();
  return {
    colorNode: mix(base.mul(W.around), W.glass, mask),
    emissiveNode: WARM.mul(mask.mul(shipLights).mul(darkness).mul(lit).mul(W.room).mul(1.9)),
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
  /** Its `glow` is the deck lamps' light thrown up onto it: strongest at the boat deck, gone a funnel's height above. */
  spill?: boolean;
  /** Sooty patches (0…1: how much darker the worst are). */
  soot?: number;
}
export const PAINTS: Record<string, Paint> = {
  // Plain white for small parts (rails, davits, boat covers) — no window logic.
  buntingRed: { color: 0xb42128, rough: 0.94, both: true },
  buntingBlue: { color: 0x172f59, rough: 0.94, both: true },
  whitePlain: { color: 0xece9e0, rough: 0.55, both: true },
  // Roofs of deckhouses: painted canvas-covered steel, slightly grey from soot.
  roof: { color: 0xa5a196, rough: 0.8, soot: 0.12 },
  // Lifeboat covers (canvas).
  canvas: { color: 0xbcb3a0, rough: 0.95, both: true, soot: 0.06 },
  // Dome glazing (wrought-iron and glass): dark greenish glass with a faint sky reflection; at night the staircase lights
  // show through it, a lantern rather than a lamp.
  glass: { color: 0x2f4044, rough: 0.15, metal: 0.2, glow: 0xffd9a0, night: 0.28 },
  // The navigating bridge's windows: kept dark at night so the watch can see out; a faint glow only.
  glassDark: { color: 0x1a2328, rough: 0.12, metal: 0.2, glow: 0xffd9a0, night: 0.06 },
  // Funnel / ventilator buff and black tops.
  buff: { color: 0xe3b373, rough: 0.5, soot: 0.03 },
  // The funnels' own buff: at night the boat deck's lamps and lit deckhouses light them from below, as both reference
  // night views show. No floodlights (none are recorded on her): it is spill, and goes out with the lights.
  funnelBuff: { color: 0xe3b373, rough: 0.46, soot: 0.03, glow: 0xffc98e, night: 1.05, spill: true },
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

/**
 * Use and weather, for any part built in the ship's frame: `patch` (uneven, metres across), `fine` (a hand across) and
 * `run` (0 but where dirt has washed down a wall), each 0…1. Three looks at one shared texture.
 */
function grime(): { patch: any; fine: any; run: any } {
  const p = positionGeometry, along = select(abs(normalLocal.x).greaterThan(0.5), p.z, p.x), wall = float(1).sub(smoothstep(0.4, 0.7, abs(normalLocal.y)));
  const at = mix(p.xz, vec2(along, p.y), wall);
  const a = texture(noiseMap(), at.div(13)), b = texture(noiseMap(), at.div(1.7)), r = texture(noiseMap(), vec2(along.div(2.3), p.y.div(19)));
  return { patch: a.r, fine: b.g, run: smoothstep(0.62, 1, r.b).mul(wall) };
}

/** Material of the merged plain-painted parts (attributes written by GeoBuilder from PAINTS). */
function paintMaterial(shipLights: typeof playerShader.lampPower, side: THREE.Side) {
  const m = new THREE.MeshStandardNodeMaterial({ side });
  const tint = attribute('tint', 'vec4') as any, finish = attribute('finish', 'vec4') as any, glow = attribute('glow', 'vec3') as any;
  const g = grime();
  m.colorNode = tint.xyz.mul(float(1).sub(min(0.92, g.patch.mul(tint.w.mul(2.2))))).mul(g.patch.mul(-0.1).add(g.fine.mul(0.06)).add(1.02)).mul(mix(vec3(1), vec3(0.72, 0.65, 0.56), g.run.mul(0.42)));
  m.roughnessNode = clamp(finish.x.add(g.patch.sub(0.5).mul(0.16)), 0.05, 1);
  m.metalnessNode = finish.y;
  // Spill is marked by a negative day glow (see GeoBuilder): a warm pool at the funnel's foot, brighter on the sides
  // toward the rows of lamps along the boats, fading up into the dark.
  const spill = finish.z.lessThan(0), up = max(positionGeometry.y.sub(exterior.deck.boat), 0);
  const pool = up.div(-3.2).exp().mul(1.15).add(up.div(-10).exp().mul(0.22)).mul(abs(normalLocal.z).mul(0.6).add(0.5)).mul(attached);
  m.emissiveNode = glow.mul(shipLights).mul(select(spill, darkness.mul(finish.w).mul(pool), max(finish.z, 0).add(darkness.mul(finish.w))));
  return m;
}

export function makeShipMaterials(shader = playerShader) {
  // White paint with drawn windows (superstructure, deckhouses).
  const white = new THREE.MeshStandardNodeMaterial({ roughness: 0.6, metalness: 0 });
  {
    const m = windowMask();
    // Dirt washed down the walls, seams between the plates (seen close), paint of uneven gloss.
    const w = grime(), p = positionGeometry, along = select(abs(normalLocal.x).greaterThan(0.5), p.z, p.x), aa = fwidth(along).add(1e-4);
    const seam = smoothstep(float(0.018).add(aa), 0, abs(fract(along.div(5.5)).sub(0.5)).mul(5.5)).mul(clamp(float(1).sub(aa.mul(14)), 0, 1));
    const paint = color(0xeeebe2).mul(w.patch.mul(0.05).add(0.95)).mul(mix(vec3(1), vec3(0.74, 0.67, 0.57), w.run.mul(0.42))).mul(seam.mul(-0.22).add(1));
    const g = glassMix(shader.lampPower, paint, m);
    white.colorNode = g.colorNode;
    white.emissiveNode = g.emissiveNode;
    white.roughnessNode = mix(w.patch.mul(0.22).add(0.42), float(0.04), m);
    white.metalnessNode = m.mul(0.3);   // (glass takes the sky)
  }

  // The windowed screen of the A-deck promenade, its lamps lit at night nearly as bright as the rooms, and the
  // bridge-wing cabs, which are kept dark for the watch. One material for both (one draw): the screen's windows
  // are told by their wider pitch.
  const whiteScreen = new THREE.MeshStandardNodeMaterial({ roughness: 0.6, metalness: 0 });
  {
    const m = windowMask();
    const screen = (attribute('win', 'vec4') as any).x.greaterThan(exterior.aDeck.windowPitch - 0.1);
    const g = glassMix(shader.lampPower, color(0xeeebe2), m, select(screen, float(0.82), float(0.05)));
    whiteScreen.colorNode = g.colorNode;
    whiteScreen.emissiveNode = g.emissiveNode;
    whiteScreen.roughnessNode = mix(float(0.5), float(0.04), m);
    whiteScreen.metalnessNode = m.mul(0.3);
  }

  // The same paint in the shade of a covered promenade (under the deck overhead, ≈45 % of the light
  // reaches the inner wall): reads as the deep shadow of the open A-deck bays, as in every photograph.
  const whiteShade = new THREE.MeshStandardNodeMaterial({ roughness: 0.6, metalness: 0 });
  {
    const m = windowMask();
    const g = glassMix(shader.lampPower, color(0xeeebe2).mul(0.42), m);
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
    const board = hash(plank.add(floor(xq).mul(131)));
    const resolved = smoothstep(1.1, 0.18, aaz);
    const tone = mix(0.97, board.mul(0.22).add(0.86), resolved);
    // Grain along each plank (its own piece of the pattern), and the wear and damp of a whole deck.
    const fibre = texture(noiseMap(), vec2(positionGeometry.x.div(2.6).add(hash(plank).mul(7)), positionGeometry.z.div(0.31))), worn = texture(noiseMap(), positionGeometry.xz.div(21)).toVar();
    const grain = fibre.r.mul(0.16).add(0.92).mul(worn.r.mul(0.2).add(0.88));
    const wood = mix(color(0xa1805a), color(0x8f8674), worn.g.mul(0.55)).mul(tone).mul(grain);
    // Water collects first in caulking and low spots. Reuse the grain
    // and wear maps so highlights follow the boards without another pass.
    const joint = max(seamZ, seamX).mul(fade);
    const damp = clamp(rainFilm.mul(worn.b.mul(0.8).add(0.65)).add(joint.mul(rainFilm).mul(0.4)), 0, 1).toVar();
    deck.colorNode = mix(wood, color(0x2a2119), joint.mul(0.85)).mul(float(1).sub(damp.mul(0.29)));
    const dry = float(0.65).add(board.sub(0.5).mul(0.1).mul(resolved)).add(worn.r.mul(0.25));
    deck.roughnessNode = mix(dry, fibre.g.mul(0.11).add(0.2), damp);
    const across = fibre.g.sub(0.5).mul(0.045).add(fract(zq).sub(0.5).mul(seamZ).mul(0.13)).mul(resolved);
    deck.normalNode = shader.bentNormal(normalLocal.add(vec3(0, 0, across.mul(abs(normalLocal.y)))).normalize().mul(faceDirection));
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

  const all = { white, whiteShade, whiteScreen, deck, rail, paint: paintMaterial(shader.lampPower, THREE.FrontSide), paintBoth: paintMaterial(shader.lampPower, THREE.DoubleSide) };
  // Everything built in the ship frame follows the hull girder's bending.
  for (const m of Object.values(all)) {
    m.positionNode = shader.bentPosition();
    if (m !== deck) m.normalNode = shader.bentNormal(normalLocal.mul(faceDirection));
    m.maskNode = reflectionMask();
  }
  const cloth = attribute('win', 'vec4');
  const d = cloth.y, v = cloth.z, wind = shader.flagWind;
  const taut = smoothstep(0, 8, wind.z);
  const phase = wind.w.mul(wind.z.min(22).mul(0.35).add(3)).sub(d.mul(3.5)).add(v.mul(1.8));
  const wave = phase.sin().mul(0.115).add(phase.mul(1.91).add(v).sin().mul(0.038)).mul(d).mul(taut);
  const run = d.mul(taut.mul(0.77).add(0.2));
  const drop = d.mul(taut.oneMinus().mul(0.79).add(0.08));
  const delta = vec3(d.add(run.mul(wind.x)).sub(wave.mul(wind.y)),
    d.div(max(cloth.w, 0.1)).mul(0.18).sub(drop).add(wave.mul(0.29)),
    run.mul(wind.y).add(wave.mul(wind.x)).sub(positionGeometry.z));
  all.paintBoth.positionNode = (shader.bentPosition() as any).add(select(cloth.x.lessThan(0), delta.mul(attached), vec3(0)));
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
  return { white: both(m.white), whiteShade: both(m.whiteShade), whiteScreen: both(m.whiteScreen), deck: both(m.deck), rail: m.rail, paint: both(m.paint), paintBoth: m.paintBoth };
}
