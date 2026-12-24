import * as THREE from 'three/webgpu';
import { playerShader } from './ShipBend';
import * as TSL from 'three/tsl';
import type { HullProfile } from '../../ship/HullProfile';
import type { Exterior } from '../../ship/titanic/exterior';
import { darkness, rainFilm, reflectionMask } from './ShipMaterials';
import { hullOpenings, sternSidelights, type OpeningRow } from '../../ship/titanic/openings';
import { noiseMap, rippleNormalMap } from '../Textures';
import { waterLight } from '../../world/WaterLight';
import { APERTURE } from '../../ship/HullForm';

/* eslint-disable @typescript-eslint/no-explicit-any */
const {
  abs, cameraPosition, clamp, color, faceDirection, float, floor, fract, frontFacing, fwidth, hash, length, materialOpacity, max, mix,
  modelWorldMatrix, normalLocal, normalize, positionGeometry, positionWorld, select, smoothstep, sqrt, step, texture, vec2, vec3, vec4,
} = TSL as any;

const openingFills = new Set<(rows: readonly OpeningRow[]) => void>();
/** Redraw every hull's sidelights and windows from these rows (the ship designer edits them live). */
export function setHullOpenings(rows: readonly OpeningRow[]) { for (const f of openingFills) f(rows); }

/**
 * Where each opening of a row is drawn: its height above the gilt line (top of the black paint). Each row runs
 * true at its own level, so the sidelights line up as they do on her; the B-deck windows keep their distance
 * below A deck. C deck changes to the higher band on the forecastle and poop.
 */
export function openingHeights(prof: HullProfile, row: OpeningRow): (o: readonly [number, number]) => number {
  if (row.name === 'B') return (o) => prof.aDeckY(o[0]) - 0.98 - prof.blackTopY(o[0]);   // centres 3.55 m over the gilt amidships (Brady)
  if (row.exact) return (o) => o[1];
  if (row.name === 'FC') return ([x, y]) => x > prof.ex.forecastle.xAft ? y : -0.87;
  if (row.name === 'C') return ([x]) => x < prof.ex.poop.xFwd ? 0.68 : x > prof.ex.forecastle.xAft ? 0.75 : 0.52;
  const ys = row.at.map((o) => o[1]).sort((a, b) => a - b), level = ys[ys.length >> 1];
  return () => level;
}

/** Damage texture layout (see render/HullDamageView.ts). */
export interface DamageMap { texture: THREE.Texture; xMin: number; xMax: number; yMax: number }

// Olympic-class shell plating [P: The Shipbuilder 1911; H&W practice]: strakes ≈ 6 ft deep, plates ≈ 30 ft
// long, worked "in and out" (alternate strakes overlap their neighbours by about a plate thickness, 1 in),
// hydraulic rivets ≈ 1¼ in heads at ≈ 4 in pitch, double/triple rows at the laps, more at the butts,
// frames at 36 in (single rows).
const STRAKE = 1.83, PLATE = 9.14, LAP_STEP = 0.025, LAP_BEVEL = 0.06;
const RIVET_R = 0.02, RIVET_PITCH = 0.1, FRAME = 0.914;

/**
 * Hull shell material. Everything is drawn in the shader from the ship-frame position:
 *  - red antifouling below the boot-top line, black topsides, white B-deck side, the gilt sheer line;
 *  - steel plating: in-and-out strakes whose raised edges catch the light, staggered butts, and rows
 *    of rivet heads at the laps, butts and frames, as surface relief (normal perturbation) close up and
 *    as faint seam lines further off, fading out before they could shimmer;
 *  - plates that are not quite flat, so what they mirror wobbles from one to the next;
 *  - weathering: soot and salt down the sides, rust weeping from the hawse pipes and seams, weed at the waterline,
 *    wet paint as high as the sea has just reached, and the net of light the water throws on her;
 *  - glossy enamel topsides (a clear coat over the paint) and matte antifouling;
 *  - sidelights with brass rims and glass (lit at night while the dynamos run), the B-deck windows;
 *  - hawse pipes, and the name in gilt letters on both bows and across the counter with her port of
 *    registry, LIVERPOOL;
 *  - damage (holes cut out, scorch, scrapes, open seams) from the damage texture.
 */
