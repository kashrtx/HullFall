import * as THREE from 'three/webgpu';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { settings, isTypingTarget, type Action } from '../ui/Settings';

export type CameraMode = 'orbit' | 'chase' | 'bridge' | 'free';
export const CAMERA_LABELS: Record<CameraMode, string> = {
  orbit: 'Orbit (follows ship)', chase: 'Chase', bridge: 'Bridge (wheelhouse)', free: 'Free (fly with arrows)',
};
const ORDER: CameraMode[] = ['orbit', 'chase', 'bridge', 'free'];

/** Seconds a switch between camera modes takes (eased, never a jump). */
const BLEND_TIME = 0.9;
/** Smoothing of the followed point (critically damped, s): filters jitter, never overshoots. */
const FOLLOW_TIME = 0.28;
/** Hysteresis (m) on the above/below-water switch, so waves passing the lens don't flicker it. */
const SURFACE_HYSTERESIS = 0.35;

/** What the rig needs to know about the world each frame. */
export interface CameraWorld {
  /** Sea surface height at (x, z) now. */
  surface: (x: number, z: number) => number;
  /** The camera may go below the surface. */
  canDive: boolean;
  /** Height of the ground, sea floor or land, at (x, z). */
  ground: (x: number, z: number) => number;
  /** Significant wave height (m), for the clearance kept above the sea when diving is off. */
  hs: number;
}

/** Critically damped spring toward a target (Unity-style SmoothDamp), per component. */
class Smooth3 {
  readonly v = new THREE.Vector3();
  update(cur: THREE.Vector3, target: THREE.Vector3, time: number, dt: number) {
    if (dt <= 0) return cur;
    const w = 2 / Math.max(1e-3, time), x = w * dt;
    const e = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    for (const k of ['x', 'y', 'z'] as const) {
      const change = cur[k] - target[k];
      const temp = (this.v[k] + w * change) * dt;
      this.v[k] = (this.v[k] - w * temp) * e;
      cur[k] = target[k] + (change + temp) * e;
    }
    return cur;
  }
  reset() { this.v.set(0, 0, 0); }
}

const CAM_ACTIONS = ['camForward', 'camBack', 'camLeft', 'camRight', 'camUp', 'camDown'] as const;
/** Fixed alternates while Shift is held (WASD belong to the ship otherwise). */
const SHIFT_KEYS: Record<string, typeof CAM_ACTIONS[number]> = {
  KeyW: 'camForward', KeyS: 'camBack', KeyA: 'camLeft', KeyD: 'camRight', KeyE: 'camUp', KeyQ: 'camDown',
};
export const CAMERA_SHIFT_CODES = Object.keys(SHIFT_KEYS);

/**
 * Camera modes (V cycles):
 *  - orbit: drag to orbit around the ship, which it follows;
 *  - chase: astern and above, swinging with the ship's heading;
 *  - bridge: eye height in the wheelhouse, looking forward; drag to look around;
 *  - free: fly anywhere (arrows / Shift+WASD, Shift+Q/E or PageDown/PageUp for down/up).
 *
 * OrbitControls and every mode drive a virtual camera (`rigCam`). The camera that is drawn follows
 * it, blending smoothly whenever the mode changes, so nothing ever jumps. The followed point is
 * smoothed with a critically damped spring, so render-timing noise in the ship's pose never shakes
 * the view.
 */
