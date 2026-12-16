import { expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { wetDisk } from '../../world/water/Immersion';
import { FlowSheets } from './FlowSheets';

it('reduces the race continuously as the propeller emerges', () => {
  expect(wetDisk(-4, 3)).toBe(0);
  expect(wetDisk(0, 3)).toBe(0.5);
  expect(wetDisk(4, 3)).toBe(1);
  expect(wetDisk(2, 3) + wetDisk(-2, 3)).toBeCloseTo(1);
});

it('draws a gravity-fed sheet from the moving crest to the receiving surface', () => {
  const sheet = new FlowSheets(), piece = new THREE.Group();
  piece.position.y = -9;
  piece.updateMatrixWorld();
  sheet.update(0.05, [{ into: 2, from: 1, kind: 'weir', x: 10, y: 16, z: 0,
    nx: 1, ny: 0, nz: 0, q: 6, speed: 3, width: 4, fall: 5, landX: 13, landZ: 0 }], () => piece);
  const g = sheet.mesh.geometry;
  expect(sheet.mesh.visible).toBe(true);
  expect(g.attributes.position.getY(0)).toBeCloseTo(7);
  expect(g.attributes.position.getY(g.drawRange.count / 3)).toBeCloseTo(2);
  sheet.update(0.05, [], () => piece);
  expect(sheet.mesh.visible).toBe(false);
});
