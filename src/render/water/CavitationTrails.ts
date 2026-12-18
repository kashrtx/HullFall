import * as THREE from 'three/webgpu';
import { attribute, texture, uniform, uv, vec2 } from 'three/tsl';
import { clamp } from '../../core/math';
import { tipCavitation } from '../../sim/Cavitation';
import { machinery } from '../../ship/titanic/machinery';
import { foamMap } from '../Textures';
import type { ScrewNow } from '../Effects';

/** Blades in all, points along each rope, points across it. */
const BLADES = 10, STEPS = 110, ROWS = 3;
/** Of those points, how many lie along the helix's own turns (so that it is round, not a polygon), however fast the screw turns. */
const HELIX_STEPS = 52;
/** The rudder (ship frame): its stock just abaft the post, its blade from 0.7 to 18.2 m over the keel, up to 4.7 m wide, 0.45 m thick. */
const RUDDER = { x: -1.45, yLo: 0.7, yHi: 18.2, thick: 0.45 };
/** A rope's own clearance from a surface it slides along (m). */
const CLEAR = 0.3;

/** What the water goes around: the hull's breadth at a place in her frame, and the rudder's angle (rad, + = trailing edge to starboard). */
export interface Solids { halfBreadth: (x: number, y: number) => number; rudder: number }

/** The width of the rudder blade at a height over the keel (m): fine at the sole, full a third of the way up, fine again under the counter. */
function chordAt(y: number): number {
  if (y < RUDDER.yLo || y > RUDDER.yHi) return 0;
  return y < 7 ? 0.35 + (4.7 - 0.35) * ((y - 0.7) / 6.3) : 4.7 - (4.7 - 0.5) * Math.pow((y - 7) / 11.2, 1.3);
}
/** How long a tip's vortex lasts before it has dissolved into the wash (s), and the most turns of the helix it keeps its shape for. */
const LASTS = 6, TURNS = 1.5;
/** The ship's track kept to lay the ropes along: samples, and the least simulated time between them (s). */
const KEPT = 1400, EVERY = 1 / 100;
/** A jump in the frame bigger than this (m) is a reset or a floating-origin shift, not a track. */
const JUMP = 60;

/** Where the screws' frame was, and when. */
interface Pose { t: number; p: THREE.Vector3; q: THREE.Quaternion }

