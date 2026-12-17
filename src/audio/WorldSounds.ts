import type { ScrewContact } from '../sim/HullDamage';
import { AudioEngine, Emitter, SPEED_OF_SOUND, type P3 } from './AudioEngine';
import { Whistle } from './ShipSounds';
import type { EnvSettings } from '../world/Environment';
import { clamp } from '../core/math';

/**
 * Ambience (open sea, wind, rain), collision sounds and other ships' horns.
 *
 * COLREG sound signals (Rule 34/35) for NPC ships (used from M5):
 *   short blast ≈ 1 s, prolonged blast 4–6 s.
 */
export const SOUND_SIGNALS = {
  alterStarboard: { pattern: 'S', caption: 'one short blast — "I am altering my course to starboard"' },
  alterPort: { pattern: 'SS', caption: 'two short blasts — "I am altering my course to port"' },
  astern: { pattern: 'SSS', caption: 'three short blasts — "I am operating astern propulsion"' },
  danger: { pattern: 'SSSSS', caption: 'five short blasts — "I doubt your intentions"' },
  fogUnderway: { pattern: 'P', caption: 'one prolonged blast — vessel under way in restricted visibility' },
  fogStopped: { pattern: 'PP', caption: 'two prolonged blasts — vessel under way but stopped, in fog' },
} as const;
export type SoundSignal = keyof typeof SOUND_SIGNALS;

/** A recording of waves (how it was cut: see PLAN.md), looping without a seam. */
const WAVES = `${import.meta.env.BASE_URL}audio/ocean-waves.mp3`;

/** A sound that happens once: the most of each sounding at a time, and the least time between two starting (s). */
const ONCE = {
  blade: { most: 3, gap: 0.13 },
  explosion: { most: 5, gap: 0.06 }, impact: { most: 5, gap: 0.06 }, cutting: { most: 2, gap: 0.22 },
  crunch: { most: 4, gap: 0.12 }, breakup: { most: 2, gap: 0.2 }, groan: { most: 2, gap: 0.9 }, splash: { most: 4, gap: 0.1 },
};
type Once = keyof typeof ONCE;
/** The most of all of them together. */
const MOST_AT_ONCE = 12;

export class WorldSounds {
  private shots: { kind: Once; em: Emitter; from: number; until: number }[] = [];
  private readonly lastShot = new Map<Once, number>();
  private sea: { gain: GainNode; lp: BiquadFilterNode };
  private wind: { gain: GainNode; bp: BiquadFilterNode };
  private rain: GainNode;
  /** The recording of waves, once it has loaded (null: it could not be). */
  readonly waves: Promise<AudioBuffer | null>;
  private gustPhase = Math.random() * 100;
  private scrapes = new Map<string, { em: Emitter; grind: GainNode; screech: GainNode; squeal: BiquadFilterNode; crackle: GainNode; pops: GainNode; wob: OscillatorNode }>();

  constructor(readonly audio: AudioEngine) {
    const ctx = audio.ctx;
    // Open sea: recorded waves, opening out and swelling with the sea (non-positional bed).
    {
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 750; lp.Q.value = 0.4;
      const gain = ctx.createGain(); gain.gain.value = 0;
      lp.connect(gain).connect(audio.groups.ambience);
      this.sea = { gain, lp };
      this.waves = this.loadWaves(lp);
    }
    // Wind: band-passed noise whose centre and level gust.
    {
      const src = audio.noiseSource(false, 0.6);
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 500; bp.Q.value = 1.6;
      const gain = ctx.createGain(); gain.gain.value = 0;
      src.connect(bp).connect(gain).connect(audio.groups.ambience);
      audio.recordings.bed('gust', gain, 0.19);
      this.wind = { gain, bp };
    }
    // Offset patter on either side of the deck, with a denser bed in showers.
    this.rain = ctx.createGain();
    this.rain.gain.value = 0;
    const low = ctx.createBiquadFilter();
    low.type = 'lowpass';
    low.frequency.value = 2600;
    low.Q.value = -3;
    const high = ctx.createBiquadFilter();
    high.type = 'highpass';
    high.frequency.value = 250;
    this.rain.connect(high).connect(low).connect(audio.groups.ambience);
    for (const side of [-1, 1]) {
      const pan = ctx.createStereoPanner();
      pan.pan.value = side * 0.62;
      pan.connect(this.rain);
      audio.loop(audio.sparse(19, 14), 0.81 + side * 0.09).connect(pan);
      const shower = ctx.createGain();
      shower.gain.value = 0.44;
      audio.loop(audio.sparse(155, 21), 0.67 - side * 0.06).connect(shower).connect(pan);
    }
  }

