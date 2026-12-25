import type * as THREE from 'three/webgpu';

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Shaders that never stall the page.
 *
 * The first time something is drawn, three.js turns its material's node graph into shader code (JavaScript, on this
 * thread) and has the GPU compile a pipeline for it. Done all at once, the loading screen's warm-up frames held the page
 * for seconds at a time (the bar, the tips, and, with the GPU busy, even the pictures and the music stood still), and
 * whatever was first seen later (a puff of smoke, a splash) froze the game for a moment.
 *
 * Installed once (`AsyncShaders`), every frame:
 *  - builds new shader code only until a small time budget is spent; what is left waits for the next frame;
 *  - compiles every pipeline asynchronously (`createRenderPipelineAsync`, on the GPU process's own threads); an object
 *    whose pipeline is not ready yet is left out of that frame, as three.js already does for compileAsync().
 * Something new appears a frame or a few late, instead of the whole game stopping for it.
 *
 * `warm()` is the loading screen's version: the same frame drawn again and again until everything in it is built and
 * compiled, with the page given a frame between passes; what is ready is not drawn again.
 */
export class AsyncShaders {
  private readonly nodes: any;
  private readonly direct: (...a: unknown[]) => void;
  private deadline = Infinity;
  /**
   * Only inside a frame drawn through `draw()` (or `warm()`). Everything else is drawn as three.js always does, built and
   * compiled on the spot: one-off renders (the sky lit into the environment map, a cube camera) are not drawn again next
   * frame, so what they left out would stay missing. (Left out of the sky's relight, the ship went dark.)
   */
  private active = false;
  private skipped = 0;
  private seen = 0;
  /** While warming: render objects already set up, not drawn again. */
  private done: WeakSet<object> | null = null;
  private pending: Promise<unknown>[] | null = null;
  readonly ok: boolean;

  /**
   * @param scene the game's scene: only what is in it may wait. Full-screen passes (post-processing, the upscaler) and
   *   other scenes are always built on the spot: one left out because the budget was spent by the time it came up
   *   (they come last in a frame) left its picture black, and with the game paused nothing ever drew it again.
   */
  constructor(renderer: THREE.WebGPURenderer, private scene: THREE.Scene, private budget = 4) {
    const r = renderer as any;
    this.nodes = r._nodes;
    const pipelines = r._pipelines;
    this.ok = !!(this.nodes?.nodeBuilderCache && pipelines?.getForRender && typeof r._renderObjectDirect === 'function' && r.backend?.isWebGPUBackend);
    this.direct = r._renderObjectDirect;
    if (!this.ok) return;
    // Track first draws so menu transitions can wait for compilation. Something already on screen whose shader has to change (a new environment map,
    // say) is rebuilt on the spot as before: left out until its new pipeline was ready, whole scenes went black.
    const sink: Promise<unknown>[] = [];
    const update = pipelines.updateForRender.bind(pipelines);
    pipelines.updateForRender = (ro: unknown) => {
      if (!this.active || !this.fresh) return update(ro);
      const list = this.pending ?? sink;
      const pipeline = pipelines.getForRender(ro, list);
      if (!this.pending && sink.length) {
        this.compiling++;
        void Promise.allSettled(sink.splice(0)).then(() => { this.compiling--; });
      }
      return pipeline;
    };
    const self = this;
    // (An own property: the renderer reads `this._renderObjectDirect` at the start of every render.)
    r._renderObjectDirect = function (this: any, object: any, material: any, scene: any, camera: any, lightsNode: any, group: any, clippingContext: any, passId: any) {
      if (!self.active || scene !== self.scene) return self.direct.call(this, object, material, scene, camera, lightsNode, group, clippingContext, passId);
      self.seen++;
      const ro = this._objects.get(object, material, scene, camera, lightsNode, this._currentRenderContext, clippingContext, passId);
      if (self.done?.has(ro)) return;
      // Never drawn before: it may wait for the budget and for its pipeline. Drawn before: never left out.
      const fresh = pipelines.get(ro).pipeline === undefined;
      if (fresh && performance.now() > self.deadline && !self.built(ro)) { self.skipped++; return; }
      self.done?.add(ro);
      self.fresh = fresh;
      try { return self.direct.call(this, object, material, scene, camera, lightsNode, group, clippingContext, passId); } finally { self.fresh = false; }
    };
  }
  /** The object being drawn now has never been drawn before. */
  private fresh = false;

  private built(ro: unknown) {
    const n = this.nodes;
    return n.get(ro).nodeBuilderState !== undefined || n.nodeBuilderCache.has(n.getForRenderCacheKey(ro));
  }

  private compiling = 0;
  get complete() { return !this.skipped && !this.compiling; }

  /** Draw a frame (every pass of it), building new shader code only within the budget and compiling off this thread. */
  draw(frame: () => void): void {
    this.skipped = 0;
    if (!this.ok) { frame(); return; }
    this.deadline = performance.now() + this.budget;
    this.active = true;
    try { frame(); } finally { this.active = false; this.deadline = Infinity; }
  }

  /**
   * Draw `draw` (one full frame: every pass) over and over until everything in it is built and every pipeline compiled,
   * the page getting a frame between passes. For the loading screen.
   * @param budget milliseconds of shader building per pass
   * @param onPass progress: the share of objects already built in the last pass
   */
  async warm(draw: () => void, budget = 16, onPass?: (built: number) => void): Promise<void> {
    if (!this.ok) { draw(); return; }
    const pending: Promise<unknown>[] = [];
    this.pending = pending;
    this.done = new WeakSet();
    try {
      for (let pass = 0; pass < 500; pass++) {
        this.skipped = 0; this.seen = 0;
        this.deadline = performance.now() + budget;
        this.active = true;
        try { draw(); } finally { this.active = false; }
        onPass?.(this.seen ? 1 - this.skipped / this.seen : 1);
        await nextFrame();
        if (!this.skipped) break;
      }
      // (Pipelines still compiling, on other threads: the page carries on meanwhile.)
      await Promise.all(pending);
    } finally {
      this.pending = null;
      this.done = null;
      this.deadline = Infinity;
    }
  }
}

/** Resolves after the page has drawn a frame (or soon, if it is in the background and draws none). */
export const nextFrame = () => new Promise<void>((done) => {
  const t = setTimeout(done, 50);
  requestAnimationFrame(() => setTimeout(() => { clearTimeout(t); done(); }));
});
