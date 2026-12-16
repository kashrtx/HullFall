import { isSediment } from '../ship/GroundContact';
import * as THREE from 'three/webgpu';
import type { ShipPhysics } from '../ship/ShipPhysics';

/** A rolling trail of displaced spoil. One draw call regardless of track length. */
export class MudRidges {
  readonly mesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1),
    new THREE.MeshStandardMaterial({ color: 0x786343, roughness: 1 }), 256);
  private index = 0;
  private version = -1;
  private last = new WeakMap<ShipPhysics, { x: number; z: number }>();
  private stamp = new THREE.Object3D();

  constructor() {
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
  }

  reset() {
    this.index = this.mesh.count = 0;
    this.last = new WeakMap();
  }

  update(ship: ShipPhysics, g = ship.ground) {
    const d = ship.groundDrag;
    if (this.version !== g.version) { this.reset(); this.version = g.version; }
    this.mesh.position.set(-g.origin.x, 0, -g.origin.z);
    if (!d) return;
    const x = d.at.x + g.origin.x, z = d.at.z + g.origin.z, prev = this.last.get(ship);
    if (prev && Math.hypot(x - prev.x, z - prev.z) < 1.6) return;
    this.last.set(ship, { x, z });
    const size = Math.min(1, Math.sqrt(d.load / 4e7) * (0.55 + d.speed / 6));
    for (const side of [-1, 1]) {
      const edge = side < 0 ? d.left : d.right;
      const px = edge.x + side * Math.sin(d.yaw) * 1.5, pz = edge.z + side * Math.cos(d.yaw) * 1.5;
      const y = g.at(px, pz);
      if (!isSediment(g.flat, y, g.normal(px, pz, new THREE.Vector3()).y)) continue;
      const o = this.stamp;
      o.position.set(px + g.origin.x, y - 0.16, pz + g.origin.z);
      o.rotation.set(0, d.yaw, 0.09 * Math.sin(x + z));
      o.scale.set(2.5, 0.35 + size * (0.9 + 0.2 * Math.sin(x - z)), 1.2 + size);
      o.updateMatrix();
      this.mesh.setMatrixAt(this.index, o.matrix);
      this.index = (this.index + 1) % this.mesh.instanceMatrix.count;
      this.mesh.count = Math.min(this.mesh.count + 1, this.mesh.instanceMatrix.count);
      this.mesh.instanceMatrix.needsUpdate = true;
    }
  }
}
