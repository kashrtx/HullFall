import * as THREE from 'three/webgpu';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { settings, isTypingTarget, type Action } from '../ui/Settings';

export type CameraMode = 'orbit' | 'chase' | 'bridge' | 'free';
export const CAMERA_LABELS: Record<CameraMode, string> = {
  orbit: 'Orbit (follows ship)', chase: 'Chase', bridge: 'Bridge (wheelhouse)', free: 'Free (WASD, Q/E, drag to look)',
};
const ORDER: CameraMode[] = ['orbit', 'chase', 'bridge', 'free'];

/** Seconds a switch between camera modes takes (eased, never a jump). */
const BLEND_TIME = 0.9;
/** Smoothing of the followed point (critically damped, s): filters jitter, never overshoots. */
const FOLLOW_TIME = 0.5;
/** The view widens by this many degrees at speed (reached by 13 m/s ≈ 25 kn), over this many seconds: the sea rushes at the edges. */
const SPEED_FOV = 6, SPEED_FOV_TIME = 1.8;
/** How much of the ship's heel and pitch the drawn view takes up (a camera on a heavy ship leans with her, slowly), over this long (s). */
const SWAY_SHARE = 0.7, SWAY_TIME = 0.8;
/** The most the view leans (rad: 3°), and how far she may list (the sine of it: 3° to 8°) before it is let go of altogether: a list, or a ship going down, must never tilt the player's picture. */
const SWAY_MAX = 3 * Math.PI / 180, SWAY_LIST = [0.05, 0.14] as const;
/** Hysteresis (m) on the above/below-water switch, so waves passing the lens don't flicker it. */
const SURFACE_HYSTERESIS = 0.35;
/** The orbit's first view of her, from her middle (m), and how far off (m) the camera is too far to travel: it cuts. */
const HOME = new THREE.Vector3(120, 2, 170), CUT_DISTANCE = 1000;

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
  /** Pieces that may be flown round as they fall: each one's group, its middle and half its length. */
  wrecks?: { g: THREE.Object3D; at: THREE.Vector3; radius: number }[];
  /** The followed piece's speed through the water (m/s): the view widens with it. */
  speed?: number;
  /** Hulls the orbit and chase cameras keep out of (the other ships, piece by piece): world matrix of the piece, its ship-frame x range. */
  solids?: { m: THREE.Matrix4; xa: number; xb: number }[];
}
/** Room kept round another ship (m): her half-breadth, how high she stands to her funnel tops, and the margin round both. */
const SOLID = { halfBreadth: 14.5, top: 52, margin: 2 } as const;
/** Free camera: within this far (m) of a sinking piece it falls along with it, not at all beyond the second. */
const RIDE = [350, 1000] as const;
/** Free camera: slowest and fastest (m/s) before Shift, and how much of the distance to the nearest thing it covers in a second. */
const FLY = [14, 350] as const, FLY_BY_DISTANCE = 0.45;
/** Free camera: furthest (rad) it looks up or down. */
const FLY_PITCH = 1.54;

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
 *  - free: fly anywhere: drag looks round from where you are, WASD (or the arrows) move, E/Q go up and down, Shift is
 *    faster, the wheel moves along the view. Close to a piece on its way down it falls along with it.
 *
 * OrbitControls and every mode drive a virtual camera (`rigCam`). The camera that is drawn follows
 * it, blending smoothly whenever the mode changes, so nothing ever jumps. The followed point is
 * smoothed with a critically damped spring, so render-timing noise in the ship's pose never shakes
 * the view.
 */
export class CameraRig {
  private fovBoost = 0;
  private sway = 0;
  private readonly swayUp = new THREE.Vector3();
  private readonly swayRight = new THREE.Vector3();
  private readonly swayQ = new THREE.Quaternion();
  private readonly swayAxis = new THREE.Vector3(0, 0, 1);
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
  private chase = { yaw: 0, dist: 230, height: 24, heading: new THREE.Vector3(1, 0, 0), init: false };
  private chaseSpring = new Smooth3();
  private flyVel = new THREE.Vector3();
  private readonly flyEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private flySpeed: number = FLY[0];
  /** Still to move by the wheel (notches) and by the middle button (pixels). */
  private dolly = 0;
  private pan = new THREE.Vector2();
  private panning = false;
  private readonly wreckWas = new Map<THREE.Object3D, THREE.Vector3>();
  private followWas: { g: THREE.Object3D; at: THREE.Vector3 } | null = null;
  /** The view has been turned, zoomed or moved by hand: it is the user's, and isn't taken away to another piece. */
  touched = false;
  private orbitOffset = new THREE.Vector3(254, 14, 170).sub(new THREE.Vector3(134, 12, 0));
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
  private readonly solidA = new THREE.Vector3();
  private readonly solidB = new THREE.Vector3();
  private readonly solidInv = new THREE.Matrix4();
  /** How much of the way out to the camera's place is clear of other ships (1: all of it), eased. */
  private clearShare = 1;

