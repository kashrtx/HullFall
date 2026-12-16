import { machinery } from '../ship/titanic/machinery';
import * as THREE from 'three/webgpu';
import { color, positionLocal, select } from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { APERTURE, ParametricHull, STERN_POST_X } from '../ship/HullForm';
import type { HullProfile } from '../ship/HullProfile';
import type { TriMesh } from '../ship/HullMesh';
import type { ShipParticulars } from '../ship/titanic/particulars';
import { buildExterior } from './ship/ExteriorBuilder';
import { makeHullMaterial, type DamageMap } from './ship/HullMaterial';
import { makeShipMaterials, reflectionMask } from './ship/ShipMaterials';
import { buildInterior } from './ship/InteriorBuilder';
import type { BulkheadGeom, CompartmentGeom } from '../sim/Compartments';

export type { DamageMap };

/**
 * Visual model of the ship, in the ship frame (metres, origin AP/keel/centreline):
 *  - the hull shell from the offsets, up to the visible deck-edge line, with the livery, portholes,
 *    plating and damage drawn by its shader (render/ship/HullMaterial.ts);
 *  - the procedural exterior from ship/titanic/exterior.ts (render/ship/ExteriorBuilder.ts),
 *    merged into one mesh per material;
 *  - rudder and screws (animated).
 */
