import { HullProfile } from '../../ship/HullProfile';
import { hullOpenings } from '../../ship/titanic/openings';
import { openingHeights } from './HullMaterial';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { ParametricHull } from '../../ship/HullForm';
import { titanic } from '../../ship/titanic/particulars';
import { buildExterior } from './ExteriorBuilder';
import { PART_SPANS } from './GeoBuilder';
import type { ShipMaterials } from './ShipMaterials';

describe('Titanic exterior', () => {
  const hull = ParametricHull.fitted(titanic), ex = titanic.exterior;
  const paint = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const mats = new Proxy({} as ShipMaterials, { get: () => paint });
  const { group, profile, funnels, masts } = buildExterior(hull, ex, mats);
  group.updateMatrixWorld(true);
  const deck = group.getObjectByName('deck')!;
  const floor = (x: number, z: number, y: number) => {
    const ray = new THREE.Raycaster(new THREE.Vector3(x, y + 1, z), new THREE.Vector3(0, -1, 0));
    return ray.intersectObject(deck)[0]?.point.y;
  };

  it('supports the open B walks and the projecting fore end', () => {
    for (const x of [40, 46, 49, 55, 60, 198, 203]) {
      const y = ex.deck.B + profile.sheer(x);
      for (const side of [-1, 1]) expect(floor(x, side * (profile.hb(x, y) - 1), y)).toBeCloseTo(y, 2);
    }
  });

  it('steps in around the mainmast and follows sheer across the entire boat deck', () => {
    const y = profile.aDeckY(42);
    expect(floor(37, 3, profile.aDeckY(37))).toBeCloseTo(profile.aDeckY(37), 2);
    expect(floor(42, 3, y)).toBeCloseTo(y, 2);
    expect(floor(42, 9, y)).toBeLessThan(y - 2);
    for (let x = 58; x < 198; x += 2) {
      for (const z of [-10, 0, 10]) expect(floor(x, z, profile.boatDeckY(x))).toBeCloseTo(profile.boatDeckY(x), 2);
    }
  });

  it('joins the bridge face and projects both cabs outside the local hull', () => {
    const x = ex.bridgeDeck.xFwd, z = ex.bridge.wheelhouse.halfWidth;
    for (const side of [-1, 1]) {
      const forward = (offset: number, height: number) => {
        const ray = new THREE.Raycaster(new THREE.Vector3(x + 5, profile.boatDeckY(x) + height, side * offset), new THREE.Vector3(-1, 0, 0));
        return ray.intersectObjects(group.children)[0].point.x;
      };
      expect(forward(0, 0.7)).toBeCloseTo(x, 2);
      expect(forward(z - 0.03, 2.45)).toBeCloseTo(x, 2);
      const cab = x - ex.bridge.cab.front;
      const outboard = profile.hb(cab, ex.deck.A) + 0.45;
      expect(forward(outboard, 0.6)).toBeCloseTo(cab, 2);
      expect(forward(z + 3, 0.7)).toBeLessThan(x);
    }
  });

  it('retains moving groups and covers every mesh with cuttable parts', () => {
    expect(funnels.map(f => f.userData.x)).toEqual(ex.funnel.xs);
    expect(masts.map(m => m.userData.x)).toEqual([ex.masts.fore.x, ex.masts.main.x]);
    group.traverse(o => {
      if (!(o instanceof THREE.Mesh)) return;
      const g = o.geometry;
      expect(g.attributes.position.array.every(Number.isFinite)).toBe(true);
      expect(PART_SPANS.get(g)?.reduce((n, span) => n + span.count, 0)).toBe(g.attributes.position.count);
    });
  });
});

describe('side elevation registration', () => {
  it('keeps the B terrace level with the top of the return and fair toward the well', () => {
    const hull = ParametricHull.fitted(titanic);
    const p = new HullProfile(hull, titanic.exterior), bd = p.ex.bridgeDeck;
    const end = bd.xFwd + bd.bForward;
    const height = (x: number) => p.topY(x) - p.sheer(x);
    for (const x of [bd.xFwd, end - 1, end]) expect(height(x)).toBeCloseTo(p.ex.deck.B + 0.8);
    for (let i = 1; i <= 16; i++) {
      const x = end + bd.frontSweep * i / 16;
      expect(height(x)).toBeLessThan(height(x - bd.frontSweep / 16));
    }
  });

  it('brackets the bow name with one sidelight clear of each end', () => {
    const p = new HullProfile(ParametricHull.fitted(titanic), titanic.exterior);
    const row = hullOpenings.find(r => r.name === 'FC')!;
    const lights = row.at.filter(([x]) => x > p.ex.forecastle.xAft);
    const centre = p.hull.LBP - 14;
    expect(lights).toHaveLength(2);
    expect(lights[0][0] + row.hw).toBeLessThan(centre - 3.2);
    expect(lights[1][0] - row.hw).toBeGreaterThan(centre + 3.2);
    expect(lights.map(openingHeights(p, row))).toEqual([-0.78, -0.78]);
  });

  it('keeps windows on plating and the paired midship D lights vertically aligned', () => {
    const p = new HullProfile(ParametricHull.fitted(titanic), titanic.exterior);
    for (const row of hullOpenings) {
      const height = openingHeights(p, row);
      let last = -Infinity;
      for (const o of row.at) {
        const x = o[0];
        expect(x - last).toBeGreaterThan(2 * row.hw);
        expect(p.blackTopY(x) + height(o) + (row.hh || row.hw)).toBeLessThan(p.topY(x));
        last = x;
      }
    }
    const stations = (name: string) => hullOpenings.find(r => r.name === name)!.at.map(o => o[0]);
    const lower = stations('D');
    for (const x of stations('D1').filter(x => x > 60 && x < 170)) expect(lower).toContain(x);
  });
});
