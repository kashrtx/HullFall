import * as THREE from 'three/webgpu';
import type { HullProfile } from '../ship/HullProfile';
import { hullOpenings, type OpeningRow } from '../ship/titanic/openings';
import { openingHeights, setHullOpenings } from '../render/ship/HullMaterial';

/**
 * Ship designer: the ship drawn flat, as in a naval architect's drawing, so the model can be checked and fitted
 * against the reference drawings one to one.
 *
 *  - Views: starboard and port elevations, plan, bow and stern. The camera is far off with a narrow lens, so
 *    the view is orthographic for all practical purposes (under 0.1 % of scale between her near and far side),
 *    and it is set in her own frame, so list, trim and drift do not matter.
 *  - A reference drawing is laid over her (onion skin, any opacity) or shown beside her with the same scale and
 *    centre (side by side), mirrored for the other side if wanted. Each drawing keeps its calibration: pixels a
 *    metre and the pixel of her frame's origin (after perpendicular, keel).
 *  - Looks: line (flat paper white and every edge outlined, as a drawing), shaded (her own paint under plain
 *    daylight) and night (her lights). No sea, sky, fog, smoke or post-processing: nothing washes out an edge.
 *  - A metre grid, and a read-out of where the cursor is in her frame (m and ft).
 *  - Sidelights and windows: every one is shown, can be picked, dragged, nudged, added or deleted, and whole rows
 *    levelled; the hull is redrawn as you go. Copy as code writes ship/titanic/openings.ts.
 *
 * Mouse: wheel zooms at the cursor, drag pans, Alt-drag moves the drawing, click picks a sidelight (edit on),
 * Shift-click adds one to the picked row. Keys: 1–5 views, O/S/M/D compare modes, arrows nudge (Shift ×10),
 * Delete removes, Esc leaves.
 */

export type DesignView = 'starboard' | 'port' | 'top' | 'bow' | 'stern';
export type DesignLook = 'line' | 'shaded' | 'night';
type Compare = 'overlay' | 'side' | 'model' | 'drawing';

/** A reference drawing and where her frame lies on it. */
export interface RefDrawing {
  name: string;
  /** URL, or an object URL for a file opened from disk. */
  src: string;
  view: DesignView;
  /** Pixels a metre, and the pixel (in the image as stored) of the origin of the view plane. */
  ppm: number; u0: number; v0: number;
  /** Mirror it (a starboard elevation used for the port side). */
  flip: boolean;
  /** Turn (degrees, anticlockwise on screen). */
  rot: number;
}

/**
 * The drawings in references/ (kept out of the repository: they are other people's work, for checking only).
 * Calibrations measured off the drawings: the profile's stern and stem at the deck, and the keel.
 */
const REFERENCES: RefDrawing[] = [
  // Engineering, 26 May 1911 (public domain): its 400 ft scale bar gives 3.94 px/ft; stem at 3624 px, keel at 975 px.
  { name: 'Side plan 1911 (Engineering)', src: 'references/online/side-plan-1911/Olympic_and_Titanic_Side_Plan_1911.png', view: 'starboard', ppm: 12.92, u0: 277, v0: 975, flip: false, rot: 0 },
  { name: 'Full side view (Brady)', src: 'references/Titanic+Full side view.png', view: 'starboard', ppm: 7.006, u0: 147, v0: 538, flip: false, rot: 0 },
  { name: 'Full side view, mirrored for port', src: 'references/Titanic+Full side view.png', view: 'port', ppm: 7.006, u0: 147, v0: 538, flip: true, rot: 0 },
  // Brady's close-ups, placed by matching each into his full view (normalised correlation 0.92 / 0.98 /
  // 0.94): scale 0.1215 / 0.1215 / 0.202 of the full view's, offsets from where they fall in it.
  { name: 'Forward side view (Brady)', src: 'references/titanic forward side view.png', view: 'starboard', ppm: 57.66, u0: -10321, v0: 2033, flip: false, rot: 0 },
  { name: 'Stern design (Brady)', src: 'references/titanic stern design.png', view: 'starboard', ppm: 57.66, u0: 946.5, v0: 1761, flip: false, rot: 0 },
  { name: 'Rear side view (Brady)', src: 'references/titanic rear side view.jpg', view: 'starboard', ppm: 34.68, u0: -995, v0: 1272, flip: false, rot: 0 },
  { name: 'Top deck view', src: 'references/top deck view.png', view: 'top', ppm: 5.032, u0: 76.2, v0: 109.5, flip: false, rot: 0 },
  { name: 'Blueprint', src: 'references/titanic blueprint.jpg', view: 'starboard', ppm: 2.5, u0: 20, v0: 500, flip: false, rot: 0 },
];
const CAL_KEY = 'hullfall.designer.cal.v1', ROWS_KEY = 'hullfall.designer.openings.v1';
const ROW_COLOURS = ['#ff4d4d', '#ffb02e', '#ffe14d', '#4dff88', '#33d6ff', '#4d79ff', '#c34dff', '#ff4dc4', '#ffffff'];

