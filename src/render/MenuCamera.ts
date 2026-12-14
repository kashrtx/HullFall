import * as THREE from 'three/webgpu';
import type { CameraWorld } from './CameraRig';
import { settings } from '../ui/Settings';

type P = readonly [x: number, h: number, z: number];
/** A slow move of the camera: from, to, and what it looks at meanwhile. Metres from her after perpendicular, above the sea and to starboard. */
interface Shot { a: P; b: P; ta: P; tb: P }
// All to starboard, where the orbit view starts: leaving the menu swings there without passing through her.
const SHOTS: Shot[] = [
  { a: [352, 5, 66], b: [322, 8, 92], ta: [214, 17, 0], tb: [196, 17, 0] },
  { a: [64, 13, 205], b: [176, 19, 190], ta: [112, 19, 0], tb: [140, 19, 0] },
  { a: [-92, 7, 74], b: [-62, 15, 92], ta: [40, 17, 0], tb: [66, 17, 0] },
  { a: [262, 50, 52], b: [176, 44, 70], ta: [150, 26, 0], tb: [92, 25, 0] },
  { a: [300, 96, 250], b: [196, 118, 300], ta: [140, 10, 0], tb: [128, 10, 0] },
];
const SHOT_TIME = 15, FADE = 0.9;
/** One turn round what is left of her, when the menu is opened again later (s). */
const ORBIT_TIME = 240;

/**
 * The camera behind the main menu. Before the first voyage it films her in a round of slow shots, with a dip to black
 * between them; opened again later, it circles slowly from wherever the player was looking.
 */
export class MenuCamera {
  /** How dark the picture is between two shots (0…1). */
  veil = 0;
  private t = 0;
  private i = 0;
  private from: THREE.Vector3 | null = null;
  private p = new THREE.Vector3();
  private q = new THREE.Vector3();
  private f = new THREE.Vector3();

  /** @param orbitFrom the camera's offset from what it followed; null for the round of shots */
  begin(orbitFrom: THREE.Vector3 | null) { this.t = 0; this.i = 0; this.veil = 0; this.from = orbitFrom; }

  update(dt: number, cam: THREE.PerspectiveCamera, ship: THREE.Object3D, focus: THREE.Vector3, world: CameraWorld) {
    if (!settings.data.accessibility.reduceMotion && !matchMedia('(prefers-reduced-motion: reduce)').matches) this.t += dt;
    if (this.from) {
      this.p.copy(this.from).applyAxisAngle(this.f.set(0, 1, 0), (this.t / ORBIT_TIME) * Math.PI * 2).add(focus);
      this.q.copy(focus);
    } else {
      if (this.t > SHOT_TIME) { this.t -= SHOT_TIME; this.i = (this.i + 1) % SHOTS.length; }
      const s = SHOTS[this.i], k = this.t / SHOT_TIME;
      // Her heading only: the camera does not roll with her.
      this.f.set(1, 0, 0).applyQuaternion(ship.quaternion).setY(0).normalize();
      const at = (out: THREE.Vector3, a: P, b: P) => {
        const x = a[0] + (b[0] - a[0]) * k, h = a[1] + (b[1] - a[1]) * k, z = a[2] + (b[2] - a[2]) * k;
        return out.set(ship.position.x + this.f.x * x - this.f.z * z, h, ship.position.z + this.f.z * x + this.f.x * z);
      };
      at(this.p, s.a, s.b);
      at(this.q, s.ta, s.tb);
      this.veil = 1 - Math.min(1, Math.min(this.i || this.t > FADE ? this.t : FADE, SHOT_TIME - this.t) / FADE);
    }
    const floor = Math.max(this.from && this.p.y < 0 ? -1e9 : world.surface(this.p.x, this.p.z) + 2 + 0.4 * world.hs, world.ground(this.p.x, this.p.z) + 3);
    this.p.y = Math.max(this.p.y, floor);
    cam.position.copy(this.p);
    cam.lookAt(this.q);
    // The menu stands on the left: she moves over to the right of it.
    cam.rotateY(0.13 * THREE.MathUtils.clamp(cam.aspect - 1, 0, 1) * (this.from ? 0.7 : 1));
  }
}
