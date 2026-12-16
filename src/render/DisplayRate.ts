/**
 * The display's refresh rate, for a frame-rate target of "match the display". The browser draws at most once per
 * refresh (requestAnimationFrame), so that is the most frames there can be; it is never told.
 *
 * Measured from frame intervals while the page is light (the loading screen), as the shortest interval that
 * repeats (the median of the fastest few), so a slow frame here and there does not lower it. The fastest rate
 * ever measured on this machine is remembered, and a rate seen in play raises it.
 */
const KEY = 'hullfall.displayHz.v1';

let hz = 60;
try { hz = Math.max(hz, Number(localStorage.getItem(KEY)) || 0); } catch { /* storage unavailable */ }

/** Refresh rate (Hz) as far as known: 60 until measured. */
export function displayHz(): number { return hz; }

/** A rate seen in play (frames per second over a second or so): the display does at least that. */
export function sawRate(fps: number) {
  // (Well above, not a little: a short window's count jitters by a frame or two.)
  if (fps > hz * 1.1) remember(fps);
}

function remember(v: number) {
  hz = Math.round(Math.min(v, 1000));
  try { localStorage.setItem(KEY, String(hz)); } catch { /* storage unavailable */ }
}

/** Watch `seconds` of frames (call early, while the page is light). Resolves to the rate found. */
export function measureDisplay(seconds = 1.5): Promise<number> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'undefined') { resolve(hz); return; }
    const gaps: number[] = [];
    let last = -1;
    const t0 = performance.now();
    const tick = (now: number) => {
      if (last >= 0) gaps.push(now - last);
      last = now;
      if (now - t0 < seconds * 1000) { requestAnimationFrame(tick); return; }
      gaps.sort((a, b) => a - b);
      // The median of the fastest fifth: a refresh interval that keeps coming back.
      const fast = gaps.slice(0, Math.max(3, Math.floor(gaps.length / 5)));
      const gap = fast[fast.length >> 1];
      if (gaps.length >= 10 && gap > 0.5) {
        const rate = 1000 / gap;
        // (Below what is known it is the page being busy, not the display: a slower screen is found out by
        // AdaptiveResolution, which never aims above what it has seen.)
        if (rate > hz * 1.03) remember(rate);
      }
      resolve(hz);
    };
    requestAnimationFrame(tick);
  });
}