export interface DesignerHost {
  /** Her frame (whole ship): the designer's views are set in it. */
  ship: () => THREE.Object3D;
  profile: HullProfile;
  /** Ship-frame extent to frame at first: from the end of the counter to the stem. */
  xMin: number; xMax: number;
  enter: () => void;
  exit: () => void;
  setLook: (look: DesignLook, edges: boolean, background: number) => void;
  freshShip: () => void;
}

type Row = { name: string; kind: 'round' | 'rect'; hw: number; hh: number; exact: boolean; at: [number, number][] };

const D = 20000;   // camera distance (m)

export class ShipDesigner {
  active = false;
  view: DesignView = 'starboard';
  look: DesignLook = 'line';
  compare: Compare = 'overlay';
  edges = true;
  dark = false;
  /** Centre of the view (plane metres) and the height it spans (m). */
  cu = 130; cv = 20; span = 80;
  opacity = 0.5;
  /** Overlay by multiplying: white paper is clear and only the ink shows over her. */
  multiply = true;
  showOpenings = true;
  editing = false;
  private refs: RefDrawing[] = REFERENCES.map((r) => ({ ...r }));
  private ref: RefDrawing | null = null;
  private img: HTMLImageElement | null = null;
  private imgOk = false;
  private rows: Row[];
  private sel: { r: number; i: number } | null = null;
  private pickRow = 0;
  private readonly root = document.createElement('div');
  private readonly cv2d = document.createElement('canvas');
  private readonly g: CanvasRenderingContext2D;
  private readonly panel = document.createElement('div');
  private readonly readout = document.createElement('div');
  private mouse = { x: 0, y: 0, in: false };
  private drag: { kind: 'pan' | 'ref' | 'opening'; x: number; y: number; cu: number; cv: number; u0: number; v0: number } | null = null;
  private heights: ((o: readonly [number, number]) => number)[] = [];

  constructor(private host: DesignerHost) {
    this.g = this.cv2d.getContext('2d')!;
    this.rows = this.loadRows();
    this.loadCal();
    this.root.id = 'designer';
    this.root.hidden = true;
    const st = document.createElement('style');
    st.textContent = CSS;
    document.head.appendChild(st);
    this.cv2d.className = 'dz-canvas';
    this.panel.className = 'dz-panel';
    this.readout.className = 'dz-readout';
    this.root.append(this.panel, this.readout);
    // The overlay is on the page itself, not in the panel's stacking context, so it can multiply with the 3D view.
    this.cv2d.hidden = true;
    document.body.append(this.cv2d, this.root);
    this.buildPanel();
    this.listen();
    this.relevel();
  }

  // ---------- Entering and leaving ----------
  open() {
    if (this.active) return;
    this.active = true;
    this.root.hidden = false;
    this.cv2d.hidden = false;
    this.host.enter();
    this.frameAll();
    this.useRef(this.ref ?? this.refs.find((r) => r.view === this.view) ?? null);
    this.applyLook();
    this.syncPanel();
  }
  close() {
    if (!this.active) return;
    this.active = false;
    this.root.hidden = true;
    this.cv2d.hidden = true;
    this.host.exit();
  }

  /** Whole ship in the view. */
  frameAll() {
    const { xMin, xMax } = this.host;
    if (this.view === 'starboard' || this.view === 'port') {
      const s = this.view === 'port' ? -1 : 1;
      this.cu = (s * (xMin + xMax)) / 2; this.cv = 25;
      this.span = Math.max(70, ((xMax - xMin) * 1.08 * innerHeight) / innerWidth / (this.compare === 'side' ? 0.5 : 1));
    } else if (this.view === 'top') {
      this.cu = (xMin + xMax) / 2; this.cv = 0;
      this.span = Math.max(40, ((xMax - xMin) * 1.08 * innerHeight) / innerWidth / (this.compare === 'side' ? 0.5 : 1));
    } else { this.cu = 0; this.cv = 25; this.span = 70; }
  }

  // ---------- The camera (called by the camera rig while the designer is open) ----------
  /** Plane axes in her frame: screen right, screen up, toward the viewer. */
  private axes(): [THREE.Vector3, THREE.Vector3, THREE.Vector3] {
    const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
    switch (this.view) {
      case 'starboard': return [V(1, 0, 0), V(0, 1, 0), V(0, 0, 1)];
      case 'port': return [V(-1, 0, 0), V(0, 1, 0), V(0, 0, -1)];
      case 'top': return [V(1, 0, 0), V(0, 0, -1), V(0, 1, 0)];
      case 'bow': return [V(0, 0, -1), V(0, 1, 0), V(1, 0, 0)];
      case 'stern': return [V(0, 0, 1), V(0, 1, 0), V(-1, 0, 0)];
    }
  }
  /** Plane point → her frame (depth 0 is her centre line, or the keel in plan). */
  private toShip(u: number, v: number, depth = 0): THREE.Vector3 {
    const [r, up, n] = this.axes();
    const p = r.multiplyScalar(u).add(up.multiplyScalar(v)).add(n.multiplyScalar(depth));
    if (this.view === 'bow' || this.view === 'stern') p.x += (this.host.xMin + this.host.xMax) / 2;
    return p;
  }
  /** Metres a CSS pixel, and the screen centre of the model's half. */
  private get k() { return innerHeight / this.span; }
  private get sx0() { return this.compare === 'side' ? innerWidth / 4 : innerWidth / 2; }
  private get sy0() { return innerHeight / 2; }
  private screen(u: number, v: number): [number, number] { return [this.sx0 + (u - this.cu) * this.k, this.sy0 - (v - this.cv) * this.k]; }
  private plane(sx: number, sy: number): [number, number] { return [this.cu + (sx - this.sx0) / this.k, this.cv - (sy - this.sy0) / this.k]; }

