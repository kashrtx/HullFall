import * as THREE from 'three/webgpu';
import { attribute, float, mix, smoothstep, texture, uniform, vec2, vec3 } from 'three/tsl';
import { G, clamp } from '../../core/math';
import type { ShipPhysics } from '../../ship/ShipPhysics';
import type { CrumpleField } from '../../sim/CrumpleField';
import type { PieceRef } from '../FunnelFall';
import type { HullDamageView } from '../HullDamageView';
import { foamMap } from '../Textures';

/** How far apart the sheet's columns are along a hole (m), and the most of them. */
const ALONG = 0.4, COLUMNS = 700;
/** Points down a column: the lip, the fall, the run-out on the water inside. */
const LIP = 3, FALL = 9, OUT = 5, ROWS = LIP + FALL + OUT;
/** How far it runs out over the water inside before it is lost in it (m). */
const RUN_OUT = 3;
/** Up·y of a piece under which she is too far over for a sheet through her side to mean anything. */
const UPRIGHT = 0.35;

/**
 * The sea's surface carried on into her through what is torn open: the plating's holes wherever they cross the
 * waterline, and the open ends of a broken hull. The sea itself stops at her plating (HullCut), so from each such
 * place a sheet takes the surface over the lip, down in the curve free-falling water takes, and out over the water
 * inside: one surface from the swell to the flood. Level with the water inside, it simply lies across.
 *
 * Holes wholly under water have no surface to carry: those are jets (SpillFx).
 */
export class GashWater {
  readonly mesh: THREE.Mesh;
  private readonly pos = new THREE.BufferAttribute(new Float32Array(COLUMNS * ROWS * 3), 3);
  private readonly nor = new THREE.BufferAttribute(new Float32Array(COLUMNS * ROWS * 3), 3);
  /** Along her (m), down the stream (m), how white, how solid. */
  private readonly flow = new THREE.BufferAttribute(new Float32Array(COLUMNS * ROWS * 4), 4);
  private readonly index = new THREE.BufferAttribute(new Uint32Array((COLUMNS - 1) * (ROWS - 1) * 6), 1);
  private readonly geo = new THREE.BufferGeometry();
  private readonly clock = uniform(0);
  private readonly light = uniform(1);
  private readonly p = new THREE.Vector3();
  private readonly into = new THREE.Vector3();
  private readonly push = { x: 0, y: 0, z: 0 };
  private readonly at = { x: 0, y: 0, z: 0 };
  private columns = 0;
  private indices = 0;
  /** Whether the column before joins on to this one. */
  private joined = false;
  private time = 0;