export function buildShipVisuals(p: ShipParticulars, hull: ParametricHull, profile: HullProfile, shell: TriMesh, dmg?: DamageMap,
  inside?: { comps: CompartmentGeom[]; bulkheads: BulkheadGeom[] }) {
  const group = new THREE.Group();
  group.name = 'ship';

  const shellGeo = toGeometry(shell);
  shellGeo.computeVertexNormals();
  const hullMat = makeHullMaterial(profile, p.exterior, -hull.counterLength - 1, hull.LBP + 3, dmg);
  const hullMesh = new THREE.Mesh(shellGeo, hullMat);
  hullMesh.castShadow = hullMesh.receiveShadow = true;
  group.add(hullMesh);

  const mats = makeShipMaterials();
  const ext = buildExterior(hull, p.exterior, mats);
  group.add(ext.group);
  if (inside) group.add(buildInterior(hull, inside.comps, inside.bulkheads, mats));

  // ---------- Rudder and propellers (centre: turbine, ahead only; wings: reciprocating, ahead/astern) ----------
  // Manganese-bronze screws: double-sided twisted blades (see makeProp).
  const bronze = new THREE.MeshStandardNodeMaterial({ color: 0x9a7444, roughness: 0.32, metalness: 0.9, side: THREE.DoubleSide });
  bronze.maskNode = reflectionMask();
  // Rudder (Harland & Wolff dry-dock photos H1511/H1514): pivots at its stock on the forward edge;
  // plate blade with a straight leading edge hung on six pintles, narrow at the counter, swelling aft
  // to its widest (≈15 ft) in the lower third and rounding into the sole (flush plating, as in the drawings).
  const rudderMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.75, metalness: 0, side: THREE.DoubleSide });
  // Antifouling red below the boot-top line, black above (rudder origin sits RUDDER_Y above the keel).
  rudderMat.colorNode = select(positionLocal.y.add(RUDDER_Y).lessThan(p.exterior.livery.bootTop), color(0x5e1a14), color(0x070708));
  rudderMat.maskNode = reflectionMask();
  const rudder = new THREE.Mesh(rudderGeometry(), rudderMat);
  rudder.position.set(STERN_POST_X - 0.45, RUDDER_Y, 0);   // stock just abaft the post [D]
  rudder.castShadow = true;
  group.add(rudder);
  // Shaft bossings: the shell plating swept out round the wing shafts to carry the screws.
  const bossMat = new THREE.MeshStandardNodeMaterial({ color: 0x6e2418, roughness: 0.85, metalness: 0, side: THREE.DoubleSide });
  bossMat.maskNode = reflectionMask();
  const bossings = [1, -1].map((side) => {
    const s = machinery.propellers.starboard;
    const m = new THREE.Mesh(bossingGeometry(hull, s.x, s.y, side * Math.abs(s.z)), bossMat);
    m.castShadow = m.receiveShadow = true;
    group.add(m);
    return m;
  });
  // Screws from the machinery data [SR]: wings 3 blades Ø23.5 ft, pitch 35 ft; centre 3 blades Ø17 ft, pitch 14.5 ft.
  const makeProp = (spec: { x: number; y: number; z: number; diameter: number; pitch: number; blades: number }) => {
    const g = new THREE.Group();
    const R = spec.diameter / 2;
    const bladeGeo = propBladeGeometry(R, spec.pitch, spec.blades);
    const parts: THREE.BufferGeometry[] = [];   // one mesh a screw
    for (let i = 0; i < spec.blades; i++) parts.push(bladeGeo.clone().rotateX((i / spec.blades) * Math.PI * 2));
    // Boss: a barrel faired into the shaft forward, a long cone aft (as photographed in dry dock).
    const Rh = R * 0.19;
    const hubProf = [[0.001, -2.3], [0.35, -1.7], [0.72, -1.0], [0.95, -0.4], [1, 0.2], [1, 0.9], [0.85, 1.3], [0.62, 1.6]]
      .map(([r, y]) => new THREE.Vector2(r * Rh, y * Rh));
    const hub = new THREE.LatheGeometry(hubProf, 24).rotateZ(-Math.PI / 2);
    hub.deleteAttribute('uv');
    parts.push(hub);
    const screw = new THREE.Mesh(mergeGeometries(parts, false)!, bronze);
    screw.castShadow = true;
    g.add(screw);
    g.position.set(spec.x, spec.y, spec.z);
    group.add(g);
    return g;
  };
  const P = machinery.propellers;
  const props = { port: makeProp(P.port), starboard: makeProp(P.starboard), centre: makeProp(P.centre) };
  // Centre shaft: out of the propeller post (forward edge of the aperture, x ≈ 3.2 m) into the screw's
  // boss, the post swelling round it, and the opening it turns in plated all round.
  {
    const c = P.centre, shaftMat = new THREE.MeshStandardNodeMaterial({ color: 0x2a2826, roughness: 0.5, metalness: 0.8 });
    shaftMat.maskNode = reflectionMask();
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 3.0, 16).rotateZ(Math.PI / 2), shaftMat);
    shaft.position.set(c.x + 1.9, c.y, 0);
    group.add(shaft);
    const ring = new THREE.Mesh(new THREE.LatheGeometry([[0.3, 0], [0.72, 0], [0.86, 0.12], [0.9, 0.5], [0.9, 2], [0.8, 4], [0.6, 6]].map(([r, y]) => new THREE.Vector2(r, y)), 24).rotateZ(-Math.PI / 2), bossMat);
    ring.position.set(APERTURE.x + APERTURE.hx - 0.25, c.y, 0);
    ring.castShadow = true;
    group.add(ring);
    group.add(new THREE.Mesh(apertureWalls(hull), bossMat));
  }
  const propellers = [props.port, props.starboard, props.centre];

  // What the tools can take off that is not part of the merged batches (see cut/Fittings.ts).
  const screw = (g: THREE.Group, label: string, what: Wreckable, d: number) =>
    ({ mesh: g.children[0] as THREE.Mesh, label, what, radius: d / 2, anchor: (_x: number, y: number, z: number) => Math.hypot(y, z) < d * 0.1 });
  const own: OwnPart[] = [
    screw(props.starboard, 'Starboard screw', 'starboard', P.starboard.diameter), screw(props.port, 'Port screw', 'port', P.port.diameter),
    screw(props.centre, 'Centre screw', 'centre', P.centre.diameter),
    { mesh: rudder, label: 'Rudder', what: 'rudder', anchor: (x) => x > -0.35 },
    ...bossings.map((mesh, i) => ({ mesh, label: `${i ? 'Port' : 'Starboard'} shaft bossing`, what: null, anchor: (x: number, y: number, z: number) => Math.abs(z) < hull.halfBreadth(x, y) + 0.25 })),
  ];
  return { group, hullMesh, propellers, props, rudder, own, mats, funnels: [...ext.funnels, ...ext.masts] };
}

type Wreckable = 'starboard' | 'port' | 'centre' | 'rudder';
/** A part with a mesh of its own: where it is made fast (in the mesh's frame) and what of the propulsion goes with it. */
export interface OwnPart { mesh: THREE.Mesh; label: string; radius?: number; what: Wreckable | null; anchor: (x: number, y: number, z: number) => boolean }

/** The screw aperture in the deadwood: centre and half sizes (m), corner radius. The shell shader cuts the same opening. */
export { APERTURE };

export function inAperture(x: number, y: number) {
  const A = APERTURE, qx = Math.abs(x - A.x) - A.hx + A.r, qy = Math.abs(y - A.y) - A.hy + A.r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) < A.r;
}

