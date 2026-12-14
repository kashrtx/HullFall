import { machinery } from '../ship/titanic/machinery';
import * as THREE from 'three/webgpu';
import { color, positionLocal, select } from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { ParametricHull } from '../ship/HullForm';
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
  const rudderMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.75, metalness: 0 });
  // Antifouling red below the boot-top line, black above (rudder origin sits RUDDER_Y above the keel).
  rudderMat.colorNode = select(positionLocal.y.add(RUDDER_Y).lessThan(p.exterior.livery.bootTop), color(0x5e1a14), color(0x070708));
  rudderMat.maskNode = reflectionMask();
  const rudder = new THREE.Mesh(rudderGeometry(), rudderMat);
  rudder.position.set(-0.2, RUDDER_Y, 0);
  rudder.castShadow = true;
  group.add(rudder);
  // Shaft bossings: the plated fairings that carry the wing shafts out of the hull to the screws.
  const bossMat = new THREE.MeshStandardNodeMaterial({ color: 0x5e1a14, roughness: 0.75, metalness: 0 });
  bossMat.maskNode = reflectionMask();
  for (const side of [1, -1]) {
    const s = machinery.propellers.starboard;
    const len = 30, prof: THREE.Vector2[] = [];
    for (let i = 0; i <= 16; i++) {
      const t = i / 16;                                   // 0 at the screw, 1 well inside the hull
      prof.push(new THREE.Vector2(0.95 + 1.1 * Math.sqrt(t), 1.2 + t * len));
    }
    prof.unshift(new THREE.Vector2(0.001, 1.2));
    const geo = new THREE.LatheGeometry(prof, 24).rotateZ(-Math.PI / 2);   // axis +x, forward from the screw
    // The shaft line rises and runs inboard going forward into the hull.
    const m = new THREE.Mesh(geo, bossMat);
    m.position.set(s.x, s.y, side * Math.abs(s.z));
    m.rotation.set(0, side * 0.035, 0.02);
    m.castShadow = true;
    group.add(m);
  }
  // Screws from the machinery data [SR]: wings 3 blades Ø23.5 ft, pitch 35 ft; centre 3 blades Ø17 ft, pitch 14.5 ft.
  const makeProp = (spec: { x: number; y: number; z: number; diameter: number; pitch: number; blades: number }) => {
    const g = new THREE.Group();
    const R = spec.diameter / 2;
    const bladeGeo = propBladeGeometry(R, spec.pitch, spec.blades);
    for (let i = 0; i < spec.blades; i++) {
      const b = new THREE.Mesh(bladeGeo, bronze);
      b.rotation.x = (i / spec.blades) * Math.PI * 2;
      b.castShadow = true;
      g.add(b);
    }
    // Boss: a barrel faired into the shaft forward, a long cone aft (as photographed in dry dock).
    const Rh = R * 0.19;
    const hubProf = [[0.001, -2.3], [0.35, -1.7], [0.72, -1.0], [0.95, -0.4], [1, 0.2], [1, 0.9], [0.85, 1.3], [0.62, 1.6]]
      .map(([r, y]) => new THREE.Vector2(r * Rh, y * Rh));
    const hub = new THREE.Mesh(new THREE.LatheGeometry(hubProf, 24).rotateZ(-Math.PI / 2), bronze);
    hub.castShadow = true;
    g.add(hub);
    g.position.set(spec.x, spec.y, spec.z);
    group.add(g);
    return g;
  };
  const P = machinery.propellers;
  const props = { port: makeProp(P.port), starboard: makeProp(P.starboard), centre: makeProp(P.centre) };
  // Centre shaft: out of the propeller post (forward edge of the aperture, x ≈ 4.3 m) into the boss,
  // with the post's boss ring around it, so the screw is carried by the hull and not floating.
  {
    const c = P.centre, shaftMat = new THREE.MeshStandardNodeMaterial({ color: 0x2a2826, roughness: 0.5, metalness: 0.8 });
    shaftMat.maskNode = reflectionMask();
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 3.0, 16).rotateZ(Math.PI / 2), shaftMat);
    shaft.position.set(c.x + 1.9, c.y, 0);
    group.add(shaft);
    const ring = new THREE.Mesh(new THREE.LatheGeometry([[0.001, 0], [0.75, 0], [0.75, 0.25], [0.55, 0.7], [0.001, 0.7]].map(([r, y]) => new THREE.Vector2(r, y)), 20).rotateZ(Math.PI / 2), bossMat);
    ring.position.set(4.4, c.y, 0);
    ring.castShadow = true;
    group.add(ring);
  }
  const propellers = [props.port, props.starboard, props.centre];

  return { group, hullMesh, propellers, props, rudder, funnels: [...ext.funnels, ...ext.masts] };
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
const RUDDER_H = 16.9, RUDDER_Y = 0.7 + RUDDER_H / 2;   // blade centre above the keel

function rudderGeometry(): THREE.BufferGeometry {
  // Blade from just above the sole (0.7 m) right up under the counter's knuckle (17.6 m): the
  // rudder was 78 ft 8 in overall with its stock, 15 ft 3 in wide. Its aft edge carries the line of
  // the counter's incline on down (Brady elevations): ≈0.9 m aft of the stock under the counter,
  // swelling steadily to the full 4.65 m about 5 m above the keel, then rounding into the sole.
  const H = RUDDER_H, yb = -H / 2, yt = H / 2;
  const t0 = (5 - 0.7) / H;
  const w = (t: number) => t < t0 ? 1.8 + 2.85 * Math.sqrt(Math.max(0, 1 - ((t0 - t) / t0) ** 2))
    : 0.9 + 3.75 * (1 - ((t - t0) / (1 - t0)) ** 2.6);
  const shape = new THREE.Shape();
  shape.moveTo(0, yt);
  for (let i = 40; i >= 0; i--) { const t = i / 40; shape.lineTo(-w(t), yb + t * H); }
  shape.lineTo(0, yb);
  shape.lineTo(0, yt);
  const parts: THREE.BufferGeometry[] = [];
  parts.push(new THREE.ExtrudeGeometry(shape, { depth: 0.45, bevelEnabled: true, bevelThickness: 0.12, bevelSize: 0.1, bevelSegments: 2 })
    .translate(0, 0, -0.225));
  for (const t of [0.05, 0.21, 0.37, 0.53, 0.69, 0.85]) {
    parts.push(new THREE.CylinderGeometry(0.34, 0.34, 0.75, 14).translate(0.05, yb + t * H, 0));
  }
  parts.push(new THREE.CylinderGeometry(0.42, 0.42, 3, 14).translate(0, yt + 1.5, 0));   // stock into the counter
  return mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false)!;
}