  constructor(private readonly phys: ShipPhysics, private readonly damage: HullDamageView, private readonly crumple: CrumpleField) {
    this.geo.setAttribute('position', this.pos);
    this.geo.setAttribute('normal', this.nor);
    this.geo.setAttribute('flow', this.flow);
    this.geo.setIndex(this.index);
    this.geo.setDrawRange(0, 0);
    const mat = new THREE.MeshStandardNodeMaterial({ transparent: true, side: THREE.DoubleSide, metalness: 0 });
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const f: any = attribute('flow', 'vec4'), t: any = this.clock, tex = foamMap();
    // Streaks drawn out along the stream and carried down it, two speeds over each other; closer, its bubbles.
    const a: any = texture(tex, vec2(f.x.div(2.1), f.y.sub(t.mul(3.1)).div(7.5))), b: any = texture(tex, vec2(f.x.div(0.9).add(0.37), f.y.sub(t.mul(4.4)).div(3.3)));
    const streak = a.r.mul(0.6).add(b.r.mul(0.4)), white: any = smoothstep(0.42, 0.85, streak.add(f.z.mul(0.62)).sub(0.12)).mul(smoothstep(0.02, 0.3, f.z)).toVar();
    mat.colorNode = mix(vec3(0.006, 0.04, 0.06), vec3(0.75, 0.82, 0.84), white);
    mat.roughnessNode = mix(float(0.1), float(0.8), white);
    // What light there is in the water comes up through it, as through the sea's.
    mat.emissiveNode = vec3(0.002, 0.014, 0.022).mul(this.light as any).mul(float(1).sub(white));
    mat.opacityNode = f.w;
    /* eslint-enable @typescript-eslint/no-explicit-any */
    mat.depthWrite = true;
    mat.forceSinglePass = true;
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.name = 'sea through the holes';
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  /**
   * @param dt simulated seconds
   * @param sea the sea's height at world x, z, her own waves and all
   */
  update(dt: number, pieces: readonly PieceRef[], sea: (x: number, z: number) => number, light: number) {
    this.time += Math.min(dt, 0.1);
    this.clock.value = this.time % 3600;
    this.light.value = light;
    this.columns = this.indices = 0;
    const phys = this.phys, hull = phys.hull, span = this.damage.holed, whole = pieces.length < 2;
    const bow = hull.LBP, stern = -hull.counterLength;
    for (let i = 0; i < pieces.length; i++) {
      const pc = pieces[i], m = pc.g.matrixWorld;
      if (!pc.g.visible || m.elements[5] < UPRIGHT) continue;
      const xa = Math.max(stern, pc.xa), xb = Math.min(bow, pc.xb);
      const from = Math.max(xa, span.from), to = Math.min(xb, span.to);
      for (const side of [1, -1]) {
        if (from < to) this.side(m, side, from, to, sea);
      }
      if (whole) continue;
      if (xa > stern + 0.5) this.end(m, xa, 1, xb - xa, sea);
      if (xb < bow - 0.5) this.end(m, xb, -1, xb - xa, sea);
    }
    const on = this.columns > 0 && this.indices > 0;
    this.mesh.visible = on;
    this.geo.setDrawRange(0, this.indices);
    if (!on) return;
    this.normals();
    for (const a of [this.pos, this.nor, this.flow]) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, this.columns * ROWS * a.itemSize);
      a.needsUpdate = true;
    }
    this.index.clearUpdateRanges();
    this.index.addUpdateRange(0, this.indices);
    this.index.needsUpdate = true;
  }

  /** Every stretch of one side that is open where the sea's surface meets it. */
  private side(m: THREE.Matrix4, side: number, from: number, to: number, sea: (x: number, z: number) => number) {
    const hull = this.phys.hull, { p, into, at, push } = this, e = m.elements;
    into.set(-side * e[8], 0, -side * e[10]).normalize();
    let y = this.phys.p.designDraft;
    this.joined = false;
    for (let x = Math.floor(from / ALONG) * ALONG; x <= to; x += ALONG) {
      let open = false, found = false, hb = 0, top = 0;
      // The height built that now lies at the sea's surface here.
      for (let it = 0; it < 4; it++) {
        hb = hull.halfBreadth(x, y) - this.damage.inwardAt(x, y, side);
        at.x = x; at.y = y; at.z = side * hb;
        this.crumple.folded(at, push);
        p.set(x + push.x, y + push.y, at.z + push.z).applyMatrix4(m);
        top = sea(p.x, p.z);
        const off = top - p.y;
        if (Math.abs(off) < 0.06) { found = true; break; }
        y = clamp(y + off / e[5], 0, hull.top(x));
      }
      if (found && hb > 0.05) {
        // (Open a little over or under it too: the lip it laps.)
        open = this.damage.openAt(x, y, side) || this.damage.openAt(x, y + 0.2, side) || this.damage.openAt(x, y - 0.2, side);
      } else y = this.phys.p.designDraft;
      if (!open) { this.joined = false; continue; }
      p.y = top;
      // Across to the far side at most.
      this.column(p, into, x, this.innerLevel(m, x, y), Math.max(0.6, hb * 1.5));
    }
  }

  /** The whole section at a broken end. */
  private end(m: THREE.Matrix4, x: number, dir: number, long: number, sea: (x: number, z: number) => number) {
    const hull = this.phys.hull, { p, into, at, push } = this, e = m.elements;
    into.set(dir * e[0], 0, dir * e[2]);
    if (into.lengthSq() < 0.1) return;      // on end: her section lies flat on the sea
    into.normalize();
    this.joined = false;
    let y = this.phys.p.designDraft;
    const inset = x + dir * 0.1, floor = hull.bottom(inset), top = hull.top(inset), wide = hull.halfBreadth(inset, top);
    for (let z = -wide; z <= wide; z += ALONG * 1.5) {
      let found = false, level = 0;
      for (let it = 0; it < 4; it++) {
        at.x = inset; at.y = y; at.z = z;
        this.crumple.folded(at, push);
        p.set(inset + push.x, y + push.y, z + push.z).applyMatrix4(m);
        level = sea(p.x, p.z);
        const off = level - p.y;
        if (Math.abs(off) < 0.06) { found = true; break; }
        y = clamp(y + off / e[5], floor, top);
      }
      if (!found || Math.abs(z) > hull.halfBreadth(inset, y)) { this.joined = false; y = this.phys.p.designDraft; continue; }
      p.y = level;
      this.column(p, into, z, this.innerLevel(m, inset + dir * 1.5, y), Math.min(9, long * 0.5));
    }
  }

  /** Height of the water inside there (the floor, where it is dry). */
  private innerLevel(m: THREE.Matrix4, x: number, y: number): number {
    const phys = this.phys, c = phys.damage.compartmentAt(x), g = phys.compartments[c], s = phys.flooding.state[c], e = m.elements;
    const dry = e[1] * x + e[5] * Math.min(y, g.floorY(clamp(x, g.xAft, g.xFwd)) + 0.15) + e[13];
    return s.volume > 0.5 ? Math.max(dry, s.sol.level) : dry;
  }

  /**
   * One column of the sheet.
   * @param lip world point on the sea's surface where it comes in
   * @param inner height it falls to
   * @param room how far in it may reach
   */
  private column(lip: THREE.Vector3, into: THREE.Vector3, along: number, inner: number, room: number) {
    if (this.columns >= COLUMNS) return;
    const P = this.pos.array as Float32Array, F = this.flow.array as Float32Array, n = this.columns++;
    const drop = Math.max(0, lip.y - inner), falls = clamp(drop / 0.6, 0, 1), speed = 0.9 + 1.25 * Math.sqrt(Math.min(drop, 5));
    const time = Math.sqrt((2 * drop) / G), lipLength = Math.min(0.55, room * 0.2);
    // (A thrown stream keeps to what room there is; the fall is no less steep for it.)
    const thrown = Math.min(Math.max(speed * time, 0.5), Math.max(0.3, room - lipLength - 0.3));
    const runs = Math.min(RUN_OUT, Math.max(0.3, room - lipLength - thrown));
    let run = 0, lastIn = 0, lastY = lip.y;
    for (let r = 0; r < ROWS; r++) {
      let inward: number, y: number, white: number, solid = 1;
      if (r < LIP) {
        // Just outside the plating, to lie under the sea's own edge, and over the lip.
        const u = r / (LIP - 1);
        inward = -0.35 + u * (0.35 + lipLength);
        y = lip.y - 0.025 - 0.05 * falls * u * u;
        white = 0.12 + 0.35 * falls * u;
      } else if (r < LIP + FALL) {
        const u = (r - LIP + 1) / FALL, waver = falls * 0.1 * Math.sin(u * Math.PI) * Math.sin(along * 2.3 + this.time * 7 + u * 5);
        inward = lipLength + thrown * u + waver;
        y = lip.y - 0.075 * falls - Math.max(0, drop - 0.075 * falls) * u * u + waver + 0.04 * falls * u;
        white = 0.25 + (0.3 + 0.45 * Math.min(1, drop / 3)) * u * falls;
      } else {
        const u = (r - LIP - FALL + 1) / OUT;
        inward = lipLength + thrown + runs * u;
        y = lip.y - drop + 0.06 + falls * 0.09 * (1 - u) * Math.sin(along * 1.7 - this.time * 6 + u * 4);
        white = (0.2 + 0.8 * falls) * (1 - 0.7 * u);
        solid = 1 - u * u;
      }
      if (r) run += Math.hypot(inward - lastIn, y - lastY);
      lastIn = inward; lastY = y;
      const i = n * ROWS + r;
      P[i * 3] = lip.x + into.x * inward; P[i * 3 + 1] = y; P[i * 3 + 2] = lip.z + into.z * inward;
      F[i * 4] = along; F[i * 4 + 1] = run; F[i * 4 + 2] = white; F[i * 4 + 3] = solid;
    }
    if (this.joined && n > 0) {
      const I = this.index.array as Uint32Array, a = (n - 1) * ROWS, b = n * ROWS;
      for (let r = 0; r + 1 < ROWS; r++) {
        I[this.indices++] = a + r; I[this.indices++] = b + r; I[this.indices++] = a + r + 1;
        I[this.indices++] = a + r + 1; I[this.indices++] = b + r; I[this.indices++] = b + r + 1;
      }
    }
    this.joined = true;
  }

  /** Normals the way up, whichever way round a stretch is wound. */
  private normals() {
    const P = this.pos.array as Float32Array, N = this.nor.array as Float32Array, I = this.index.array as Uint32Array;
    N.fill(0, 0, this.columns * ROWS * 3);
    for (let t = 0; t < this.indices; t += 3) {
      const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
      const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      let x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
      if (y < 0) { x = -x; y = -y; z = -z; }
      for (const o of [a, b, c]) { N[o] += x; N[o + 1] += y; N[o + 2] += z; }
    }
    for (let o = 0; o < this.columns * ROWS * 3; o += 3) {
      const l = Math.hypot(N[o], N[o + 1], N[o + 2]);
      if (l < 1e-6) { N[o + 1] = 1; continue; }
      N[o] /= l; N[o + 1] /= l; N[o + 2] /= l;
    }
  }
}
