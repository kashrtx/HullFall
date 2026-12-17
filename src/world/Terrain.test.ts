import { expect, it } from 'vitest';
import { DEFAULT_TERRAIN, FLAT_TERRAIN, Ground, Terrain } from './Terrain';

it('the same settings give the same ground, and other seeds other ground', () => {
  const a = new Terrain(DEFAULT_TERRAIN, 400), b = new Terrain({ ...DEFAULT_TERRAIN }, 400), c = new Terrain({ ...DEFAULT_TERRAIN, seed: 7 }, 400);
  let other = 0;
  for (let i = 0; i < 200; i++) {
    const x = i * 317 - 20000, z = i * -211 + 9000;
    expect(a.height(x, z)).toBe(b.height(x, z));
    if (Math.abs(a.height(x, z) - c.height(x, z)) > 1) other++;
  }
  expect(other).toBeGreaterThan(100);
});

it('she starts in open water, and flat is flat', () => {
  for (const land of ['islands', 'coast', 'strait'] as const) {
    const t = new Terrain({ ...DEFAULT_TERRAIN, land }, 400);
    for (let x = -300; x <= 300; x += 50) for (let z = -100; z <= 100; z += 50) expect(t.height(x, z)).toBeLessThan(-25);
  }
  expect(new Ground(FLAT_TERRAIN, 400).at(1234, 567)).toBe(-400);
});

it('there are islands however far she sails, and open water between them', () => {
  const t = new Terrain(DEFAULT_TERRAIN, 400);
  for (const [cx, cz] of [[60000, 0], [-150000, 80000], [0, 400000]]) {
    let land = 0, n = 0;
    for (let x = -12000; x <= 12000; x += 300) for (let z = -12000; z <= 12000; z += 300) { n++; if (t.height(cx + x, cz + z) > 0) land++; }
    expect(land / n).toBeGreaterThan(0.005);
    expect(land / n).toBeLessThan(0.4);
  }
});

it('moving the origin moves nothing on the map', () => {
  const g = new Ground(DEFAULT_TERRAIN, 400), h = g.at(2300, -840);
  g.origin.x += 2000; g.origin.z -= 1000;
  expect(g.at(300, 160)).toBeCloseTo(h, 4);
});

it('keeps the channel navigable and makes the quays and both moles solid across origin shifts', () => {
  for (const land of ['islands','coast','strait'] as const) {
    for (const seed of [1,1912,2051,999999]) {
      const g = new Ground({ ...DEFAULT_TERRAIN, land, seed, landBearing: seed % 360 }, 3800);
      expect(g.terrain.ports.length).toBeGreaterThan(0);
      expect(g.terrain.ports.length).toBeLessThanOrEqual(4);
      const p = g.terrain.ports[0];
      g.origin.x = p.x;
      g.origin.z = p.z;
      const height = (x:number,z:number) => g.at(x*p.nz+z*p.nx,z*p.nz-x*p.nx);
      for (const x of [-252,252]) expect(height(x,-110)).toBeGreaterThan(0);
      for (let x=-180; x<=180; x+=60) {
        expect(height(x,20)).toBeCloseTo(4);
        for (let z=-210; z<=-20; z+=30) expect(height(x,z)).toBeLessThan(-16);
      }
    }
  }
  expect(new Terrain(FLAT_TERRAIN, 120).ports).toHaveLength(0);
});
