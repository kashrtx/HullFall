/**
 * Dynamic resolution: keeps the frame rate at its target by scaling the render resolution.
 *
 * The renderer is fill-rate bound (the ocean, hull and post-processing shaders run per pixel), so the
 * pixel count is the lever that works on every GPU. The controller only ever measures frame times, so
 * it works the same on WebGPU and the WebGL2 fallback:
 *  - two consecutive one-second windows below 90 % of the target → step down 10 %;
 *  - the target held for `probeDelay` seconds → step back up 5 %. If that step brings a drop within
 *    a few seconds, the next probe waits twice as long (up to a minute), so it does not hunt.
 * Frames longer than 0.25 s (tab switches, shader compiles, loading) are ignored.
 *
 * A 50 Hz screen and a GPU that has only ever managed 50 look the same from frame times, so when the rate is
 * steady but short of the target a step down is tried: if it runs faster the GPU is the limit (and the target
 * is the goal), if not the screen or CPU is, and the resolution is put back.
 */
export class AdaptiveResolution {
  enabled = true;
  target = 60;
  readonly minScale: number;
  readonly maxScale = 1;
  scale = 1;

  private winTime = 0;
  private winFrames = 0;
  private lowWindows = 0;
  private goodTime = 0;
  private probeDelay = 4;
  private sinceRaise = Infinity;
  private peak = 0;
  /** A step down being tried: from what scale and rate, and for how many windows. */
  private trial: { scale: number; fps: number; n: number } | null = null;
  /** A lower resolution has been seen to run faster. */
  private gpuBound = false;
  private steadyShort = 0;
  private trialIn = 0;
  private trialDelay = 30;

  constructor(opts: { minScale?: number; target?: number } = {}) {
    this.minScale = opts.minScale ?? 0.6;
    if (opts.target) this.target = opts.target;
  }

  /** Forget the measurements (after a settings change or a resize). Keeps the current scale. */
  reset(): void {
    this.winTime = 0; this.winFrames = 0; this.lowWindows = 0; this.goodTime = 0;
    this.trial = null; this.steadyShort = 0;
  }

  /** Call once per rendered frame with its duration (s). Returns true when the scale changed. */
  update(dt: number): boolean {
    if (!this.enabled) {
      if (this.scale !== 1) { this.scale = 1; return true; }
      return false;
    }
    if (dt > 0.25 || dt <= 0) { this.reset(); return false; }
    this.winTime += dt; this.winFrames++;
    this.sinceRaise += dt;
    if (this.winTime < 1) return false;

    const fps = this.winFrames / this.winTime;
    this.winTime = 0; this.winFrames = 0;
    this.peak = Math.max(this.peak * 0.995, fps);
    if (this.trial) {
      if (++this.trial.n < 2) return false;   // (a window to settle)
      const was = this.trial;
      this.trial = null;
      this.gpuBound = fps > was.fps * 1.04;
      if (this.gpuBound) { this.trialDelay = 30; return false; }
      this.trialIn = this.trialDelay;
      this.trialDelay = Math.min(480, this.trialDelay * 2);
      this.peak = Math.max(fps, was.fps);
      this.scale = was.scale;
      return true;
    }
    this.trialIn--;
    // Never aim above what the display can show.
    const goal = this.gpuBound ? this.target : Math.min(this.target, this.peak * 0.97);
    const stepDown = () => {
      this.trial = { scale: this.scale, fps, n: 0 };
      this.scale = Math.max(this.minScale, round(this.scale - 0.1));
      return true;
    };
    if (!this.gpuBound && fps >= goal * 0.9 && fps < this.target * 0.9 && this.scale > this.minScale && this.trialIn <= 0) {
      if (++this.steadyShort >= 2) { this.steadyShort = 0; this.goodTime = 0; return stepDown(); }
      return false;
    }
    this.steadyShort = 0;

    if (fps < goal * 0.9) {
      this.goodTime = 0;
      if (++this.lowWindows < 2 || this.scale <= this.minScale) return false;
      this.lowWindows = 0;
      if (this.gpuBound) return stepDown();
      // A drop soon after a raise: that level was too much, wait longer before trying it again.
      if (this.sinceRaise < 6) this.probeDelay = Math.min(60, this.probeDelay * 2);
      this.scale = Math.max(this.minScale, round(this.scale - 0.1));
      return true;
    }
    this.lowWindows = 0;
    if (fps >= goal * 0.98 && this.scale < this.maxScale) {
      this.goodTime += 1;
      if (this.goodTime >= this.probeDelay) {
        this.goodTime = 0;
        this.sinceRaise = 0;
        this.scale = Math.min(this.maxScale, round(this.scale + 0.05));
        return true;
      }
    } else if (this.scale >= this.maxScale) {
      this.goodTime = 0;
      this.probeDelay = 4;
    }
    return false;
  }
}

const round = (x: number) => Math.round(x * 100) / 100;
