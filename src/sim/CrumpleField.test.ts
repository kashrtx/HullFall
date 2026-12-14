import { describe, expect, it } from 'vitest';
import { CrumpleField, crushDepth } from './CrumpleField';

const u = (f: CrumpleField, x: number, y = 12, z = 0) => f.at({ x, y, z }, { x: 0, y: 0, z: 0 });

describe('Crumpling', () => {
  it('a head-on ramming at full speed crushes 80–100 ft of bow', () => {
    const E = 0.5 * 5.31e7 * 11.57 ** 2, d = crushDepth(E, 0);
    expect(d).toBeGreaterThan(24);
    expect(d).toBeLessThan(30.5);
  });

  it('the bow concertinas: it goes in at the stem, less and less behind, and never through itself', () => {
    const f = new CrumpleField();
    f.crush({ x: 268, y: 12, z: 0, dx: -1, dy: 0, dz: 0, depth: 25, radius: 10 });
    expect(u(f, 268).x).toBeLessThan(-22);
    expect(Math.abs(u(f, 150).x)).toBeLessThan(0.01);
    let last = -Infinity;
    for (let x = 180; x <= 268; x += 1) { const at = x + u(f, x).x; expect(at).toBeGreaterThan(last); last = at; }
  });

  it('a second blow adds to the first, and a repair takes it all out', () => {
    const f = new CrumpleField(), hit = { x: 120, y: 8, z: 14, dx: 0, dy: 0, dz: -1, depth: 2, radius: 6 };
    f.crush(hit);
    const one = u(f, 120, 8, 14).z;
    f.crush(hit);
    expect(u(f, 120, 8, 14).z).toBeLessThan(one - 1);
    f.reset();
    expect(u(f, 120, 8, 14).z).toBe(0);
    expect(f.crumpled).toBe(false);
  });
});