  readonly cinema = (_dt: number, cam: THREE.PerspectiveCamera) => {
    const ship = this.host.ship();
    ship.updateMatrixWorld();
    const [r, up, n] = this.axes();
    // The camera's centre is the middle of the screen: in side by side the model fills the left half.
    const cu = this.cu + (innerWidth / 2 - this.sx0) / this.k;
    const eye = this.toShip(cu, this.cv, D).applyMatrix4(ship.matrixWorld);
    const basis = new THREE.Matrix4().makeBasis(r, up, n);
    const q = new THREE.Quaternion().setFromRotationMatrix(basis);
    const sq = new THREE.Quaternion();
    ship.matrixWorld.decompose(new THREE.Vector3(), sq, new THREE.Vector3());
    cam.position.copy(eye);
    cam.quaternion.copy(sq.multiply(q));
    const fov = THREE.MathUtils.radToDeg(2 * Math.atan(this.span / 2 / D));
    if (Math.abs(cam.fov - fov) > 1e-9 || cam.near !== D - 600) { cam.fov = fov; cam.near = D - 600; cam.far = D + 600; cam.updateProjectionMatrix(); }
    cam.updateMatrixWorld();
    this.draw();
  };

  // ---------- Drawings ----------
  private useRef(r: RefDrawing | null) {
    this.ref = r;
    this.imgOk = false;
    this.img = null;
    if (!r) { this.syncPanel(); return; }
    const im = new Image();
    im.onload = () => { if (this.ref === r) { this.imgOk = true; this.syncPanel(); } };
    im.onerror = () => { if (this.ref === r) { this.imgOk = false; this.note(`Could not load ${r.src} (the references folder is only served by the dev server; use Open image…)`); } };
    im.src = r.src.startsWith('blob:') || r.src.startsWith('data:') ? r.src : `${import.meta.env.BASE_URL}${encodeURI(r.src)}`;
    this.img = im;
    if (r.view !== this.view) { this.view = r.view; this.frameAll(); }
    this.syncPanel();
  }
  private openFile(f: File) {
    const r: RefDrawing = { name: f.name, src: URL.createObjectURL(f), view: this.view, ppm: 7, u0: 0, v0: 0, flip: this.view === 'port', rot: 0 };
    this.refs.push(r);
    this.useRef(r);
    this.rebuildRefSelect();
  }
  /** Image pixel → screen transform. */
  private refMatrix(r: RefDrawing): DOMMatrix {
    const [ox, oy] = this.screen(0, 0), s = this.k / r.ppm;
    return new DOMMatrix().translate(ox, oy).rotate(-r.rot).scale(r.flip ? -s : s, s).translate(-r.u0, -r.v0);
  }
  private loadCal() {
    try {
      const c = JSON.parse(localStorage.getItem(CAL_KEY) ?? '{}') as Record<string, Partial<RefDrawing>>;
      for (const r of this.refs) if (c[r.name]) Object.assign(r, c[r.name], { src: r.src, name: r.name });
    } catch { /* storage unavailable */ }
  }
  private saveCal() {
    const c: Record<string, Partial<RefDrawing>> = {};
    for (const r of this.refs) if (!r.src.startsWith('blob:')) c[r.name] = { ppm: r.ppm, u0: r.u0, v0: r.v0, flip: r.flip, rot: r.rot, view: r.view };
    try { localStorage.setItem(CAL_KEY, JSON.stringify(c)); } catch { /* storage unavailable */ }
  }

