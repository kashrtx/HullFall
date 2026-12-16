import { settings } from '../ui/Settings';
import type { AudioEngine } from './AudioEngine';

type Screen = 'loading' | 'main';
type Cue = { el: HTMLAudioElement; gain: GainNode; level: number; timer: number };

/** The overture holds a D pedal so the title can enter at any point during shader warm-up. */
export class MenuMusic {
  private readonly screens = new Set<Screen>();
  private readonly intro: Cue;
  private readonly title: Cue;
  private readonly sailing: Cue[];
  private readonly watch: Cue;
  private readonly emergency: Cue;
  private track = 0;
  private danger = false;
  private historical = false;
  private get voyage() {
    return this.danger ? this.emergency : this.historical ? this.watch : this.sailing[this.track];
  }

  update(historical: boolean, flooding: number, foundered: boolean, broken: boolean) {
    // Hysteresis keeps the score steady while pumps and waves change the water level.
    const danger = foundered || broken || flooding > (this.danger ? 180 : 500);
    if (danger === this.danger && historical === this.historical) return;
    this.danger = danger;
    this.historical = historical;
    this.sync();
  }
  private current?: Cue;
  private pending?: Cue;
  private request = 0;
  private arriving = false;

  constructor(private audio: AudioEngine) {
    const stream = (name: string, level: number): Cue => {
      const el = new Audio(), gain = audio.ctx.createGain();
      el.loop = true;
      el.preload = ['departure', 'grand-staircase'].includes(name) ? 'auto' : 'none';
      el.src = import.meta.env.BASE_URL + 'music/' + name + '.mp3';
      gain.gain.value = 0;
      audio.ctx.createMediaElementSource(el).connect(gain).connect(audio.music);
      return { el, gain, level, timer: 0 };
    };
    this.intro = stream('departure', 0.65);
    this.title = stream('grand-staircase', 0.78);
    this.sailing = [stream('headlands', 0.34), stream('promenade', 0.26), stream('westward', 0.34)];
    this.watch = stream('night-watch', 0.29);
    this.emergency = stream('last-light', 0.32);
    for (const cue of this.sailing) {
      cue.el.loop = false;
      const advance = () => {
        if (this.current !== cue || this.voyage !== cue || this.onMenu) return;
        this.track = (this.track + 1) % this.sailing.length;
        this.sync();
      };
      cue.el.onended = advance;
      cue.el.ontimeupdate = () => {
        if (cue.el.duration - cue.el.currentTime < 5) advance();
      };
    }
    const sync = () => this.sync();
    audio.ctx.addEventListener('statechange', sync);
    for (const e of ['pointerup', 'keyup', 'focus', 'blur']) window.addEventListener(e, sync);
    document.addEventListener('visibilitychange', sync);
    settings.onChange(sync, false);
  }

  get inUse() { return !document.hidden && document.hasFocus(); }
  get onMenu() { return this.screens.size > 0; }

  show(screen: Screen, up: boolean) {
    if (up) this.screens.add(screen); else this.screens.delete(screen);
    this.sync();
  }

  /** Start the swell during the final warm-up without delaying the first frame. */
  arrive() {
    this.arriving = true;
    this.sync();
  }

  private sync() {
    const d = settings.data.audio;
    const audible = this.inUse && d.music > 0 && d.master > 0 && this.audio.running;
    const next = !audible ? undefined : !this.onMenu ? this.voyage
      : this.arriving || this.screens.has('main') ? this.title : this.intro;
    if (this.pending && this.pending !== next) {
      this.request++;
      this.pending.el.pause();
      this.pending = undefined;
    }
    if (next === this.current || (next && next === this.pending)) return;
    if (!next) { this.transition(); return; }
    // Keep the outgoing cue audible until the new stream actually has samples.
    const request = ++this.request;
    this.pending = next;
    clearTimeout(next.timer);
    if (next.el.duration - next.el.currentTime < 6) next.el.currentTime = 0;
    next.el.play().then(() => {
      if (request !== this.request) return;
      this.pending = undefined;
      this.transition(next);
    }, () => {
      if (request === this.request) {
        this.pending = undefined;
        this.transition();
      }
    });
  }

  private transition(next?: Cue) {
    const old = this.current, now = this.audio.ctx.currentTime;
    const swell = old === this.intro && next === this.title;
    // A quick Play click can interrupt the title swell. Retire both menu
    // streams then, including the still-fading overture.
    for (const cue of [this.intro, this.title, ...this.sailing, this.watch, this.emergency]) {
      if (cue === next || cue.el.paused) continue;
      clearTimeout(cue.timer);
      const long = (swell && cue === this.intro) || (!!next && next === this.voyage && cue === old && cue !== this.title && cue !== this.intro);
      cue.gain.gain.setTargetAtTime(0, now, long ? 0.95 : 0.16);
      cue.timer = window.setTimeout(() => cue.el.pause(), long ? 5500 : 1000);
    }
    this.current = next;
    next?.gain.gain.setTargetAtTime(next.level, now, swell ? 1.05 : next === this.voyage ? 1.6 : 0.55);
    this.audio.setDuck(next && next !== this.voyage ? 0.45 : 1);
  }
}
