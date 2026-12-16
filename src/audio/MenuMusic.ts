import { settings } from '../ui/Settings';
import type { AudioEngine } from './AudioEngine';

/** The track, with the sea under it (how it was made: see PLAN.md). */
const TRACK = `${import.meta.env.BASE_URL}music/the-titanic-curse.mp3`;
/** Time constants of the fades (s), how long the fade out is given, and what is left of the world under the music. */
const FADE_IN = 1.2, FADE_OUT = 0.12, OUT_FOR = 0.8, DUCK = 0.45;

/** The only screens it plays on. */
type Screen = 'loading' | 'main';

/**
 * The menu's music: streamed (five minutes decoded would hold 110 MB), faded in over the loading screen and the
 * main menu (Play, or Continue), gone within a second of leaving them, and taken up again where it left off. Not
 * over the settings opened in the game. The ship and the sea are turned down a little under it.
 *
 * Only in the window in use: a copy of the game left open behind (or reloaded there) sits at its main menu, and
 * its music was heard in the game being played.
 */
export class MenuMusic {
  private readonly score = new Audio();
  private readonly scoreGain: GainNode;
  private scoreOn = false;
  private scoreTimer = 0;
  private readonly el = new Audio();
  private readonly gain: GainNode;
  private readonly screens = new Set<Screen>();
  private on = false;
  private stopping = 0;

  constructor(private audio: AudioEngine) {
    const el = this.el, ctx = audio.ctx;
    this.score.preload = 'none';
    this.score.loop = true;
    this.score.src = import.meta.env.BASE_URL + 'music/north-atlantic.mp3';
    this.scoreGain = ctx.createGain();
    this.scoreGain.gain.value = 0;
    ctx.createMediaElementSource(this.score).connect(this.scoreGain).connect(audio.music);
    el.preload = 'none';
    el.loop = true;             // (it fades to nothing at its end and up from nothing at its start)
    el.src = TRACK;
    this.gain = ctx.createGain();
    this.gain.gain.value = 0;
    ctx.createMediaElementSource(el).connect(this.gain).connect(audio.music);
    el.addEventListener('error', () => { console.error('menu music not loaded', el.error?.message); this.stop(); });
    // Browsers start sound only after a click or a key; until then the context stands still.
    ctx.addEventListener('statechange', () => this.sync());
    // (And again at each, should the browser have refused it the last time.)
    for (const e of ['pointerup', 'keyup']) window.addEventListener(e, () => { this.sync(); });
    settings.onChange(() => this.sync(), false);
    for (const e of ['focus', 'blur']) window.addEventListener(e, () => this.sync());
    document.addEventListener('visibilitychange', () => this.sync());
  }

  /** Whether this is the window in use. */
  get inUse() { return !document.hidden && document.hasFocus(); }
  /** Whether one of its screens is up (it has its own waves: the game's are kept out from under it). */
  get onMenu() { return this.screens.size > 0; }

  /** One of its screens has come up or gone (the loading screen lies over the main menu as it opens). */
  show(screen: Screen, up: boolean) {
    if (up) this.screens.add(screen); else this.screens.delete(screen);
    this.sync();
  }

  private sync() {
    const d = settings.data.audio;
    const playScore = !this.onMenu && this.inUse && d.music > 0 && d.master > 0 && this.audio.running;
    if (playScore !== this.scoreOn) {
      this.scoreOn = playScore;
      window.clearTimeout(this.scoreTimer);
      this.scoreGain.gain.setTargetAtTime(playScore ? 0.24 : 0, this.audio.ctx.currentTime, playScore ? 2 : 0.18);
      if (playScore) void this.score.play().catch(() => { this.scoreOn = false; });
      else this.scoreTimer = window.setTimeout(() => this.score.pause(), 1100);
    }
    if (this.screens.size && this.inUse && d.music > 0 && d.master > 0 && this.audio.running && !this.el.error) this.start();
    else this.stop();
  }

  private start() {
    if (this.on) return;
    this.on = true;
    clearTimeout(this.stopping);
    this.fade(1, FADE_IN);
    this.el.play().then(() => { if (this.on) this.audio.setDuck(DUCK); }, () => this.stop());
  }

  private stop() {
    if (!this.on) return;
    this.on = false;
    this.fade(0, FADE_OUT);
    this.audio.setDuck(1);
    this.stopping = window.setTimeout(() => this.el.pause(), OUT_FOR * 1000);
  }

  private fade(to: number, tc: number) {
    const g = this.gain.gain, t = this.audio.ctx.currentTime;
    g.cancelScheduledValues(t);
    g.setTargetAtTime(to, t, tc);
  }
}