  // ---------- Sidelights and windows ----------
  private loadRows(): Row[] {
    const built = hullOpenings.map((r) => ({ name: r.name, kind: r.kind, hw: r.hw, hh: r.hh, exact: !!r.exact, at: r.at.map((o) => [o[0], o[1]] as [number, number]) }));
    try {
      const saved = JSON.parse(localStorage.getItem(ROWS_KEY) ?? 'null') as Row[] | null;
      if (saved && saved.length === built.length && saved.every((r, i) => r.name === built[i].name)) return saved;
    } catch { /* storage unavailable */ }
    return built;
  }
  /** The rows being edited, as the hull draws them. */
  get openings(): readonly OpeningRow[] { return this.rows; }
  private changed() {
    this.relevel();
    setHullOpenings(this.rows);
    try { localStorage.setItem(ROWS_KEY, JSON.stringify(this.rows)); } catch { /* storage unavailable */ }
    this.syncPanel();
  }
  private relevel() { this.heights = this.rows.map((r) => openingHeights(this.host.profile, r)); }
  /** Where an opening is drawn, in her frame (x, y). */
  private openingAt(r: number, i: number): [number, number] {
    const o = this.rows[r].at[i];
    return [o[0], this.host.profile.blackTopY(o[0]) + this.heights[r](o)];
  }
  private openingPlane(r: number, i: number): [number, number] | null {
    if (this.view !== 'starboard' && this.view !== 'port') return null;
    const [x, y] = this.openingAt(r, i);
    return [this.view === 'port' ? -x : x, y];
  }
  private nearestOpening(sx: number, sy: number): { r: number; i: number } | null {
    let best: { r: number; i: number } | null = null, bd = 9;
    this.rows.forEach((row, r) => row.at.forEach((_, i) => {
      const p = this.openingPlane(r, i);
      if (!p) return;
      const [x, y] = this.screen(p[0], p[1]), d = Math.hypot(x - sx, y - sy);
      if (d < bd) { bd = d; best = { r, i }; }
    }));
    return best;
  }
  /** Put an opening at a plane point (keeping exact rows exact, and level rows level). */
  private place(r: number, i: number, u: number, v: number) {
    const row = this.rows[r], x = this.view === 'port' ? -u : u;
    const dy = v - this.host.profile.blackTopY(x);
    row.at[i] = [Math.round(x * 100) / 100, row.exact || row.name === 'B' ? Math.round(dy * 100) / 100 : row.at[i][1]];
  }
  private level(r: number, to?: number) {
    const row = this.rows[r];
    const ys = row.at.map((o) => o[1]).sort((a, b) => a - b), lv = to ?? ys[ys.length >> 1];
    row.at = row.at.map((o) => [o[0], lv]);
    this.changed();
  }
  /** TypeScript for ship/titanic/openings.ts. */
  code(): string {
    const f = (n: number) => n.toFixed(2);
    return this.rows.map((r) => `  { name: '${r.name}', kind: '${r.kind}', hw: ${r.hw}, hh: ${r.hh}${r.exact ? ', exact: true' : ''}, at: [${[...r.at].sort((a, b) => a[0] - b[0]).map((o) => `[${f(o[0])}, ${f(o[1])}]`).join(', ')}] },`).join('\n');
  }

