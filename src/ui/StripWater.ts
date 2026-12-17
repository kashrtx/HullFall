import { clamp, type Vec3 } from '../core/math';
import type { CompartmentGeom } from '../sim/Compartments';
import type { Inlet } from '../sim/FloodFlows';

/** What the diagram needs of an opening (Flooding's). */
export interface Hole { kind: string; compartment: number; pos: Vec3; area: number; open: boolean }
interface Mark { tank: number; x: number; y: number; area: number; port: boolean }
/** Holes nearer than this in the picture (px) are one mark; heights a box's scale is tabled at. */
const ONE_MARK = 6, SCALE = 48;

/** Gravity in the picture (px/s²), a column's width (px), the solver's step (s), most drops and bubbles at once. */
const G_PX = 700, COLUMN = 3.5, STEP = 1 / 120, DROPS = 380;
/** What a drop is. */
const FALLING = 0, SPLASH = 1, BUBBLE = 2;

interface Tank {
  x: number; w: number; n: number; dx: number;
  d: Float32Array; q: Float32Array; foam: Float32Array; out: Float32Array; inn: Float32Array;
  /** Slope of "level" in the picture, and whether down is up (she has turned over). */
  s: number; flip: boolean;
  /** The depth it holds on average (px; −1 not laid yet). */
  depth: number;
}

/**
 * The compartment diagram's water, really moving: in each box, columns of water that run to the low end as she
 * trims and surge back (shallow water in the picture's own plane), poured in where the damage is, spilling over
 * the bulkhead's line into the next, with splashes and bubbles. How much is in each box is always the flooding's.
 *
 * Every hole is marked where it is along and up the box (filled: starboard, the side the picture is seen from; a
 * ring: port), bright while the sea pours through it. Up is by share of the space under it, as the water's level
 * in a box is, so a mark is under the picture's water when the hole is under the real water.
 */
export class StripWater {
  readonly canvas = document.createElement('canvas');
  private readonly g = this.canvas.getContext('2d')!;
  private tanks: Tank[] = [];
  private w = 0;
  private h = 0;
  private dpr = 0;
  private acc = 0;
  private clock = 0;
  private wasWet = false;
  private readonly owed: number[] = [];
  private n = 0;
  private readonly px = new Float32Array(DROPS);
  private readonly py = new Float32Array(DROPS);
  private readonly vx = new Float32Array(DROPS);
  private readonly vy = new Float32Array(DROPS);
  private readonly life = new Float32Array(DROPS);
  private readonly tank = new Int16Array(DROPS);
  private readonly kind = new Uint8Array(DROPS);
  private fill: CanvasGradient | null = null;
  private marks: Mark[] = [];
  private marksKey = '';
  private marksIn = 0;
  private readonly scales: { floor: number; top: number; share: Float32Array }[];
  private pouring: readonly Inlet[] = [];

  constructor(private readonly row: HTMLElement, private readonly cells: readonly HTMLElement[], private readonly comps: readonly CompartmentGeom[]) {
    this.canvas.className = 'water';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.scales = comps.map((c) => {
      const R = c.rows;
      let floor = Infinity, top = -Infinity;
      for (let o = 0; o < R.length; o += 7) { floor = Math.min(floor, R[o + 1] - R[o + 3] / 2); top = Math.max(top, R[o + 1] + R[o + 3] / 2); }
      const share = new Float32Array(SCALE + 1);
      for (let o = 0; o < R.length; o += 7) {
        const v = (R[o + 2] * R[o + 5]) / c.capacity, low = R[o + 1] - R[o + 3] / 2;
        for (let k = 0; k <= SCALE; k++) share[k] += v * clamp((floor + ((top - floor) * k) / SCALE - low) / R[o + 3], 0, 1);
      }
      return { floor, top, share };
    });
  }

  /** How high in the picture a height in her is (0…1 of the box). */
  private upBox(c: number, y: number): number {
    const s = this.scales[c], f = clamp((y - s.floor) / (s.top - s.floor), 0, 1) * SCALE, k = Math.min(SCALE - 1, Math.floor(f));
    return clamp(s.share[k] + (s.share[k + 1] - s.share[k]) * (f - k), 0, 1);
  }

