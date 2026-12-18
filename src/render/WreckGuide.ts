import * as THREE from 'three/webgpu';
import type { ShipPhysics } from '../ship/ShipPhysics';
import type { PieceRef } from './FunnelFall';
import { clamp, smoothstep } from '../core/math';
import { keyFor, settings } from '../ui/Settings';

export type Watch = 'auto' | 'bow' | 'stern' | 'free';

/** Pieces at least this long (m) are her halves; fragments aren't marked. */
export const MAIN_PIECE = 50;
/** Depth (m) of her middle from which a piece counts as going down. */
const GOING_DOWN = 12;
/** Depth (m) past which she falls steadily enough for the time to the bottom to mean anything. */
const STEADY_FALL = 150;
/** Room (px) left at either edge of the screen for the middle of a tag (half its width and the tool bar). */
const EDGE = 250;
/** Points kept of the way she came, a new one every so many metres; points of the way ahead and least seconds between them. */
const PAST = 500, PAST_STEP = 10, AHEAD = 320, AHEAD_STEP = 3;
/** How often the words and the way ahead are worked out again (s). */
const REFRESH = 0.25;
const COLOURS = { bow: 0xffc766, stern: 0x66d9ff };

const CSS = `
#wreck-guide { position: fixed; inset: 0; z-index: 4; pointer-events: none; overflow: hidden; }
#wreck-guide .mark { position: absolute; left: 0; top: 0; display: flex; align-items: center; gap: 7px; padding: 3px 9px; border: 1px solid currentColor; border-radius: 4px;
  background: rgba(4,12,18,.78); font: 12px/1.35 var(--ui-font); white-space: nowrap; pointer-events: auto; cursor: pointer; }
#wreck-guide .mark span { color: var(--ui-text); font-variant-numeric: tabular-nums; }
#wreck-guide .mark i { font-style: normal; font-size: 15px; }
#wreck-watch { position: fixed; left: 50%; bottom: 44px; transform: translateX(-50%); z-index: 9; display: flex; align-items: center; gap: 4px; padding: 4px 6px; font: 12px var(--ui-font); white-space: nowrap; background: rgba(9,17,25,.88); backdrop-filter: none; }
#wreck-watch button { all: unset; cursor: pointer; padding: 4px 10px; border-radius: 4px; color: var(--ui-text); }
#wreck-watch button:hover, #wreck-watch button:focus-visible { background: var(--ui-btn); }
#wreck-watch button.on { background: var(--ui-btn-hover); color: var(--ui-bright); }
#wreck-watch kbd { margin-left: 5px; color: var(--ui-brass); font: 11px ui-monospace, Consolas, monospace; }
#wreck-watch .depth { min-width: 190px; padding: 0 6px; color: var(--ui-dim); font-variant-numeric: tabular-nums; }
`;

interface Track {
  outline: THREE.LineSegments; outlineMat: THREE.LineBasicMaterial; past: THREE.Line; ahead: THREE.LineSegments; ring: THREE.Line;
  mark: HTMLDivElement; arrow: HTMLElement; title: HTMLElement; text: HTMLElement;
  pastN: number; shape: string; lands: number | null;
}

function overlay<T extends THREE.Object3D>(o: T): T {
  o.frustumCulled = false;
  o.renderOrder = 20;
  o.raycast = () => {};
  return o;
}
const points = (n: number) => new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));

/**
 * Keeps you from getting lost round a sinking wreck: an outline of each half that shows through the dark, the way it
 * has come (solid) and is going (dashed, to a ring where it will land), a tag that waits at the edge of the screen
 * while it is out of view, and buttons to go to either half or fly freely.
 */
export class WreckGuide {
  /** The lines in the world (add to the scene). */
  readonly group = new THREE.Group();
  onWatch: (w: Watch) => void = () => {};
  private readonly root = document.createElement('div');
  private readonly bar = document.createElement('div');
  private readonly depth = document.createElement('span');
  private readonly buttons = new Map<Watch, HTMLButtonElement>();
  private readonly tracks: Track[];
  private readonly mid = new THREE.Vector3();
  private readonly v = new THREE.Vector3();
  private refreshIn = 0;

