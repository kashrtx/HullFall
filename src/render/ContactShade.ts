import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';

/* eslint-disable @typescript-eslint/no-explicit-any */
const { Fn, Loop, abs, cos, cross, dot, float, floor, int, max, mod, min, normalize, screenCoordinate, select, sin, smoothstep, uniform, uv, vec2, vec3 } = TSL as any;

const SAMPLES = 11, RADIUS = 1.7;

/**
 * Ambient occlusion: how much of the sky each point is shut off from by what stands within a few metres of it (under the
 * boats, behind the rails, where a funnel meets the deck, the hull at the water). Computed from the depth image at half
 * resolution. three.js' own cannot read the logarithmic depth this scene needs (a 270 m ship before a 60 km horizon), so
 * positions are rebuilt here from the view distance.
 * After McGuire, Mara & Luebke, "Scalable Ambient Obscurance" (2012).
 */
export class ContactShade {
  private readonly tan = uniform(new THREE.Vector2(1, 1));
  /** How far off (m) it ends: what lies beyond is mostly haze, which nothing shades. */
  readonly range = uniform(1100);

  /** @param viewZ distance (m, positive, along the view) of what is drawn at a screen position; `px` one pixel of it */
  node(viewZ: (uv: any) => any, px: any): any {
    return Fn(() => {
      // Always at the middle of a pixel of the full picture: half resolution reads between four, and which of them it got
      // flickered from one to the next, hatching every curved or sloping face like a screen door.
      const at = (raw: any) => { const texel = px.mul(0.5), p = floor(raw.div(texel)).add(0.5).mul(texel), z = viewZ(p); return vec3(p.x.mul(2).sub(1).mul(this.tan.x), float(1).sub(p.y.mul(2)).mul(this.tan.y), -1).mul(z); };
      const c = uv(), P = at(c).toVar(), z = P.z.negate().toVar();
      // The surface's own lean, from whichever neighbour lies on it (not across an edge).
      const r = at(c.add(vec2(px.x, 0))).sub(P).toVar(), l = P.sub(at(c.sub(vec2(px.x, 0)))).toVar(), d = at(c.add(vec2(0, px.y))).sub(P).toVar(), u = P.sub(at(c.sub(vec2(0, px.y)))).toVar();
      const dx = select(abs(r.z).lessThan(abs(l.z)), r, l), dy = select(abs(d.z).lessThan(abs(u.z)), d, u), N = normalize(cross(dy, dx)).toVar();
      // Sixteen turns in a square of four, which the caller's blur of four by four takes out exactly.
      const cell = mod(floor(screenCoordinate.xy), 4), turn = cell.x.mul(4).add(cell.y).mul(7).add(0.5).div(16).mul(Math.PI * 2), sum = float(0).toVar();
      const reach = min(float(RADIUS).div(z.mul(this.tan.y).mul(2)), 0.12).toVar(), aspect = this.tan.y.div(this.tan.x);
      Loop({ start: int(0), end: int(SAMPLES), type: 'int', condition: '<' }, ({ i }: any) => {
        const k = float(i).add(0.5).div(SAMPLES), a = k.mul(2 * Math.PI * 4).add(turn), o = vec2(cos(a).mul(aspect), sin(a)).mul(reach.mul(k));
        const v = at(c.add(o)).sub(P).toVar(), vv = dot(v, v), f = max(float(RADIUS * RADIUS).sub(vv), 0).div(RADIUS * RADIUS);
        sum.addAssign(f.mul(f).mul(f).mul(max(dot(v, N).sub(z.mul(0.0012).add(0.02)), 0)).div(vv.add(0.08)));
      });
      const open = max(float(1).sub(sum.mul(3.0 * RADIUS / SAMPLES / 2)), 0.28);
      return float(1).sub(float(1).sub(open).mul(smoothstep(this.range, this.range.mul(0.45), z)));
    })();
  }

  update(camera: THREE.PerspectiveCamera): void {
    const e = camera.projectionMatrix.elements;
    this.tan.value.set(1 / e[0], 1 / e[5]);
  }
}
