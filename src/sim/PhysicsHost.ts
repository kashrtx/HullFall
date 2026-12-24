import type RAPIER from '@dimforge/rapier3d-compat';
import type { ShipPhysics } from '../ship/ShipPhysics';
import type { WaveField } from '../world/Waves';
import type { PressureField } from './Hydrostatics';
import {
  applyState, BARRIERS, COMMAND_PATHS, readControls, resolvePath,
  type Command, type FromWorker, type ShipStateMsg, type ToWorker,
} from './ShipState';

/**
 * Sent even from inside another command: the screws are cut and made good by what listens to damage here
 * (the fittings), which the worker does not have, so repeating the outer command there would not repeat these.
 */
const NESTED: ReadonlySet<string> = new Set(['propulsion.wreck']);
const FIXED_DT = 1 / 60;
const MAX_DT = 0.25;
const MAX_STEPS_PER_FRAME = 64;
/** Main-thread fallback only: physics time allowed per frame (ms). */
const PHYSICS_BUDGET_MS = 12;

/**
 * Runs the ship physics: in a Web Worker on its own CPU core when the browser allows it, otherwise
 * on the main thread inside a per-frame budget. Either way the `phys` the rest of the app holds is
 * kept current; in worker mode it is a mirror, and its methods that change the simulation (damage
 * tools, telegraphs, weights, reset…) also run in the worker.
 */
export class PhysicsHost {
  mode: 'worker' | 'main' = 'main';
  simTime = 0;
  stepMs = 0;
  diag: ShipStateMsg['diag'];
  /** Sim time between the two latest states (interpolation; fraction of the step in main mode). */
  private prevTime = 0;
  private worker: Worker | null = null;
  private outbox: Command[] = [];
  private seq = 0;
  private resetSeq = 0;
  /** The last command whose effect no older state may undo (see BARRIERS). */
  private barrier = 0;
  /** Damage tables received while commands were still on their way: applied once they have settled. */
  private held: { cells: ShipStateMsg['cells']; openings: ShipStateMsg['flood']['openings'] } = { cells: null, openings: null };
  private latest: ShipStateMsg | null = null;
  private pendingEvents: ShipStateMsg['events'][] = [];
  private suppress = false;
  private acc = 0;
  // ---- Playback (worker mode). States arrive at uneven moments; the picture runs on a clock of its
  // own, a little behind the newest state, so motion is even at any refresh rate.
  private clock = 0;
  private arrivedAt = 0;
  /** Simulated seconds per real second, and per state, as measured. */
  private rate = 1;
  private perState = FIXED_DT;
  private askedScale = 1;
  private seenTime = 0;
  private gained = 0;
  private took = 0;
  /** Called after each new physics state is in place (the renderer takes its interpolation snapshot). */
  onState: (() => void) | null = null;
  /** Called if the worker stops with an error (the app shows it). */
  onError: ((message: string) => void) | null = null;

  constructor(
    readonly phys: ShipPhysics,
    private world: RAPIER.World,
    private waves: WaveField,
  ) {}

  /** Sea pressure at the current sim time (main-thread mode). */
  private field: PressureField = { head: (x, y, z) => this.waves.pressureHead(x, y, z, this.simTime) };

