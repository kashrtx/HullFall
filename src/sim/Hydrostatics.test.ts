import { describe, expect, it } from 'vitest';
import { G, RHO_SEA, quatFromEuler, rotate, v3 } from '../core/math';
import { HydrostaticSolver, stillWater } from './Hydrostatics';
import { buildHullMeshes, signedVolume, type TriMesh } from '../ship/HullMesh';
import { ParametricHull } from '../ship/HullForm';
import { titanic } from '../ship/titanic/particulars';

/** Closed box, x∈[-L/2,L/2], y∈[0,D], z∈[-B/2,B/2], outward winding. */
function box(L: number, B: number, D: number): TriMesh {
  const x0 = -L / 2, x1 = L / 2, z0 = -B / 2, z1 = B / 2;
  const P = [
    x0, 0, z0, x1, 0, z0, x1, 0, z1, x0, 0, z1,
    x0, D, z0, x1, D, z0, x1, D, z1, x0, D, z1,
  ];
  const I = [
    0, 1, 2, 0, 2, 3, // bottom (normal -y)
    4, 6, 5, 4, 7, 6, // top
    0, 4, 5, 0, 5, 1, // z0 side
    3, 2, 6, 3, 6, 7, // z1 side
    0, 3, 7, 0, 7, 4, // x0 end
    1, 5, 6, 1, 6, 2, // x1 end
  ];
  return { positions: new Float32Array(P), indices: new Uint32Array(I) };
}

describe('HydrostaticSolver on a box barge (analytic reference)', () => {
  const L = 40, B = 10, D = 6, T = 2.5, KG = 3.2;
  const mesh = box(L, B, D);
  const solver = new HydrostaticSolver(mesh);

  it('box mesh is closed with outward winding', () => {
    expect(signedVolume(mesh)).toBeCloseTo(L * B * D, 6);
  });

  it('upright: buoyancy = ρ g L B T and acts through the centroid', () => {
    const pose = { pos: v3(0, -T, 0), rot: { x: 0, y: 0, z: 0, w: 1 } };
    const r = solver.compute(pose, stillWater, v3(0, -T + KG, 0));
    expect(r.volume).toBeCloseTo(L * B * T, 6);
    expect(r.force.y).toBeCloseTo(RHO_SEA * G * L * B * T, 0);
    expect(Math.abs(r.force.x) + Math.abs(r.force.z)).toBeLessThan(1e-3);
    expect(Math.abs(r.torque.x) + Math.abs(r.torque.y) + Math.abs(r.torque.z)).toBeLessThan(1e-2);
  });

  it.each([5, 10, 15])('heeled %d°: righting arm matches the wall-sided formula', (deg) => {
    const phi = (deg * Math.PI) / 180;
    const rot = quatFromEuler(phi, 0, 0);
    // Rotate about the centreline waterline point so displacement is unchanged (wall-sided box).
    const wl = rotate(rot, v3(0, T, 0));
    const pos = v3(-wl.x, -wl.y, -wl.z);
    const g = rotate(rot, v3(0, KG, 0));
    const ref = v3(g.x + pos.x, g.y + pos.y, g.z + pos.z);
    const r = solver.compute({ pos, rot }, stillWater, ref);
    const V = L * B * T;
    expect(r.volume).toBeCloseTo(V, 4);
    const BM = (B * B) / (12 * T), KB = T / 2, GM = KB + BM - KG;
    const GZ = Math.sin(phi) * (GM + 0.5 * BM * Math.tan(phi) ** 2);
    const righting = -r.torque.x; // positive heel about +x ⇒ restoring torque is negative x
    expect(righting / (RHO_SEA * G * V)).toBeCloseTo(GZ, 6);
  });

  it('rotates pressure and shifts its moment to the requested reference in a sloped sea', () => {
    const rot = quatFromEuler(0.43, 1.1, -0.29), pos = v3(3500, -50, -2100);
    const slope = { head: (x: number, y: number, z: number) => 0.1 * (x - pos.x) - y - 0.04 * (z - pos.z) };
    const bins = { x0: -L / 2, dx: 5, out: new Float64Array(8) };
    const offset = v3(6, -2, 3);
    const r = solver.compute({ pos, rot }, slope, v3(pos.x + offset.x, pos.y + offset.y, pos.z + offset.z), bins);
    // A constant pressure gradient on a closed body acts through its volume centroid.
    const k = RHO_SEA * G * L * B * D;
    const c = rotate(rot, v3(0, D / 2, 0));
    const x = c.x - offset.x, y = c.y - offset.y, z = c.z - offset.z;
    expect(r.force.x / k).toBeCloseTo(-0.1, 9);
    expect(r.force.y / k).toBeCloseTo(1, 9);
    expect(r.force.z / k).toBeCloseTo(0.04, 9);
    expect(r.torque.x / k).toBeCloseTo(0.04 * y - z, 9);
    expect(r.torque.y / k).toBeCloseTo(-0.1 * z - 0.04 * x, 9);
    expect(r.torque.z / k).toBeCloseTo(x + 0.1 * y, 9);
    const up = rotate(rot, v3(0, 1, 0));
    expect(bins.out.reduce((a, b) => a + b, 0) / k).toBeCloseTo(-0.1 * up.x + up.y + 0.04 * up.z, 9);
  });

  it('fully submerged: buoyancy equals the whole volume regardless of attitude', () => {
    const rot = quatFromEuler(0.7, -0.4, 1.1);
    const r = solver.compute({ pos: v3(0, -50, 0), rot }, stillWater, v3(0, -50, 0));
    expect(r.volume).toBeCloseTo(L * B * D, 4);
  });
});