  private markHoles(holes: readonly Hole[], H: number): boolean {
    const marks: Mark[] = [];
    for (const o of holes) {
      if (o.kind !== 'breach' || !o.open || o.area <= 0) continue;
      const tank = o.compartment, T = this.tanks[tank];
      if (!T) continue;
      const x = this.along(T, tank, o.pos.x), y = clamp(this.upBox(tank, o.pos.y) * H, 2.5, H - 2.5), port = o.pos.z < -1;
      const m = marks.find((q) => q.tank === tank && q.port === port && Math.abs(q.x - x) + Math.abs(q.y - y) < ONE_MARK);
      if (!m) { marks.push({ tank, x, y, area: o.area, port }); continue; }
      const a = o.area / (m.area + o.area);
      m.x += (x - m.x) * a; m.y += (y - m.y) * a; m.area += o.area;
    }
    const key = marks.map((m) => `${m.tank},${m.x.toFixed(0)},${m.y.toFixed(0)},${m.area.toPrecision(2)},${m.port}`).join('|');
    if (key === this.marksKey) return false;
    this.marksKey = key;
    this.marks = marks;
    return true;
  }

  attach(on: boolean) {
    if (on) this.row.appendChild(this.canvas); else this.canvas.remove();
    this.w = 0;
    this.tanks = [];
    this.n = 0;
  }

