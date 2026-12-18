import { Recordings } from './Recordings';
import { settings, type SettingsData } from '../ui/Settings';

export type AudioGroup = 'engines' | 'water' | 'collisions' | 'horns' | 'ambience' | 'people' | 'ui';
export const SPEED_OF_SOUND = 343;

export interface P3 { x: number; y: number; z: number }

/**
 * Web Audio graph:  sources → [delay] → distance and air → panner → group gain → master → underwater low-pass → limiter → out.
 *                   music → its own volume → limiter (not of the world: never muffled by the sea, nor turned down with it).
 * Recordings layer over live machinery, whistle and pressure envelopes.
 * Audio starts only after a user gesture (browser autoplay rules).
 */
/**
 * How much each group is brought up before the mix. Measured in play, the sea, the engines and her wash stood
 * 40 to 50 dB under full scale (a quiet game); these put a calm scene near −28 dB and leave the limiter the peaks.
 * What happens once (blows, blasts) was loud enough.
 */
const TRIM: Record<AudioGroup, number> = { engines: 3.4, water: 2.8, ambience: 2.5, collisions: 1.25, horns: 1.15, people: 1, ui: 1 };

export class AudioEngine {
  readonly recordings: Recordings;
  readonly ctx: AudioContext;
  readonly master: GainNode;
  readonly underwater: BiquadFilterNode;
  readonly groups: Record<AudioGroup, GainNode>;
  readonly noise: AudioBuffer;
  readonly brown: AudioBuffer;
  private limiter: DynamicsCompressorNode;
  private ceiling: GainNode;
  /** Subtitle callback ([caption], seconds to show). */
  onCaption: ((text: string, secs: number) => void) | null = null;
  /** Music goes in here. */
  readonly music: GainNode;
  private hiddenMute = 1;
  private awayMute = 1;
  private duck = 1;
  private readonly activity: AnalyserNode;
  private readonly samples = new Float32Array(2048);
  private readonly scoreTrim: GainNode;
  private readonly bedTrim: GainNode;
  private lastMeter = -1;
  readonly emitters = new Set<Emitter>();
  readonly ear: P3 = { x: 0, y: 0, z: 0 };