  /**
   * The orbit or chase camera would be inside another ship: the drawn camera comes in along its line of sight to just
   * outside her plating, so the view is never of her insides. Looking past her or from behind her is left to the
   * player (a ship in the foreground is a view, not a fault). Only the drawn camera moves: the orbit keeps its distance
   * and goes back to it once she has passed. Eased both ways. (Free flight and the bridge are left alone.)
   */
  private unblock(cam: THREE.Camera, target: THREE.Vector3, solids: CameraWorld['solids'], dt: number) {
    let share = 1;
    if ((this.mode === 'orbit' || this.mode === 'chase') && solids?.length) {
      const len = cam.position.distanceTo(target), M = SOLID.margin;
      for (const s of solids) {
        // The line from what is looked at out to the camera, in her frame, against her box (slabs).
        this.solidInv.copy(s.m).invert();
        const a = this.solidA.copy(target).applyMatrix4(this.solidInv), b = this.solidB.copy(cam.position).applyMatrix4(this.solidInv);
        const lo = [s.xa - M, -M, -SOLID.halfBreadth - M], hi = [s.xb + M, SOLID.top + M, SOLID.halfBreadth + M];
        const A = [a.x, a.y, a.z], B = [b.x, b.y, b.z];
        if (A.every((v, i) => v > lo[i] && v < hi[i])) continue;   // (looking at something inside her: nothing to do)
        if (!B.every((v, i) => v > lo[i] && v < hi[i])) continue;   // (the camera is outside her: its own choice)
        let t0 = 0, t1 = 1;
        for (let i = 0; i < 3 && t0 <= t1; i++) {
          const d = B[i] - A[i];
          if (Math.abs(d) < 1e-9) { if (A[i] < lo[i] || A[i] > hi[i]) t1 = -1; continue; }
          const u = (lo[i] - A[i]) / d, v = (hi[i] - A[i]) / d;
          t0 = Math.max(t0, Math.min(u, v)); t1 = Math.min(t1, Math.max(u, v));
        }
        if (t0 <= t1 && t0 < 1) share = Math.min(share, Math.max(0.05, t0 - 2 / Math.max(len, 1)));
      }
    }
    this.clearShare += (share - this.clearShare) * (1 - Math.exp(-dt / (share < this.clearShare ? 0.18 : 0.7)));
    if (this.clearShare < 0.999) cam.position.sub(target).multiplyScalar(this.clearShare).add(target);
  }

