import * as THREE from 'three/webgpu';
import { G } from '../../core/math';
import type { Inlet } from '../../sim/FloodFlows';

const MAX = 64, STEPS = 10;

/** Continuous core of each stream, surrounded by SpillFx's individual drops.
 * A wide weir falls as a curtain. Smaller openings have two crossed sheets. */
export class FlowSheets {
  private geometry = new THREE.BufferGeometry();
  private material = new THREE.MeshStandardMaterial({
    side: THREE.DoubleSide, transparent: true, depthWrite: false,
    roughness: 0.25, opacity: 0.58, color: 0x80bfd1,
  });
  readonly mesh = new THREE.Mesh(this.geometry, this.material);
  private origin = new THREE.Vector3();
  private velocity = new THREE.Vector3();
  private span = new THREE.Vector3();
  private time = 0;

  constructor() {
    this.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX * (STEPS + 1) * 6), 3));
    const indices = [];
    for (let n = 0; n < MAX; n++) for (let j = 0; j < STEPS; j++) {
      const i = (n * (STEPS + 1) + j) * 2;
      indices.push(i, i + 1, i + 2, i + 2, i + 1, i + 3);
    }
    this.geometry.setIndex(indices);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  update(dt: number, streams: Inlet[], frame: (c: number) => THREE.Object3D) {
    this.time += dt;
    let count = 0;
    const pos = this.geometry.attributes.position, p = this.origin, v = this.velocity, edge = this.span;
    for (const o of streams) {
      if (o.fall < 0.18 || o.q < 0.04) continue;
      const m = frame(o.into).matrixWorld, curtain = o.kind === 'weir';
      p.set(o.x, o.y, o.z).applyMatrix4(m);
      v.set(o.nx, o.ny, o.nz).transformDirection(m).multiplyScalar(Math.min(o.speed, 14));
      const duration = Math.min(2.5, (v.y + Math.sqrt(v.y ** 2 + 2 * G * o.fall)) / G);
      const radius = curtain ? o.width / 2 : Math.min(0.7, Math.sqrt(o.q / (Math.PI * Math.max(0.1, o.speed))));
      for (let axis = 0; axis < (curtain ? 1 : 2) && count < MAX; axis++) {
        if (axis) edge.set(0, o.ny ? 0 : 1, o.ny ? 1 : 0);
        else edge.set(o.nx ? 0 : 1, 0, o.nx ? 1 : 0);
        edge.transformDirection(m);
        for (let j = 0; j <= STEPS; j++) {
          const t = duration * j / STEPS;
          const x = p.x + v.x * t, z = p.z + v.z * t, y = p.y + v.y * t - G * t * t / 2;
          const width = radius * (curtain ? 1 : Math.sqrt((o.speed + 0.1) / (Math.hypot(v.x, v.y - G * t, v.z) + 0.1)));
          for (let k = 0; k < 2; k++) {
            const w = (2 * k - 1) * width * (1 + 0.08 * Math.sin(19 * (t - this.time) + k + count));
            pos.setXYZ((count * (STEPS + 1) + j) * 2 + k, x + w * edge.x, y + w * edge.y, z + w * edge.z);
          }
        }
        count++;
      }
    }
    this.mesh.visible = count > 0;
    if (count) {
      pos.needsUpdate = true;
      this.geometry.setDrawRange(0, count * STEPS * 6);
      this.geometry.computeVertexNormals();
    }
  }
}
