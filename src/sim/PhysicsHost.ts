import type RAPIER from '@dimforge/rapier3d-compat';
import type { ShipPhysics } from '../ship/ShipPhysics';
import type { WaveField } from '../world/Waves';
import type { PressureField } from './Hydrostatics';
import {
  applyState, COMMAND_PATHS, readControls, resolvePath,
  type Command, type FromWorker, type ShipStateMsg, type ToWorker,
} from './ShipState';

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
  private latest: ShipStateMsg | null = null;
  private pendingEvents: ShipStateMsg['events'][] = [];
  private suppress = false;
  private applyAt = 0;
  private interval = 1000 / 60;
  private acc = 0;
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
      const w = new Worker(new URL('./physics.worker.ts', import.meta.url), { type: 'module' });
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
        if (m.type !== 'state') return;
        this.pendingEvents.push(m.events);
        // The worker sends the damage-cell table only when it changes: if the state it came with is
        // replaced before we apply it, carry the table forward instead of losing it.
        if (!m.cells && this.latest?.cells) m.cells = this.latest.cells;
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
        if (depth === 0 && !this.suppress) { this.outbox.push({ path, args: structuredClone(args) }); this.seq++; }
        depth++;
        try { return orig.apply(obj, args); } finally { depth--; }
      };
    }
  }

  /**
   * Once per rendered frame. Worker mode: take the newest state, send this frame's commands and
   * controls. Main mode: step the physics within the frame budget. Returns sim seconds advanced.
   */
  frame(frameDt: number, timeScale: number, paused: boolean): number {
    const before = this.simTime;
    if (this.worker) {
      this.receive();
      const cmds = this.outbox.splice(0);
      const msg: ToWorker = {
        cmds, seq: this.seq,
        controls: readControls(this.phys, timeScale, paused, this.waves.state, this.waves.origin),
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
    if (m.ack < this.seq) return;
    this.latest = null;
    this.suppress = true;
    try { applyState(this.phys, m); } finally { this.suppress = false; }
    this.prevTime = this.simTime;
    this.simTime = m.simTime;
    this.stepMs = m.stepMs;
    this.diag = m.diag;
    const now = performance.now();
    if (this.applyAt) this.interval = this.interval * 0.8 + Math.min(250, now - this.applyAt) * 0.2;
    this.applyAt = now;
    this.onState?.();
  }

  /** Interpolation weight between the previous and latest physics state for this frame. */
  alpha(paused: boolean): number {
    if (paused) return 1;
    if (this.mode === 'worker') return Math.min(1, (performance.now() - this.applyAt) / Math.max(1, this.interval));
    const stepDt = Math.max(1e-6, this.simTime - this.prevTime);
    return Math.min(1, this.acc / stepDt);
  }

  /** Sim time matching the interpolated ship pose (for the sea surface and effects). */
  renderTime(paused: boolean): number {
    const a = this.alpha(paused);
    return this.prevTime + (this.simTime - this.prevTime) * a;
  }
}
