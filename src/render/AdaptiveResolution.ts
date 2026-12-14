/**
 * Dynamic resolution: keeps the frame rate at its target by scaling the render resolution.
 *
 * The renderer is fill-rate bound (the ocean, hull and post-processing shaders run per pixel), so the
 * pixel count is the lever that works on every GPU. The controller only ever measures frame times, so
 * it works the same on WebGPU and the WebGL2 fallback:
 *  - two consecutive one-second windows below 90 % of the target → step down 10 %;
 *  - the target held for `probeDelay` seconds → step back up 5 %. If that step brings a drop within
 *    a few seconds, the next probe waits twice as long (up to a minute), so it does not hunt.
 * Frames longer than 0.25 s (tab switches, shader compiles, loading) are ignored, and the target is
 * capped by the display's own refresh rate, so a 50 Hz screen never looks like a slow GPU.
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

  constructor(opts: { minScale?: number; target?: number } = {}) {
    this.minScale = opts.minScale ?? 0.6;
    if (opts.target) this.target = opts.target;
  }

  /** Forget the measurements (after a settings change or a resize). Keeps the current scale. */
  reset(): void {
    this.winTime = 0; this.winFrames = 0; this.lowWindows = 0; this.goodTime = 0;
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
    // Never aim above what the display can show.
    const goal = Math.min(this.target, this.peak * 0.97);

    if (fps < goal * 0.9) {
      this.goodTime = 0;
      if (++this.lowWindows < 2 || this.scale <= this.minScale) return false;
      this.lowWindows = 0;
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
