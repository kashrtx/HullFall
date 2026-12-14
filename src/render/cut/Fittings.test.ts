import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { FunnelFall } from '../FunnelFall';
import { GeoBuilder } from '../ship/GeoBuilder';
import { Fittings } from './Fittings';

/** A flat ship 100 m long with a house, a boat made twice from one shape, a rail and a wire on her deck at y = 10. */
function make() {
  const B = new GeoBuilder();
  B.begin('House'); B.box('white', 40, 50, 10, 13, -4, 4); B.end();
  const shape = new THREE.BoxGeometry(6, 1.5, 2).toNonIndexed();
  for (const z of [-7, 7]) {
    B.begin('Boat');
    B.add('whitePlain', shape.clone(), undefined, new THREE.Matrix4().makeTranslation(45, 11.5, z));
    B.box('ironwork', 44.8, 45.2, 10, 10.8, z - 0.2, z + 0.2);
    B.end();
  }
  B.begin('Vent'); B.cylinder('white', 60, 0, 10, 12.5, 0.4); B.end();
  const mat = new THREE.MeshBasicMaterial(), mats = { white: mat, paint: mat, paintBoth: mat };
  const content = new THREE.Group();
  content.add(B.build(mats));
  const wire = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(30, 11, 0), new THREE.Vector3(30, 30, 0)]), mat);
  content.add(wire);
  const f = new Fittings(content, new FunnelFall([], { deckTop: () => 10, halfBreadth: () => 12, xMin: 0, xMax: 100 }), () => 12, mats);
  f.build();
  const pieces = [{ g: content, xa: -Infinity, xb: Infinity }], part = (l: string) => f.parts.filter((p) => p.label === l);
  const look = (eye: THREE.Vector3, at: THREE.Vector3) => new THREE.Ray(eye.clone(), at.clone().sub(eye).normalize());
  const slice = (eye: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3) => {
    f.beginStroke();
    let r = look(eye, a);
    for (let i = 1; i <= 20; i++) { const q = look(eye, a.clone().lerp(b, i / 20)); f.sweep(r, q, pieces, 3000, 3000, 0.05); r = q; }
  };
  return { f, pieces, part, slice, content };
}
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

describe('cutting what stands on the ship', () => {
  it('the top of a ventilator cut across falls; its foot stays', () => {
    const s = make();
    s.slice(v(60, 12, 30), v(58, 11.5, 0), v(62, 11.5, 0));
    const [p] = s.part('Vent');
    expect(p.groups!.length).toBe(1);
    expect(p.groups![0].box.max.y).toBeLessThan(11.6);
    expect(s.f.debris.bodies.length).toBe(1);
    expect(s.f.debris.bodies[0].h.y).toBeGreaterThan(0.4);
    for (let i = 0; i < 600; i++) s.f.update(1 / 60, s.pieces, [], () => -100);
    const b = s.f.debris.bodies[0];
    expect(b.C.y).toBeGreaterThan(9.9);       // lying on the deck, or on what stands there
    expect(b.rest).not.toBeNull();
  });
  it('cutting one boat leaves its twin alone', () => {
    const s = make();
    s.slice(v(45, 14, 40), v(41, 10.6, 7), v(49, 10.6, 7));
    expect(s.part('Boat').filter((p) => p.groups).length).toBe(1);
  });
  it('wires part against the sky', () => {
    const s = make();
    s.slice(v(30, 20, 40), v(25, 20, 0), v(35, 20, 0));
    expect(s.f.stats().wires).toBe(0);
  });
  it('a charge blows out what is near, and restore puts everything back', () => {
    const s = make(), before = (s.content.children[0].children[0] as THREE.Mesh).geometry.attributes.position.array.slice();
    s.f.blast(v(45, 13.5, 0), 100, s.pieces);
    s.f.update(1 / 60, s.pieces, [], () => -100);
    expect(s.part('House')[0].groups).not.toBeNull();
    expect(s.f.debris.bodies.length).toBeGreaterThan(3);
    s.f.restore();
    expect(s.f.stats()).toMatchObject({ cut: 0, gone: 0, debris: 0, wires: 1 });
    expect((s.content.children[0].children[0] as THREE.Mesh).geometry.attributes.position.array).toEqual(before);
  });
});