  constructor() {
    // (48 kHz whatever the device runs at: nothing here reaches higher, and at 96 kHz every panner and filter costs
    // twice. A little more buffer, so that a busy moment is not a dropout.)
    this.ctx = new AudioContext({ latencyHint: 'balanced', sampleRate: 48000 });
    this.recordings = new Recordings(this.ctx);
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
    // Whatever gets past the limiter's attack is rounded off, never clipped.
    const curve = new Float32Array(4097);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / 2048 - 1) * 4, a = Math.abs(x);
      curve[i] = Math.sign(x) * (a < 0.8 ? a : 0.8 + 0.18 * Math.tanh((a - 0.8) / 0.18));
    }
    this.ceiling = this.ctx.createGain();
    this.ceiling.gain.value = 0.25;
    const round = this.ctx.createWaveShaper();
    round.curve = curve;
    this.master.connect(this.underwater).connect(this.limiter).connect(this.ceiling).connect(round).connect(this.ctx.destination);
    this.music = this.ctx.createGain();
    this.music.gain.value = 0;
    this.scoreTrim = this.ctx.createGain();
    this.music.connect(this.scoreTrim).connect(this.limiter);
    const g = (): GainNode => { const n = this.ctx.createGain(); n.connect(this.master); return n; };
    this.groups = { engines: g(), water: g(), collisions: g(), horns: g(), ambience: g(), people: g(), ui: g() };

    // Meter the spatial mix after propagation and category volume. Silent or
    // distant impacts should leave the score alone, even during rapid input.
    this.activity = this.ctx.createAnalyser();
    this.activity.fftSize = this.samples.length;
    this.groups.collisions.connect(this.activity);
    this.groups.horns.connect(this.activity);
    this.bedTrim = this.ctx.createGain();
    this.bedTrim.connect(this.master);
    for (const group of [this.groups.ambience, this.groups.water]) {
      group.disconnect(this.master);
      group.connect(this.bedTrim);
    }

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

    // (A page can be opened hidden, and is then never told that it is.)
    this.hiddenMute = document.hidden && settings.data.audio.muteWhenHidden ? 0 : 1;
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

  /** Silence everything (the window is out of focus and the game paused): only the level is turned down, the audio keeps running. */
  setAway(on: boolean) {
    this.awayMute = on ? 0 : 1;
    this.applySettings(settings.data);
  }

  applySettings(d: SettingsData) {
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(d.audio.master * this.hiddenMute * this.awayMute * this.duck, t, 0.05);
    this.music.gain.setTargetAtTime(d.audio.master * this.hiddenMute * this.awayMute * d.audio.music, t, 0.05);
    for (const k of Object.keys(this.groups) as AudioGroup[]) this.groups[k].gain.setTargetAtTime(d.audio[k] * TRIM[k], t, 0.05);
  }

  /** Turn the world down (1: not at all) under music. */
  setDuck(level: number) {
    if (level === this.duck) return;
    this.duck = level;
    this.master.gain.setTargetAtTime(settings.data.audio.master * this.hiddenMute * this.awayMute * level, this.ctx.currentTime, 0.7);
  }

  caption(text: string, secs = 3) {
    if (settings.data.accessibility.subtitles) this.onCaption?.(text, secs);
  }

  /** Bounded reduction with a slow recovery between successive blasts. */
  updateMix() {
    const t = this.ctx.currentTime;
    if (t - this.lastMeter < 0.04) return;
    this.lastMeter = t;
    this.activity.getFloatTimeDomainData(this.samples);
    let energy = 0;
    for (const v of this.samples) energy += v * v;
    const amount = Math.min(1, Math.max(0, (Math.sqrt(energy / this.samples.length) - 0.012) * 9));
    const trim = (g: AudioParam, target: number) => g.setTargetAtTime(target, t, target < g.value ? 0.055 : 0.85);
    trim(this.scoreTrim.gain, 1 - amount * 0.64);
    trim(this.bedTrim.gain, 1 - amount * 0.38);
  }

  /**
   * The most the audio thread is asked to render of continuous sounds (ships' engines, wakes, flooding, crowds), as the cost of their
   * positioned panners. With several ships sinking at once they would add up to more than it can do in time, and the sound crackles:
   * the loudest, as they are heard, are kept, and the rest are faded out and not rendered until there is room.
   */
  voiceBudget = 14;
  private static readonly BUDGET_MIN = 6;
  private static readonly BUDGET_MAX = 20;
  private budgetAt = -1;
  private adaptWall = -1;
  private adaptAudio = 0;
  private calm = 0;
  /**
   * The budget follows what this machine can do. If the audio clock falls behind the wall clock, the thread is not finishing its
   * blocks in time (that is the crackle): the budget is cut a fifth. After ten quiet seconds it is let up by one, to the most there is.
   */
  private adapt() {
    const w = performance.now() / 1000, t = this.ctx.currentTime;
    if (document.hidden || this.ctx.state !== 'running') { this.adaptWall = -1; return; }
    if (this.adaptWall < 0) { this.adaptWall = w; this.adaptAudio = t; return; }
    if (w - this.adaptWall < 2) return;
    const lag = (w - this.adaptWall) - (t - this.adaptAudio);
    this.adaptWall = w; this.adaptAudio = t;
    if (lag > 0.03) { this.voiceBudget = Math.max(AudioEngine.BUDGET_MIN, Math.floor(this.voiceBudget * 0.8)); this.calm = 0; }
    else if (lag < 0.012 && ++this.calm >= 5 && this.voiceBudget < AudioEngine.BUDGET_MAX) { this.voiceBudget++; this.calm = 0; }
  }
  private budgetVoices() {
    const t = this.ctx.currentTime;
    if (t - this.budgetAt < 0.25) return;
    this.budgetAt = t;
    this.adapt();
    const heard: { em: Emitter; score: number }[] = [];
    for (const em of this.emitters) {
      if (em.want < 0) continue;                       // (A one-shot: it has the shots' own limit.)
      const score = em.want * em.rangeLevel;
      // (Those that are already playing are kept unless another is clearly louder, so that two near alike do not trade places.)
      if (score > 0.0004) heard.push({ em, score: em.live ? score * 1.3 : score });
      else em.setCut(false);
    }
    heard.sort((a, b) => b.score - a.score);
    let used = 0;
    for (const { em } of heard) {
      const fits = used + em.cost <= this.voiceBudget;
      if (fits) used += em.cost;
      em.setCut(!fits);
    }
  }

  /** Listener pose (camera). */
  setListener(pos: P3, fwd: P3, up: P3) {
    if (!Number.isFinite(pos.x + pos.y + pos.z)) return;
    this.ear.x = pos.x; this.ear.y = pos.y; this.ear.z = pos.z;
    for (const em of this.emitters) em.updateRange();
    this.budgetVoices();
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
    // Blend across the surface so a passing ripple cannot switch the filter on and off.
    const wet = Math.max(0, Math.min(1, (depth + 0.15) / 0.55));
    const f = 20000 * Math.pow(Math.max(300, 1400 * Math.exp(-Math.max(0, depth) / 20)) / 20000, wet * wet * (3 - 2 * wet));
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
 * A positioned emitter: input → optional propagation delay → distance and air → panner → group.
 * `level` is the near-field loudness; distance attenuation is smoothed at arrival.
 */
export class Emitter {
  readonly input: GainNode;
  readonly panner: PannerNode;
  private delay: DelayNode | null;
  private readonly range: GainNode;
  private readonly air: BiquadFilterNode;
  private readonly falloff: number;
  private lastRange = -1;
  private pos: P3 = { x: 0, y: 0, z: 0 };
  private placed = false;
  private lastDelay = 0;
  /**
   * Keep the speed-of-sound delay as it is, for as long as a sound is in it: moving a delay with sound in it plays
   * that sound faster or slower (a held note swung from 25 to 445 Hz as the camera zoomed, like a record scratched).
   */
  holdDelay = false;
  /** Seconds the sound takes to reach the listener, as last set. */
  get travel() { return this.lastDelay; }

  /** Whether it is wanted in the mix at all (the caller's say: a ship too far off to hear) and whether it has gone quiet (its own). */
  private heard = true;
  private quiet = false;
  private quietSince = -1;
  private connected = true;
  /** The level its owner last asked for (-1: never: a one-shot), how loud it is at the ear by the distance, and whether the budget has cut it. */
  want = -1;
  rangeLevel = 1;
  private cut = false;
  /** What it costs the audio thread to render, against the budget: a positioned (HRTF) panner is the dear part. */
  get cost() { return this.panner.panningModel === 'HRTF' ? 1 : 0.4; }
  /** Whether it is being rendered at all just now. */
  get live() { return this.connected; }
  /** The budget cuts it, or lets it come back: a cut emitter fades out, and is then not rendered (see setLevel). */
  setCut(on: boolean) { if (on === this.cut) return; this.cut = on; if (this.want >= 0) this.setLevel(this.want); }
  private readonly group: AudioGroup;
  /**
   * Whether it is heard at all. A sound too far off to hear is cut from the mix, and everything that feeds only it stops being rendered
   * (each has an HRTF panner, which costs the audio thread dear: enough of them and the sound crackles).
   */
  setHeard(on: boolean) { this.heard = on; this.route(); }

  private route() {
    const want = this.heard && !this.quiet;
    if (want === this.connected) return;
    this.connected = want;
    if (want) this.panner.connect(this.audio.groups[this.group]); else this.panner.disconnect();
  }

  constructor(readonly audio: AudioEngine, group: AudioGroup, opts: {
    refDistance?: number; rolloff?: number; maxDistance?: number;
    propagationDelay?: boolean; cone?: boolean; panning?: PanningModelType;
  } = {}) {
    const ctx = audio.ctx;
    this.group = group;
    this.input = ctx.createGain();
    this.input.gain.value = 0;
    this.panner = new PannerNode(ctx, {
      panningModel: opts.panning ?? 'HRTF',
      distanceModel: 'inverse',
      refDistance: opts.refDistance ?? 10,
      rolloffFactor: 0, // smoothed explicitly at arrival
      maxDistance: opts.maxDistance ?? 20000,
    });
    this.falloff = opts.rolloff ?? 1;
    this.range = ctx.createGain();
    this.air = ctx.createBiquadFilter();
    this.air.type = 'lowpass';
    this.air.Q.value = -3;
    this.air.frequency.value = 20000;
    // Only the whistle carries a delay line. Keep it mono and change the
    // received level and direction immediately as the camera moves.
    this.delay = opts.propagationDelay ? ctx.createDelay(30) : null;
    const source = this.delay ? this.input.connect(this.delay) : this.input;
    source.connect(this.range).connect(this.air).connect(this.panner).connect(audio.groups[group]);
    audio.emitters.add(this);
  }

  setPosition(p: P3, listener?: P3) {
    if (!Number.isFinite(p.x + p.y + p.z)) return;
    const t = this.audio.ctx.currentTime;
    // The first placement (a new one-shot sound) and large jumps (camera mode switch, floating
    // origin) are set at once: easing them would start the sound at the wrong place, with no
    // distance delay, and sweep its pitch as the delay caught up.
    const jump = !this.placed || Math.hypot(p.x - this.pos.x, p.y - this.pos.y, p.z - this.pos.z) > 50;
    this.placed = true;
    this.pos.x = p.x; this.pos.y = p.y; this.pos.z = p.z;
    this.updateRange();
    const set = (param: AudioParam, v: number, tc: number) => {
      if (jump) { param.cancelScheduledValues(t); param.setValueAtTime(v, t); } else param.setTargetAtTime(v, t, tc);
    };
    set(this.panner.positionX, p.x, 0.02);
    set(this.panner.positionY, p.y, 0.02);
    set(this.panner.positionZ, p.z, 0.02);
    if (this.delay && listener && !this.holdDelay) {
      const d = Math.min(29, Math.hypot(p.x - listener.x, p.y - listener.y, p.z - listener.z) / SPEED_OF_SOUND);
      // Only ever changed while nothing is in it (see holdDelay), so it can simply be set.
      this.lastDelay = d;
      this.delay.delayTime.cancelScheduledValues(t);
      this.delay.delayTime.setValueAtTime(d, t);
    }
  }

  /** A finite source radius rounds the near field into inverse-distance
   * spreading. High frequencies travel less far than the fundamental.
   * The propagation delay stays independent so zoom cannot bend pitch. */
  updateRange() {
    if (!this.placed) return;
    const p = this.pos, ear = this.audio.ear;
    const d = Math.hypot(p.x - ear.x, p.y - ear.y, p.z - ear.z);
    if (Math.abs(d - this.lastRange) < 0.02) return;
    const r = this.panner.refDistance;
    const level = this.rangeLevel = 1 / Math.hypot(1, this.falloff * d / r);
    const cutoff = 20000 / (1 + d / 720);
    const t = this.audio.ctx.currentTime;
    if (this.lastRange < 0) {
      this.range.gain.setValueAtTime(level, t);
      this.air.frequency.setValueAtTime(cutoff, t);
    } else {
      this.range.gain.setTargetAtTime(level, t, 0.055);
      this.air.frequency.setTargetAtTime(cutoff, t, 0.09);
    }
    this.lastRange = d;
  }

  get position() { return this.pos; }

  /** Out of the mixer for good. */
  dispose() {
    this.audio.emitters.delete(this);
    this.input.disconnect();
    this.panner.disconnect();
    this.delay?.disconnect();
  }

  setLevel(v: number, tc = 0.08) {
    const t = this.audio.ctx.currentTime;
    this.want = v;
    if (this.cut) v = 0;
    this.input.gain.setTargetAtTime(Math.max(0, v), t, tc);
    // A source that has been turned down to nothing is not rendered until it is wanted again: its sources, filters and panner would
    // go on being worked for no sound, and a ship that is sinking has a score of them. (Reconnected before the level comes up, from
    // silence, so there is no click either way.)
    if (v > 0.0004) {
      this.quietSince = -1;
      if (this.quiet) { this.quiet = false; this.route(); }
    } else if (!this.quiet) {
      if (this.quietSince < 0) this.quietSince = t;
      else if (t - this.quietSince > tc * 9 + 0.25) { this.quiet = true; this.route(); }
    }
  }
}
