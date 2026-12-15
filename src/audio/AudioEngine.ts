import { settings, type SettingsData } from '../ui/Settings';

export type AudioGroup = 'engines' | 'water' | 'collisions' | 'horns' | 'ambience' | 'people' | 'ui';
export const SPEED_OF_SOUND = 343;

export interface P3 { x: number; y: number; z: number }

/**
 * Web Audio graph:  sources → panner → [delay] → group gain → master → underwater low-pass → limiter → out.
 * Everything is synthesised (no samples to download): noise buffers shaped by filters and envelopes.
 * Audio starts only after a user gesture (browser autoplay rules).
 */
export class AudioEngine {
  readonly ctx: AudioContext;
  readonly master: GainNode;
  readonly underwater: BiquadFilterNode;
  readonly groups: Record<AudioGroup, GainNode>;
  readonly noise: AudioBuffer;
  readonly brown: AudioBuffer;
  private limiter: DynamicsCompressorNode;
  /** Subtitle callback ([caption], seconds to show). */
  onCaption: ((text: string, secs: number) => void) | null = null;
  private hiddenMute = 1;

  constructor() {
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    this.limiter = this.ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -6;
    this.limiter.knee.value = 6;
    this.limiter.ratio.value = 12;
    // (Slower than one cycle of a deep note: a limiter faster than the wave chops it, and that crackles.)
    this.limiter.attack.value = 0.02;
    this.limiter.release.value = 0.35;
    this.underwater = this.ctx.createBiquadFilter();
    this.underwater.type = 'lowpass';
    this.underwater.frequency.value = 20000;
    this.master = this.ctx.createGain();
    this.master.connect(this.underwater).connect(this.limiter).connect(this.ctx.destination);
    const g = (): GainNode => { const n = this.ctx.createGain(); n.connect(this.master); return n; };
    this.groups = { engines: g(), water: g(), collisions: g(), horns: g(), ambience: g(), people: g(), ui: g() };

    // 4 s white and brown noise loops.
    const len = this.ctx.sampleRate * 4;
    this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    this.brown = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const w = this.noise.getChannelData(0), b = this.brown.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      w[i] = Math.random() * 2 - 1;
      last = (last + 0.02 * w[i]) / 1.02;
      b[i] = last * 3.5;
    }
    // Seamless loops: the brown noise wanders, so its end lies far from its start, and every pass of the loop clicked.
    // Fade the last 50 ms into the first.
    const fade = Math.round(this.ctx.sampleRate * 0.05);
    for (const d of [w, b]) for (let i = 0; i < fade; i++) {
      const a = i / fade, j = len - fade + i;
      d[j] = d[j] * (1 - a) + d[i] * a;
    }

    settings.onChange((d) => this.applySettings(d));
    document.addEventListener('visibilitychange', () => {
      this.hiddenMute = document.hidden && settings.data.audio.muteWhenHidden ? 0 : 1;
      this.applySettings(settings.data);
    });
    const resume = () => { if (this.ctx.state !== 'running') void this.ctx.resume(); };
    window.addEventListener('pointerdown', resume);
    window.addEventListener('keydown', resume);
  }

  get running() { return this.ctx.state === 'running'; }


  applySettings(d: SettingsData) {
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(d.audio.master * this.hiddenMute, t, 0.05);
    for (const k of Object.keys(this.groups) as AudioGroup[]) this.groups[k].gain.setTargetAtTime(d.audio[k], t, 0.05);
  }

  caption(text: string, secs = 3) {
    if (settings.data.accessibility.subtitles) this.onCaption?.(text, secs);
  }

  /** Listener pose (camera). */
  setListener(pos: P3, fwd: P3, up: P3) {
    const l = this.ctx.listener;
    const t = this.ctx.currentTime;
    if (l.positionX) {
      l.positionX.setTargetAtTime(pos.x, t, 0.02); l.positionY.setTargetAtTime(pos.y, t, 0.02); l.positionZ.setTargetAtTime(pos.z, t, 0.02);
      l.forwardX.setTargetAtTime(fwd.x, t, 0.02); l.forwardY.setTargetAtTime(fwd.y, t, 0.02); l.forwardZ.setTargetAtTime(fwd.z, t, 0.02);
      l.upX.setTargetAtTime(up.x, t, 0.02); l.upY.setTargetAtTime(up.y, t, 0.02); l.upZ.setTargetAtTime(up.z, t, 0.02);
    } else {
      l.setPosition(pos.x, pos.y, pos.z);
      l.setOrientation(fwd.x, fwd.y, fwd.z, up.x, up.y, up.z);
    }
  }

  /** Muffle everything when the camera is under water. */
  setUnderwater(depth: number) {
    const f = depth > 0 ? Math.max(300, 1400 * Math.exp(-depth / 20)) : 20000;
    this.underwater.frequency.setTargetAtTime(f, this.ctx.currentTime, 0.08);
  }

  private sparseCache = new Map<string, AudioBuffer>();
  /**
   * A 4 s loop of separate grains: `perSecond` short bursts of noise, each dying away over `ms`, at random times and
   * strengths. Ice cracking, rivets popping, bubbles bursting: many small events rather than one steady hiss.
   */
  sparse(perSecond: number, ms: number, ring = 0): AudioBuffer {
    const key = `${perSecond}/${ms}/${ring}`;
    let b = this.sparseCache.get(key);
    if (b) return b;
    const rate = this.ctx.sampleRate, len = rate * 4;
    b = this.ctx.createBuffer(1, len, rate);
    const d = b.getChannelData(0), n = Math.round(perSecond * 4), tail = Math.round((rate * ms) / 1000) * 4;
    // Each grain eases in over a few milliseconds (a grain that starts at full strength is a click), and noise grains are
    // smoothed, so the whole reads as texture, not static.
    const rise = Math.max(1, Math.round(rate * Math.min(0.004, ms / 2000)));
    for (let k = 0; k < n; k++) {
      const at = Math.floor(Math.random() * len), amp = 0.25 + 0.75 * Math.random() ** 2, f = ring * (0.8 + 0.4 * Math.random());
      let sm = 0;
      for (let i = 0; i < tail; i++) {
        const e = Math.exp((-i * 1000) / (rate * ms)) * Math.min(1, i / rise);
        sm += 0.35 * (Math.random() * 2 - 1 - sm);
        // A ringing grain glides up a little, as a bubble does.
        const v = ring ? Math.sin((2 * Math.PI * f * i * (1 + (0.3 * i) / tail)) / rate) : sm * 1.8;
        d[(at + i) % len] += amp * e * v;
      }
    }
    this.sparseCache.set(key, b);
    return b;
  }

  /** Play a buffer in a loop (from a random point). */
  loop(buf: AudioBuffer, rate = 1): AudioBufferSourceNode {
    const s = this.ctx.createBufferSource();
    s.buffer = buf; s.loop = true; s.playbackRate.value = rate;
    s.start(this.ctx.currentTime, Math.random() * buf.duration);
    return s;
  }

  noiseSource(brown = false, rate = 1): AudioBufferSourceNode {
    const s = this.ctx.createBufferSource();
    s.buffer = brown ? this.brown : this.noise;
    s.loop = true;
    s.playbackRate.value = rate;
    s.start(this.ctx.currentTime, Math.random() * 3.5);
    return s;
  }
}

