import { describe, it, expect } from 'vitest';
import { AdaptiveResolution } from './AdaptiveResolution';

/** Feed `seconds` of frames at a steady `fps`; returns the scale after. */
function run(a: AdaptiveResolution, fps: number, seconds: number): number {
  const n = Math.round(fps * seconds);
  for (let i = 0; i < n; i++) a.update(1 / fps);
  return a.scale;
}

describe('AdaptiveResolution', () => {
  it('holds full resolution when the target is met', () => {
    const a = new AdaptiveResolution({ target: 60 });
    expect(run(a, 60, 30)).toBe(1);
    expect(run(a, 144, 30)).toBe(1);
  });

  it('steps down when the frame rate stays below target, never under the floor', () => {
    const a = new AdaptiveResolution({ target: 60, minScale: 0.6 });
    run(a, 120, 3); // the display can do 120
    expect(run(a, 40, 3)).toBeLessThan(1);
    expect(run(a, 20, 60)).toBe(0.6);
  });

  it('ignores a single slow second and long hitches', () => {
    const a = new AdaptiveResolution({ target: 60 });
    run(a, 60, 3);
    run(a, 45, 1);
    run(a, 60, 1);
    a.update(2); // tab was hidden
    expect(a.scale).toBe(1);
  });

  it('recovers when the load goes away', () => {
    const a = new AdaptiveResolution({ target: 60 });
    run(a, 120, 3);
    run(a, 30, 10);
    const low = a.scale;
    expect(low).toBeLessThan(1);
    expect(run(a, 120, 120)).toBe(1);
  });

  it('does not chase a target above the display refresh rate', () => {
    const a = new AdaptiveResolution({ target: 60 });
    expect(run(a, 50, 30)).toBe(1); // a 50 Hz screen
  });

  it('finds a GPU that was too slow from the start', () => {
    const a = new AdaptiveResolution({ target: 60 });
    // Frame time going with the pixels: 40 fps at full resolution.
    for (let t = 0; t < 30;) { const dt = (a.scale * a.scale) / 40; a.update(dt); t += dt; }
    expect(a.scale).toBeLessThanOrEqual(0.85);
    expect(a.scale).toBeGreaterThanOrEqual(0.6);
  });

  it('stops where the screen, not the GPU, becomes the limit', () => {
    const a = new AdaptiveResolution({ target: 120 });
    for (let t = 0; t < 40;) { const dt = Math.max(1 / 75, (a.scale * a.scale) / 60); a.update(dt); t += dt; }
    expect(a.scale).toBeGreaterThan(0.6);
  });

  it('returns to full resolution when disabled', () => {
    const a = new AdaptiveResolution({ target: 60 });
    run(a, 120, 3); run(a, 30, 10);
    a.enabled = false;
    expect(a.update(1 / 60)).toBe(true);
    expect(a.scale).toBe(1);
  });
});
