import * as THREE from 'three/webgpu';
import { Fn, If, cross, positionWorld, smoothstep, step, positionGeometry, positionLocal, sin, texture, texture3D, transformNormalToView, uniform, vec2, vec3 } from 'three/tsl';
import { CRUMPLE, type CrumpleField } from '../../sim/CrumpleField';

/**
 * 0 for what has come off her (userData.loose): it keeps the shape it had when it did (`baked`), and must not
 * bend or crumple with a hull it no longer stands on.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const attached: any = uniform(1).onObjectUpdate(({ object }: any) => (object?.userData.loose ? 0 : 1));
/** The geometry of a part coming off her, in the shape she has been crushed to there (itself if she has not). */
export function baked(f: CrumpleField, g: THREE.BufferGeometry): THREE.BufferGeometry {
  if (!f.crumpled) return g;
  const src = g.attributes.position, u = { x: 0, y: 0, z: 0 }, p = new THREE.Vector3(), out = new Float32Array(src.count * 3);
  let most = 0;
  for (let i = 0; i < src.count; i++) {
    p.fromBufferAttribute(src, i);
    f.at(p, u);
    most = Math.max(most, Math.abs(u.x), Math.abs(u.y), Math.abs(u.z));
    out[i * 3] = p.x + u.x; out[i * 3 + 1] = p.y + u.y; out[i * 3 + 2] = p.z + u.z;
  }
  if (most < 0.02) return g;
  const c = g.clone();
  c.setAttribute('position', new THREE.BufferAttribute(out, 3));
  c.computeVertexNormals();
  c.computeBoundingSphere();
  return c;
}

/**
 * A part built in a frame of its own (a screw, which turns; the rudder, which swings): where it is in the ship's frame
 * and which way is up for her, in its own frame. Found as it is drawn, from the nearest ancestor marked
 * `userData.shipFrame` (her content, and every piece's copy of it).
 */
const _rel = new THREE.Matrix4(), _inv = new THREE.Matrix4(), _up = new THREE.Vector3();
function frameOf(object: THREE.Object3D | undefined): THREE.Matrix4 | null {
  let root = object?.parent ?? null;
  while (root && !root.userData.shipFrame) root = root.parent;
  if (!object || !root) return null;
  return _rel.multiplyMatrices(_inv.copy(root.matrixWorld).invert(), object.matrixWorld);
}
/* eslint-disable @typescript-eslint/no-explicit-any */
const ownX: any = uniform(0).onObjectUpdate(({ object }: any) => frameOf(object)?.elements[12] ?? 0);
// (The ship's up in the part's frame: the second row of its rotation into the ship's.)
const ownUp: any = uniform(new THREE.Vector3(0, 1, 0)).onObjectUpdate(({ object }: any) => {
  const m = frameOf(object);
  return m ? _up.set(m.elements[1], m.elements[5], m.elements[9]).normalize() : _up.set(0, 1, 0);
});
/* eslint-enable @typescript-eslint/no-explicit-any */