  // ---------- Drawing the overlay ----------
  private draw() {
    const c = this.cv2d, dpr = devicePixelRatio || 1, W = innerWidth, H = innerHeight;
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
    const g = this.g;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    // Laid over her by multiplying (on the page, against the 3D view under it): white paper is clear.
    const blend = this.compare === 'overlay' && this.multiply ? 'multiply' : 'normal';
    if (c.style.mixBlendMode !== blend) c.style.mixBlendMode = blend;
    const side = this.compare === 'side', paper = this.dark ? '#14181d' : '#f4f2ec', ink = this.dark ? 'rgba(220,230,240,' : 'rgba(20,30,40,';
    // Drawing only: cover the model.
    if (this.compare === 'drawing') { g.fillStyle = paper; g.fillRect(0, 0, W, H); }
    if (side) { g.fillStyle = paper; g.fillRect(W / 2, 0, W / 2, H); }
    const drawRef = (dx: number, alpha: number) => {
      if (!this.ref || !this.img || !this.imgOk) return;
      g.save();
      if (side) { g.beginPath(); g.rect(W / 2, 0, W / 2, H); g.clip(); }
      g.globalAlpha = alpha;
      g.setTransform(new DOMMatrix().scale(dpr).translate(dx, 0).multiply(this.refMatrix(this.ref)));
      g.imageSmoothingEnabled = this.k / this.ref.ppm < 3;
      g.drawImage(this.img, 0, 0);
      g.restore();
    };
    if (this.compare === 'overlay') drawRef(0, this.opacity);
    else if (this.compare === 'drawing') drawRef(0, 1);
    else if (side) drawRef(W / 2, 1);
    // Grid: lines every so many metres, labelled.
    const halves = side ? [0, W / 2] : [0];
    const steps = [0.1, 0.5, 1, 5, 10, 50, 100], step = steps.find((s) => s * this.k >= 40) ?? 100;
    for (const dx of halves) {
      g.save();
      g.beginPath(); g.rect(dx, 0, side ? W / 2 : W, H); g.clip();
      g.lineWidth = 1;
      const [u0, v1] = this.plane(-dx, 0), [u1, v0] = this.plane(W - dx, H);
      g.font = '11px ui-monospace, Consolas, monospace';
      for (let u = Math.ceil(u0 / step) * step; u <= u1; u += step) {
        const [sx] = this.screen(u, 0), major = Math.abs(u / (step * 5) - Math.round(u / (step * 5))) < 1e-6;
        g.strokeStyle = `${ink}${Math.abs(u) < 1e-6 ? 0.6 : major ? 0.22 : 0.08})`;
        g.beginPath(); g.moveTo(sx + dx + 0.5, 0); g.lineTo(sx + dx + 0.5, H); g.stroke();
        if (major) { g.fillStyle = `${ink}0.7)`; g.fillText(`${+u.toFixed(2)}`, sx + dx + 3, H - 6); }
      }
      for (let v = Math.ceil(v0 / step) * step; v <= v1; v += step) {
        const [, sy] = this.screen(0, v), major = Math.abs(v / (step * 5) - Math.round(v / (step * 5))) < 1e-6;
        g.strokeStyle = `${ink}${Math.abs(v) < 1e-6 ? 0.6 : major ? 0.22 : 0.08})`;
        g.beginPath(); g.moveTo(dx, sy + 0.5); g.lineTo(dx + (side ? W / 2 : W), sy + 0.5); g.stroke();
        if (major) { g.fillStyle = `${ink}0.7)`; g.fillText(`${+v.toFixed(2)}`, dx + 4, sy - 3); }
      }
      // Sidelights and windows, as the hull draws them.
      if (this.showOpenings && (this.view === 'starboard' || this.view === 'port')) {
        this.rows.forEach((row, r) => row.at.forEach((_, i) => {
          const p = this.openingPlane(r, i)!;
          const [sx, sy] = this.screen(p[0], p[1]);
          if (sx + dx < -10 || sx + dx > W + 10 || sy < -10 || sy > H + 10) return;
          const picked = this.sel && this.sel.r === r && this.sel.i === i;
          g.strokeStyle = picked ? '#ffffff' : ROW_COLOURS[r % ROW_COLOURS.length];
          g.lineWidth = picked ? 2.5 : 1.2;
          const rw = Math.max(2.5, row.hw * this.k), rh = row.kind === 'rect' ? Math.max(2.5, row.hh * this.k) : rw;
          g.beginPath();
          if (row.kind === 'rect') g.rect(sx + dx - rw, sy - rh, rw * 2, rh * 2); else g.arc(sx + dx, sy, rw, 0, Math.PI * 2);
          g.stroke();
          if (picked) { g.fillStyle = 'rgba(255,255,255,0.35)'; g.fill(); }
        }));
      }
      g.restore();
    }
    if (side) { g.strokeStyle = `${ink}0.8)`; g.lineWidth = 2; g.beginPath(); g.moveTo(W / 2, 0); g.lineTo(W / 2, H); g.stroke(); }
    // Cursor cross, in both halves.
    if (this.mouse.in) {
      const mx = side && this.mouse.x > W / 2 ? this.mouse.x - W / 2 : this.mouse.x;
      g.strokeStyle = 'rgba(255,60,60,0.8)'; g.lineWidth = 1;
      for (const dx of halves) { g.beginPath(); g.moveTo(mx + dx, 0); g.lineTo(mx + dx, H); g.moveTo(dx, this.mouse.y); g.lineTo(dx + (side ? W / 2 : W), this.mouse.y); g.stroke(); }
      const [u, v] = this.plane(mx, this.mouse.y), p = this.toShip(u, v);
      const ft = (m: number) => `${(m / 0.3048).toFixed(1)} ft`;
      const sel = this.sel ? ` · picked ${this.rows[this.sel.r].name} #${this.sel.i}: x ${this.rows[this.sel.r].at[this.sel.i][0].toFixed(2)}, ${this.rows[this.sel.r].at[this.sel.i][1].toFixed(2)} from gilt` : '';
      this.readout.textContent = `x ${p.x.toFixed(2)} m (${ft(p.x)}) · y ${p.y.toFixed(2)} m (${ft(p.y)} above keel) · z ${p.z.toFixed(2)} m · span ${this.span.toFixed(1)} m${sel}`;
    }
  }

  // ---------- Look ----------
  private applyLook() { this.host.setLook(this.look, this.edges, this.dark ? 0x14181d : 0xdcd9d0); }

