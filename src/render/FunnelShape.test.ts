import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { FunnelFall } from './FunnelFall';

/** One funnel 20 m high and 6 m across, standing at x = 50 on a deck at y = 10. */
function make() {
  const g = new THREE.CylinderGeometry(3, 3, 20, 24, 34).toNonIndexed();
  g.translate(50, 20, 0);
  const root = new THREE.Group(), ship = new THREE.Group();
  root.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial()));
  root.userData = { kind: 'funnel', x: 50, baseY: 10, height: 20, radius: 3, long: 3, rake: 0, label: 'Funnel', strength: 1 };
  ship.add(root);
  const f = new FunnelFall([root], { deckTop: () => 10, halfBreadth: () => 12, xMin: 0, xMax: 100 });
  const run = (s: number) => { for (let i = 0; i < s * 60; i++) f.update(1 / 60, [{ g: ship, xa: -1e9, xb: 1e9 }], [], () => -100); };
  const box = () => new THREE.Box3().setFromBufferAttribute(g.attributes.position as THREE.BufferAttribute);
  const finite = () => (g.attributes.position.array as Float32Array).every(Number.isFinite) && (g.attributes.normal.array as Float32Array).every(Number.isFinite);
  return { f, g, ship, run, box, finite };
}
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

describe('a funnel is a thin tube', () => {
  it('is dented where it is struck, and only there', () => {
    const s = make(), before = (s.g.attributes.position.array as Float32Array).slice();
    s.f.dent(0, v(50, 22, 3), v(0, 0, -1), 1, 2);
    s.run(0.1);
    const p = s.g.attributes.position.array as Float32Array;
    let most = 0, foot = 0;
    for (let i = 0; i < p.length; i += 3) { const d = before[i + 2] - p[i + 2]; most = Math.max(most, d); if (before[i + 1] < 13) foot = Math.max(foot, Math.abs(d)); }
    expect(most).toBeGreaterThan(1.7);
    expect(most).toBeLessThan(2.3);
    expect(foot).toBeLessThan(0.05);
    expect(s.finite()).toBe(true);
    expect(s.f.isUp(0)).toBe(true);
  });
  it('folds over, stays on its foot, and does not go through the deck', () => {
    const s = make();
    expect(s.f.collapse(0, v(50, 20, 3), v(0, 0, 1), 'test')).toBe(true);
    s.run(8);
    expect(s.f.isUp(0)).toBe(true);
    expect(s.f.down[0]).toBe(true);
    const b = s.box();
    expect(b.max.y).toBeLessThan(25);      // it was 30
    expect(b.max.z).toBeGreaterThan(5);    // towards the side it was struck on
    expect(b.min.y).toBeGreaterThan(8.5);
    expect(s.finite()).toBe(true);
  });
  it('torn off bent, it comes to rest without flying apart, and is as built again after a reset', () => {
    const s = make(), before = (s.g.attributes.position.array as Float32Array).slice();
    s.f.dent(0, v(50, 22, 3), v(0, 0, -1), 2, 5);
    s.f.wrap(0, v(50, 22, 3), v(0, 0, 1), 4);
    s.f.knock(0, s.ship, v(0, 2, -8), 'test');
    s.run(12);
    expect(s.finite()).toBe(true);
    const b = s.box(), size = b.getSize(v(0, 0, 0)).length();
    expect(size).toBeGreaterThan(8);
    expect(size).toBeLessThan(30);
    s.f.reset();
    expect(s.g.attributes.position.array).toEqual(before);
    expect(s.f.isUp(0) && !s.f.down[0]).toBe(true);
  });
});

it('places entry splashes on the local surface and bounds repeat bursts', () => {
  const { f, ship, run } = make();
  const hits: THREE.Vector3[] = [];
  f.surface = () => 1.4;
  f.onSplash = p => hits.push(p);
  f.knock(0, ship, v(0, 3, -16), 'test');
  run(8);
  expect(hits.length).toBeGreaterThan(0);
  expect(hits.length).toBeLessThanOrEqual(3);
  for (const p of hits) expect(p.y).toBe(1.4);
});