  /**
   * @param camera the camera that is drawn
   * @param rigCam the virtual camera OrbitControls drives (same projection)
   */
  constructor(readonly camera: THREE.PerspectiveCamera, readonly rigCam: THREE.PerspectiveCamera, readonly controls: OrbitControls, dom: HTMLElement) {
    dom.addEventListener('pointerdown', (e) => {
      if (this.cinema) return;
      const turns = !this.toolActive || e.button === 2 || (e.button === 0 && this.leftTurns());
      if (this.mode === 'free' && e.button === 1) { e.preventDefault(); this.panning = true; this.drag = { x: e.clientX, y: e.clientY }; }
      else if ((this.mode === 'bridge' || this.mode === 'free') && turns) this.drag = { x: e.clientX, y: e.clientY };
      else if (this.mode === 'orbit' && turns) this.touched = true;
    });
    dom.addEventListener('wheel', (e) => {
      if (this.cinema) return;
      const orbit = this.mode === 'orbit';
      if (!orbit && this.mode !== 'free') return;
      if (orbit && (!controls.enabled || !controls.enableZoom || ('state' in controls && controls.state !== -1))) return;
      // Intercept only the wheel before OrbitControls applies its instantaneous
      // zoom. Pinch and middle-button drags keep their native controls.
      e.preventDefault();
      e.stopImmediatePropagation();
      if (orbit) this.touched = true;
      const pixels = e.deltaY * (e.deltaMode === 2 ? dom.clientHeight : e.deltaMode === 1 ? 16 : 1);
      const notches = THREE.MathUtils.clamp(pixels / 100, -2, 2);
      if (this.dolly * notches > 0) this.dolly = 0;
      this.dolly = THREE.MathUtils.clamp(this.dolly - notches, -8, 8);
    }, { passive: false, capture: true });
    // A button let go where the page could not see it (another window, a dialog) must not leave the view stuck to the
    // mouse: no button down means no drag.
    const loose = () => {
      this.drag = null;
      this.panning = false;
      const c = controls as unknown as { _pointers: number[]; state: number; _onPointerMove: EventListener; _onPointerUp: EventListener };
      if (!c._pointers.length) return;
      c._pointers.length = 0;
      c.state = -1;
      dom.ownerDocument.removeEventListener('pointermove', c._onPointerMove);
      dom.ownerDocument.removeEventListener('pointerup', c._onPointerUp);
    };
    window.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' && !e.buttons) loose(); }, { capture: true });
    window.addEventListener('blur', () => { this.dolly = 0; loose(); });
    dom.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('pointermove', (e) => {
      if (!this.drag) return;
      const s = 0.0045 * settings.data.camera.sensitivity;
      if (this.mode === 'free') {
        const dx = e.clientX - this.drag.x, dy = e.clientY - this.drag.y, f = this.flyEuler;
        if (this.panning) { this.pan.x -= dx; this.pan.y += dy; } else {
          f.y -= dx * 0.8 * s;
          f.x = THREE.MathUtils.clamp(f.x - dy * 0.8 * s, -FLY_PITCH, FLY_PITCH);
        }
        this.drag = { x: e.clientX, y: e.clientY };
        return;
      }
      this.look.yaw += (e.clientX - this.drag.x) * s;
      this.look.pitch = THREE.MathUtils.clamp(this.look.pitch + (e.clientY - this.drag.y) * s, -1.2, 1.2);
      this.drag = { x: e.clientX, y: e.clientY };
    });
    for (const ev of ['pointerup', 'pointercancel'] as const) window.addEventListener(ev, () => { this.drag = null; this.panning = false; });

    // Keyboard flying / orbiting. Captured before the game's own key handler, so Shift+WASD
    // moves the camera and never rings the telegraphs.
    window.addEventListener('keydown', (e) => {
      this.shiftHeld = e.shiftKey;
      if (this.inputBlocked() || isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      const a = this.camAction(e);
      if (!a) return;
      e.preventDefault();
      if (this.mode === 'orbit') this.touched = true;
      // (Flying, the letters are the camera's with or without Shift, which only makes it faster.)
      this.keys.set(a, this.mode !== 'free' && e.shiftKey && SHIFT_KEYS[e.code] === a);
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
    if ((e.shiftKey || (this.mode === 'free' && !this.cinema)) && SHIFT_KEYS[e.code]) return SHIFT_KEYS[e.code];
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
    if (this.mode === 'free') this.keys.clear();
    this.mode = m;
    c.enabled = m === 'orbit';
    this.drag = null;
    this.panning = false;
    this.dolly = 0;
    this.pan.set(0, 0);
    this.flyVel.set(0, 0, 0);
    if (m === 'orbit') {
      c.target.copy(this.focus);
      rc.position.copy(this.focus).add(this.orbitOffset);
    } else if (m === 'free') {
      // Fly on from the current view, looking where it looked.
      rc.position.copy(this.camera.position);
      const f = this.flyEuler.setFromQuaternion(this.camera.quaternion, 'YXZ');
      f.z = 0;
      f.x = THREE.MathUtils.clamp(f.x, -FLY_PITCH, FLY_PITCH);
      rc.quaternion.setFromEuler(f);
    } else if (m === 'chase') {
      this.chase.init = false;
    } else if (m === 'bridge') {
      this.look = { yaw: 0, pitch: -0.12 };
    }
    const near = m === 'bridge' ? 0.2 : 0.5;
    for (const cam of [this.camera, rc]) { cam.near = near; cam.updateProjectionMatrix(); }
    return m;
  }

  /**
   * Go and look at something `size` m long at `at`: orbit it from the side of it the camera is on, whatever the mode
   * was and however far away it was.
   */
  frame(at: THREE.Vector3, size: number) {
    this.set('orbit');
    this.blendFrom(1.4);
    const from = this.tmp.subVectors(this.camera.position, at).setY(0);
    if (from.lengthSq() < 1) from.set(0.4, 0, 1);
    from.normalize();
    const d = Math.max(60, 1.05 * size + 40);
    this.focus.copy(at);
    this.focusSpring.reset();
    this.followWas = null;
    this.controls.target.copy(at);
    this.rigCam.position.copy(at).addScaledVector(from, d).addScaledVector(this.Y, 0.3 * d);
    this.rigCam.lookAt(at);
    this.orbitOffset.subVectors(this.rigCam.position, at);
    this.touched = false;
  }

  /**
   * She has been put back (a reset, a voyage begun): everything that follows her is on her at once, none of it left to
   * come up from the wreck. From far off or under water the picture cuts; from close by it eases, as ever.
   * @param ship her group where she now is, its world matrix current
   * @param middle her followed point there
   * @param cutAtOnce put the view on her at once, whatever the distance (a voyage carried on: the player is put by her)
   */
  home(ship: THREE.Object3D, middle: THREE.Vector3, cutAtOnce = false) {
    const cut = cutAtOnce || this.underwater || this.camera.position.distanceTo(middle) > CUT_DISTANCE;
    if (this.mode === 'free') this.set('orbit');
    this.focus.copy(middle);
    this.focusInit = true;
    this.focusSpring.reset();
    this.followWas = null;
    this.wreckWas.clear();
    this.dolly = 0;
    this.clearShare = 1;
    this.touched = false;
    this.chase.init = false;
    this.controls.target.copy(middle);
    const at = this.orbitOffset.copy(HOME).applyQuaternion(ship.quaternion);
    at.y = HOME.y;
    this.rigCam.position.copy(middle).add(at);
    this.rigCam.lookAt(middle);
    if (!cut) { this.blendFrom(BLEND_TIME); return; }
    this.blend.t = 1;
    this.camera.position.copy(this.rigCam.position);
    this.camera.quaternion.copy(this.rigCam.quaternion);
    this.camera.updateMatrixWorld();
    this.underwater = false;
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
    const moving = [this.camera.position, this.rigCam.position, this.controls.target, this.focus, this.blend.pos, ...this.wreckWas.values()];
    if (this.followWas) moving.push(this.followWas.at);
    for (const v of moving) { v.x -= dx; v.z -= dz; }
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
    // A piece on its way down is followed exactly: smoothed, it was left 100 m behind at 60× time. The smoothing is
    // for going from one piece to another.
    const was = this.followWas;
    if (was && was.g === ship && focusRaw.y < -20 && was.at.distanceToSquared(focusRaw) < 1e6) {
      this.focus.add(this.tmp.subVectors(focusRaw, was.at));
    }
    if (was) { was.g = ship; was.at.copy(focusRaw); } else this.followWas = { g: ship, at: focusRaw.clone() };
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
        if (this.dolly) {
          const step = this.dolly * -Math.expm1(-dt / 0.11);
          this.dolly -= step;
          const offset = this.tmp.subVectors(rc.position, c.target);
          const radius = offset.length() * Math.pow(0.95, step * c.zoomSpeed);
          const bounded = THREE.MathUtils.clamp(radius, c.minDistance, c.maxDistance);
          if (bounded !== radius || Math.abs(this.dolly) < 0.0001) this.dolly = 0;
          rc.position.copy(c.target).add(offset.setLength(bounded));
        }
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
        // Fly: forward is where you look (look down and fly forward to dive), strafing stays level, and it eases in
        // and out. The pace goes by how near the nearest piece is: careful alongside a wreck, quick across a gulf.
        rc.quaternion.setFromEuler(this.flyEuler);
        let near = Math.max(0, rc.position.distanceTo(this.focus) - 120), rideD = Infinity;
        const ride = this.tmp.set(0, 0, 0);
        for (const w of world.wrecks ?? []) {
          const d = Math.max(0, rc.position.distanceTo(w.at) - w.radius), last = this.wreckWas.get(w.g);
          near = Math.min(near, d);
          if (d < rideD && last && w.at.y < 0 && rc.position.y < 5) { rideD = d; ride.subVectors(w.at, last); }
        }
        // Falling along with what is being looked at, so it stays where it is in the view.
        if (rideD < RIDE[1] && ride.lengthSq() < 1e6) rc.position.addScaledVector(ride, 1 - THREE.MathUtils.smoothstep(rideD, RIDE[0], RIDE[1]));
        const fwd = this.tmp.set(0, 0, -1).applyQuaternion(rc.quaternion);
        const right = new THREE.Vector3(Math.cos(this.flyEuler.y), 0, -Math.sin(this.flyEuler.y));
        const pace = THREE.MathUtils.clamp(near * FLY_BY_DISTANCE, FLY[0], FLY[1]);
        this.flySpeed += (pace - this.flySpeed) * (1 - Math.exp(-dt / 0.4));
        const speed = this.flySpeed * sens * (this.shiftHeld ? 4 : 1);
        const want = new THREE.Vector3()
          .addScaledVector(fwd, inp.y * speed)
          .addScaledVector(right, inp.x * speed)
          .addScaledVector(this.Y, inp.z * speed * 0.6);
        this.flyVel.lerp(want, 1 - Math.exp(-dt / 0.12));
        rc.position.addScaledVector(this.flyVel, dt);
        const roll = this.dolly * (1 - Math.exp(-dt / 0.1));
        this.dolly -= roll;
        rc.position.addScaledVector(fwd, roll * Math.max(6, 0.5 * this.flySpeed));
        if (this.pan.x || this.pan.y) {
          const k = Math.max(0.04, 0.0025 * this.flySpeed);
          rc.position.addScaledVector(right, this.pan.x * k).addScaledVector(this.Y, this.pan.y * k);
          this.pan.set(0, 0);
        }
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

    for (const w of world.wrecks ?? []) {
      let last = this.wreckWas.get(w.g);
      if (!last) this.wreckWas.set(w.g, (last = new THREE.Vector3()));
      last.copy(w.at);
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
    if (!this.cinema) {
      // Speed: the view opens a little as she gathers way, and closes as she slows (eased, never a pump).
      this.fovBoost += (SPEED_FOV * THREE.MathUtils.smoothstep(world.speed ?? 0, 2, 13) - this.fovBoost) * (1 - Math.exp(-dt / SPEED_FOV_TIME));
      const fov = settings.data.camera.fov + this.fovBoost;
      if (Math.abs(cam.fov - fov) > 0.004) { cam.fov = fov; cam.updateProjectionMatrix(); }
      // Weight: the view leans with her heel, slowly, so a roll in a turn or a sea is felt by the camera as a heavy thing's.
      if (this.mode === 'orbit' || this.mode === 'chase') {
        const up = this.swayUp.set(0, 1, 0).applyQuaternion(ship.quaternion), right = this.swayRight.set(1, 0, 0).applyQuaternion(cam.quaternion);
        // (A ship that is listing, or damaged, gives no lean at all: the view stays level for the player to move as he likes.)
        const list = Math.hypot(up.x, up.z), steady = 1 - THREE.MathUtils.smoothstep(list, SWAY_LIST[0], SWAY_LIST[1]);
        const lean = THREE.MathUtils.clamp(-SWAY_SHARE * up.dot(right) * steady, -SWAY_MAX, SWAY_MAX);
        this.sway += (lean - this.sway) * (1 - Math.exp(-dt / SWAY_TIME));
        cam.quaternion.multiply(this.swayQ.setFromAxisAngle(this.swayAxis, this.sway));
      } else this.sway += (0 - this.sway) * (1 - Math.exp(-dt / SWAY_TIME));
      this.unblock(cam, this.mode === 'orbit' ? c.target : this.focus, world.solids, dt);
    }
    cam.updateMatrixWorld();

    // Above or below the surface, with hysteresis.
    const s = world.surface(cam.position.x, cam.position.z);
    if (!this.underwater && cam.position.y < s - SURFACE_HYSTERESIS) this.underwater = true;
    else if (this.underwater && cam.position.y > s + SURFACE_HYSTERESIS) this.underwater = false;
  }
}