  // ---------- Panel ----------
  private el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...kids: (Node | string)[]) {
    const e = document.createElement(tag);
    Object.assign(e, props);
    e.append(...kids);
    return e;
  }
  private refSelect!: HTMLSelectElement;
  private fields: Record<string, HTMLInputElement> = {};
  private buttons: Record<string, HTMLButtonElement> = {};
  private noteEl!: HTMLElement;
  private buildPanel() {
    const p = this.panel, el = this.el.bind(this);
    const group = (title: string, ...kids: Node[]) => el('fieldset', {}, el('legend', { textContent: title }), ...kids);
    const btn = (key: string, label: string, fn: () => void, title = '') => {
      const b = el('button', { textContent: label, title, type: 'button' });
      b.addEventListener('click', () => { fn(); this.syncPanel(); });
      this.buttons[key] = b;
      return b;
    };
    const num = (key: string, label: string, step: number, get: () => number, set: (v: number) => void) => {
      const i = el('input', { type: 'number', step: String(step) });
      i.addEventListener('input', () => { const v = Number(i.value); if (Number.isFinite(v)) { set(v); this.saveCal(); } });
      this.fields[key] = i;
      (i as unknown as { get: () => number }).get = get;
      return el('label', {}, el('span', { textContent: label }), i);
    };
    const check = (key: string, label: string, get: () => boolean, set: (v: boolean) => void) => {
      const i = el('input', { type: 'checkbox' });
      i.addEventListener('change', () => { set(i.checked); this.syncPanel(); });
      this.fields[key] = i;
      (i as unknown as { getB: () => boolean }).getB = get;
      return el('label', { className: 'ck' }, i, el('span', { textContent: label }));
    };
    const views: [DesignView, string][] = [['starboard', 'Starboard'], ['port', 'Port'], ['top', 'Plan'], ['bow', 'Bow'], ['stern', 'Stern']];
    const compares: [Compare, string][] = [['overlay', 'Overlay'], ['side', 'Side by side'], ['model', 'Model'], ['drawing', 'Drawing']];
    const looks: [DesignLook, string][] = [['line', 'Line'], ['shaded', 'Shaded'], ['night', 'Night']];
    this.refSelect = el('select');
    this.refSelect.addEventListener('change', () => { const i = Number(this.refSelect.value); this.useRef(i >= 0 ? this.refs[i] : null); });
    const file = el('input', { type: 'file', accept: 'image/*' });
    file.hidden = true;
    file.addEventListener('change', () => { if (file.files?.[0]) this.openFile(file.files[0]); file.value = ''; });
    const opac = el('input', { type: 'range', min: '0', max: '1', step: '0.01' });
    opac.addEventListener('input', () => { this.opacity = Number(opac.value); });
    this.fields.opacity = opac;
    this.noteEl = el('p', { className: 'note' });
    const rowSel = el('select');
    this.rows.forEach((r, i) => rowSel.append(el('option', { value: String(i), textContent: `${r.name} (${r.kind}, ${r.at.length})` })));
    rowSel.addEventListener('change', () => { this.pickRow = Number(rowSel.value); });
    (this.fields as unknown as Record<string, HTMLSelectElement>).row = rowSel;
    p.append(
      el('h2', {}, 'Ship designer', btn('close', 'Leave (Esc)', () => this.close())),
      group('View', el('div', { className: 'seg' }, ...views.map(([v, l]) => btn(`v-${v}`, l, () => { this.view = v; this.sel = null; this.frameAll(); }))),
        el('div', { className: 'seg' }, btn('fit', 'Fit whole ship', () => this.frameAll()), btn('fresh', 'Fresh ship', () => this.host.freshShip(), 'A new, whole ship (the sandbox ship is reset)'))),
      group('Compare', el('div', { className: 'seg' }, ...compares.map(([v, l]) => btn(`c-${v}`, l, () => { this.compare = v; }))),
        el('label', {}, el('span', { textContent: 'Drawing' }), this.refSelect),
        el('div', { className: 'seg' }, btn('open', 'Open image…', () => file.click()), file),
        el('label', {}, el('span', { textContent: 'Opacity' }), opac),
        check('mult', 'Multiply (white paper is clear)', () => this.multiply, (v) => { this.multiply = v; }),
        num('ppm', 'px / m', 0.001, () => this.ref?.ppm ?? 0, (v) => { if (this.ref && v > 0) this.ref.ppm = v; }),
        num('u0', 'Origin px x', 0.5, () => this.ref?.u0 ?? 0, (v) => { if (this.ref) this.ref.u0 = v; }),
        num('v0', 'Origin px y', 0.5, () => this.ref?.v0 ?? 0, (v) => { if (this.ref) this.ref.v0 = v; }),
        num('rot', 'Turn °', 0.05, () => this.ref?.rot ?? 0, (v) => { if (this.ref) this.ref.rot = v; }),
        check('flip', 'Mirror', () => !!this.ref?.flip, (v) => { if (this.ref) { this.ref.flip = v; this.saveCal(); } }),
        el('p', { className: 'hint', textContent: 'Her outlines are red, the drawing black. Alt-drag moves the drawing. Origin: after perpendicular at the keel (elevations), the centre line (plan), the centre line at the keel (ends).' })),
      group('Look', el('div', { className: 'seg' }, ...looks.map(([v, l]) => btn(`l-${v}`, l, () => { this.look = v; this.applyLook(); }))),
        check('edges', 'Outline every edge', () => this.edges, (v) => { this.edges = v; this.applyLook(); }),
        check('dark', 'Dark paper', () => this.dark, (v) => { this.dark = v; this.applyLook(); })),
      group('Sidelights and windows',
        check('showO', 'Show them', () => this.showOpenings, (v) => { this.showOpenings = v; }),
        check('edit', 'Edit (click picks, drag moves, Shift-click adds)', () => this.editing, (v) => { this.editing = v; if (!v) this.sel = null; }),
        el('label', {}, el('span', { textContent: 'Row' }), rowSel),
        el('div', { className: 'seg' },
          btn('level', 'Level row', () => this.level(this.sel?.r ?? this.pickRow), 'Every opening of the row at the row’s median height'),
          btn('levelTo', 'Level to picked', () => { if (this.sel) this.level(this.sel.r, this.rows[this.sel.r].at[this.sel.i][1]); }),
          btn('del', 'Delete picked', () => this.remove())),
        el('div', { className: 'seg' },
          btn('copy', 'Copy as code', () => { void navigator.clipboard?.writeText(this.code()); this.note('Copied: paste into ship/titanic/openings.ts'); }),
          btn('revert', 'Revert to built', () => { try { localStorage.removeItem(ROWS_KEY); } catch { /* */ } this.rows = this.loadRows(); this.sel = null; this.changed(); }))),
      this.noteEl,
    );
    this.rebuildRefSelect();
  }
  private rebuildRefSelect() {
    const s = this.refSelect;
    s.replaceChildren(this.el('option', { value: '-1', textContent: 'None' }), ...this.refs.map((r, i) => this.el('option', { value: String(i), textContent: `${r.name} (${r.view})` })));
    s.value = String(this.ref ? this.refs.indexOf(this.ref) : -1);
  }
  private syncPanel() {
    const b = this.buttons;
    for (const [k, e] of Object.entries(b)) {
      const on = k === `v-${this.view}` || k === `c-${this.compare}` || k === `l-${this.look}`;
      e.classList.toggle('on', on);
    }
    for (const e of Object.values(this.fields)) {
      const ee = e as unknown as { get?: () => number; getB?: () => boolean };
      if (ee.get && document.activeElement !== e) e.value = String(+ee.get().toFixed(3));
      if (ee.getB) e.checked = ee.getB();
    }
    this.fields.opacity.value = String(this.opacity);
    (this.fields as unknown as Record<string, HTMLSelectElement>).row.value = String(this.sel?.r ?? this.pickRow);
    if (this.refSelect) this.refSelect.value = String(this.ref ? this.refs.indexOf(this.ref) : -1);
  }
  private note(t: string) { this.noteEl.textContent = t; }
  private remove() {
    if (!this.sel) return;
    this.rows[this.sel.r].at.splice(this.sel.i, 1);
    this.sel = null;
    this.changed();
  }

  // ---------- Input ----------
  private listen() {
    const c = this.cv2d;
    const local = (e: MouseEvent): [number, number] => {
      const side = this.compare === 'side', W = innerWidth;
      return [side && e.clientX > W / 2 ? e.clientX - W / 2 : e.clientX, e.clientY];
    };
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const [mx, my] = local(e), [u, v] = this.plane(mx, my);
      this.span = Math.min(2000, Math.max(0.5, this.span * Math.exp(e.deltaY * 0.0015)));
      const [u2, v2] = this.plane(mx, my);
      this.cu += u - u2; this.cv += v - v2;
    }, { passive: false });
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      const [mx, my] = local(e);
      if (e.altKey && this.ref) { this.drag = { kind: 'ref', x: e.clientX, y: e.clientY, cu: 0, cv: 0, u0: this.ref.u0, v0: this.ref.v0 }; return; }
      if (this.editing && e.button === 0) {
        const hit = this.nearestOpening(mx, my);
        if (e.shiftKey && (this.view === 'starboard' || this.view === 'port')) {
          const r = this.sel?.r ?? this.pickRow, [u, v] = this.plane(mx, my), row = this.rows[r];
          const x = this.view === 'port' ? -u : u, dy = row.exact || row.name === 'B' ? v - this.host.profile.blackTopY(x) : (row.at[0]?.[1] ?? 0);
          row.at.push([Math.round(x * 100) / 100, Math.round(dy * 100) / 100]);
          this.sel = { r, i: row.at.length - 1 };
          this.changed();
          return;
        }
        if (hit) { this.sel = hit; this.pickRow = hit.r; this.drag = { kind: 'opening', x: mx, y: my, cu: 0, cv: 0, u0: 0, v0: 0 }; this.syncPanel(); return; }
        this.sel = null;
      }
      this.drag = { kind: 'pan', x: e.clientX, y: e.clientY, cu: this.cu, cv: this.cv, u0: 0, v0: 0 };
    });
    c.addEventListener('pointermove', (e) => {
      const [mx, my] = local(e);
      this.mouse = { x: e.clientX, y: e.clientY, in: true };
      const d = this.drag;
      if (!d) return;
      if (d.kind === 'pan') { this.cu = d.cu - (e.clientX - d.x) / this.k; this.cv = d.cv + (e.clientY - d.y) / this.k; }
      else if (d.kind === 'ref' && this.ref) {
        // Move the drawing under her: shift its origin pixel the other way (in image pixels, undoing turn and mirror).
        const s = this.ref.ppm / this.k, a = (this.ref.rot * Math.PI) / 180;
        const dx = e.clientX - d.x, dy = e.clientY - d.y;
        const ix = (dx * Math.cos(a) - dy * Math.sin(a)) * s, iy = (dx * Math.sin(a) + dy * Math.cos(a)) * s;
        this.ref.u0 = d.u0 - (this.ref.flip ? -ix : ix); this.ref.v0 = d.v0 - iy;
        this.syncPanel();
      } else if (d.kind === 'opening' && this.sel) {
        const [u, v] = this.plane(mx, my);
        this.place(this.sel.r, this.sel.i, u, v);
        this.relevel();
        setHullOpenings(this.rows);
      }
    });
    const up = () => {
      if (this.drag?.kind === 'opening') this.changed();
      if (this.drag?.kind === 'ref') this.saveCal();
      this.drag = null;
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('pointerleave', () => { this.mouse.in = false; });
    // Keys: taken before the game sees them.
    window.addEventListener('keydown', (e) => {
      if (!this.active) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA') && e.code !== 'Escape') { e.stopImmediatePropagation(); return; }
      e.stopImmediatePropagation();
      const views: DesignView[] = ['starboard', 'port', 'top', 'bow', 'stern'];
      const n = Number(e.key);
      if (e.code === 'Escape') { e.preventDefault(); this.close(); return; }
      if (n >= 1 && n <= 5) { this.view = views[n - 1]; this.sel = null; this.frameAll(); }
      else if (e.code === 'KeyO') this.compare = 'overlay';
      else if (e.code === 'KeyS') this.compare = 'side';
      else if (e.code === 'KeyM') this.compare = 'model';
      else if (e.code === 'KeyD') this.compare = 'drawing';
      else if (e.code === 'KeyF') this.frameAll();
      else if ((e.code === 'Delete' || e.code === 'Backspace') && this.sel) this.remove();
      else if (e.code.startsWith('Arrow') && this.sel) {
        e.preventDefault();
        const st = e.shiftKey ? 0.1 : 0.01, o = this.rows[this.sel.r].at[this.sel.i];
        const fwd = this.view === 'port' ? -1 : 1;
        if (e.code === 'ArrowLeft') o[0] -= st * fwd; else if (e.code === 'ArrowRight') o[0] += st * fwd;
        else if (e.code === 'ArrowUp') o[1] += st; else o[1] -= st;
        o[0] = Math.round(o[0] * 100) / 100; o[1] = Math.round(o[1] * 100) / 100;
        this.changed();
      } else if (e.code.startsWith('Arrow')) {
        e.preventDefault();
        const st = (e.shiftKey ? 200 : 40) / this.k;
        if (e.code === 'ArrowLeft') this.cu -= st; else if (e.code === 'ArrowRight') this.cu += st; else if (e.code === 'ArrowUp') this.cv += st; else this.cv -= st;
      }
      this.syncPanel();
    }, true);
    window.addEventListener('keyup', (e) => { if (this.active) e.stopImmediatePropagation(); }, true);
  }

  /** For scripted checks: the view as plane centre and span. */
  setView(view: DesignView, cu?: number, cv?: number, span?: number) {
    this.view = view;
    this.frameAll();
    if (cu !== undefined) this.cu = cu;
    if (cv !== undefined) this.cv = cv;
    if (span !== undefined) this.span = span;
    this.syncPanel();
  }
  /** For scripted checks: which drawing, how it is compared, and how strongly it shows. */
  setCompare(compare: Compare, ref?: string, opacity?: number) {
    this.compare = compare;
    if (ref !== undefined) this.useRef(this.refs.find((r) => r.name === ref) ?? null);
    if (opacity !== undefined) this.opacity = opacity;
    this.syncPanel();
  }
  setLook(look: DesignLook, edges = this.edges, dark = this.dark) { this.look = look; this.edges = edges; this.dark = dark; this.applyLook(); this.syncPanel(); }
  /** The drawing in use (its calibration can be changed in place). */
  get drawing() { return this.ref; }
}