describe('Titanic fitted hull', () => {
  const hull = ParametricHull.fitted(titanic);
  const { closed } = buildHullMeshes(hull.toOffsets(160, 36));
  const solver = new HydrostaticSolver(closed);
  const target = titanic.displacementKg / titanic.waterDensity;
  const T = titanic.designDraft;

  it('form displacement at design draft matches the published 52,310 long tons', () => {
    const hs = hull.hydrostatics(T);
    expect(Math.abs(hs.volume - target) / target).toBeLessThan(0.005);
    expect(hs.cb).toBeGreaterThan(0.6);
    expect(hs.cb).toBeLessThan(0.75);
  });

  it('mesh pressure integration agrees with the independent form integration', () => {
    const r = solver.compute({ pos: v3(0, -T, 0), rot: { x: 0, y: 0, z: 0, w: 1 } }, stillWater, v3(0, -T, 0));
    const hs = hull.hydrostatics(T);
    expect(Math.abs(r.volume - hs.volume) / hs.volume).toBeLessThan(0.01);
    // Centre of buoyancy (x) = torque about the AP / vertical force
    const lcb = r.torque.z / r.force.y; // τz = x · Fy for a vertical force
    expect(Math.abs(lcb - hs.lcb)).toBeLessThan(1.0);
  });

  it('floats at the published draft when loaded to design displacement', () => {
    let lo = 5, hi = 16;
    for (let i = 0; i < 40; i++) {
      const d = (lo + hi) / 2;
      const r = solver.compute({ pos: v3(0, -d, 0), rot: { x: 0, y: 0, z: 0, w: 1 } }, stillWater, v3());
      if (r.volume * RHO_SEA < titanic.displacementKg) lo = d; else hi = d;
    }
    expect(Math.abs((lo + hi) / 2 - T)).toBeLessThan(0.08);
  });

  it('intact stability: positive GM, metacentric radius in a realistic range', () => {
    const hs = hull.hydrostatics(T);
    expect(hs.bmt).toBeGreaterThan(4);
    expect(hs.bmt).toBeLessThan(9);
    expect(hs.kb).toBeGreaterThan(0.5 * T);
    expect(hs.kb).toBeLessThan(0.6 * T);
  });
});