  private layout(): boolean {
    const w = this.row.clientWidth, h = this.row.clientHeight, dpr = Math.min(2, window.devicePixelRatio || 1);
    if (!w || !h) return false;
    if (w === this.w && h === this.h && dpr === this.dpr) return true;
    this.w = w; this.h = h; this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr);
    this.fill = this.g.createLinearGradient(0, 0, 0, h * dpr);
    this.fill.addColorStop(0, '#62c4f4');
    this.fill.addColorStop(0.6, '#38a0e4');
    this.fill.addColorStop(1, '#2377c2');
    const box = this.row.getBoundingClientRect(), scale = box.width ? w / box.width : 1;
    this.tanks = this.cells.map((el) => {
      const r = el.getBoundingClientRect(), tw = Math.max(6, r.width * scale - 2), n = Math.max(8, Math.round(tw / COLUMN));
      const column = () => new Float32Array(n);
      return {
        x: (r.left - box.left) * scale + 1, w: tw, n, dx: tw / n,
        d: column(), q: column(), foam: column(), out: column(), inn: column(),
        s: 0, flip: false, depth: -1,
      };
    });
    this.n = this.owed.length = 0;
    this.marksKey = '-';
    this.marksIn = 0;
    return true;
  }

  /**
   * @param dt real seconds (0 while paused)
   * @param share how full each space is, 0…1
   * @param up world up in the frame of the piece holding it
   */
  update(dt: number, share: (c: number) => number, up: (c: number) => Vec3, inlets: readonly Inlet[], holes: readonly Hole[]) {
    if (!this.layout()) return;
    const H = this.h - 2, t = Math.min(dt, 0.05);
    let wet = this.n > 0, changed = false;
    this.pouring = inlets;
    if (--this.marksIn <= 0) { this.marksIn = 15; changed = this.markHoles(holes, H); }
    for (let c = 0; c < this.tanks.length; c++) {
      const T = this.tanks[c], v = share(c), u = up(c), want = v > 0 ? Math.max(1.2, Math.min(1, v) * H) : 0;
      T.s = clamp(u.x / Math.max(Math.abs(u.y), 0.05), -4, 4);
      T.flip = u.y < 0;
      if (T.depth < 0) { this.lay(T, want, H); T.depth = want; changed = true; }
      else if (want !== T.depth) { this.match(T, c, want, H, inlets); changed = true; }
      wet ||= want > 0;
    }
    for (let i = this.n - 1; i >= 0; i--) {
      if (!this.tanks[this.tank[i]].depth) { this.remove(i); changed = true; }
    }
    if (t > 0 && wet) {
      this.clock += t;
      this.pour(t, inlets, H);
      for (this.acc += t; this.acc >= STEP; this.acc -= STEP) for (const T of this.tanks) if (T.depth > 0) flow(T, STEP, H);
      this.fly(t, H);
      changed = true;
    }
    if (changed || wet !== this.wasWet) this.draw(H);
    this.wasWet = wet;
  }

  /** Lay it level at the slope it has. */
  private lay(T: Tank, want: number, H: number) {
    T.q.fill(0);
    if (!want) { T.foam.fill(0); T.d.fill(0); return; }
    let lo = -Math.abs(T.s) * T.w - 1, hi = H + Math.abs(T.s) * T.w + 1;
    for (let it = 0; it < 26; it++) {
      const L = (lo + hi) / 2;
      let sum = 0;
      for (let i = 0; i < T.n; i++) sum += T.d[i] = clamp(L - T.s * (i + 0.5) * T.dx, 0, H);
      if (sum > want * T.n) hi = L; else lo = L;
    }
  }

  /** Put the box's amount right: what is new comes in where it really comes in. */
  private match(T: Tank, c: number, want: number, H: number, inlets: readonly Inlet[]) {
    const d = T.d;
    let sum = 0;
    for (const v of d) sum += v;
    let more = want * T.n - sum;
    T.depth = want;
    if (!want || Math.abs(more) > 0.3 * H * T.n) { this.lay(T, want, H); return; }
    if (more < 0) {
      const k = (want * T.n) / Math.max(sum, 1e-6);
      for (let i = 0; i < T.n; i++) d[i] *= k;
      return;
    }
    let q = 0;
    for (const o of inlets) if (o.into === c) q += o.q;
    if (q > 0) {
      const all = more, spread = [0.1, 0.22, 0.36, 0.22, 0.1];
      for (const o of inlets) {
        if (o.into !== c) continue;
        const at = Math.floor(this.along(T, c, o.landX) / T.dx);
        for (let k = 0; k < spread.length; k++) {
          const i = clamp(at + k - 2, 0, T.n - 1), add = Math.min(H - d[i], ((all * o.q) / q) * spread[k]);
          d[i] += add; more -= add;
        }
      }
    }
    if (more <= 1e-4) return;
    let free = 0;
    for (const v of d) free += H - v;
    const k = free > 0 ? Math.min(1, more / free) : 0;
    for (let i = 0; i < T.n; i++) d[i] += (H - d[i]) * k;
  }

  private along(T: Tank, c: number, x: number) {
    const g = this.comps[c];
    return clamp((x - g.xAft) / (g.xFwd - g.xAft), 0.04, 0.96) * T.w;
  }

  private spawn(tank: number, kind: number, x: number, y: number, vx: number, vy: number, life: number) {
    if (this.n >= DROPS) return;
    const i = this.n++;
    this.tank[i] = tank; this.kind[i] = kind; this.life[i] = life;
    this.px[i] = x; this.py[i] = y; this.vx[i] = vx; this.vy[i] = vy;
  }

  private remove(i: number) {
    const j = --this.n;
    if (i === j) return;
    this.tank[i] = this.tank[j]; this.kind[i] = this.kind[j]; this.life[i] = this.life[j];
    this.px[i] = this.px[j]; this.py[i] = this.py[j]; this.vx[i] = this.vx[j]; this.vy[i] = this.vy[j];
  }

  private pour(dt: number, inlets: readonly Inlet[], H: number) {
    for (let k = 0; k < inlets.length; k++) {
      const o = inlets[k], T = this.tanks[o.into];
      if (!T) continue;
      let owe = (this.owed[k] ?? Math.random()) + Math.min(75, 5 + 16 * Math.sqrt(o.q)) * dt;
      const through = o.kind === 'weir' || o.kind === 'door';
      const x = through ? (o.nx > 0 ? 1 : T.w - 1) : this.along(T, o.into, o.x);
      const level = clamp(this.upBox(o.into, o.y), 0.04, 0.96) * H;
      const y = T.flip ? H - level : level;
      const submerged = y < T.d[clamp(Math.floor(x / T.dx), 0, T.n - 1)];
      for (; owe >= 1; owe--) {
        if (submerged) {
          this.spawn(o.into, BUBBLE, x, y, o.nx * 8, 8, 1.6);
          continue;
        }
        const speed = 12 + 5 * Math.min(8, o.speed), side = o.nx || Math.random() - 0.5;
        this.spawn(o.into, FALLING, x + (Math.random() - 0.5) * 2, y + (Math.random() - 0.5) * 1.5,
          side * speed * (0.6 + 0.5 * Math.random()), o.ny > 0 ? speed * 2.2 : Math.random() * 12, 2);
      }
      this.owed[k] = owe;
    }
  }

  private fly(dt: number, H: number) {
    for (let i = this.n - 1; i >= 0; i--) {
      const into = this.tank[i], T = this.tanks[into], bubble = this.kind[i] === BUBBLE;
      this.life[i] -= dt;
      if (bubble) this.vy[i] += (38 - this.vy[i]) * Math.min(1, 5 * dt);
      else this.vy[i] -= G_PX * dt;
      this.px[i] += (this.vx[i] + (bubble ? Math.sin(this.clock * 13 + i) * 7 : -T.s * 20)) * dt;
      this.py[i] += this.vy[i] * dt;
      if (this.px[i] < 0 || this.px[i] > T.w) { this.vx[i] *= -0.3; this.px[i] = clamp(this.px[i], 0, T.w); }
      const c = clamp(Math.floor(this.px[i] / T.dx), 0, T.n - 1), surface = T.d[c];
      let gone = this.life[i] <= 0 || this.py[i] > H + 12;
      if (bubble) {
        if (this.py[i] >= surface) { gone = true; T.foam[c] = Math.min(1, T.foam[c] + 0.15); }
      } else if (this.vy[i] < 0 && this.py[i] <= Math.max(surface, 0.5)) {
        gone = true;
        if (this.kind[i] === FALLING) {
          // It lands: shoves the water aside, throws up a drop, takes air down with it.
          const push = Math.min(260, -this.vy[i]) * 0.9, x = this.px[i];
          if (c < T.n - 1) T.q[c] += push;
          if (c > 0) T.q[c - 1] -= push;
          T.foam[c] = Math.min(1, T.foam[c] + 0.5);
          this.remove(i);
          if (Math.random() < 0.5) this.spawn(into, SPLASH, x, surface + 1, (Math.random() - 0.5) * 70, 30 + Math.random() * 70, 0.6);
          if (surface > 7 && Math.random() < 0.35) this.spawn(into, BUBBLE, x, surface * (0.2 + 0.6 * Math.random()), 0, -10, 1.6);
          continue;
        }
      }
      if (gone) this.remove(i);
    }
    const fade = Math.exp(-1.6 * dt);
    for (const T of this.tanks) for (let i = 0; i < T.n; i++) T.foam[i] *= fade;
  }

  private draw(H: number) {
    const g = this.g, base = H + 1, body = new Path2D(), edge = new Path2D(), foam = new Path2D(), drops = new Path2D(), air = new Path2D();
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, this.w, this.h);
    for (let k = 0; k < this.tanks.length; k++) {
      const T = this.tanks[k];
      if (T.depth <= 0) continue;
      const sign = T.flip ? 1 : -1, floor = T.flip ? 1 : base, full = T.depth > H - 0.5;
      body.moveTo(T.x, floor);
      for (let i = 0; i <= T.n; i++) {
        const a = T.d[Math.max(0, i - 1)], b = T.d[Math.min(T.n - 1, i)], mid = (a + b) / 2;
        const ripple = full ? 0 : Math.min(0.8, mid / 6) * Math.sin(i * 0.9 - this.clock * 5 + k);
        const x = T.x + i * T.dx, y = floor + sign * clamp(mid + ripple, 0, H);
        body.lineTo(x, y);
        if (full) continue;
        if (i) edge.lineTo(x, y); else edge.moveTo(x, y);
        if (i < T.n && T.foam[i] > 0.12) {
          const r = 0.7 + 1.5 * T.foam[i], fx = x + T.dx / 2;
          foam.moveTo(fx + r, y);
          foam.arc(fx, y, r, 0, 2 * Math.PI);
        }
      }
      body.lineTo(T.x + T.w, floor);
      body.closePath();
    }
    for (let i = 0; i < this.n; i++) {
      const T = this.tanks[this.tank[i]], x = T.x + this.px[i], down = T.flip ? -1 : 1, y = T.flip ? 1 + this.py[i] : base - this.py[i];
      if (this.kind[i] === BUBBLE) { air.moveTo(x + 1.4, y); air.arc(x, y, 1.4, 0, 2 * Math.PI); continue; }
      drops.moveTo(x, y);
      drops.lineTo(clamp(x - this.vx[i] * 0.016, T.x, T.x + T.w), y + down * this.vy[i] * 0.016 - 0.6);
    }
    g.fillStyle = this.fill!;
    g.fill(body);
    g.lineCap = 'round';
    g.lineWidth = 1.2;
    g.strokeStyle = 'rgba(200,236,255,.95)';
    g.stroke(edge);
    g.fillStyle = 'rgba(240,250,255,.6)';
    g.fill(foam);
    g.lineWidth = 1.7;
    g.strokeStyle = 'rgba(150,218,255,.95)';
    g.stroke(drops);
    g.lineWidth = 0.7;
    g.strokeStyle = 'rgba(220,245,255,.6)';
    g.stroke(air);

    // Her wounds: a torn mark, filled on the near (starboard) side, a ring on the far.
    for (const m of this.marks) {
      const T = this.tanks[m.tank], cx = T.x + m.x, cy = T.flip ? 1 + m.y : base - m.y, r = Math.min(5.5, 2.3 + 0.8 * Math.sqrt(m.area));
      let open = false;
      for (const o of this.pouring) if (o.into === m.tank && o.kind === 'sea' && Math.abs(this.along(T, m.tank, o.x) - m.x) < 3 * ONE_MARK) { open = true; break; }
      g.beginPath();
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * 2 * Math.PI, e = i & 1 ? r * 0.5 : r * (1 + 0.25 * Math.sin(i * 2.1 + m.x));
        if (i) g.lineTo(cx + Math.cos(a) * e, cy + Math.sin(a) * e); else g.moveTo(cx + e, cy);
      }
      g.closePath();
      g.lineWidth = 1.3;
      g.strokeStyle = open ? '#ffd34d' : '#ff8a5c';
      if (!m.port) { g.fillStyle = open ? '#ff3b2f' : '#8c2a1e'; g.fill(); }
      g.stroke();
    }
  }
}

