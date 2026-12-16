import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { caustic, lightBent, lightCol } from '../world/WaterLight';

/* eslint-disable @typescript-eslint/no-explicit-any */
const { Fn, Loop, clamp, dot, exp, float, floor, int, max, min, mod, normalize, pow, screenCoordinate, select, uniform, uv, vec3, vec4 } = TSL as any;

/** Steps along each line of sight, and how far it is followed (m). */
const STEPS = 20, REACH = 150;

/**
 * Sunlight (or moonlight) standing in the water in shafts, for a camera under the surface. Each line of sight is
 * followed through the water; at every step the ray is traced back along the bent sunlight to where that came in,
 * and is as bright as the waves there have gathered it, unless the ship stands in its way. So the shafts lean with
 * the sun, move with the waves, and her shadow hangs under her.
 * Drawn at a quarter of the resolution; the caller blurs the grain of it away as it enlarges it.
 */
export class WaterShafts {
  readonly on = uniform(0);
  private readonly invProj = uniform(new THREE.Matrix4());
  private readonly camWorld = uniform(new THREE.Matrix4());
  private readonly camPos = uniform(new THREE.Vector3());
  private readonly thick = uniform(0.02);

  /**
   * @param viewZ depth (m, positive) of what is drawn at a screen position
   * @param shade 1 where the sea surface above is open, 0 where the hull keeps the light out (world x, z)
   */
  node(viewZ: (uv: any) => any, shade: (xz: any) => any): any {
    return Fn(() => {
      const at = uv(), v = this.invProj.mul(vec4(at.x.mul(2).sub(1), float(1).sub(at.y.mul(2)), 0.5, 1)).toVar();
      const dirV = v.xyz.div(v.w).toVar(), perZ = dirV.length().div(dirV.z.negate()), dir = normalize(this.camWorld.mul(vec4(dirV, 0)).xyz).toVar();
      // As far as what is there, or the surface.
      const toTop = select(dir.y.greaterThan(0.001), this.camPos.y.negate().div(max(dir.y, 0.001)), float(1e6));
      const end = clamp(min(viewZ(at).mul(perZ), toTop), 0, REACH).toVar(), dt = end.div(STEPS);
      const cell = mod(floor(screenCoordinate.xy), 4), jitter = mod(cell.x.mul(4).add(cell.y).mul(7), 16).add(0.5).div(16), sum = float(0).toVar();
      Loop({ start: int(0), end: int(STEPS), type: 'int', condition: '<' }, ({ i }: any) => {
        const t = float(i).add(jitter).mul(dt), p = this.camPos.add(dir.mul(t)), under = max(p.y.negate(), 0).toVar();
        const q = p.xz.add(lightBent.xz.div(lightBent.y).mul(under));
        // (The net blurs as it goes down.)
        const c = pow(caustic(q.mul(0.55), under.div(16).add(1)), 1.6);
        sum.addAssign(c.mul(shade(q)).mul(exp(under.div(lightBent.y).add(t).mul(this.thick).negate())).mul(dt));
      });
      // Water scatters most of it forward: brightest looking toward the sun.
      const g = float(0.7), cs = dot(dir, lightBent), phase = float(0.51).div(pow(float(1.49).sub(g.mul(cs).mul(2)), 1.5)).mul(0.5).add(0.16);
      return vec4(lightCol.mul(vec3(0.5, 0.95, 1)).mul(sum.mul(phase).mul(0.0058)).mul(clamp(this.on, 0, 1)), 1);
    })();
  }

  update(camera: THREE.PerspectiveCamera, under: boolean, clarity: number): void {
    this.on.value = under ? 1 : 0;
    this.invProj.value.copy(camera.projectionMatrixInverse);
    this.camWorld.value.copy(camera.matrixWorld);
    this.camPos.value.copy(camera.position);
    this.thick.value = 0.55 / Math.max(6, clarity);
  }
}