  /** The recording twice over, half a loop apart and a little out of step, so that it is never heard to repeat. */
  private async loadWaves(into: AudioNode): Promise<AudioBuffer | null> {
    try {
      const r = await fetch(WAVES);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      // (Decoded at 32 kHz: there is nothing above its 6 kHz, and at a 96 kHz device rate it held 55 MB.)
      const ctx = this.audio.ctx, buf = await new OfflineAudioContext(2, 1, 32000).decodeAudioData(await r.arrayBuffer());
      for (const [rate, at, every] of [[1, 0, 9], [0.94, buf.duration / 2, 13.7]]) {
        const s = ctx.createBufferSource(), g = ctx.createGain();
        s.buffer = buf; s.loop = true; s.playbackRate.value = rate;
        // Each swells and draws back every several seconds: held steady it was a roar, like wind.
        g.gain.value = 0.65;
        const swell = ctx.createOscillator(), depth = ctx.createGain();
        swell.frequency.value = 1 / every; depth.gain.value = 0.35;
        swell.connect(depth).connect(g.gain); swell.start();
        s.connect(g).connect(into);
        s.start(0, at);
      }
      return buf;
    } catch (e) { console.error('waves not loaded', e); return null; }
  }

  /** @param onMenu a menu is up, keep a quiet wash beneath the orchestra */
  update(dt: number, env: EnvSettings, hs: number, cameraHeight: number, onMenu: boolean) {
    if (!this.audio.running) return;
    const t = this.audio.ctx.currentTime;
    // Louder close to the water; calm water still laps (the 1912 night was famously silent and flat).
    const near = clamp(1 - Math.log10(Math.max(1, cameraHeight)) / 4.5, 0.3, 1);
    // (Surf is a sound of the surface. The open sea is never silent, however flat: the calm's share is what is heard
    // on entering.)
    // Just under, it is still heard softly overhead, muffled (AudioEngine.setUnderwater).
    const down = Math.min(0, cameraHeight), above = Math.max(Math.exp(down / 5), 0.4 * Math.exp(down / 70));
    const sea = (0.38 + 0.34 * Math.pow(Math.min(1, hs / 5), 0.7)) * near * above;
    this.sea.gain.gain.setTargetAtTime(onMenu ? 0.22 : sea, t, onMenu ? 0.15 : 0.8);
    // A calm sea only laps, dull and soft; a rough one breaks white and bright.
    this.sea.lp.frequency.setTargetAtTime(1000 + Math.min(hs, 7) * 580, t, 0.5);
    this.gustPhase += dt;
    const gust = 0.75 + 0.25 * Math.sin(this.gustPhase * 0.7) * Math.sin(this.gustPhase * 0.23 + 1);
    const w = clamp(env.windSpeed / 25, 0, 1.3) * gust;
    this.wind.gain.gain.setTargetAtTime(w * w * 0.9, t, 0.3);
    this.wind.bp.frequency.setTargetAtTime(250 + env.windSpeed * 30 * gust, t, 0.3);
    this.rain.gain.setTargetAtTime(Math.sqrt(env.rain) * 0.095 * above * (onMenu ? 0.35 : 1) * (0.7 + gust * 0.3), t, 0.5);
  }

