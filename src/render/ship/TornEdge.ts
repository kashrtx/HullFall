import * as THREE from 'three/webgpu';
import { playerShader } from './ShipBend';

interface HullSection {
  top(x: number): number;
  bottom(x: number): number;
  halfBreadth(x: number, y: number): number;
}

/** Small seeded random (mulberry32), so each break tears the same way on every replay of it. */
function rand(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Torn plating round a hull fracture. The pieces are cut cleanly at the break by clip planes; this
 * fringe of shell plating hangs past the cut in irregular teeth (plates tear along rivet lines, some
 * strakes hold longer than others), some bent outward like petals, black paint going to bare, rusty
 * steel at the torn edges. It sits a little inside the shell so it stays hidden while the pieces are
 * still joined, and shows as they part.
 */
export class TornEdge {
  readonly material: THREE.MeshStandardNodeMaterial;

  constructor(shader = playerShader) {
    const m = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.75, metalness: 0.35, side: THREE.DoubleSide });
    m.positionNode = shader.bentPosition();
    this.material = m;
  }

  /** A degenerate triangle with this material: added at load so its shader is compiled before any break. */
  warmMesh(): THREE.Mesh {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([0, -1, 0, 0, -1, 0, 0, -1, 0], 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0], 3));
    const mesh = new THREE.Mesh(g, this.material);
    mesh.frustumCulled = false;
    mesh.name = 'torn-edge-warm';
    return mesh;
  }

  /**
   * Fringe for one piece. `dir` = −1: the teeth hang aft of the break (the bow piece); +1: forward of
   * it (the stern piece).
   */
  build(hull: HullSection, xb: number, dir: 1 | -1, seed: number): THREE.Mesh {
    const r = rand(seed);
    const top = hull.top(xb), bot = hull.bottom(xb);
    const inset = 0.12;
    // Section outline, going round: starboard side down, bottom across, port side up, deck across.
    const pts: { y: number; z: number; ny: number; nz: number }[] = [];
    const step = 0.9;
    for (let y = top; y > bot + 0.3; y -= step) { const h = hull.halfBreadth(xb, y); pts.push({ y, z: h - inset, ny: 0, nz: 1 }); }
    const hb0 = hull.halfBreadth(xb, bot + 0.3);
    for (let z = hb0; z > -hb0; z -= step) pts.push({ y: bot + inset, z, ny: -1, nz: 0 });
    for (let y = bot + 0.3; y < top; y += step) { const h = hull.halfBreadth(xb, y); pts.push({ y, z: -(h - inset), ny: 0, nz: -1 }); }
    const hbt = hull.halfBreadth(xb, top - 0.2);
    for (let z = -hbt; z < hbt; z += step) pts.push({ y: top - inset, z, ny: 1, nz: 0 });
    pts.push(pts[0]);

    // Tooth length per sample: mostly short, some strakes torn far back (≈ one plate, 9 m, at most).
    const len: number[] = [], bend: number[] = [];
    for (let i = 0; i < pts.length; i++) {
      const q = r();
      len.push(i === pts.length - 1 ? len[0] : 0.3 + 3.8 * q * q * q + (r() < 0.12 ? 2.5 * r() : 0));
      bend.push(i === pts.length - 1 ? bend[0] : (r() - 0.35) * 0.9);
    }
    const pos: number[] = [], nor: number[] = [], col: number[] = [];
    const paint = [0.03, 0.03, 0.03], rust = [0.22, 0.1, 0.05];
    const push = (x: number, y: number, z: number, ny: number, nz: number, c: number[]) => {
      pos.push(x, y, z); nor.push(0, ny, nz); col.push(c[0], c[1], c[2]);
    };
    const base = xb - dir * 0.4;   // overlaps the piece's own cut edge a little
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const ta = xb + dir * len[i], tb = xb + dir * len[i + 1];
      // The tooth's tip is the shorter of its two edges' lengths at the middle: a ragged, sawn edge.
      const mid = xb + dir * Math.min(len[i], len[i + 1]) * (0.4 + 0.5 * r());
      const ay = a.y + a.ny * bend[i], az = a.z + a.nz * bend[i];
      const by = b.y + b.ny * bend[i + 1], bz = b.z + b.nz * bend[i + 1];
      const my = (a.y + b.y) / 2 + ((a.ny + b.ny) / 2) * (bend[i] + bend[i + 1]) * 0.5;
      const mz = (a.z + b.z) / 2 + ((a.nz + b.nz) / 2) * (bend[i] + bend[i + 1]) * 0.5;
      const ny = (a.ny + b.ny) / 2, nz = (a.nz + b.nz) / 2;
      // base a, base b, tip b / mid / tip a (two triangles plus a notch)
      push(base, a.y, a.z, ny, nz, paint); push(base, b.y, b.z, ny, nz, paint); push(tb, by, bz, ny, nz, rust);
      push(base, a.y, a.z, ny, nz, paint); push(tb, by, bz, ny, nz, rust); push(mid, my, mz, ny, nz, rust);
      push(base, a.y, a.z, ny, nz, paint); push(mid, my, mz, ny, nz, rust); push(ta, ay, az, ny, nz, rust);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, this.material);
    mesh.name = dir < 0 ? 'torn-edge-bow' : 'torn-edge-stern';
    mesh.castShadow = true;
    return mesh;
  }
}