/** Plating round the inside of the aperture, from one side of the deadwood to the other. */
function apertureWalls(hull: ParametricHull): THREE.BufferGeometry {
  const A = APERTURE, ring: [number, number][] = [];
  for (const [cx, cy, a0] of [[A.hx - A.r, A.hy - A.r, 0], [A.r - A.hx, A.hy - A.r, 1], [A.r - A.hx, A.r - A.hy, 2], [A.hx - A.r, A.r - A.hy, 3]]) {
    for (let k = 0; k <= 8; k++) { const a = (a0 + k / 8) * Math.PI / 2; ring.push([A.x + cx + Math.cos(a) * A.r, A.y + cy + Math.sin(a) * A.r]); }
  }
  const pos: number[] = [];
  const n = ring.length, N = 6;
  for (let i = 0; i < n; i++) {
    const [xa, ya] = ring[i], [xb, yb] = ring[(i + 1) % n];
    // Long straight runs follow the curve of the sides.
    for (let k = 0; k < N; k++) {
      const p = k / N, q = (k + 1) / N, x0 = xa + (xb - xa) * p, y0 = ya + (yb - ya) * p, x1 = xa + (xb - xa) * q, y1 = ya + (yb - ya) * q;
      const h0 = hull.halfBreadth(x0, y0) + 0.01, h1 = hull.halfBreadth(x1, y1) + 0.01;
      pos.push(x0, y0, -h0, x1, y1, -h1, x1, y1, h1, x0, y0, -h0, x1, y1, h1, x0, y0, h0);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

/**
 * Housing of a wing shaft, in the ship's frame: a round barrel straight along the shaft from just ahead of
 * the screw to where the hull has grown out round it, joined to the hull by a web that thickens forward.
 */
function bossingGeometry(hull: ParametricHull, xs: number, ys: number, zs: number): THREE.BufferGeometry {
  const side = Math.sign(zs), zc = Math.abs(zs), N = 22, rings: [number, number, number][][] = [];
  const step = (a: number, b: number, x: number) => THREE.MathUtils.smoothstep(x, a, b);
  const x0 = xs + 1.06;
  let x1 = x0 + 10;
  while (x1 < xs + 70 && hull.halfBreadth(x1, ys - 1.2) < zc + 1.25) x1 += 1;
  const stations = [0.3, 0.3, 0.72, 0.82];   // radii of the closed after end
  const section = (x: number, r: number, web: boolean) => {
    const out: [number, number, number][] = [];
    // Web: half thickness where it leaves the barrel, and where it meets the hull (or ends, aft of there).
    const t = web ? THREE.MathUtils.lerp(0.12, 0.8 * r, step(x0 + 0.5, x0 + 13, x)) : 0.05;
    const skin = hull.halfBreadth(x, ys) - 0.35, out1 = zc - Math.sqrt(r * r - t * t);
    const reach = web ? THREE.MathUtils.lerp(out1, Math.min(skin, out1), step(x0 + 0.6, x0 + 7, x)) : out1 + 0.001;
    const th = t * (1 + 0.55 * step(x0 + 5, x0 + 14, x));
    const yAt = (z: number, s: number) => ys + s * THREE.MathUtils.lerp(t, th, (out1 - z) / Math.max(0.01, out1 - reach));
    const W = 5, beta = Math.asin(t / r);
    for (let k = 0; k < W; k++) { const z = THREE.MathUtils.lerp(reach, out1, k / W); out.push([x, yAt(z, 1), z]); }
    for (let k = 0; k <= N; k++) { const a = Math.PI - beta - (k / N) * 2 * (Math.PI - beta); out.push([x, ys + Math.sin(a) * r, zc + Math.cos(a) * r]); }
    for (let k = W - 1; k >= 0; k--) { const z = THREE.MathUtils.lerp(reach, out1, k / W); out.push([x, yAt(z, -1), z]); }
    return out;
  };
  stations.forEach((r, i) => rings.push(section(x0 + [-0.3, 0, 0, 0.12][i], r, false)));
  for (let x = x0 + 0.5; x < x1; x += x < x0 + 14 ? 0.75 : 2) rings.push(section(x, 0.84 + 0.36 * step(x0, x0 + 9, x), true));
  const pos: number[] = [], idx: number[] = [], M = rings[0].length;
  for (const r of rings) for (const [x, y, z] of r) pos.push(x, y, side * z);
  for (let i = 0; i + 1 < rings.length; i++) for (let k = 0; k < M; k++) {
    const a = i * M + k, b = i * M + ((k + 1) % M), c = a + M, d = b + M;
    if (side > 0) idx.push(a, b, c, b, d, c); else idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

export function toGeometry(m: TriMesh): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
  g.setIndex(new THREE.BufferAttribute(m.indices, 1));
  return g;
}

/**
 * One screw blade, shaft along x, blade pointing +y (rotate about x for the others). Each radial
 * section lies on the true helix of the screw's pitch (x advances P per turn), so the blade twists
 * from steep at the root to flat at the tip. Broad, round-tipped outline with a little skew and rake,
 * as on the Olympic-class screws.
 */
function propBladeGeometry(R: number, pitch: number, blades: number): THREE.BufferGeometry {
  const NI = 14, NJ = 10, r0 = 0.17 * R;
  const cMax = (blades > 3 ? 0.5 : 0.62) * R, cRoot = 0.3 * R;
  const pos: number[] = [], idx: number[] = [];
  for (let i = 0; i <= NI; i++) {
    const s = i / NI, r = r0 + (R - r0) * s;
    const c = s < 0.6 ? cRoot + (cMax - cRoot) * Math.sin((s / 0.6) * Math.PI / 2)
      : cMax * Math.sqrt(Math.max(0, 1 - ((s - 0.6) / 0.4) ** 2));
    const sk = 0.1 * R * s * s;
    for (let j = 0; j <= NJ; j++) {
      const arc = sk + (j / NJ - 0.45) * Math.max(c, 0.02 * R);
      const th = arc / r;
      pos.push((arc * pitch) / (2 * Math.PI * r) - 0.06 * R * s, r * Math.cos(th), r * Math.sin(th));
    }
  }
  for (let i = 0; i < NI; i++) for (let j = 0; j < NJ; j++) {
    const a = i * (NJ + 1) + j, b = a + NJ + 1;
    idx.push(a, b, a + 1, a + 1, b, b + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Rudder in its own frame: stock (pivot) at x = 0, blade aft (−x), y from −6.75 to +6.75. */
const RUDDER_H = 17.5, RUDDER_Y = 0.7 + RUDDER_H / 2;   // blade centre above the keel

function rudderGeometry(): THREE.BufferGeometry {
  // Blade from just above the sole (0.7 m) right up under the counter's knuckle (17.6 m): the
  // rudder was 78 ft 8 in overall with its stock, 15 ft 3 in wide. Its aft edge, measured off the full
  // scale elevation [D], rakes out in a straight line from ≈0.6 m aft of the stock under the counter
  // to the full ≈4.7 m about 7 m above the keel, then rounds in to the sole.
  const H = RUDDER_H, yb = -H / 2, yt = H / 2;
  const EDGE = [[0.7, 0.35], [0.86, 1.0], [1.43, 2.43], [2.0, 3.14], [2.57, 3.57], [3.71, 4.14], [4.85, 4.45],
    [6.0, 4.66], [7.1, 4.7], [8.3, 4.55], [9.4, 4.28], [10.6, 3.86], [11.7, 3.4], [12.85, 2.88], [14.0, 2.35],
    [15.1, 1.82], [16.3, 1.22], [17.6, 0.6], [18.2, 0.45]];
  const w = (t: number) => {
    const y = 0.7 + t * H;
    let i = 1; while (i < EDGE.length - 1 && EDGE[i][0] < y) i++;
    const [y0, w0] = EDGE[i - 1], [y1, w1] = EDGE[i];
    return w0 + ((y - y0) / (y1 - y0)) * (w1 - w0);
  };
  const shape = new THREE.Shape();
  shape.moveTo(0, yt);
  for (let i = 80; i >= 0; i--) { const t = i / 80; shape.lineTo(-w(t), yb + t * H); }
  shape.lineTo(0, yb);
  shape.lineTo(0, yt);
  const parts: THREE.BufferGeometry[] = [];
  parts.push(new THREE.ExtrudeGeometry(shape, { depth: 0.45, bevelEnabled: true, bevelThickness: 0.12, bevelSize: 0.1, bevelSegments: 2 })
    .translate(0, 0, -0.225));
  for (const t of [0.05, 0.21, 0.37, 0.53, 0.69, 0.85]) {
    parts.push(new THREE.CylinderGeometry(0.34, 0.34, 0.75, 14).translate(0.05, yb + t * H, 0));
  }
  // The arms: a rounded bar across each face at every pintle above the lowest, from the hinge
  // nearly to the after edge, dipping a little aft (H1514; RistoviÄ‡'s reconstruction).
  for (const t of [0.21, 0.37, 0.53, 0.69, 0.85]) {
    const len = w(t) - 0.55, yA = yb + t * H;
    for (const sz of [1, -1]) {
      const arm = new THREE.CylinderGeometry(0.17, 0.2, len, 10, 1).rotateZ(Math.PI / 2).scale(1, 1, 0.55)
        .rotateZ(0.06).translate(-0.3 - len / 2, yA - 0.04 - Math.sin(0.06) * len / 2 + 0.05, sz * 0.4);
      parts.push(arm);
    }
  }
  parts.push(new THREE.CylinderGeometry(0.42, 0.42, 3, 14).translate(0, yt + 1.5, 0));   // stock into the counter
  return mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false)!;
}