export function makeHullMaterial(prof: HullProfile, ex: Exterior, xMin: number, xMax: number, dmg?: DamageMap, name = 'RMS Titanic', shader = playerShader) {
  const N = 2048;
  const data = new Float32Array(N * 4);
  for (let i = 0; i < N; i++) {
    const x = xMin + ((i + 0.5) / N) * (xMax - xMin);
    // The inner bulwark faces the side promenade, below the central crane deck.
    data[i * 4] = x >= ex.bridgeDeck.xAft && x < ex.bridgeDeck.aftProm.x1
      ? ex.deck.B + prof.sheer(x) : prof.deckY(x);
    data[i * 4 + 1] = prof.topY(x);
    data[i * 4 + 2] = prof.sheer(x);
    data[i * 4 + 3] = prof.blackTopY(x);
  }
  const profTex = new THREE.DataTexture(data, N, 1, THREE.RGBAFormat, THREE.FloatType);
  profTex.magFilter = THREE.LinearFilter;
  profTex.minFilter = THREE.LinearFilter;
  profTex.needsUpdate = true;

  const x = positionGeometry.x, y = positionGeometry.y, z = positionGeometry.z;
  const u = x.sub(xMin).div(xMax - xMin);
  const pr = texture(profTex, vec2(u, 0.5));
  const deckY = pr.x, sheer = pr.z, blackTop = pr.w;
  const aaY = fwidth(y).add(1e-4);
  const aaX = fwidth(x).add(1e-4);
  const px = max(aaX, aaY);                       // metres per pixel here
  const n0 = normalLocal;
  const side = abs(n0.z).greaterThan(0.25);       // the sides (not the counter's after face)

  // --- Paint ---
  const red = color(0x6e2418), black = color(0x232529), white = color(0xe9e6dc), gold = color(0xc49a3c);
  const boot = float(ex.livery.bootTop);
  const isRed = smoothstep(boot.add(aaY), boot.sub(aaY), y);
  let c: any = mix(black, red, isRed);
  const isWhite = smoothstep(blackTop.sub(aaY), blackTop.add(aaY), y);
  c = mix(c, white, isWhite);
  const gw = float(ex.livery.giltWidth * 0.5);
  // Olympic's name sits in the black strip between the white paint and the gold line.
  const goldDrop = name === 'RMS Olympic' ? 0.95 : 0;
  const gy = blackTop.sub(gw).sub(goldDrop);
  const gilt = smoothstep(gw.add(aaY), gw.sub(aaY).max(0), abs(y.sub(gy)));
  let emblem: any = float(0);
  let hospitalLight: any = color(0x000000);
  if (name === 'HMHS Britannic') {
    // Hospital service paint follows the sheer. Feather each edge by its pixel footprint.
    const h = abs(y.sub(sheer).sub(15.4));
    const band = smoothstep(float(1.12).add(aaY), float(1.12).sub(aaY), h);
    let paint = mix(white, color(0x156442), band);
    // A warm floodlight shines down on the centre emblem. All three crosses
    // and the green band are ordinary paint, including after the dynamos stop.
    const pool = length(vec2(x.sub(128).div(6.3), y.sub(sheer).sub(18.2).div(6.5)));
    hospitalLight = color(0xffcf74).mul(smoothstep(1, 0, pool).mul(2.2));
    for (const station of [31, 128, 222]) {
      const dx = abs(x.sub(station));
      const rect = (w: number, r: number) => smoothstep(float(w).add(aaX), float(w).sub(aaX), dx)
        .mul(smoothstep(float(r).add(aaY), float(r).sub(aaY), h));
      const cross = max(rect(3.3, 1.1), rect(1.1, 3.3));
      if (station === 128) hospitalLight = hospitalLight.mul(float(1).sub(cross.mul(0.92)));
      emblem = max(emblem, rect(4, 4));
      paint = mix(paint, white, rect(4, 4));
      paint = mix(paint, color(0xb41c22), cross);
    }
    c = mix(paint, red, isRed);
  } else c = mix(c, gold, gilt.mul(0.9));

  // --- Plating ---
  // Strakes follow the sheer toward the deck edge and run level near the keel.
  const yS = y.sub(sheer.mul(smoothstep(4, 20, y)));
  const s = yS.div(STRAKE);
  const strake = floor(s);
  const fy = fract(s).mul(STRAKE);                // metres above this strake's lower edge
  const outer = fract(strake.mul(0.5)).mul(2);    // 1 on the "out" strakes
  const butt = x.div(PLATE).add(strake.mul(0.37));
  const bx = fract(butt).sub(0.5).mul(PLATE);     // metres from the middle of this plate
  const toButt = float(PLATE * 0.5).sub(abs(bx)); // metres to the nearest butt
  // Close-up relief fades out by ~2 cm a pixel; seam lines take over by ~6 cm a pixel.
  const relief = clamp(float(1).sub(px.div(0.05)), 0, 1);
  const lines = clamp(float(1).sub(px.div(0.7)), 0, 1);
  // Slopes ∂h/∂x, ∂h/∂y of the plating height h (m per m).
  const lapK = LAP_STEP / LAP_BEVEL;
  const lower = smoothstep(0, LAP_BEVEL * 0.3, fy).mul(smoothstep(LAP_BEVEL, LAP_BEVEL * 0.7, fy));
  const upper = smoothstep(STRAKE, STRAKE - LAP_BEVEL * 0.3, fy).mul(smoothstep(STRAKE - LAP_BEVEL, STRAKE - LAP_BEVEL * 0.7, fy));
  let dhdy: any = lower.sub(upper).mul(lapK).mul(outer);
  let dhdx: any = float(0);
  // Rivet heads: hemispheres on rows at the laps (outer strakes, two rows each edge), the butts
  // (three rows either side) and the frames (single row).
  const rivet = (along: any, across: any, pitch: number) => {
    const a = fract(along.div(pitch)).sub(0.5).mul(pitch);
    const r = length(vec2(a, across));
    const inR = smoothstep(RIVET_R * 1.08, RIVET_R * 0.82, r);
    const k = float(1).div(sqrt(max(float(RIVET_R * RIVET_R).sub(r.mul(r)), 1e-6))).mul(inR).mul(0.6);
    return vec3(a.mul(k), across.mul(k), smoothstep(RIVET_R * 1.36, RIVET_R, r).mul(smoothstep(RIVET_R * 0.55, RIVET_R, r))); // slope along, slope across (outward bulge)
  };
  const nearRow = (d: any, rows: number[]) => {
    let best: any = d.sub(rows[0]);
    for (const r of rows.slice(1)) best = select(abs(d.sub(r)).lessThan(abs(best)), d.sub(r), best);
    return best;
  };
  const lapRow = nearRow(fy, [0.055, 0.14, STRAKE - 0.055, STRAKE - 0.14]);
  const rl = rivet(x, lapRow, RIVET_PITCH);
  const onLap = outer.mul(step(abs(lapRow), RIVET_R * 1.5));
  dhdx = dhdx.add(rl.x.mul(onLap));
  dhdy = dhdy.add(rl.y.mul(onLap));
  const buttRow = nearRow(toButt, [0.05, 0.13, 0.21]);
  const rb = rivet(y, buttRow, RIVET_PITCH);
  // Let the lap rows continue through intersections. Test the centre of the
  // vertical rivet so a whole head is omitted where two rows would coincide.
  const clearLap = (pitch: number) => {
    const centre = fy.sub(fract(y.div(pitch)).sub(0.5).mul(pitch));
    const edge = TSL.min(centre, float(STRAKE).sub(centre));
    return float(1).sub(outer.mul(step(edge, 0.18)));
  };
  const onButt = step(abs(buttRow), RIVET_R * 1.5).mul(step(toButt, 0.3)).mul(clearLap(RIVET_PITCH));
  const sgn = select(bx.greaterThan(0), float(1), float(-1));
  dhdx = dhdx.add(rb.y.mul(onButt).mul(sgn).negate());
  dhdy = dhdy.add(rb.x.mul(onButt));
  const fr = fract(x.div(FRAME)).sub(0.5).mul(FRAME);
  const rf = rivet(y, fr, 0.2);
  const onFrame = step(abs(fr), RIVET_R * 1.5).mul(step(toButt, 0.3).oneMinus()).mul(0.7).mul(clearLap(0.2));
  dhdx = dhdx.add(rf.y.mul(onFrame));
  dhdy = dhdy.add(rf.x.mul(onFrame));
  // Only on the steel sides; fade with distance.
  // Not on the faces turned aft or down (the run into the stern post, the counter's underside):
  // there the x/y-based rivet rows crowd together into moiré.
  const facing = smoothstep(0.35, 0.75, abs(n0.z));
  const reliefOn = relief.mul(facing);
  const contact = max(rl.z.mul(onLap), max(rb.z.mul(onButt), rf.z.mul(onFrame)));
  c = c.mul(float(1).sub(contact.mul(reliefOn).mul(0.35)));
  dhdx = dhdx.mul(reliefOn);
  dhdy = dhdy.mul(reliefOn);
  // Seam lines (shadow under each lap, the butts) and a faint tone per plate, for mid distances.
  const lapShadow = smoothstep(0.04, 0, fy).mul(outer.oneMinus()).add(smoothstep(STRAKE - 0.04, STRAKE, fy).mul(outer.oneMinus()));
  const buttLine = smoothstep(0.02, 0, toButt);
  // (A seam thinner than a pixel is as much fainter as it is thinner.)
  const thin = clamp(float(0.05).div(px), 0.3, 1);
  c = c.mul(float(1).sub(max(lapShadow.mul(0.8), buttLine.mul(0.6)).mul(lines).mul(thin).mul(facing).mul(float(1).sub(isWhite.mul(0.55)))));
  // Rivet heads catch the light: rows of pale points along every lap and butt close to, running together into
  // the fine lines that rule a riveted hull from across the water.
  {
    const aX = fract(x.div(RIVET_PITCH)).sub(0.5).mul(RIVET_PITCH), aY = fract(y.div(RIVET_PITCH)).sub(0.5).mul(RIVET_PITCH);
    const head = (along: any, across: any) => smoothstep(px.mul(0.6).add(RIVET_R * 1.25), float(RIVET_R * 0.5), length(vec2(along, across)));
    const row = (across: any) => smoothstep(px.add(RIVET_R * 1.5), float(RIVET_R * 0.4), abs(across)).mul(0.42);
    const told = smoothstep(0.06, 0.018, px);
    const onLaps = mix(row(lapRow), head(aX, lapRow), told).mul(outer);
    const onButts = mix(row(buttRow), head(aY, buttRow), told).mul(step(toButt, 0.3));
    const heads = max(onLaps, onButts).mul(clamp(float(0.07).div(px), 0, 1)).mul(clamp(float(1).sub(px.div(0.55)), 0, 1)).mul(facing).mul(float(1).sub(isWhite.mul(0.5)));
    c = mix(c, c.mul(1.7).add(vec3(0.05, 0.053, 0.058)), heads.mul(0.8));
  }
  const plateTone = hash(strake.mul(37).add(floor(butt))).mul(0.16).add(0.92);
  c = c.mul(mix(float(1), plateTone, clamp(float(1).sub(px.div(0.6)), 0.3, 1)));
  // Dents and buckles of rolled plate, pulled in between the frames: too shallow to see but in what the paint mirrors.
  const dent = texture(rippleNormalMap(), vec2(x.div(23), y.div(11).add(strake.mul(0.13)))).xy.mul(2).sub(1);
  const lean = vec2(hash(floor(butt).add(strake.mul(57))), hash(floor(butt).mul(3).add(strake.mul(91)))).sub(0.5);
  dhdx = dhdx.add(dent.x.mul(0.034).add(lean.x.mul(0.02)).mul(facing));
  dhdy = dhdy.add(dent.y.mul(0.034).add(lean.y.mul(0.02)).mul(facing));
  // Weathering: patchy paint, runs down the side, a dull tide mark and weed about the waterline.
  const patch = texture(noiseMap(), vec2(x, y).div(17)).toVar(), runs = texture(noiseMap(), vec2(x.div(5.2), y.div(61))).toVar();
  c = c.mul(patch.g.mul(0.1).add(0.95).mul(runs.r.mul(0.1).add(0.95)));
  const salt = smoothstep(0.55, 1, runs.b).mul(smoothstep(boot.add(8), boot.add(1), y)).mul(isRed.oneMinus()).mul(isWhite.oneMinus());
  c = mix(c, color(0x6f7274), salt.mul(0.045));
  c = mix(c, color(0x8b8577), smoothstep(0.5, 1, runs.g).mul(isWhite).mul(0.1));
  const tide = smoothstep(boot.add(1.4), boot, y).mul(isRed.oneMinus());
  c = mix(c, color(0x1b1a16), tide.mul(0.5));
  const weed = smoothstep(boot.sub(2.6), boot.sub(0.2), y).mul(isRed).mul(smoothstep(0.35, 0.8, patch.r.mul(0.6).add(runs.a.mul(0.4))));
  c = mix(c, color(0x2c2f1c), weed.mul(0.14));
  c = mix(c, c.mul(vec3(0.72, 0.66, 0.66)), isRed.mul(smoothstep(0.45, 0.9, patch.b)).mul(0.7));
  const rustRun = smoothstep(0.72, 0.98, texture(noiseMap(), vec2(x.div(1.9), y.div(37))).g).mul(smoothstep(0.45, 0.9, patch.a)).mul(isWhite.oneMinus()).mul(isRed.oneMinus());
  c = mix(c, color(0x3a2114), rustRun.mul(0.09));

  // --- Name: TITANIC on both bows; TITANIC / LIVERPOOL across the counter ---
  const L = prof.hull.LBP, xS = -prof.hull.counterLength;
  const nameTex = letteringTexture(name.split(' ')[1].toUpperCase()), portTex = letteringTexture('LIVERPOOL');
  const bowX = L - 14, bowW = 6.4, bowH = 0.5;
  const bowOffset = goldDrop ? goldDrop / 2 : 0.78;
  const bowY = blackTop.sub(bowOffset);
  // Read left to right from outside: bow to the right on the starboard side, to the left on port.
  const bu = select(z.greaterThan(0), x.sub(bowX - bowW / 2), float(bowX + bowW / 2).sub(x)).div(bowW);
  const bv = y.sub(bowY).div(bowH).add(0.5);
  const inBow = step(0, bu).mul(step(bu, 1)).mul(step(0, bv)).mul(step(bv, 1)).mul(select(side, float(1), float(0)));
  let letters: any = texture(nameTex, vec2(bu, bv)).r.mul(inBow);
  const aft = n0.x.lessThan(-0.3).and(x.lessThan(xS + 8));
  // In the black just under the gilt line, LIVERPOOL below it (photographs of the counter).
  const sTop = float(prof.blackTopY(xS) - goldDrop - ex.livery.giltWidth - 0.58);
  const su = z.add(5.2).div(10.4), sv = y.sub(sTop).div(0.75).add(0.5);
  const inStern = step(0, su).mul(step(su, 1)).mul(step(0, sv)).mul(step(sv, 1)).mul(select(aft, float(1), float(0)));
  letters = max(letters, texture(nameTex, vec2(su, sv)).r.mul(inStern));
  const pu = z.add(3.9).div(7.8), pv = y.sub(sTop.sub(1.25)).div(0.55).add(0.5);
  const inPort = step(0, pu).mul(step(pu, 1)).mul(step(0, pv)).mul(step(pv, 1)).mul(select(aft, float(1), float(0)));
  letters = max(letters, texture(portTex, vec2(pu, pv)).r.mul(inPort));
  c = mix(c, name === 'HMHS Britannic' ? black : gold, letters);

  // --- Portholes and windows ---
  // Every opening at its measured place (ship/titanic/openings.ts): one texture row per row of
  // openings, each texel (0.07 m of length) holding the nearest opening's centre x, height above
  // the gilt line, half-width and half-height (0 for a round sidelight). Nine fetches a fragment.
  const NB = 4096, NS = hullOpenings.length;
  const od = new Float32Array(NB * NS * 4);
  const fill = (rows: readonly OpeningRow[]) => {
    od.fill(0);
    rows.slice(0, NS).forEach((row, sIdx) => {
      const heightOf = openingHeights(prof, row);
      let j = 0;
      // Register each sister's B-deck bays to the elevation, leaving the door reveals clear.
      let stations = row.at;
      if (row.name === 'B' && rows === hullOpenings && name !== 'RMS Titanic') {
        const bays = name === 'RMS Olympic'
          ? [[62.6,17],[88.3,12],[105.6,11],[122.1,15],[144.9,12],[163.2,10]]
          : [[62.6,12],[81.4,9],[96.5,14],[118.4,12],[137.2,16],[162,12],[180.4,10]];
        stations = bays.flatMap(([start,count]) => Array.from({length: count}, (_,i) => [start + i * 1.355, 3.55] as const));
      }
      if (name === 'RMS Olympic' && row.name === 'B' && rows === hullOpenings) {
        stations = [...stations, ...[177.9,179,181.6,182.7,185.3,186.4,189,190.1,192.7,193.8].map(x => [x,3.55] as const)];
      }
      const at = stations.filter(([x]) => row.name !== 'B' || x < ex.bridgeDeck.xFwd - ex.bridgeDeck.bPromOpen).sort((a, b) => a[0] - b[0]);
      for (let i = 0; i < NB; i++) {
        const xb = xMin + ((i + 0.5) / NB) * (xMax - xMin);
        while (j + 1 < at.length && Math.abs(at[j + 1][0] - xb) <= Math.abs(at[j][0] - xb)) j++;
        const o = at[j];
        if (!o || Math.abs(o[0] - xb) > 1.5) continue;
        const k = (sIdx * NB + i) * 4;
        od[k] = o[0]; od[k + 1] = goldDrop && row.name === 'FC' && o[0] > ex.forecastle.xAft ? -bowOffset : heightOf(o); const round = name === 'RMS Olympic' && row.name === 'B' && o[0] > 177;
        od[k + 2] = round ? 0.21 : row.hw; od[k + 3] = round ? 0 : row.hh;
      }
    });
  };
  fill(hullOpenings);
  const openTex = new THREE.DataTexture(od, NB, NS, THREE.RGBAFormat, THREE.FloatType);
  openTex.magFilter = openTex.minFilter = THREE.NearestFilter;
  openTex.needsUpdate = true;
  openingFills.add((rows) => { fill(rows); openTex.needsUpdate = true; });
  let glass: any = float(0), rim: any = float(0);
  const aaO = px.mul(0.8).add(1e-4);
  const rimOn = clamp(float(1).sub(px.div(0.12)), 0, 1);
  let reveal: any = float(0);
  // Apparent displacement of a pane set back 85 mm, projected onto
  // the local plating. Keep it bounded at grazing angles.
  const sight = normalize(cameraPosition.sub(positionWorld));
  const along = normalize(modelWorldMatrix.mul(vec4(1, 0, 0, 0)).xyz);
  const upWall = normalize(modelWorldMatrix.mul(vec4(0, 1, 0, 0)).xyz);
  const inset = vec2(sight.dot(along), sight.dot(upWall)).mul(0.085).toVar();
  for (let sIdx = 0; sIdx < NS; sIdx++) {
    const o = texture(openTex, vec2(u, (sIdx + 0.5) / NS));
    const has = step(0.01, o.z);
    const dxo = x.sub(o.x), dyo = y.sub(blackTop.add(o.y));
    // Round sidelight with a ≈5 cm brass rim.
    // Foreshorten the horizontal radius on the flare, as on the curved counter.
    const d = length(vec2(dxo.div(max(abs(n0.z), 0.5)), dyo));
    const mRound = smoothstep(o.z.add(aaO), o.z.sub(aaO), d);
    const rRound = smoothstep(o.z.add(0.05).add(aaO), o.z.add(0.05).sub(aaO), d).sub(mRound).mul(rimOn);
    // Rectangular window.
    const mRect = smoothstep(o.z.add(aaO), o.z.sub(aaO), abs(dxo)).mul(smoothstep(o.w.add(aaO), o.w.sub(aaO), abs(dyo)));
    const isRect = step(0.01, o.w);
    glass = max(glass, mix(mRound, mRect, isRect).mul(has));
    // Inset glass behind the rolled opening. The upper reveal shades the glass.
    const q = max(abs(dxo).sub(o.z), abs(dyo).sub(o.w));
    const edge = mix(d.sub(o.z), q, isRect);
    const ring = smoothstep(aaO.add(0.035), float(0.035).sub(aaO), q).sub(mRect);
    rim = max(rim, mix(rRound, ring.mul(rimOn), isRect).mul(has));
    const behind = vec2(dxo, dyo).sub(inset);
    const recess = mix(length(behind).sub(o.z), max(abs(behind.x).sub(o.z), abs(behind.y).sub(o.w)), isRect);
    const shade = smoothstep(-0.065, 0.005, edge).mul(smoothstep(-0.18, 0.1, dyo));
    reveal = max(reveal, max(shade, smoothstep(aaO.negate(), aaO, recess)).mul(has).mul(rimOn));
    // Narrow opening fanlight above the B-deck sash.
    if (hullOpenings[sIdx].name === 'B') {
      const fan = smoothstep(o.z.add(aaO), o.z.sub(aaO), abs(dxo))
        .mul(smoothstep(aaO.add(0.076), float(0.076).sub(aaO), abs(dyo.sub(0.52))));
      glass = max(glass, fan.mul(has).mul(isRect));
    }
  }
  // Round the counter: placed in 3D on the shell, so they stay round where it turns aft.
  {
    const S = sternSidelights, yS = (xx: number) => prof.blackTopY(xx) + S.dy;
    const x0 = prof.hull.xAftEnd(yS(xS)), pts: [number, number, number][] = [];
    let arc = 0, px = x0, pz = 0, k = 0;
    for (let xx = x0 + 0.005; xx < 2 && k < S.arc.length; xx += 0.005) {
      const zz = prof.hull.halfBreadth(xx, yS(xx));
      arc += Math.hypot(xx - px, zz - pz); px = xx; pz = zz;
      if (arc >= S.arc[k]) { pts.push([xx, yS(xx), zz]); k++; }
    }
    const az = abs(z);
    for (const [ox, oy, oz] of pts) {
      const d = length(vec3(x.sub(ox), y.sub(oy), az.sub(oz)));
      const m = smoothstep(aaO.add(S.r), float(S.r).sub(aaO), d);
      glass = max(glass, m);
      rim = max(rim, smoothstep(aaO.add(S.r + 0.05), float(S.r + 0.05).sub(aaO), d).sub(m).mul(rimOn));
    }
  }
  if (name === 'HMHS Britannic') {
    glass = glass.mul(float(1).sub(emblem));
    rim = rim.mul(float(1).sub(emblem));
  }
  // Gangway doors fall between the two groups of square C-deck windows.
  // Keep them in the shell shader so holes and damage cut through the seams.
  const doorX = abs(x.sub(51.92)), doorY = y.sub(blackTop);
  const jamb = abs(doorX.sub(1.31)), head = abs(doorY.sub(0.42));
  const seam = max(jamb.sub(0.61), head.sub(1.0));
  const outline = smoothstep(aaO.add(0.014), float(0.014).sub(aaO), abs(seam));
  const hinge = smoothstep(0.13, 0.095, abs(jamb.sub(0.61))).mul(smoothstep(0.046, 0.03, abs(head.sub(0.59))));
  c = mix(c, color(0x37342d), max(outline, hinge).mul(rimOn));
  const glazing = mix(color(0x2b3941), color(0x7596a5), clamp(abs(n0.z).oneMinus().mul(2.5).add(0.2), 0, 1));
  c = mix(c, glazing.mul(float(1).sub(reveal.mul(0.85))), glass);
  c = mix(c, color(0x63594b), rim);

  // --- Hawse pipes (side anchors) ---
  for (const hp of ex.hawse) {
    const dHp = length(vec2(x.sub(hp.x).div(hp.rx), y.sub(hp.y).div(hp.ry)));
    c = mix(c, color(0x050505), smoothstep(1.05, 0.95, dHp));
    c = mix(c, color(0x2b2420), smoothstep(1.35, 1.2, dHp).mul(smoothstep(0.95, 1.05, dHp)));
    // Rust washed down from the cable.
    const under = float(hp.y - hp.ry).sub(y);
    c = mix(c, color(0x4a2a18), smoothstep(hp.rx * 1.5, 0, abs(x.sub(hp.x).add(under.mul(0.06)))).mul(smoothstep(0, 0.3, under)).mul(smoothstep(6.5, 0.5, under)).mul(runs.r.mul(0.6).add(0.2)).mul(0.5));
  }

  const hullMat = new THREE.MeshPhysicalNodeMaterial({ roughness: 0.5, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.3 });
  hullMat.positionNode = shader.bentPosition();
  let livery: any = c;
  let worn: any = float(0);
  if (dmg) {
    // Damage texture: R hole, G scorch, B scraped paint, A sprung seam / crack. Only below its top row.
    const inRange = step(y, dmg.yMax);
    const yRel = clamp(y.div(dmg.yMax), 0, 0.999).mul(0.5);
    const v = select(positionGeometry.z.greaterThan(0), yRel.add(0.5), yRel);
    const du = x.sub(dmg.xMin).div(dmg.xMax - dmg.xMin);
    const d = texture(dmg.texture, vec2(du, v)).mul(inRange);
    livery = mix(livery, color(0x56524c), d.b.mul(0.85));
    livery = mix(livery, color(0x6a4a34), smoothstep(0.05, 0.6, d.g).mul(0.75));
    livery = mix(livery, color(0x0c0a09), smoothstep(0.8, 1, d.g));
    livery = mix(livery, color(0x050505), d.a);
    const rimD = smoothstep(0.04, 0.3, d.r).mul(float(1).sub(smoothstep(0.42, 0.5, d.r)));
    livery = mix(livery, color(0x8d8379), rimD);
    worn = max(d.b, smoothstep(0.05, 0.6, d.g));
    // Holes are cut out (opacity 0); the rest follows material.opacity so the cutaway can fade it.
    hullMat.opacityNode = step(0.5, float(1).sub(d.r)).mul(materialOpacity);
    hullMat.alphaTest = 0.01;
  }
  // Inside of the shell: white-painted bulwarks above the deck, bare dark steel below it.
  const inside = select(y.greaterThan(deckY.sub(0.02)), color(0xe6e2d8), color(0x2a2522));
  const shown = select(frontFacing, livery, inside).toVar();
  const wy = positionWorld.y;
  const wash = smoothstep(1.9, 0.3, wy.add(runs.r.sub(0.5).mul(1.6)));
  const rain = rainFilm.mul(runs.g.mul(0.35).add(0.26)).mul(float(1).sub(glass));
  const wet = max(wash, rain).mul(smoothstep(-0.15, 0.05, wy)).mul(select(frontFacing, float(1), float(0))).toVar();
  hullMat.colorNode = shown.mul(mix(1, 0.62, wet));

  // Perturbed normal: tangents along the ship (x) and up the side (y), projected onto the surface.
  const tx = normalize(vec3(1, 0, 0).sub(n0.mul(n0.x)).add(vec3(0, 1e-4, 0)));
  const ty = normalize(vec3(0, 1, 0).sub(n0.mul(n0.y)).add(vec3(1e-4, 0, 0)));
  const nP = normalize(n0.sub(tx.mul(dhdx)).sub(ty.mul(dhdy)));
  hullMat.normalNode = shader.bentNormal(nP.mul(faceDirection));

  // Enamel topsides: glossy, with the clear coat; antifouling matte; brass and glass shine.
  // Wet as far up as the sea has just washed (above the water; under it all is wet, and nothing glistens).

  // (No two plates took the paint, or have weathered, alike: each mirrors the sky a little differently.)
  const paintRough = mix(float(0.44), float(0.85), isRed).add(patch.r.sub(0.5).mul(0.16)).add(hash(strake.mul(91).add(floor(butt).mul(7))).sub(0.5).mul(0.2));
  hullMat.roughnessNode = mix(mix(mix(mix(paintRough, float(0.35), rim), float(0.06), glass), float(0.9), worn), float(0.16), wet);
  hullMat.clearcoatNode = max(mix(float(0.42), float(0), max(isRed, worn)).mul(float(1).sub(glass)).mul(float(1).sub(salt.mul(0.6))), wet.mul(0.75));
  hullMat.clearcoatRoughnessNode = mix(float(0.16).add(runs.g.mul(0.1)), float(0.07), wet);
  hullMat.metalnessNode = rim.mul(0.55);
  // No two cabins are lit alike, and here and there someone has turned in.
  const cabin = hash(floor(x.div(2.1)).add(floor(y.div(2.4)).mul(71))), lamp = cabin.mul(0.7).add(0.65).mul(mix(1, step(0.14, cabin), 0.85));
  const bounced = shown.mul(waterLight(normalize(modelWorldMatrix.mul(vec4(n0, 0)).xyz))).mul(select(frontFacing, float(1), float(0)));
  hullMat.emissiveNode = color(0xffd9a0).mul(glass.mul(shader.lampPower).mul(darkness).mul(lamp).mul(select(frontFacing, float(1.4), float(0)))).add(bounced).add(hospitalLight.mul(shown).mul(select(frontFacing, float(1), float(0))).mul(darkness).mul(shader.lampPower).mul(float(1).sub(glass)).mul(float(1).sub(worn)));
  // Enamel reflects the sky, but a black hull should still read black, not grey.
  hullMat.envMapIntensity = 0.6;
  hullMat.side = THREE.DoubleSide;
  // Screw aperture: the opening in the deadwood between the propeller post and the rudder post in
  // which the centre screw turns (tall, round-cornered; H&W photos H1511/H1514). Cut in the shader:
  // the offsets-based shell (shared with the physics) keeps its solid skeg.
  // Screw aperture between the stern post and the propeller post, measured off [D]:
  // Elliptical crown and heel, narrowing at the shaft. Match apertureSpan in ShipVisuals.
  const A = APERTURE, dy = y.sub(A.y);
  const h = select(dy.greaterThan(0), float(A.crown), float(A.heel));
  const v = dy.abs().sub(A.hy).div(h).add(1).max(0);
  const span = sqrt(float(1).sub(v.mul(v)).max(0)).mul(A.hx);
  const d = y.sub(A.shaft).div(A.spread);
  const k = float(1).sub(d.mul(d)).max(0);
  const ap = max(float(A.x).sub(x), x.sub(A.x).add(k.mul(k).mul(A.inset))).sub(span);
  const inAperture = ap.lessThan(0).and(z.abs().lessThan(2.2));
  hullMat.maskNode = reflectionMask().and(inAperture.not());
  return hullMat;
}

/** White letters on black in a wide, short texture: the ship's name as painted (Roman capitals, wide-spaced). */
function letteringTexture(text: string): THREE.Texture {
  const W = 1024, H = 128;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d')!;
  g.fillStyle = '#000';
  g.fillRect(0, 0, W, H);
  g.fillStyle = '#fff';
  g.textBaseline = 'middle';
  g.font = `bold ${Math.round(H * 0.86)}px "Times New Roman", Georgia, serif`;
  // Spread the letters over the full width.
  const widths = [...text].map((ch) => g.measureText(ch).width);
  const total = widths.reduce((a, b) => a + b, 0);
  const gap = (W * 0.98 - total) / Math.max(1, text.length - 1);
  let xx = W * 0.01;
  [...text].forEach((ch, i) => { g.fillText(ch, xx, H * 0.54); xx += widths[i] + gap; });
  const tex = new THREE.CanvasTexture(cv);
  tex.flipY = true;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.anisotropy = 16;
  return tex;
}
