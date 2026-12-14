import { expect, it } from 'vitest';
import { area, carve, halve, rayHit, shells } from './Carve';

/** Axis-aligned box as a soup with one extra number a vertex. */
const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => {
  const v: number[] = [], P = [x0, x1], Q = [y0, y1], R = [z0, z1];
  const quad = (a: number[], b: number[], c: number[], d: number[]) => { for (const p of [a, b, c, a, c, d]) v.push(...p, 7); };
  for (const x of P) quad([x, y0, z0], [x, y1, z0], [x, y1, z1], [x, y0, z1]);
  for (const y of Q) quad([x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]);
  for (const z of R) quad([x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]);
  return new Float32Array(v);
};
const slab = (nx: number, ny: number, nz: number, d: number, w: number) => [{ x: nx, y: ny, z: nz, d: d + w / 2 }, { x: -nx, y: -ny, z: -nz, d: -d + w / 2 }];

it('a slit right through a box leaves two pieces and loses only the slit', () => {
  const b = box(0, 4, 0, 2, -1, 1), n = Math.hypot(1, 0.4, 0.3);
  const r = carve(b, 4, slab(1 / n, 0.4 / n, 0.3 / n, 2 / n + 0.2, 0.06))!;
  expect(shells(r.kept, 4).length).toBe(2);
  expect(area(r.kept, 4) + area(r.taken, 4)).toBeCloseTo(area(b, 4), 3);
  expect(r.kept.every((v, i) => i % 4 !== 3 || Math.abs(v - 7) < 1e-6)).toBe(true);   // what the vertices carry
});

it('a cut part way leaves it in one piece; four cuts round a patch free it', () => {
  const floor = new Float32Array([[0, 0, -5], [10, 0, -5], [10, 0, 5], [0, 0, -5], [10, 0, 5], [0, 0, 5]].flatMap((p) => [...p, 1]));
  let s: Float32Array = floor;
  const cut = (x0: number, x1: number, z0: number, z1: number) => {
    s = carve(s, 4, [{ x: 1, y: 0, z: 0, d: x1 }, { x: -1, y: 0, z: 0, d: -x0 }, { x: 0, y: 0, z: 1, d: z1 }, { x: 0, y: 0, z: -1, d: -z0 }])!.kept;
  };
  cut(3, 3.1, -2, 2);
  expect(shells(s, 4).length).toBe(1);
  cut(6, 6.1, -2, 2); cut(3, 6.1, -2, -1.9);
  expect(shells(s, 4).length).toBe(1);
  cut(3, 6.1, 1.9, 2);
  const parts = shells(s, 4).map((p) => area(p, 4)).sort((a, b) => a - b);
  expect(parts.length).toBe(2);
  expect(parts[0]).toBeCloseTo(2.9 * 3.8, 2);
});

it('halving, and hitting with a ray', () => {
  const b = box(0, 4, 0, 2, -1, 1);
  const [up, down] = halve(b, 4, { x: 0, y: 1, z: 0, d: 1.5 });
  expect(area(up, 4) + area(down, 4)).toBeCloseTo(area(b, 4), 4);
  expect(halve(b, 4, { x: 0, y: 1, z: 0, d: 9 })[0].length).toBe(0);
  expect(rayHit(b, 4, 0, b.length, [2, 5, 0], [0, -1, 0], 100)!.t).toBeCloseTo(3, 5);
  expect(rayHit(b, 4, 0, b.length, [9, 5, 0], [0, -1, 0], 100)).toBeNull();
});