  /**
   * A place in the mixer for a sound that happens once, and when it is heard: the sound is started late by its way over
   * the water, which costs nothing. (Each used to keep an HRTF panner and a 30 s delay line for half a minute, and a
   * few seconds of any tool held down put the audio thread so far behind that the whole game went silent.) When too
   * many sound together the oldest already heard gives way; stacked, each is quieter.
   */
  private once(kind: Once, pos: P3, listener: P3 | undefined, refDistance: number, maxDistance: number, secs: number) {
    if (!this.audio.running || !Number.isFinite(pos.x + pos.y + pos.z)) return null;
    const ctx = this.audio.ctx, now = ctx.currentTime, rule = ONCE[kind];
    if (now - (this.lastShot.get(kind) ?? -1e9) < rule.gap) return null;
    this.shots = this.shots.filter((s) => {
      if (s.until > now) return true;
      s.em.dispose();
      return false;
    });
    const same = this.shots.filter((s) => s.kind === kind);
    const crowd = same.length >= rule.most ? same : this.shots.length >= MOST_AT_ONCE ? this.shots : null;
    if (crowd) {
      const old = crowd.find((s) => s.from <= now);
      if (!old) return null;        // all still on their way: let those be heard
      this.shots.splice(this.shots.indexOf(old), 1);
      old.em.setLevel(0, 0.025);
      setTimeout(() => old.em.dispose(), 200);
    }
    const d = listener ? Math.hypot(pos.x - listener.x, pos.y - listener.y, pos.z - listener.z) : 0;
    const t = now + Math.min(29, (Number.isFinite(d) ? d : 0) / SPEED_OF_SOUND);
    const em = new Emitter(this.audio, 'collisions', { refDistance, rolloff: 1, maxDistance, panning: 'equalpower' });
    em.setPosition(pos);
    em.input.gain.setValueAtTime(1 / Math.sqrt(1 + 0.5 * this.shots.length), now);
    const shot = { kind, em, from: t, until: t + secs };
    this.shots.push(shot);
    this.lastShot.set(kind, now);
    setTimeout(() => {
      em.dispose();
      const i = this.shots.indexOf(shot);
      if (i >= 0) this.shots.splice(i, 1);
    }, (t - now + secs + 0.3) * 1000);
    return { em, t };
  }

  blade(pos: P3, material: ScrewContact, depth: number, listener: P3) {
    const shot = this.once('blade', pos, listener, 45, 4500, 3.6);
    if (!shot) return;
    const { em, t } = shot;
    const level = clamp(0.24 + Math.sqrt(depth) * 0.29, 0.24, 0.75);
    const clips = this.audio.recordings;
    clips.hit('plate', em.input, t, level * 0.45, 1.4);
    if (material === 'ice') clips.hit('fracture', em.input, t + 0.03, level, 0.83);
    else if (material === 'ground') clips.burst('grind', em.input, t, level, 0.58, 1.45);
    else clips.hit('strain', em.input, t + 0.06, level, 1.27);
    clips.burst('wake', em.input, t + 0.08, level * 0.58, 0.78, 1.8);
  }

  /** An envelope's gain: shut until its time (a new GainNode stands at 1 until the first time set). */
  private shut(): GainNode {
    const g = this.audio.ctx.createGain();
    g.gain.value = 0;
    return g;
  }

  /**
   * One-off impact (hammer blow, collision, explosion). energy in joules (log-scaled), material changes
   * the ring: steel plate rings, ice crunches.
   */
  impact(pos: P3, energyJ: number, material: 'steel' | 'ice' | 'wood' = 'steel', listener?: P3) {
    const loud = clamp(Math.log10(Math.max(energyJ, 10)) / 9, 0.1, 1.2);
    const dur = 0.25 + loud * 1.8;
    const shot = this.once('impact', pos, listener, 20, 15000, dur * 1.5 + 0.15);
    if (!shot) return;
    const ctx = this.audio.ctx, { em, t } = shot;
    this.audio.recordings.hit(material === 'ice' ? 'fracture' : material === 'wood' ? 'timber' : 'plate', em.input, t, loud * 0.61, material === 'wood' ? 0.97 : 1.16 - 0.34 * loud);
    if (material === 'steel' && energyJ > 1e6) {
      const bend = clamp(Math.log10(energyJ / 1e6) / 3, 0, 1);
      this.audio.recordings.burst('strain', em.input, t + 0.09, 0.48 * bend, 1.05 - 0.35 * bend, dur * 1.2);
    }
    const src = this.audio.noiseSource(material !== 'steel');
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = material === 'ice' ? 2500 : 1400;
    const g = this.shut();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(loud, t + 0.005); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(lp).connect(g).connect(em.input);
    src.stop(t + dur + 0.1);
    const o = ctx.createOscillator(); o.frequency.setValueAtTime(90, t); o.frequency.exponentialRampToValueAtTime(30, t + dur);
    const og = this.shut(); og.gain.setValueAtTime(loud * 0.38, t); og.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(og).connect(em.input); o.start(t); o.stop(t + dur + 0.1);
    if (material === 'steel') {
      for (const f of [212, 347, 589]) {
        const r = ctx.createOscillator(); r.frequency.value = f * (0.95 + Math.random() * 0.1);
        const rg = this.shut(); rg.gain.setValueAtTime(loud * 0.013, t); rg.gain.exponentialRampToValueAtTime(0.0005, t + dur * 1.5);
        r.connect(rg).connect(em.input); r.start(t); r.stop(t + dur * 1.5 + 0.1);
      }
    }
    this.audio.caption(material === 'ice' ? '[Grinding crash of ice]' : material === 'wood' ? '[Timber cracking]' : '[Heavy metallic impact]', 2);
  }