/**
 * The rope of vapour off each blade tip (tip-vortex cavitation): it begins at the tip, lies along the helix the tip
 * has drawn and the race has carried astern, and thickens, loosens and breaks up as it goes. Each stretch is as strong
 * as the cavitation number was where it was shed, so it swells as a blade passes the top, nearest the surface.
 *
 * Every stretch lies where the ship was when it was shed (a short record of her track is kept for it): left in the water,
 * it curves with her wake in a turn instead of swinging round with her stern. Over its last seconds it spreads and fades
 * into the white water of the wash, rather than ending at a point.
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
  /** The frame of the screws over the last seconds, as a ring (`head` is the next place to write, `kept` how many are good). */
  private readonly track: Pose[] = Array.from({ length: KEPT }, () => ({ t: 0, p: new THREE.Vector3(), q: new THREE.Quaternion() }));
  private head = 0;
  private kept = 0;
  private framed: THREE.Object3D | null = null;
  private readonly poses = Array.from({ length: STEPS + 1 }, () => new THREE.Matrix4());
  private readonly at = new THREE.Vector3();
  private readonly aq = new THREE.Quaternion();
  private readonly unit = new THREE.Vector3(1, 1, 1);
  private readonly scale = new THREE.Vector3();
  private readonly ages = new Float32Array(STEPS);

  constructor() {
    const uvs = new Float32Array(BLADES * STEPS * ROWS * 2), index: number[] = [];
    for (let b = 0; b < BLADES; b++) {
      for (let s = 0; s < STEPS; s++) {
        for (let r = 0; r < ROWS; r++) {
          const i = (b * STEPS + s) * ROWS + r;
          uvs[i * 2] = s / 16 + b * 0.37; uvs[i * 2 + 1] = r / (ROWS - 1);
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

  /** The record is in the map's coordinates: a floating-origin shift moves all of it. */
  shiftOrigin(dx: number, dz: number) {
    for (let k = 0; k < this.kept; k++) { const e = this.track[(this.head - 1 - k + KEPT) % KEPT]; e.p.x -= dx; e.p.z -= dz; }
  }

  private newest(k: number): Pose { return this.track[(this.head - 1 - k + KEPT) % KEPT]; }

  /** Keep this moment's frame (not more than `EVERY` after the last one kept). */
  private record(frame: THREE.Object3D | null) {
    if (!frame) { this.kept = 0; this.framed = null; return; }
    frame.matrixWorld.decompose(this.at, this.aq, this.scale);
    const last = this.kept ? this.newest(0) : null;
    // (Another piece holding the screws, or put somewhere else, or a new origin: a new track.)
    if (frame !== this.framed || (last && last.p.distanceToSquared(this.at) > JUMP * JUMP)) { this.kept = 0; this.framed = frame; }
    const prev = this.kept ? this.newest(0) : null;
    if (prev && this.clock - prev.t < EVERY) { prev.t = this.clock; prev.p.copy(this.at); prev.q.copy(this.aq); return; }
    const e = this.track[this.head];
    e.t = this.clock; e.p.copy(this.at); e.q.copy(this.aq);
    this.head = (this.head + 1) % KEPT;
    this.kept = Math.min(KEPT, this.kept + 1);
  }

  /** The frame as it was `age` s ago, into `out`: before the record began, where it began, set back along her way. */
  private frameAgo(age: number, speed: number, out: THREE.Matrix4): THREE.Matrix4 {
    const n = this.kept, want = this.clock - age;
    if (n === 0) return out.identity();
    const oldest = this.newest(n - 1);
    if (want <= oldest.t) {
      this.at.set(-speed * (oldest.t - want), 0, 0).applyQuaternion(oldest.q).add(oldest.p);
      return out.compose(this.at, oldest.q, this.unit);
    }
    // The first entry (counting from the newest) that is not after `want`.
    let lo = 0, hi = n - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.newest(mid).t <= want) hi = mid; else lo = mid + 1; }
    const b = this.newest(lo), a = lo > 0 ? this.newest(lo - 1) : b;
    const k = a.t > b.t ? Math.min(1, Math.max(0, (want - b.t) / (a.t - b.t))) : 0;
    this.at.lerpVectors(b.p, a.p, k);
    this.aq.slerpQuaternions(b.q, a.q, k);
    return out.compose(this.at, this.aq, this.unit);
  }

  /**
   * @param frames the group drawing ship-frame x
   * @param speed ahead of the piece that has the screws (m/s)
   */
  /**
   * One point of a rope, in the ship's frame, put where the water would have it: carried round the rudder (the race follows the
   * blade as it is put over, and leaves it turned by about three quarters of its angle), kept off the plate (it slides past, on the side
   * it came to it), and out of the hull. The centre screw's race, which the rudder sits right behind, is what it matters to most.
   */
  private around(p: THREE.Vector3, side: number, solids: Solids | null, centre: boolean) {
    if (!solids) return;
    const d = solids.rudder, s = RUDDER.x - p.x, chord = chordAt(p.y);
    if (chord > 0 && s > 0) {
      const wide = Math.abs(d) < 1e-3 ? 0 : 1;
      const cd = Math.cos(d), sd = Math.sin(d), edge = chord * cd;
      // How much of the race the blade takes with it: all of it close to the centreline, none out beyond the wing screws.
      const hold = Math.exp(-((p.z / 5) ** 2));
      // (Following the plate along its chord, and after it leaving at the angle the blade has turned it through.)
      const lateral = s <= edge ? s * Math.tan(d) : chord * sd + Math.tan(0.75 * d) * (s - edge);
      p.z += wide * hold * lateral;
      // The plate itself: its line from the stock to the trailing edge; nothing is left inside it.
      if (s <= edge) {
        const plate = s * Math.tan(d), half = RUDDER.thick / 2 + 0.12 + CLEAR, dz = p.z - plate;
        if (Math.abs(dz) < half) p.z = plate + (dz === 0 ? side : Math.sign(dz)) * half;
      }
    }
    // The hull, for the wing screws (the centre screw runs in the stern frame's aperture, which the table of breadths does not know).
    if (!centre) {
      const hb = solids.halfBreadth(Math.max(p.x, -40), p.y);
      if (hb > 0 && Math.abs(p.z) < hb + CLEAR) p.z = (p.z === 0 ? side : Math.sign(p.z)) * (hb + CLEAR);
    }
  }

  update(dt: number, screws: readonly ScrewNow[], frames: (x: number) => THREE.Object3D, speed: number, eye: THREE.Vector3, sea: (x: number, z: number) => number, light: number, solids: Solids | null = null) {
    this.clock += dt;
    this.tint.value.setRGB(0.86 * light, 0.96 * light, 0.98 * light);
    if (dt > 0 || !this.kept) this.record(screws.length ? frames(screws[0].at.x) : null);
    const P = this.pos.array as Float32Array, S = this.strength.array as Float32Array, { p, last, side, toEye } = this;
    S.fill(0);
    let blade = 0, any = false;
    for (const s of screws) {
      const n = s.tips.length, first = blade;
      blade += n;
      if (!s.share || Math.abs(s.omega) < 0.5) continue;
      const m = frames(s.at.x).matrixWorld, omega = Math.abs(s.omega);
      // The race carries what the screw sheds astern, through the water (not with her): a metre or so a second, more with load.
      const race = Math.sign(s.rpm) * (1.5 + 3.5 * s.load);
      // The helix keeps its turns for a second or so; then it has drawn in to a core, which goes on as a rope of vapour.
      const span = LASTS, helix = Math.min(span, (TURNS * 2 * Math.PI) / omega);
      // The ship's frame at each stretch's age (one lookup for all the blades). It is this frame the stretch is set in.
      const own = frames(s.at.x) === this.framed;
      // (Without a record to lay it along, in the frame as it is now, it trails along her way as well as the race's.)
      const back = own ? race : race + speed;
      // Where along the rope each point is (s of age): crowded along the helix's turns, then spread over the rest of its length.
      for (let j = 0; j < STEPS; j++) {
        this.ages[j] = j <= HELIX_STEPS ? helix * (j / HELIX_STEPS) : helix + (span - helix) * Math.pow((j - HELIX_STEPS) / (STEPS - 1 - HELIX_STEPS), 1.25);
        if (own) this.frameAgo(this.ages[j], speed, this.poses[j]); else this.poses[j].copy(m);
      }
      const centre = s.key === 'centre';
      for (let k = 0; k < n && first + k < BLADES; k++) {
        const tip = s.tips[k];
        if (!tip) continue;
        const R = Math.hypot(tip.y, tip.z), v = Math.hypot(omega * R, speed * (1 - machinery.wakeFraction));
        for (let j = -1; j < STEPS; j++) {
          const age = j < 0 ? 0 : this.ages[j], u = age / span;
          // The blade's turn stops at the helix's last turn; the radius closes up after it.
          const a = s.angle - s.omega * Math.min(age, helix), c = Math.cos(a), w = Math.sin(a);
          const closed = THREE.MathUtils.smoothstep(age, helix * 0.7, helix * 2.5);
          const pull = 1 - 0.85 * closed, wander = j > 0 ? (0.5 * u * u + 0.25 * closed * u) * Math.sin(j * 0.22 + this.clock * 1.6 + k * 1.7) : 0;
          p.set(s.at.x + tip.x - back * age, s.at.y + (tip.y * c - tip.z * w) * pull + wander, s.at.z + (tip.y * w + tip.z * c) * pull)
;
          this.around(p, k % 2 ? 1 : -1, solids, centre);
          p.applyMatrix4(this.poses[Math.max(j, 0)]);
          if (j < 0) { last.copy(p); continue; }
          side.subVectors(p, last);
          last.copy(p);
          // Thin and sharp at the tip; spreading as it goes, until it is no longer a rope but a smudge of the wash.
          side.cross(toEye.subVectors(eye, p)).normalize().multiplyScalar(0.11 + 1.1 * u * u + 0.35 * u);
          const depth = sea(p.x, p.z) - p.y;
          // Fading over its whole length: whole near the screw, a thread of it at the far end.
          const cav = depth > 0.2 ? tipCavitation(depth, v, s.torn) * (1 - u) ** 1.6 * clamp(depth, 0, 1) : 0;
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