function flow(T: Tank, dt: number, H: number) {
  const { d, q, out, inn, n, dx, s } = T, keep = Math.exp(-0.9 * dt);
  out.fill(0); inn.fill(0);
  for (let i = 0; i + 1 < n; i++) {
    const head = d[i] - d[i + 1] - s * dx, deep = head > 0 ? d[i] : d[i + 1];
    const top = deep * Math.min(dx / dt, 2 * Math.sqrt(G_PX * deep) + 6);
    const v = clamp(q[i] * keep + (dt * G_PX * deep * head) / dx, -top, top);
    q[i] = v;
    const m = (v * dt) / dx;
    if (m > 0) { out[i] += m; inn[i + 1] += m; } else { out[i + 1] -= m; inn[i] -= m; }
  }
  for (let i = 0; i < n; i++) {
    const room = H - d[i];
    out[i] = out[i] > d[i] ? d[i] / out[i] : 1;
    inn[i] = inn[i] > room ? Math.max(0, room) / inn[i] : 1;
  }
  for (let i = 0; i + 1 < n; i++) {
    let v = q[i];
    v *= v > 0 ? Math.min(out[i], inn[i + 1]) : Math.min(out[i + 1], inn[i]);
    q[i] = v;
    d[i] -= (v * dt) / dx;
    d[i + 1] += (v * dt) / dx;
  }
}
