import * as THREE from 'three/webgpu';
import { attribute, texture, uniform, uv, vec2 } from 'three/tsl';
import { clamp } from '../../core/math';
import { tipCavitation } from '../../sim/Cavitation';
import { machinery } from '../../ship/titanic/machinery';
import { foamMap } from '../Textures';
import type { ScrewNow } from '../Effects';

/** Blades in all, points along each rope, points across it. */
const BLADES = 9, STEPS = 44, ROWS = 3;
/** How long a tip's vortex holds together (s), and the most turns of the helix drawn. */
const LASTS = 1.6, TURNS = 1.5;

/**
 * The rope of vapour off each blade tip (tip-vortex cavitation): it begins at the tip, lies along the helix the tip
 * has drawn and the race has carried astern, and thickens and breaks up as it goes. Each stretch is as strong as
 * the cavitation number was where it was shed, so it swells as a blade passes the top, nearest the surface.
 */
export class CavitationTrails {
  readonly mesh: THREE.Mesh;
  private readonly pos = new THREE.BufferAttribute(new Float32Array(BLADES * STEPS * ROWS * 3), 3);
  private readonly strength = new THREE.BufferAttribute(new Float32Array(BLADES * STEPS * ROWS), 1);
  private readonly tint = uniform(new THREE.Color());
  private readonly p = new THREE.Vector3();
  private readonly last = new THREE.Vector3();
  private readonly side = new THREE.Vector3();
  private readonly toEye = new THREE.Vector3();
  private clock = 0;

  constructor() {
    const uvs = new Float32Array(BLADES * STEPS * ROWS * 2), index: number[] = [];
    for (let b = 0; b < BLADES; b++) {
      for (let s = 0; s < STEPS; s++) {
        for (let r = 0; r < ROWS; r++) {
          const i = (b * STEPS + s) * ROWS + r;
          uvs[i * 2] = s / 9 + b * 0.37; uvs[i * 2 + 1] = r / (ROWS - 1);
          if (s + 1 < STEPS && r + 1 < ROWS) index.push(i, i + ROWS, i + 1, i + 1, i + ROWS, i + ROWS + 1);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', this.pos);
    geo.setAttribute('strength', this.strength);
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(index);
    const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: true });
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const at: any = uv(), strength: any = attribute('strength', 'float');
    mat.colorNode = this.tint as any;
    // Vapour, not a wire: broken along its length.
    mat.opacityNode = strength.mul((texture(foamMap(), at.mul(vec2(1, 0.22))) as any).r.mul(0.9).add(0.45)).clamp(0, 0.9);
    /* eslint-enable @typescript-eslint/no-explicit-any */
    mat.forceSinglePass = true;
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  /**
   * @param frames the group drawing ship-frame x
   * @param speed ahead of the piece that has the screws (m/s)
   */
  update(dt: number, screws: readonly ScrewNow[], frames: (x: number) => THREE.Object3D, speed: number, eye: THREE.Vector3, sea: (x: number, z: number) => number, light: number) {
    this.clock += dt;
    this.tint.value.setRGB(0.86 * light, 0.96 * light, 0.98 * light);
    const P = this.pos.array as Float32Array, S = this.strength.array as Float32Array, { p, last, side, toEye } = this;
    S.fill(0);
    let blade = 0, any = false;
    for (const s of screws) {
      const n = machinery.propellers[s.key].blades, first = blade;
      blade += n;
      if (!s.share || Math.abs(s.omega) < 0.5) continue;
      const m = frames(s.at.x).matrixWorld, omega = Math.abs(s.omega);
      const drift = speed + Math.sign(s.rpm) * (1.5 + 3.5 * s.load);      // her way, and the race
      const span = Math.min(LASTS, (TURNS * 2 * Math.PI) / omega);
      for (let k = 0; k < n && first + k < BLADES; k++) {
        const tip = s.tips[k];
        if (!tip) continue;
        const R = Math.hypot(tip.y, tip.z), v = Math.hypot(omega * R, speed * (1 - machinery.wakeFraction));
        for (let j = -1; j < STEPS; j++) {
          const u = j / (STEPS - 1), age = u * span, a = s.angle - s.omega * age, c = Math.cos(a), w = Math.sin(a);
          // It draws in a little behind the screw, and wavers as it breaks up.
          const pull = 1 - 0.1 * Math.max(u, 0), wander = j > 0 ? u * u * 0.4 * Math.sin(j * 1.3 + this.clock * 7 + k) : 0;
          p.set(s.at.x + tip.x - drift * age, s.at.y + (tip.y * c - tip.z * w) * pull + wander, s.at.z + (tip.y * w + tip.z * c) * pull).applyMatrix4(m);
          if (j < 0) { last.copy(p); continue; }
          side.subVectors(p, last);
          last.copy(p);
          side.cross(toEye.subVectors(eye, p)).normalize().multiplyScalar(0.11 + 0.42 * u);
          const depth = sea(p.x, p.z) - p.y;
          const cav = depth > 0.2 ? tipCavitation(depth, v, s.torn) * (1 - u) ** 1.3 * clamp(depth, 0, 1) : 0;
          any ||= cav > 0.02;
          const i = ((first + k) * STEPS + j) * ROWS;
          for (let r = 0; r < ROWS; r++) {
            const o = (i + r) * 3, across = r - 1;
            P[o] = p.x + side.x * across; P[o + 1] = p.y + side.y * across; P[o + 2] = p.z + side.z * across;
            S[i + r] = across ? 0 : cav;
          }
        }
      }
    }
    this.mesh.visible = any;
    if (any) { this.pos.needsUpdate = true; this.strength.needsUpdate = true; }
  }
}