  /**
   * Steel under more load than it likes: a long low groan that slides in pitch and shudders as plates slip on
   * their rivets. `strength` 0…1 (a girder near its limit … the hull tearing in two).
   */
  groan(pos: P3, strength: number, listener?: P3) {
    const k = clamp(strength, 0.05, 1), dur = 1.6 + 2.6 * k;
    const shot = this.once('groan', pos, listener, 70, 20000, dur + 0.3);
    if (!shot) return;
    const ctx = this.audio.ctx, { em, t } = shot;
    this.audio.recordings.hit('strain', em.input, t, k * 0.82, 1.23 - 0.33 * k);
    this.audio.recordings.burst('grind', em.input, t + 0.32, k * 0.27, 0.52, dur * 0.72);
    const f0 = 42 + Math.random() * 30, to = f0 * (Math.random() < 0.5 ? 0.72 : 1.3);
    const body = ctx.createBiquadFilter(); body.type = 'bandpass'; body.Q.value = 5;
    body.frequency.setValueAtTime(f0 * 3.1, t); body.frequency.exponentialRampToValueAtTime(to * 2.6, t + dur);
    const ring = ctx.createBiquadFilter(); ring.type = 'bandpass'; ring.Q.value = 11; ring.frequency.value = 380 + Math.random() * 160;
    const rg = ctx.createGain(); rg.gain.value = 0.22;
    const env = this.shut();
    env.gain.setValueAtTime(0, t); env.gain.linearRampToValueAtTime(0.5 + 0.6 * k, t + 0.35); env.gain.setTargetAtTime(0, t + dur * 0.45, dur * 0.2);
    // Stick and slip: it shudders, slower as it comes to rest.
    const shudder = ctx.createGain(); shudder.gain.value = 0.62;
    const lfo = ctx.createOscillator(); lfo.type = 'triangle'; lfo.frequency.setValueAtTime(8 + 9 * Math.random(), t); lfo.frequency.exponentialRampToValueAtTime(3, t + dur);
    const depth = ctx.createGain(); depth.gain.value = 0.38;
    lfo.connect(depth).connect(shudder.gain); lfo.start(t); lfo.stop(t + dur + 0.2);
    for (const d of [1, 1.007, 1.498]) {
      const o = ctx.createOscillator(); o.type = 'sawtooth';
      o.frequency.setValueAtTime(f0 * d, t); o.frequency.exponentialRampToValueAtTime(to * d, t + dur);
      o.connect(body); o.connect(ring); o.start(t); o.stop(t + dur + 0.2);
    }
    body.connect(shudder); ring.connect(rg).connect(shudder);
    shudder.connect(env).connect(em.input);
    this.audio.caption('[Steel groaning]', 2.5);
  }

