import * as THREE from 'three/webgpu';
import { ACROSS } from '../../sim/DeckWash';
import type { ShipEntity } from '../../ship/ShipEntity';

/** One indexed surface. Skip dry patches, deck steps and gaps between pieces. */
export class DeckSheet {
  private geometry = new THREE.BufferGeometry();
  readonly mesh = new THREE.Mesh(this.geometry, new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.19, transparent: true, opacity: 0.78, depthWrite: false, side: THREE.DoubleSide,
  }));

  constructor(private ship: ShipEntity) {
    const n = ship.phys.wash.cells.length;
    this.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * n), 3));
    this.geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(4 * n), 4));
    this.geometry.setIndex(new THREE.BufferAttribute(new Uint16Array(6 * n), 1));
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  update() {
    const wash = this.ship.phys.wash, { position, color } = this.geometry.attributes;
    const index = this.geometry.index!, a = new THREE.Vector3();
    this.mesh.visible = false;
    if (!wash.volume.some(v => v > 0.01)) return;
    let n = 0;
    for (let i = 0; i < wash.cells.length; i++) {
      const c = wash.cells[i], d = wash.depth(i), g = this.ship.groupAt(c.x);
      a.set(c.x, c.y + 0.06 + d, c.z).applyMatrix4(g.matrixWorld);
      position.setXYZ(i, a.x, a.y, a.z);
      const gradient = i % ACROSS ? Math.abs(d - wash.depth(i - 1)) : 0;
      const foam = Math.min(0.65, gradient * 0.85);
      color.setXYZW(i, 0.025 + foam, 0.17 + foam, 0.24 + foam, Math.min(1, d * 12));
      if (i < ACROSS || !(i % ACROSS)) continue;
      const k = i - ACROSS, prev = wash.cells[k];
      if (Math.abs(c.y - prev.y) > 1 || this.ship.groupAt(prev.x) !== g) continue;
      if (d + wash.depth(k) + wash.depth(i - 1) + wash.depth(k - 1) < 0.015) continue;
      index.setXYZ(n, k - 1, k, i);
      index.setXYZ(n + 3, k - 1, i, i - 1);
      n += 6;
    }
    this.geometry.setDrawRange(0, n);
    if (!n) return;
    position.needsUpdate = color.needsUpdate = index.needsUpdate = true;
    // computeVertexNormals reads the entire index, including any retired triangles.
    index.array.fill(0, n);
    this.geometry.computeVertexNormals();
    this.mesh.visible = true;
  }
}
