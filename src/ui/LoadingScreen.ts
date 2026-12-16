import { keyFor } from './Settings';

/**
 * Pictures of what is to come, a ship's wheel that turns, and the truth about how far it has got. The screen shown while the ship is built and every shader compiled, so that nothing has to stop for it later: pictures
 * (in index.html, so they are up before any script has loaded), how far it has got, and a tip. It comes back, under the
 * same name, when a change of graphics settings needs new shaders.
 */
const TIPS = [
  () => `Press ${keyFor('camera')} to change the camera: orbit, chase, bridge, free flight and more.`,
  () => `Press ${keyFor('cutaway')} to cut her open and watch the water find its way from room to room.`,
  () => 'She was built to float with her first four compartments flooded. The iceberg opened six.',
  () => 'Scroll down past the surface: the sinking goes on under water.',
  () => 'Night too dark? Raise “Brighten night” under Sky & sea, or ask for a full moon.',
  () => 'A slow machine? Settings › Graphics has a Low preset, and the resolution follows your frame rate by itself.',
  () => `The watertight doors are yours to close: ${keyFor('wtDoors')}. Close them early.`,
  () => 'Trimmed by the bow, her screws lift clear of the water, and then she will not answer the helm.',
  () => 'At full ahead she needs about half a mile to stop. Look out early.',
];

const paint = () => new Promise<void>((done) => {
  // (A page in the background is never painted: go on regardless.)
  const t = setTimeout(done, 120);
  requestAnimationFrame(() => setTimeout(() => { clearTimeout(t); done(); }));
});

class LoadingScreen {
  private el = document.getElementById('loading')!;
  private bar = this.el?.querySelector<HTMLElement>('.bar i');
  private what = this.el?.querySelector<HTMLElement>('.what');
  private pct = this.el?.querySelector<HTMLElement>('.pct');
  private tip = this.el?.querySelector<HTMLElement>('.tip');
  private n = Math.floor(Math.random() * TIPS.length);
  private timer = 0;
  private at = 0;

  constructor() { if (this.el) this.begin(); }

  private begin() {
    const next = () => { if (this.tip) this.tip.textContent = TIPS[this.n++ % TIPS.length](); };
    next();
    clearInterval(this.timer);
    this.timer = window.setInterval(next, 6000);
  }

  /** How far (0…1) and with what; resolves once that is on the screen. */
  async step(to: number, what?: string): Promise<void> {
    this.set(to, what);
    await paint();
  }
  set(to: number, what?: string): void {
    this.at = Math.max(this.at, Math.min(1, to));
    if (this.bar) this.bar.style.transform = `scaleX(${this.at})`;
    if (this.pct) this.pct.textContent = String(Math.round(this.at * 100));
    if (what && this.what) this.what.textContent = what;
  }

  /** Browsers start sound only after a click or a key: say so until it has. */
  soundHint(on: boolean): void {
    const h = this.el?.querySelector<HTMLElement>('.sound');
    if (h) h.hidden = !on;
  }

  async show(what: string): Promise<void> {
    this.at = 0;
    this.el.classList.remove('done');
    this.el.style.display = '';
    this.begin();
    await this.step(0, what);
  }
  hide(): void {
    clearInterval(this.timer);
    this.el.classList.add('done');
    setTimeout(() => { if (this.el.classList.contains('done')) this.el.style.display = 'none'; }, 900);
  }

  fail(msg: string): void {
    clearInterval(this.timer);
    if (this.what) this.what.textContent = `Failed to start: ${msg}`;
    if (this.tip) this.tip.textContent = 'Try reloading the page. Hullfall needs a recent Chrome, Edge, Firefox or Safari with graphics acceleration switched on.';
  }
}
export const loading = new LoadingScreen();