const CSS = `
#designer{position:fixed;inset:0;z-index:60;pointer-events:none;font:13px system-ui,sans-serif;color:#e8e4da}
canvas.dz-canvas{position:fixed;inset:0;z-index:59;width:100%;height:100%;pointer-events:auto;cursor:crosshair;touch-action:none}
#designer .dz-panel{position:absolute;left:10px;top:10px;width:300px;max-height:calc(100% - 60px);overflow:auto;pointer-events:auto;
  background:rgba(22,24,28,.93);border:1px solid #3c4450;border-radius:8px;padding:8px 10px;box-shadow:0 4px 18px rgba(0,0,0,.4)}
#designer h2{margin:2px 0 8px;font-size:15px;display:flex;justify-content:space-between;align-items:center;gap:8px}
#designer fieldset{border:1px solid #3c4450;border-radius:6px;margin:0 0 8px;padding:6px 8px}
#designer legend{padding:0 4px;color:#b9c2cf;font-size:12px}
#designer .seg{display:flex;flex-wrap:wrap;gap:4px;margin:3px 0}
#designer button{background:#2c323b;color:#e8e4da;border:1px solid #4a5260;border-radius:4px;padding:3px 7px;font:12px system-ui,sans-serif;cursor:pointer}
#designer button:hover{background:#38404b}
#designer button.on{background:#c9a24a;color:#1a1408;border-color:#e0bd6a}
#designer label{display:flex;align-items:center;gap:6px;margin:3px 0}
#designer label>span{flex:0 0 86px;color:#b9c2cf;font-size:12px}
#designer label.ck>span{flex:1}
#designer input[type=number],#designer select{flex:1;min-width:0;background:#1b1f25;color:#e8e4da;border:1px solid #4a5260;border-radius:4px;padding:2px 4px}
#designer input[type=range]{flex:1}
#designer .hint,#designer .note{margin:4px 0 0;font-size:11px;color:#9aa4b2}
#designer .note{color:#e0bd6a}
#designer .dz-readout{position:absolute;left:50%;transform:translateX(-50%);bottom:8px;pointer-events:none;background:rgba(22,24,28,.88);
  border:1px solid #3c4450;border-radius:6px;padding:4px 10px;font:12px ui-monospace,Consolas,monospace;white-space:nowrap}
`;