// Each liner owns its texture uploads and uniforms, including the nodes captured by lazy TSL functions.
export function createShipShader() {
  const powered = uniform(new THREE.Vector2(-1e5, 1e5));
  const shipLights = uniform(1), flagWind = uniform(new THREE.Vector4(-1, 0, 6, 0));
  /**
   * Elastic bending of the hull girder, drawn as a vertical offset w(x) of every ship-frame vertex
   * (hull shell, superstructure, interior). Uploaded each frame from HullGirder.deflection.
   * Real deflections are centimetres to decimetres; `scale` lets the sandbox exaggerate them.
   */
  const N = 129;
  const data = new Uint16Array(N * 4);
  const bendTexture = new THREE.DataTexture(data, N, 1, THREE.RGBAFormat, THREE.HalfFloatType);
  bendTexture.magFilter = bendTexture.minFilter = THREE.LinearFilter;
  bendTexture.wrapS = THREE.ClampToEdgeWrapping;
  bendTexture.needsUpdate = true;
  const range = uniform(new THREE.Vector2(0, 1));

  /**
   * Crushed structure: the displacement field of sim/CrumpleField.ts, read by every vertex in the ship's frame.
   * While she is as built nothing is sampled.
   */
  const C = CRUMPLE, crushData = new Uint16Array(C.nx * C.ny * C.nz * 4);
  const crushTexture = new THREE.Data3DTexture(crushData, C.nx, C.ny, C.nz);
  crushTexture.format = THREE.RGBAFormat;
  crushTexture.type = THREE.HalfFloatType;
  crushTexture.magFilter = crushTexture.minFilter = THREE.LinearFilter;
  crushTexture.wrapS = crushTexture.wrapT = crushTexture.wrapR = THREE.ClampToEdgeWrapping;
  crushTexture.needsUpdate = true;
  /** 1 once any part of her is crushed. */
  const anyCrushed = uniform(0);
  const crushed = anyCrushed.mul(attached);
  let crushSeen = 0;
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const crushAt = (q: any = positionGeometry) => (texture3D(crushTexture, q.sub(vec3(C.x0, C.y0, C.z0)).div(vec3(C.dx, C.dy, C.dz)).add(0.5).div(vec3(C.nx, C.ny, C.nz))) as any).level(0);
  /** Where material built at q has been pushed to: the field, and folds a few metres long where it has been squeezed (CrumpleField.folded is the same). */
  const pushed = (q: any) => {
    const d = crushAt(q).toVar();
    const fold = vec3(sin(q.y.mul(1.3).add(q.z)), sin(q.x.mul(1.1).add(q.z.mul(0.8))), sin(q.x.mul(1.6).add(q.y.mul(0.7)))).mul(d.a).mul(vec3(0.15, 0.1, 0.5));
    return d.rgb.add(fold);
  };
  /** Normal (view space) of a ship material from its normal as built (ship frame): crushed plating is lit as it now lies. */
  function bentNormal(normal: any): any {
    const bent: any = (Fn as any)(() => {
      const n = normal.toVar();
      If(crushed.greaterThan(0.5), () => {
        // How the neighbourhood has been stretched and turned; normals go by its cofactors.
        const q = positionGeometry, h = 0.8;
        const along = (e: any) => e.add(pushed(q.add(e.mul(h))).sub(pushed(q.sub(e.mul(h)))).div(2 * h)).toVar();
        const a = along(vec3(1, 0, 0)), b = along(vec3(0, 1, 0)), c = along(vec3(0, 0, 1));
        n.assign((cross(b, c) as any).mul(n.x).add((cross(c, a) as any).mul(n.y)).add((cross(a, b) as any).mul(n.z)).normalize());
      });
      return n;
    })();
    return transformNormalToView(bent);
  }
  /* eslint-enable @typescript-eslint/no-explicit-any */
  /** Upload the field if it has changed. */
  function setCrumple(f: CrumpleField) {
    if (f.version === crushSeen) return;
    crushSeen = f.version;
    for (let i = 0; i < crushData.length; i++) crushData[i] = THREE.DataUtils.toHalfFloat(f.data[i]);
    crushTexture.needsUpdate = true;
    anyCrushed.value = f.crumpled ? 1 : 0;
  }

  /**
   * positionNode for ship materials whose geometry is in the ship frame.
   * @param inside it fills her (the water in her): where she is crushed it keeps clear of the folds of her plating.
   */
  function bentPosition(inside = false) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const u: any = positionLocal.x.sub(range.x).div(range.y.sub(range.x));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w: any = (texture(bendTexture, vec2(u, 0.5)) as any).r;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (Fn as any)(() => {
      const p = positionLocal.add(vec3(0, w.mul(attached), 0)).toVar();
      If(crushed.greaterThan(0.5), () => {
        if (inside) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const d: any = crushAt().toVar(), q: any = positionGeometry, in_ = d.a.mul(0.9);
          p.addAssign(vec3(d.r, d.g.add(in_.mul(0.6)), d.b.sub((q.z.div(q.z.abs().max(1)) as any).mul(in_))));
        } else p.addAssign(pushed(positionGeometry));
      });
      return p;
    })();
  }

  /**
   * positionNode for a part in a frame of its own (the screws, the rudder): it rises and falls with the girder's bend
   * where it is made fast, as the plating, bossings and post round it do. (Unbent, a screw stood metres out of its
   * aperture once she had taken a permanent bend.)
   */
  function ownPosition() {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w: any = (texture(bendTexture, vec2(ownX.sub(range.x).div(range.y.sub(range.x)), 0.5)) as any).r;
    return positionLocal.add(ownUp.mul(w.mul(attached)));
  }

  let lastMax = -1;
  /** Resample a deflection curve given at n+1 evenly spaced points over [x0, x1]. */
  function setBend(defl: ArrayLike<number> | null, x0: number, x1: number, scale: number) {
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
  // Fragments below sea level go dark locally, even with the dynamos still running.
  const lampPower = shipLights.mul(attached).mul(smoothstep(-1.1, 0.1, positionWorld.y))
    .mul(step(powered.x, positionGeometry.x)).mul(step(positionGeometry.x, powered.y));
  return { lampPower, powered, bentNormal, bentPosition, ownPosition, setBend, setCrumple, shipLights, flagWind };
}
export const playerShader = createShipShader();
