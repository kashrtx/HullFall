import * as THREE from 'three/webgpu';
import { positionLocal, texture, uniform, vec2, vec3 } from 'three/tsl';

/**
 * Elastic bending of the hull girder, drawn as a vertical offset w(x) of every ship-frame vertex
 * (hull shell, superstructure, interior). Uploaded each frame from HullGirder.deflection.
 * Real deflections are centimetres to decimetres; `scale` lets the sandbox exaggerate them.
 */
const N = 129;
const data = new Uint16Array(N * 4);
export const bendTexture = new THREE.DataTexture(data, N, 1, THREE.RGBAFormat, THREE.HalfFloatType);
bendTexture.magFilter = bendTexture.minFilter = THREE.LinearFilter;
bendTexture.wrapS = THREE.ClampToEdgeWrapping;
bendTexture.needsUpdate = true;
const range = uniform(new THREE.Vector2(0, 1));

/** positionNode for ship materials whose geometry is in the ship frame. */
export function bentPosition() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const u: any = positionLocal.x.sub(range.x).div(range.y.sub(range.x));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const w: any = (texture(bendTexture, vec2(u, 0.5)) as any).r;
  return positionLocal.add(vec3(0, w, 0));
}

let lastMax = -1;
/** Resample a deflection curve given at n+1 evenly spaced points over [x0, x1]. */
export function setBend(defl: ArrayLike<number> | null, x0: number, x1: number, scale: number) {
  range.value.set(x0, x1);
  let mx = 0;
  for (let i = 0; i < N; i++) {
    let w = 0;
    if (defl && scale > 0) {
      const f = (i / (N - 1)) * (defl.length - 1);
      const k = Math.min(defl.length - 2, Math.floor(f)), t = f - k;
      w = (defl[k] * (1 - t) + defl[k + 1] * t) * scale;
    }
    mx = Math.max(mx, Math.abs(w));
    data[i * 4] = THREE.DataUtils.toHalfFloat(w);
  }
  // Skip the upload while the curve stays flat.
  if (mx === 0 && lastMax === 0) return;
  lastMax = mx;
  bendTexture.needsUpdate = true;
}