/**
 * A positioned emitter: input → gain → panner → delay (speed of sound) → group.
 * `level` is the loudness at refDistance; distance attenuation is done by the panner.
 */
export class Emitter {
  readonly input: GainNode;
  readonly panner: PannerNode;
  private delay: DelayNode | null;
  private pos: P3 = { x: 0, y: 0, z: 0 };
  private placed = false;
  private lastDelay = 0;

  constructor(readonly audio: AudioEngine, group: AudioGroup, opts: {
    refDistance?: number; rolloff?: number; maxDistance?: number; model?: DistanceModelType;
    propagationDelay?: boolean; cone?: boolean;
  } = {}) {
    const ctx = audio.ctx;
    this.input = ctx.createGain();
    this.input.gain.value = 0;
    this.panner = new PannerNode(ctx, {
      panningModel: 'HRTF',
      distanceModel: opts.model ?? 'inverse',
      refDistance: opts.refDistance ?? 10,
      rolloffFactor: opts.rolloff ?? 1,
      maxDistance: opts.maxDistance ?? 20000,
    });
    this.input.connect(this.panner);
    if (opts.propagationDelay) {
      this.delay = ctx.createDelay(30);
      this.panner.connect(this.delay).connect(audio.groups[group]);
    } else {
      this.delay = null;
      this.panner.connect(audio.groups[group]);
    }
  }

  setPosition(p: P3, listener?: P3) {
    const t = this.audio.ctx.currentTime;
    // The first placement (a new one-shot sound) and large jumps (camera mode switch, floating
    // origin) are set at once: easing them would start the sound at the wrong place, with no
    // distance delay, and sweep its pitch as the delay caught up.
    const jump = !this.placed || Math.hypot(p.x - this.pos.x, p.y - this.pos.y, p.z - this.pos.z) > 50;
    this.placed = true;
    this.pos = { x: p.x, y: p.y, z: p.z };
    const set = (param: AudioParam, v: number, tc: number) => {
      if (jump) { param.cancelScheduledValues(t); param.setValueAtTime(v, t); } else param.setTargetAtTime(v, t, tc);
    };
    set(this.panner.positionX, p.x, 0.02);
    set(this.panner.positionY, p.y, 0.02);
    set(this.panner.positionZ, p.z, 0.02);
    if (this.delay && listener) {
      const d = Math.min(29, Math.hypot(p.x - listener.x, p.y - listener.y, p.z - listener.z) / SPEED_OF_SOUND);
      // A listener jump (camera switch) changes the delay a lot at once: snap rather than warble.
      const big = Math.abs(d - this.lastDelay) > 0.08;
      this.lastDelay = d;
      if (jump || big) { this.delay.delayTime.cancelScheduledValues(t); this.delay.delayTime.setValueAtTime(d, t); }
      else this.delay.delayTime.setTargetAtTime(d, t, 0.1);
    }
  }

  get position() { return this.pos; }

  setLevel(v: number, tc = 0.08) {
    this.input.gain.setTargetAtTime(Math.max(0, v), this.audio.ctx.currentTime, tc);
  }
}