  /** Start the worker. Resolves to the mode in use (falls back to the main thread on any failure). */
  async start(prefer: 'worker' | 'main' = 'worker'): Promise<'worker' | 'main'> {
    if (prefer === 'main' || typeof Worker === 'undefined') return (this.mode = 'main');
    try {
      const w = new Worker(new URL('./physics.worker.ts', import.meta.url), { type: 'module', name: this.phys.p.name + (this.phys.p.portsOpen ? '|open' : '') });
      const ok = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 15000);
        w.onmessage = (e: MessageEvent<FromWorker>) => {
          if (e.data.type === 'ready') { clearTimeout(timer); resolve(true); }
          if (e.data.type === 'error') { console.error('physics worker:', e.data.message); clearTimeout(timer); resolve(false); }
        };
        w.onerror = (e) => { console.error('physics worker failed', e.message); clearTimeout(timer); resolve(false); };
      });
      if (!ok) { w.terminate(); return (this.mode = 'main'); }
      w.onmessage = (e: MessageEvent<FromWorker>) => {
        const m = e.data;
        if (m.type === 'error') { this.onError?.(m.message); return; }
        if (m.type !== 'state' || m.ack < this.resetSeq) return;
        this.pendingEvents.push(m.events);
        // The worker sends the damage-cell table only when it changes: if the state it came with is
        // replaced before we apply it, carry the table forward instead of losing it.
        if (!m.cells && this.latest?.cells) m.cells = this.latest.cells;
        if (!m.flood.openings && this.latest?.flood.openings) m.flood.openings = this.latest.flood.openings;
        const now = performance.now();
        const gained = m.simTime - this.seenTime, took = (now - this.arrivedAt) / 1000;
        this.seenTime = m.simTime;
        if (gained > 0) {
          this.perState += (Math.min(gained, 4) - this.perState) * 0.1;
          if (took < 0.25) { this.gained = this.gained * 0.95 + gained; this.took = this.took * 0.95 + took; }
          if (this.took > 0.05) this.rate = this.gained / this.took;
          this.arrivedAt = now;
        }
        this.latest = m;
      };
      this.worker = w;
      this.wrapCommands();
      return (this.mode = 'worker');
    } catch (err) {
      console.error('physics worker unavailable, running on the main thread', err);
      return (this.mode = 'main');
    }
  }

  /** Mirror methods that change the simulation: run them here (instant feedback) and in the worker. */
  private wrapCommands() {
    let depth = 0;
    for (const path of COMMAND_PATHS) {
      const [obj, name] = resolvePath(this.phys, path);
      const orig = obj[name] as (...a: unknown[]) => unknown;
      obj[name] = (...args: unknown[]) => {
        // Only the outermost call is sent (reset() calls flooding.reset() and so on).
        // Numbered now, not when sent: a state from before it must not be applied in the meantime.
        if ((depth === 0 || NESTED.has(path)) && !this.suppress) {
          this.outbox.push({ path, args: structuredClone(args) });
          this.seq++;
          if (path === 'reset') {
            // Do not replay the previous voyage's blasts, tears or damage on a reused hull.
            this.resetSeq = this.seq;
            this.pendingEvents.length = 0;
            this.latest = null;
            this.held.cells = this.held.openings = null;
          }
          if (BARRIERS.has(path)) this.barrier = this.seq;
        }
        const pieces = this.phys.breaks.length;
        depth++;
        try { return orig.apply(obj, args); } finally {
          depth--;
          // Cut or blown apart here: the pieces must match before another state is shown.
          if (depth === 0 && !this.suppress && this.phys.breaks.length !== pieces) this.barrier = this.seq;
        }
      };
    }
  }

  /**
   * Once per rendered frame. Worker mode: take the newest state, send this frame's commands and
   * controls. Main mode: step the physics within the frame budget. Returns sim seconds advanced.
   */
  frame(frameDt: number, timeScale: number, paused: boolean, clock?: number): number {
    // Another ship keeps to the player's clock: the same waves at the same moment. (Both run at the same rate; this
    // only takes up a drift, or a pause one of them did not have.)
    if (clock !== undefined && this.mode === 'main' && Math.abs(clock - this.simTime) > 0.25) { this.simTime = this.prevTime = clock; this.acc = 0; }
    const before = this.simTime;
    if (this.worker) {
      if (timeScale !== this.askedScale) {
        this.askedScale = timeScale; this.rate = timeScale; this.gained = this.took = 0;
        this.perState = Math.max(FIXED_DT, timeScale / 60);
      }
      this.receive();
      this.advanceClock(frameDt);
      const cmds = this.outbox.splice(0);
      const msg: ToWorker = {
        cmds, seq: this.seq,
        controls: readControls(this.phys, timeScale, paused, this.waves.state, this.waves.origin, clock),
      };
      this.worker.postMessage(msg);
    } else if (!paused) {
      const stepDt = Math.min(MAX_DT, FIXED_DT * Math.max(1, timeScale / 4));
      this.world.timestep = stepDt;
      this.acc += frameDt * timeScale;
      let steps = 0;
      const t0 = performance.now();
      while (this.acc >= stepDt && steps < MAX_STEPS_PER_FRAME && performance.now() - t0 < PHYSICS_BUDGET_MS) {
        this.phys.preStep(stepDt, this.field, this.simTime);
        this.world.step(this.phys.events);
        this.phys.postStep(stepDt, this.simTime);
        this.prevTime = this.simTime;
        this.simTime += stepDt;
        this.acc -= stepDt;
        steps++;
        this.onState?.();
      }
      if (this.acc >= stepDt) this.acc = 0; // over budget: drop the backlog rather than spiral
      if (steps) this.stepMs = this.stepMs * 0.9 + ((performance.now() - t0) / steps) * 0.1;
    }
    return this.simTime - before;
  }

  private receive() {
    // Events first: they happened whatever state we end up showing.
    for (const ev of this.pendingEvents.splice(0)) {
      for (const v of ev.visuals) for (const f of this.phys.damage.onVisual) f(v);
      for (const im of ev.impacts) for (const f of this.phys.onSeabedImpact) f(im.pos, im.energy);
      const ob = this.phys.obstacles;
      for (const b of ev.blasts) for (const f of ob.onBlast) f(b.pos, b.kg, b.id);
      for (const b of ev.ice) for (const f of ob.onIce) f(b.pos, b.energy, b.slide, b.deck);
      for (const b of ev.shatters) for (const f of ob.onShatter) f(b.pos, b.size);
      for (const t of ev.tears) {
        const p = this.phys.pulls.find((q) => q.id === t.id);
        this.phys.pulls = this.phys.pulls.filter((q) => q.id !== t.id);
        if (p) this.phys.onPullTear?.(p, t.pos);
      }
    }
    const m = this.latest;
    if (!m) return;
    // A state from before our latest commands would undo them for a frame: wait for the next one.
    // (Never forced through: a stale pose would also undo a floating-origin shift and repeat it.)
    if (m.ack < this.barrier) return;
    this.latest = null;
    // Damage commands still on their way (the slicer or the ice spur sends some every frame): the ship
    // keeps moving, and the damage tables wait until the worker has caught up.
    const settled = m.ack >= this.seq;
    if (settled) {
      m.cells ??= this.held.cells;
      m.flood.openings ??= this.held.openings;
      this.held.cells = this.held.openings = null;
    } else {
      this.held.cells = m.cells ?? this.held.cells;
      this.held.openings = m.flood.openings ?? this.held.openings;
    }
    this.suppress = true;
    try { applyState(this.phys, m, settled); } finally { this.suppress = false; }
    this.simTime = m.simTime;
    this.stepMs = m.stepMs;
    this.diag = m.diag;
    this.onState?.();
  }

  /** Run the playback clock: one and a half states behind where the simulation is now, never backward. */
  private advanceClock(dt: number) {
    const behind = 1.5 * this.perState;
    const now = this.simTime + Math.min((performance.now() - this.arrivedAt) / 1000, 0.1) * this.rate;
    let c = this.clock + dt * this.rate;
    const err = now - behind - c;
    c = Math.abs(err) > 4 * behind + 0.05 ? now - behind : c + err * Math.min(1, dt * 5);
    this.clock = Math.min(this.simTime, Math.max(this.clock, c));
  }

  /** Sim time to draw: the ship, the sea surface and the effects all follow it. */
  renderTime(): number {
    if (this.mode === 'worker') return this.clock;
    return this.prevTime + Math.min(this.simTime - this.prevTime, this.acc);
  }
}