  /** Something heavy into the sea: the thump of it, and the water it threw up coming down again. `strength` 0…1. */
  splash(pos: P3, strength: number, listener?: P3) {
    const k = clamp(strength, 0.05, 1), dur = 0.7 + 1.5 * k;
    const shot = this.once('splash', pos, listener, 25, 6000, dur + 0.2);
    if (!shot) return;
    const ctx = this.audio.ctx, { em, t } = shot;
    this.audio.recordings.hit('breaker', em.input, t, k * 1.16, 1.32 - 0.34 * k);
    const src = this.audio.noiseSource(false);
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 0.8;
    bp.frequency.setValueAtTime(700, t); bp.frequency.exponentialRampToValueAtTime(2600, t + 0.25); bp.frequency.exponentialRampToValueAtTime(1300, t + dur);
    const g = this.shut();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.22 + 0.4 * k, t + 0.04); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(bp).connect(g).connect(em.input); src.stop(t + dur + 0.1);
    const o = ctx.createOscillator(); o.frequency.setValueAtTime(85, t); o.frequency.exponentialRampToValueAtTime(34, t + 0.3);
    const og = this.shut(); og.gain.setValueAtTime(0.35 + 0.5 * k, t); og.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    o.connect(og).connect(em.input); o.start(t); o.stop(t + 0.45);
  }

  /**
   * Explosion: sharp crack + long low rumble; underwater charges are a heavy thud with less crack.
   * Arrives after distance / 343 m/s.
   */
  explosion(pos: P3, kgTNT: number, underwater: boolean, listener?: P3) {
    const W3 = Math.cbrt(Math.max(kgTNT, 0.1));
    const loud = clamp(0.5 + W3 * 0.12, 0.5, 1.6);
    const dur = 2.5 + W3 * 0.8;
    const shot = this.once('explosion', pos, listener, 60, 30000, underwater ? Math.max(dur, 5 + W3) : dur + 0.1);
    if (!shot) return;
    const ctx = this.audio.ctx, { em, t } = shot;
    this.audio.recordings.hit('blast', em.input, t, loud * 0.94, underwater ? 0.64 : 1);
    // Crack
    const crack = this.audio.noiseSource(false);
    const hp = ctx.createBiquadFilter(); hp.type = 'lowpass'; hp.frequency.value = underwater ? 900 : 5000;
    const cg = this.shut();
    cg.gain.setValueAtTime(loud * (underwater ? 0.4 : 1), t); cg.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    crack.connect(hp).connect(cg).connect(em.input); crack.stop(t + 0.5);
    // Rumble
    const rum = this.audio.noiseSource(true, 0.5);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 160;
    const rg = this.shut();
    rg.gain.setValueAtTime(0, t); rg.gain.linearRampToValueAtTime(loud * 2.2, t + 0.05); rg.gain.exponentialRampToValueAtTime(0.001, t + dur);
    rum.connect(lp).connect(rg).connect(em.input); rum.stop(t + dur + 0.1);
    const o = ctx.createOscillator(); o.frequency.setValueAtTime(55, t); o.frequency.exponentialRampToValueAtTime(22, t + dur * 0.6);
    const og = this.shut(); og.gain.setValueAtTime(loud, t); og.gain.exponentialRampToValueAtTime(0.001, t + dur * 0.6);
    o.connect(og).connect(em.input); o.start(t); o.stop(t + dur);
    if (underwater) {
      // Water column falling back.
      const fall = this.audio.noiseSource(false, 0.8);
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1200; bp.Q.value = 0.4;
      const fg = this.shut();
      fg.gain.setValueAtTime(0, t + 1); fg.gain.linearRampToValueAtTime(loud * 0.5, t + 1.6); fg.gain.exponentialRampToValueAtTime(0.001, t + 4 + W3 * 0.5);
      fall.connect(bp).connect(fg).connect(em.input); fall.stop(t + 5 + W3);
    }
    this.audio.caption(underwater ? '[Underwater explosion — deep thud, spray falling]' : '[Explosion]', 3);
  }

  /** Short grinding burst (slicer). */
  cutting(pos: P3, listener?: P3) {
    const shot = this.once('cutting', pos, listener, 10, 3000, 1.05);
    if (!shot) return;
    const ctx = this.audio.ctx, { em, t } = shot;
    this.audio.recordings.hit('strain', em.input, t, 0.29, 1.85);
    const src = this.audio.noiseSource(false, 1.3);
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 2600; bp.Q.value = 2;
    const g = this.shut(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.5, t + 0.05); g.gain.linearRampToValueAtTime(0, t + 0.9);
    src.connect(bp).connect(g).connect(em.input); src.stop(t + 1);
    this.audio.caption('[Steel plate shearing]', 1.5);
  }

  stopScrape(id: string) {
    this.scrapes.get(id)?.em.setLevel(0, 0.08);
  }

  /**
   * Ice along the hull, continuous while they touch (call every frame; 0 stops it): the ice grinding and splintering, the
   * plating shrieking and groaning as it is dragged over it in stick-slip, and rivet heads snapping off.
   */
  scrape(id: string, pos: P3, intensity: number) {
    if (!this.audio.running) return;
    const a = this.audio, ctx = a.ctx, t = ctx.currentTime;
    let s = this.scrapes.get(id);
    if (intensity <= 0) {
      s?.em.setLevel(0, 0.08);
      return;
    }
    if (!s) {
      const em = new Emitter(a, 'collisions', { refDistance: 30, rolloff: 1, maxDistance: 8000 });
      const gain = (v = 0) => { const g = ctx.createGain(); g.gain.value = v; g.connect(em.input); return g; };
      // Grinding: the bulk of it, low and rough.
      const grind = gain();
      a.recordings.bed('grind', grind, 0.85, id === 'bottom' ? 0.64 : 0.96);
      const gl = ctx.createBiquadFilter(); gl.type = 'lowpass'; gl.frequency.value = 420;
      a.noiseSource(true, 1.2).connect(gl).connect(grind);
      // The plating: a narrow shriek that wanders in pitch and catches and lets go.
      const screech = gain(), squeal = ctx.createBiquadFilter(); squeal.type = 'bandpass'; squeal.frequency.value = 800; squeal.Q.value = 8;
      const sg = ctx.createGain(); sg.gain.value = 0.5;
      a.noiseSource(false, 1).connect(squeal).connect(sg).connect(screech);
      const wob = ctx.createOscillator(); wob.frequency.value = 2.5;
      const wg = ctx.createGain(); wg.gain.value = 0.25;
      wob.connect(wg).connect(sg.gain); wob.start();
      const groan = ctx.createBiquadFilter(); groan.type = 'bandpass'; groan.frequency.value = 190; groan.Q.value = 6;
      a.noiseSource(true, 1).connect(groan).connect(screech);
      // Ice splintering: a rain of sharp cracks.
      const crackle = gain(), ch = ctx.createBiquadFilter(); ch.type = 'lowpass'; ch.frequency.value = 2200;
      a.loop(a.sparse(25, 25)).connect(ch).connect(crackle);
      // Rivets: a few hard metallic pings a second.
      const pops = gain();
      const pl = ctx.createBiquadFilter(); pl.type = 'lowpass'; pl.frequency.value = 2000;
      a.loop(a.sparse(3, 30, 1300)).connect(pl).connect(pops);
      s = { em, grind, screech, squeal, crackle, pops, wob };
      this.scrapes.set(id, s);
    }
    if (intensity > 0 && s.grind.gain.value < 0.05) this.audio.caption(id === 'bottom' ? '[Keel dragging across the bottom]' : '[Ice grinding along the hull, plating shrieking, rivets popping]', 3);
    const k = clamp(intensity, 0, 1.5);
    s.em.setPosition(pos);
    s.em.setLevel(k > 0 ? 1 : 0, 0.05);
    s.grind.gain.setTargetAtTime(0.9 * k, t, 0.12);
    s.screech.gain.setTargetAtTime((id === 'bottom' ? 0.015 : 0.3) * k, t, 0.2);
    s.squeal.frequency.setTargetAtTime(730 + 210 * Math.sin(4 * t) + 110 * Math.sin(11 * t) + 480 * k, t, 0.4);
    s.wob.frequency.setTargetAtTime(1.5 + 2.5 * Math.random(), t, 0.6);
    s.crackle.gain.setTargetAtTime((id === 'bottom' ? 0.06 : 0.4) * k, t, 0.1);
    s.pops.gain.setTargetAtTime(0.025 * Math.min(1, k), t, 0.1);
  }

  /**
   * Ice giving way against steel: a heavy thud, a spray of cracks as it splinters, and the lumps knocked off it falling
   * into the sea, or onto her deck (`deck`), with a dull clatter.
   */
  iceCrunch(pos: P3, energyJ: number, deck: boolean, listener?: P3) {
    const shot = this.once('crunch', pos, listener, 30, 15000, 4);
    if (!shot) return;
    const a = this.audio, ctx = a.ctx, { em, t } = shot;
    a.recordings.hit('fracture', em.input, t, 0.73, deck ? 1.23 : 0.84);
    const loud = clamp(Math.log10(Math.max(energyJ, 10)) / 9, 0.15, 1.2);
    const env = (src: AudioNode, at: number, peak: number, rise: number, fall: number) => {
      const g = this.shut(); g.gain.setValueAtTime(0, t + at); g.gain.linearRampToValueAtTime(peak, t + at + rise); g.gain.exponentialRampToValueAtTime(0.001, t + at + rise + fall);
      src.connect(g).connect(em.input);
    };
    // Thud.
    const thud = a.noiseSource(true, 0.7), tl = ctx.createBiquadFilter(); tl.type = 'lowpass'; tl.frequency.value = 260;
    env(thud.connect(tl), 0, loud * 1.2, 0.02, 0.5 + loud * 0.6); thud.stop(t + 2);
    // Cracks.
    const cr = a.loop(a.sparse(30, 25), 0.9 + 0.2 * Math.random()), ch = ctx.createBiquadFilter(); ch.type = 'lowpass'; ch.frequency.value = 2400;
    env(cr.connect(ch), 0.01, loud * 0.6, 0.03, 0.6 + loud); cr.stop(t + 3);
    // Lumps falling: into the sea (splashes) or onto the deck (clatter).
    if (loud > 0.4) {
      const f = a.loop(a.sparse(deck ? 10 : 8, deck ? 40 : 90), 1), fb = ctx.createBiquadFilter();
      fb.type = deck ? 'lowpass' : 'bandpass'; fb.frequency.value = deck ? 700 : 1100; fb.Q.value = 0.6;
      env(f.connect(fb), 0.5 + 0.4 * Math.random(), loud * 0.8, 0.1, 1.4); f.stop(t + 4);
    }
  }

  /** A berg (or a big piece of one) breaking apart: a deep crack, the roar of it going, then the pieces into the sea. */
  iceBreakup(pos: P3, size: number, listener?: P3) {
    const shot = this.once('breakup', pos, listener, 60, 20000, 6);
    if (!shot) return;
    const a = this.audio, ctx = a.ctx, { em, t } = shot;
    a.recordings.hit('fracture', em.input, t, 0.95, 0.58);
    const k = clamp(0.5 + size / 30, 0.5, 1.5);
    const env = (src: AudioNode, at: number, peak: number, rise: number, fall: number) => {
      const g = this.shut(); g.gain.setValueAtTime(0, t + at); g.gain.linearRampToValueAtTime(peak, t + at + rise); g.gain.exponentialRampToValueAtTime(0.001, t + at + rise + fall);
      src.connect(g).connect(em.input);
    };
    const crack = a.noiseSource(false, 1), cl = ctx.createBiquadFilter(); cl.type = 'lowpass'; cl.frequency.value = 2200;
    env(crack.connect(cl), 0, k * 0.7, 0.01, 0.35); crack.stop(t + 0.5);
    const roar = a.noiseSource(true, 0.5), rl = ctx.createBiquadFilter(); rl.type = 'lowpass'; rl.frequency.value = 220;
    env(roar.connect(rl), 0.05, k * 1.8, 0.3, 2.5 + k); roar.stop(t + 6);
    const cr = a.loop(a.sparse(25, 30)), ch = ctx.createBiquadFilter(); ch.type = 'lowpass'; ch.frequency.value = 2200;
    env(cr.connect(ch), 0, k * 0.5, 0.08, 2.2); cr.stop(t + 3);
    const sp = a.loop(a.sparse(6, 160)), sb = ctx.createBiquadFilter(); sb.type = 'bandpass'; sb.frequency.value = 900; sb.Q.value = 0.5;
    env(sp.connect(sb), 1.0, k * 1.1, 0.4, 3.5); sp.stop(t + 6);
    this.audio.caption('[Ice cracks and breaks away, crashing into the sea]', 3);
  }

  /** A horn/whistle for another ship. Larger ships → lower pitch (COLREG Annex III: 70–200 Hz for ≥ 200 m). */
  makeHorn(lengthM: number) {
    const f0 = lengthM >= 200 ? 90 : lengthM >= 75 ? 150 : 300;
    return new ShipHorn(this.audio, new Whistle(this.audio, [f0, f0 * 1.26, f0 * 1.5]));
  }
}

export class ShipHorn {
  private timers: number[] = [];
  constructor(private audio: AudioEngine, readonly whistle: Whistle) {}
  setPosition(p: P3, listener: P3) { this.whistle.setPosition(p, listener); }

  signal(kind: SoundSignal) {
    const sig = SOUND_SIGNALS[kind];
    for (const id of this.timers) clearTimeout(id);
    this.timers = [];
    let at = 0;
    for (const c of sig.pattern) {
      const len = c === 'P' ? 5 : 1;
      this.timers.push(window.setTimeout(() => this.whistle.set(true), at * 1000));
      this.timers.push(window.setTimeout(() => this.whistle.set(false), (at + len) * 1000));
      at += len + (c === 'P' ? 2 : 1);
    }
    this.audio.caption(`[Ship's horn: ${sig.caption}]`, at + 1);
  }
}