  constructor(private phys: ShipPhysics) {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.append(style);
    this.root.id = 'wreck-guide';
    this.bar.id = 'wreck-watch';
    this.bar.className = 'ui-panel';
    for (const w of ['auto', 'bow', 'stern', 'free'] as const) {
      const b = document.createElement('button');
      b.type = 'button';
      b.addEventListener('click', () => { this.onWatch(w); b.blur(); });
      this.buttons.set(w, b);
      this.bar.append(b);
    }
    this.depth.className = 'depth';
    this.bar.append(this.depth);
    this.tracks = (['bow', 'stern'] as const).map((name) => this.track(name));
    this.root.style.display = this.bar.style.display = 'none';
    document.body.append(this.root, this.bar);
    settings.onChange(() => this.labels());
  }

  private labels() {
    const label = (w: Watch, name: string, key = '') => {
      const k = document.createElement('kbd');
      k.textContent = key;
      this.buttons.get(w)!.replaceChildren(name, ...(key ? [k] : []));
    };
    label('auto', 'Auto');
    label('bow', 'Bow', keyFor('watchBow'));
    label('stern', 'Stern', keyFor('watchStern'));
    label('free', 'Free camera', keyFor('freeCamera'));
  }

  private track(name: 'bow' | 'stern'): Track {
    const color = COLOURS[name];
    const mat = (opacity: number) => new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthTest: false, depthWrite: false, fog: false });
    const outlineMat = mat(0.3);
    const outline = overlay(new THREE.LineSegments(points(2), outlineMat));
    outline.matrixAutoUpdate = false;
    const past = overlay(new THREE.Line(points(PAST), mat(0.4)));
    const ahead = overlay(new THREE.LineSegments(points(AHEAD), mat(0.7)));
    const circle = Array.from({ length: 49 }, (_, i) => new THREE.Vector3(Math.cos((i / 24) * Math.PI) * 45, 0, Math.sin((i / 24) * Math.PI) * 45));
    const ring = overlay(new THREE.Line(new THREE.BufferGeometry().setFromPoints(circle), mat(0.7)));
    this.group.add(outline, past, ahead, ring);
    const mark = document.createElement('div'), arrow = document.createElement('i'), title = document.createElement('b'), text = document.createElement('span');
    mark.className = 'mark';
    mark.style.color = `#${color.toString(16).padStart(6, '0')}`;
    arrow.textContent = '➤';
    mark.append(arrow, title, text);
    mark.addEventListener('click', () => this.onWatch(name));
    this.root.append(mark);
    return { outline, outlineMat, past, ahead, ring, mark, arrow, title, text, pastN: 0, shape: '', lands: null };
  }

  reset() {
    for (const t of this.tracks) { t.pastN = 0; t.lands = null; }
  }

  shiftOrigin(dx: number, dz: number) {
    for (const t of this.tracks) {
      for (const l of [t.past, t.ahead]) {
        const a = l.geometry.attributes.position as THREE.BufferAttribute, d = a.array as Float32Array;
        for (let i = 0; i < d.length; i += 3) { d[i] -= dx; d[i + 2] -= dz; }
        a.needsUpdate = true;
      }
      t.ring.position.x -= dx; t.ring.position.z -= dz;
    }
  }

  /** Her deck edges and keel over a piece's length, and a frame at each end (ship frame). */
  private shapeOutline(t: Track, xa: number, xb: number) {
    const shape = `${xa}|${xb}`;
    if (shape === t.shape) return;
    t.shape = shape;
    const h = this.phys.hull, L = this.phys.p.lengthBP, out: number[] = [], N = 14;
    const section = (x: number) => {
      const c = clamp(x, -h.counterLength, L - 0.2), top = h.top(c), b = h.halfBreadth(c, top - 0.5);
      return [[c, top, b], [c, h.bottom(c), 0], [c, top, -b]];
    };
    const frame = (f: number[][]) => out.push(...f[0], ...f[1], ...f[1], ...f[2], ...f[2], ...f[0]);
    let a = section(xa);
    frame(a);
    for (let i = 1; i <= N; i++) {
      const b = section(xa + ((xb - xa) * i) / N);
      for (let k = 0; k < 3; k++) out.push(...a[k], ...b[k]);
      a = b;
    }
    frame(a);
    t.outline.geometry.dispose();
    t.outline.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
  }

  /**
   * @param shown the panels are up (not the menu, not hide-all)
   * @param below the camera is under water (the lines belong to that view)
   */
  update(frameDt: number, pieces: PieceRef[], camera: THREE.PerspectiveCamera, ground: (x: number, z: number) => number, shown: boolean, below: boolean, watch: Watch) {
    let first = -1, last = -1;
    pieces.forEach((pc, i) => { if (pc.xb - pc.xa >= MAIN_PIECE) { if (first < 0) first = i; last = i; } });
    const two = last > first, any = two || (first >= 0 && (this.phys.founderedAt !== null || this.phys.beachedAt !== null));
    const marks = shown && any && settings.data.interface.wreckGuide;
    this.group.visible = marks && below;
    this.root.style.display = marks ? '' : 'none';
    this.bar.style.display = shown && any ? 'flex' : 'none';
    if (!any) { this.reset(); return; }
    this.refreshIn -= frameDt;
    const refresh = this.refreshIn <= 0, w = innerWidth, h = innerHeight;
    if (refresh) {
      this.refreshIn = REFRESH;
      for (const [k, b] of this.buttons) b.classList.toggle('on', k === watch);
      const c = camera.position;
      this.depth.style.display = w < 720 ? 'none' : '';
      // Standing on the helm's button, wherever that is just now.
      const helm = document.getElementById('helm-toggle')?.getBoundingClientRect();
      this.bar.style.bottom = `${helm?.height ? Math.round(h - helm.top + 8) : 44}px`;
      this.depth.textContent = c.y < -1
        ? `You: ${(-c.y).toFixed(0)} m deep, ${Math.max(0, c.y - ground(c.x, c.z)).toFixed(0)} m off the bottom`
        : 'You: above the surface';
    }
    let takenX = -1e9, takenY = -1e9;
    this.tracks.forEach((t, k) => {
      const i = k === 0 ? first : two ? last : -1, pc = pieces[i], sg = this.phys.segments[i];
      t.outline.visible = t.past.visible = t.ahead.visible = t.ring.visible = false;
      t.mark.style.display = pc && sg ? '' : 'none';
      if (!pc || !sg) return;
      const mid = this.mid.set((pc.xa + pc.xb) / 2, 12, 0).applyMatrix4(pc.g.matrixWorld), sunk = -mid.y > GOING_DOWN;
      // The way she has come is kept whether or not it is being looked at.
      if (sunk) this.remember(t, mid);
      if (!marks) return;
      const vel = sg.body.linvel(), far = mid.distanceTo(camera.position), falling = sunk && vel.y < -0.5;
      if (refresh) this.foretell(t, mid, vel, sg.body.angvel().y, ground);
      if (below) {
        this.shapeOutline(t, pc.xa, pc.xb);
        t.outline.visible = true;
        t.outline.matrix.copy(pc.g.matrixWorld);
        t.outline.matrixWorldNeedsUpdate = true;
        // Faint on what is seen well anyway, plain on what is lost in the dark.
        t.outlineMat.opacity = 0.1 + 0.6 * smoothstep(120, 650, far);
        t.past.visible = t.pastN > 1;
        t.ahead.visible = t.ring.visible = t.lands !== null;
      }
      if (refresh) {
        t.title.textContent = !two ? 'Wreck' : k === 0 ? 'Bow' : 'Stern';
        const bits: string[] = [];
        if (sunk) bits.push(`${(-mid.y).toFixed(0)} m deep`);
        bits.push(far < 1000 ? `${far.toFixed(0)} m away` : `${(far / 1000).toFixed(1)} km away`);
        if (falling) bits.push(`falling ${(-vel.y).toFixed(1)} m/s`);
        if (falling && t.lands !== null && -mid.y > STEADY_FALL) bits.push(`bottom in ${Math.floor(t.lands / 60)}:${String(Math.floor(t.lands % 60)).padStart(2, '0')}`);
        if (sunk && Math.abs(vel.y) < 0.5 && mid.y - ground(mid.x, mid.z) < 35) bits.push('on the seabed');
        t.text.textContent = bits.join(', ');
      }
      // Over the piece while it is in view; else at the edge of the screen, on the side it lies.
      const s = this.v.copy(mid).setY(mid.y + 30).applyMatrix4(camera.matrixWorldInverse), front = s.z < -1;
      let sx: number, sy: number;
      if (front) { s.applyMatrix4(camera.projectionMatrix); sx = s.x; sy = s.y; }
      else { sx = s.x; sy = s.y; if (Math.abs(sx) + Math.abs(sy) < 1) sx = 1; }
      const out = !front || Math.abs(sx) > 0.8 || Math.abs(sy) > 0.72;
      if (out) {
        const r = Math.hypot(sx / 0.62, sy / 0.6);
        sx /= r; sy /= r;
        t.arrow.style.transform = `rotate(${Math.atan2(-sy * h, sx * w)}rad)`;
      }
      t.arrow.style.display = out ? '' : 'none';
      const x = clamp((sx * 0.5 + 0.5) * w, Math.min(EDGE, w / 2), Math.max(w - EDGE, w / 2));
      let y = (0.5 - sy * 0.5) * h;
      if (Math.abs(takenX - x) < 300 && Math.abs(takenY - y) < 30) y = takenY + 30;
      takenX = x; takenY = y;
      t.mark.style.transform = `translate(${x.toFixed(0)}px, ${y.toFixed(0)}px) translate(-50%, -50%)`;
    });
  }

  private remember(t: Track, p: THREE.Vector3) {
    const a = t.past.geometry.attributes.position as THREE.BufferAttribute, d = a.array as Float32Array;
    if (t.pastN > 0 && this.v.fromArray(d, (t.pastN - 1) * 3).distanceToSquared(p) < PAST_STEP * PAST_STEP) return;
    if (t.pastN === PAST) {
      // Full: every other point of it will do.
      for (let i = 0; i < PAST / 2; i++) for (let k = 0; k < 3; k++) d[i * 3 + k] = d[i * 6 + k];
      t.pastN = PAST / 2;
    }
    p.toArray(d, t.pastN++ * 3);
    t.past.geometry.setDrawRange(0, t.pastN);
    a.needsUpdate = true;
  }

  /** Where she is going: on as she goes now, turning as she turns, down to the ground. */
  private foretell(t: Track, from: THREE.Vector3, v: { x: number; y: number; z: number }, turn: number, ground: (x: number, z: number) => number) {
    t.lands = null;
    const drop = from.y - ground(from.x, from.z);
    if (v.y > -1 || -from.y < GOING_DOWN || drop < 25) return;
    const a = t.ahead.geometry.attributes.position as THREE.BufferAttribute, d = a.array as Float32Array;
    const step = Math.max(AHEAD_STEP, drop / -v.y / AHEAD), cos = Math.cos(turn * step), sin = Math.sin(turn * step);
    let x = from.x, y = from.y, z = from.z, vx = v.x, vz = v.z, n = 0, time = 0;
    while (n < AHEAD) {
      d[n * 3] = x; d[n * 3 + 1] = y; d[n * 3 + 2] = z;
      n++;
      const floor = ground(x, z);
      if (y <= floor + 14) break;
      const dt = Math.min(step, (y - floor - 13) / -v.y);
      x += vx * dt; y += v.y * dt; z += vz * dt;
      time += dt;
      const turned = vx * cos + vz * sin;
      vz = vz * cos - vx * sin;
      vx = turned;
    }
    a.needsUpdate = true;
    t.ahead.geometry.setDrawRange(0, n - (n % 2));
    t.ring.position.set(x, ground(x, z) + 1.5, z);
    t.lands = time;
  }
}