export class CameraRig {
  mode: CameraMode = 'orbit';
  /** With a damage tool selected the left button belongs to the tool; look with the right button. */
  toolActive = false;
  /** True while the camera is under the sea surface (with hysteresis). */
  underwater = false;
  /** Return true while keyboard input belongs to something else (e.g. the settings menu). */
  inputBlocked: () => boolean = () => false;
  /** Takes the drawn camera over while set (the main menu's shots). */
  cinema: ((dt: number, cam: THREE.PerspectiveCamera, ship: THREE.Object3D, focus: THREE.Vector3, world: CameraWorld) => void) | null = null;
  private look = { yaw: 0, pitch: -0.12 };
  private drag: { x: number; y: number } | null = null;
  /** Held camera actions → whether each came from the Shift+WASD alias. */
  private keys = new Map<typeof CAM_ACTIONS[number], boolean>();
  private shiftHeld = false;
  private focus = new THREE.Vector3();
  private focusInit = false;
  private focusSpring = new Smooth3();
  private chase = { yaw: 0, dist: 260, height: 70, heading: new THREE.Vector3(1, 0, 0), init: false };
  private chaseSpring = new Smooth3();
  private flyVel = new THREE.Vector3();
  private orbitOffset = new THREE.Vector3(-170, 55, 260).sub(new THREE.Vector3(134, 12, 0));
  private blend = { t: 1, time: BLEND_TIME, pos: new THREE.Vector3(), quat: new THREE.Quaternion() };
  private seaSmooth = 0;
  private tmp = new THREE.Vector3();
  private tmp2 = new THREE.Vector3();
  private tmpQ = new THREE.Quaternion();
  private qBase = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 2);
  private qYaw = new THREE.Quaternion();
  private qPitch = new THREE.Quaternion();
  private readonly Y = new THREE.Vector3(0, 1, 0);
  private readonly X = new THREE.Vector3(1, 0, 0);
  /** Ship-frame eye point on the bridge. */
  /** The tool in hand leaves this press of the left button to the camera. */
  leftTurns: () => boolean = () => false;
  bridgeEye = new THREE.Vector3(213.6, 30.4, 3); // inside the wheelhouse, starboard of the binnacle

  /**
   * @param camera the camera that is drawn
   * @param rigCam the virtual camera OrbitControls drives (same projection)
   */
  constructor(readonly camera: THREE.PerspectiveCamera, readonly rigCam: THREE.PerspectiveCamera, readonly controls: OrbitControls, dom: HTMLElement) {
    dom.addEventListener('pointerdown', (e) => {
      if (this.mode === 'bridge' && (!this.toolActive || e.button === 2 || this.leftTurns())) this.drag = { x: e.clientX, y: e.clientY };
    });
    // A button let go where the page could not see it (another window, a dialog) must not leave the view stuck to the
    // mouse: no button down means no drag.
    const loose = () => {
      this.drag = null;
      const c = controls as unknown as { _pointers: number[]; state: number; _onPointerMove: EventListener; _onPointerUp: EventListener };
      if (!c._pointers.length) return;
      c._pointers.length = 0;
      c.state = -1;
      dom.ownerDocument.removeEventListener('pointermove', c._onPointerMove);
      dom.ownerDocument.removeEventListener('pointerup', c._onPointerUp);
    };
    window.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' && !e.buttons) loose(); }, { capture: true });
    window.addEventListener('blur', loose);
    dom.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('pointermove', (e) => {
      if (!this.drag) return;
      const s = 0.0045 * settings.data.camera.sensitivity;
      this.look.yaw += (e.clientX - this.drag.x) * s;
      this.look.pitch = THREE.MathUtils.clamp(this.look.pitch + (e.clientY - this.drag.y) * s, -1.2, 1.2);
      this.drag = { x: e.clientX, y: e.clientY };
    });
    for (const ev of ['pointerup', 'pointercancel'] as const) window.addEventListener(ev, () => { this.drag = null; });

    // Keyboard flying / orbiting. Captured before the game's own key handler, so Shift+WASD
    // moves the camera and never rings the telegraphs.
    window.addEventListener('keydown', (e) => {
      this.shiftHeld = e.shiftKey;
      if (this.inputBlocked() || isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      const a = this.camAction(e);
      if (!a) return;
      e.preventDefault();
      this.keys.set(a, e.shiftKey && SHIFT_KEYS[e.code] === a);
    }, { capture: true });
    window.addEventListener('keyup', (e) => {
      this.shiftHeld = e.shiftKey;
      // Letting go of Shift stops the Shift+WASD moves (the letters are the ship's again).
      if (e.key === 'Shift') for (const [a, viaShift] of [...this.keys]) if (viaShift) this.keys.delete(a);
      const bound = settings.actionFor(e.code);
      if (bound && (CAM_ACTIONS as readonly string[]).includes(bound)) this.keys.delete(bound as typeof CAM_ACTIONS[number]);
      const alt = SHIFT_KEYS[e.code];
      if (alt) this.keys.delete(alt);
    }, { capture: true });
    window.addEventListener('blur', () => { this.keys.clear(); this.shiftHeld = false; this.drag = null; });

    settings.onChange((d) => {
      for (const c of [camera, rigCam]) { c.fov = d.camera.fov; c.updateProjectionMatrix(); }
    });
    this.blend.pos.copy(camera.position);
    this.blend.quat.copy(camera.quaternion);
  }

  /** The camera action for this key event, if any (bound key, or Shift+W/A/S/D/Q/E). */
  private camAction(e: KeyboardEvent): typeof CAM_ACTIONS[number] | null {
    if (e.shiftKey && SHIFT_KEYS[e.code]) return SHIFT_KEYS[e.code];
    const a = settings.actionFor(e.code) as Action | null;
    return a && (CAM_ACTIONS as readonly string[]).includes(a) ? (a as typeof CAM_ACTIONS[number]) : null;
  }

  /** True if this key event drives the camera (the game should not also act on it). */
  isCameraKey(e: KeyboardEvent) { return !!this.camAction(e); }

  cycle() { return this.set(ORDER[(ORDER.indexOf(this.mode) + 1) % ORDER.length]); }

  set(m: CameraMode) {
    if (m === this.mode) return m;
    // Start the blend from what is on screen now.
    this.blendFrom(BLEND_TIME);
    const rc = this.rigCam, c = this.controls;
    if (this.mode === 'orbit') this.orbitOffset.subVectors(rc.position, c.target);
    this.mode = m;
    c.enabled = m === 'orbit' || m === 'free';
    this.flyVel.set(0, 0, 0);
    if (m === 'orbit') {
      c.target.copy(this.focus);
      rc.position.copy(this.focus).add(this.orbitOffset);
    } else if (m === 'free') {
      // Fly on from the current view, looking where it looked.
      rc.position.copy(this.camera.position);
      this.tmp.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
      c.target.copy(rc.position).addScaledVector(this.tmp, Math.max(40, rc.position.distanceTo(this.focus) * 0.5));
    } else if (m === 'chase') {
      this.chase.init = false;
    } else if (m === 'bridge') {
      this.look = { yaw: 0, pitch: -0.12 };
    }
    const near = m === 'bridge' ? 0.2 : 0.5;
    for (const cam of [this.camera, rc]) { cam.near = near; cam.updateProjectionMatrix(); }
    return m;
  }

  /** Go from what is on the screen now to the view of the present mode. */
  blendFrom(time: number) {
    this.blend.t = 0;
    this.blend.time = time;
    this.blend.pos.copy(this.camera.position);
    this.blend.quat.copy(this.camera.quaternion);
  }

  /** The drawn camera from what it follows. */
  offset() { return this.camera.position.clone().sub(this.focus); }

  setAspect(aspect: number) {
    for (const c of [this.camera, this.rigCam]) { c.aspect = aspect; c.updateProjectionMatrix(); }
  }

  shiftOrigin(dx: number, dz: number) {
    for (const v of [this.camera.position, this.rigCam.position, this.controls.target, this.focus, this.blend.pos]) { v.x -= dx; v.z -= dz; }
  }

  /** Keyboard input: x right, y forward, z up (each −1…1). */
  private input() {
    const k = this.keys;
    return {
      x: (k.has('camRight') ? 1 : 0) - (k.has('camLeft') ? 1 : 0),
      y: (k.has('camForward') ? 1 : 0) - (k.has('camBack') ? 1 : 0),
      z: (k.has('camUp') ? 1 : 0) - (k.has('camDown') ? 1 : 0),
    };
  }

  /**
   * @param ship the followed piece's visual group (interpolated pose)
   * @param focusRaw world point to follow (the middle of the followed piece)
   */
  update(dt: number, ship: THREE.Object3D, focusRaw: THREE.Vector3, world: CameraWorld) {
    const rc = this.rigCam, c = this.controls;
    dt = Math.max(0, Math.min(dt, 0.1));
    // Followed point: smoothed (no jitter from render timing, no jump when the followed piece changes).
    if (!this.focusInit) { this.focus.copy(focusRaw); this.focusInit = true; c.target.copy(focusRaw); }
    const prevFocus = this.tmp2.copy(this.focus);
    this.focusSpring.update(this.focus, focusRaw, FOLLOW_TIME, dt);
    const inp = this.input();
    // Shift speeds up the arrow keys ×4 (with WASD, Shift is what makes them camera keys).
    const boost = this.shiftHeld && this.keys.size > 0 && ![...this.keys.values()].some(Boolean) ? 4 : 1;
    const sens = settings.data.camera.sensitivity;

    c.maxPolarAngle = world.canDive ? Math.PI : Math.PI * 0.495;
    switch (this.mode) {
      case 'orbit': {
        // Carry the orbit along with the followed point.
        const d = this.tmp.subVectors(this.focus, prevFocus);
        rc.position.add(d);
        c.target.add(d);
        // Keys: left/right orbit, up/down zoom, PageUp/PageDown tilt.
        if (inp.x || inp.y || inp.z) {
          const off = this.tmp.subVectors(rc.position, c.target);
          const sph = new THREE.Spherical().setFromVector3(off);
          sph.theta -= inp.x * 1.1 * sens * boost * dt;
          sph.phi = THREE.MathUtils.clamp(sph.phi - inp.z * 0.8 * sens * dt, 0.05, c.maxPolarAngle);
          sph.radius = THREE.MathUtils.clamp(sph.radius * Math.exp(-inp.y * 1.2 * boost * dt), c.minDistance, c.maxDistance);
          off.setFromSpherical(sph);
          rc.position.copy(c.target).add(off);
        }
        c.update();
        break;
      }
      case 'free': {
        // Fly: speed grows with the distance to what you look at; eases in and out (no jerks).
        // Forward flies where you look (look down and fly forward to dive); strafing stays level.
        const fwd = this.tmp.set(0, 0, -1).applyQuaternion(rc.quaternion).normalize();
        const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
        if (right.lengthSq() < 1e-4) right.set(1, 0, 0).applyQuaternion(rc.quaternion).setY(0);
        right.normalize();
        const dist = rc.position.distanceTo(c.target);
        // Quick: deep down (a 3.8 km dive) it scales with the depth too, so the wreck is minutes away, not hours.
        const speed = THREE.MathUtils.clamp(Math.max(dist * 1.5, Math.abs(rc.position.y) * 0.6), 25, 3000) * boost;
        const want = new THREE.Vector3()
          .addScaledVector(fwd, inp.y * speed)
          .addScaledVector(right, inp.x * speed)
          .addScaledVector(this.Y, inp.z * speed * 0.6);
        this.flyVel.lerp(want, 1 - Math.exp(-dt / 0.12));
        const step = this.tmp.copy(this.flyVel).multiplyScalar(dt);
        rc.position.add(step);
        c.target.add(step);
        c.update();
        break;
      }
      case 'chase': {
        // Heading from the ship's bow, flattened; held when she stands on end (no wild swings).
        const f = this.tmp.set(1, 0, 0).applyQuaternion(ship.quaternion);
        f.y = 0;
        const len = f.length();
        if (len > 0.25) {
          f.divideScalar(len);
          if (!this.chase.init) this.chase.heading.copy(f);
          else this.chase.heading.lerp(f, 1 - Math.exp(-dt / 0.6)).normalize();
        }
        this.chase.yaw += inp.x * 1.0 * sens * boost * dt;
        this.chase.dist = THREE.MathUtils.clamp(this.chase.dist * Math.exp(-inp.y * 1.0 * boost * dt), 40, 1500);
        this.chase.height = THREE.MathUtils.clamp(this.chase.height + inp.z * 40 * boost * dt, -200, 600);
        const h = this.chase.heading.clone().applyAxisAngle(this.Y, this.chase.yaw);
        const want = new THREE.Vector3().copy(this.focus).addScaledVector(h, -this.chase.dist);
        want.y = this.focus.y + this.chase.height;
        if (!this.chase.init) { rc.position.copy(want); this.chaseSpring.reset(); this.chase.init = true; }
        this.chaseSpring.update(rc.position, want, 0.6, dt);
        c.target.copy(this.focus);
        rc.lookAt(this.focus);
        break;
      }
      case 'bridge': {
        this.look.yaw += inp.x * 1.0 * sens * dt;
        this.look.pitch = THREE.MathUtils.clamp(this.look.pitch - inp.y * 0.8 * sens * dt, -1.2, 1.2);
        ship.updateMatrixWorld();
        rc.position.copy(this.bridgeEye).applyMatrix4(ship.matrixWorld);
        // Ship's attitude (or heading only with reduced motion), then the user's look offsets.
        if (settings.data.accessibility.reduceMotion) {
          const f = this.tmp.set(1, 0, 0).applyQuaternion(ship.quaternion);
          this.tmpQ.setFromAxisAngle(this.Y, Math.atan2(-f.z, f.x));
        } else this.tmpQ.copy(ship.quaternion);
        this.qYaw.setFromAxisAngle(this.Y, -this.look.yaw);
        this.qPitch.setFromAxisAngle(this.X, -this.look.pitch);
        rc.quaternion.copy(this.tmpQ).multiply(this.qBase).multiply(this.qYaw).multiply(this.qPitch);
        c.target.copy(this.focus);
        break;
      }
    }

    // Sea surface and seabed, applied smoothly to the virtual camera.
    if (this.mode !== 'bridge') {
      const p = rc.position;
      if (!world.canDive) {
        // Stay clear of the waves: a smoothed sea level plus half a wave height, eased (no bobbing).
        const s = world.surface(p.x, p.z);
        this.seaSmooth += (s - this.seaSmooth) * (1 - Math.exp(-dt / 0.6));
        const floor = Math.max(s, this.seaSmooth) + 1.5 + 0.5 * world.hs;
        if (p.y < floor) p.y += (floor - p.y) * (1 - Math.exp(-dt / 0.12));
      }
      const bed = world.ground(p.x, p.z) + 3;
      if (p.y < bed) p.y += (bed - p.y) * (1 - Math.exp(-dt / 0.12));
    }

    // The virtual camera isn't in the scene: keep its matrices current (OrbitControls pans with them).
    rc.updateMatrixWorld();

    // Draw: follow the virtual camera, blending from the old view after a mode change.
    const cam = this.camera;
    if (this.cinema) this.cinema(dt, cam, ship, this.focus, world);
    else if (this.blend.t < 1) {
      this.blend.t = Math.min(1, this.blend.t + dt / this.blend.time);
      const t = this.blend.t, e = t * t * t * (t * (t * 6 - 15) + 10); // smootherstep
      cam.position.lerpVectors(this.blend.pos, rc.position, e);
      cam.quaternion.slerpQuaternions(this.blend.quat, rc.quaternion, e);
    } else {
      cam.position.copy(rc.position);
      cam.quaternion.copy(rc.quaternion);
    }
    cam.updateMatrixWorld();

    // Above or below the surface, with hysteresis.
    const s = world.surface(cam.position.x, cam.position.z);
    if (!this.underwater && cam.position.y < s - SURFACE_HYSTERESIS) this.underwater = true;
    else if (this.underwater && cam.position.y > s + SURFACE_HYSTERESIS) this.underwater = false;
  }
}
