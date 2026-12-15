import { AudioEngine, Emitter, type P3 } from './AudioEngine';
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

export class WorldSounds {
  private sea: { gain: GainNode; lp: BiquadFilterNode };
  private wind: { gain: GainNode; bp: BiquadFilterNode };
  private rain: GainNode;
  private gustPhase = Math.random() * 100;
  private scrapes = new Map<string, { em: Emitter; grind: GainNode; screech: GainNode; squeal: BiquadFilterNode; crackle: GainNode; pops: GainNode; wob: OscillatorNode }>();

  constructor(readonly audio: AudioEngine) {
    const ctx = audio.ctx;
    // Open sea: low surf rumble + wash, swelling with the waves (non-positional bed).
    {
      const src = audio.noiseSource(true, 0.8);
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 600;
      const gain = ctx.createGain(); gain.gain.value = 0;
      const synth = ctx.createGain(); synth.connect(gain);
      src.connect(lp).connect(synth);
      const hiss = audio.noiseSource(false, 1);
      const hp = ctx.createBiquadFilter(); hp.type = 'bandpass'; hp.frequency.value = 1200; hp.Q.value = 0.4;
      const hg = ctx.createGain(); hg.gain.value = 0.04;
      hiss.connect(hp).connect(hg).connect(synth);
      this.sea = { gain, lp };
    }
    // Wind: band-passed noise whose centre and level gust.
    {
      const src = audio.noiseSource(false, 0.6);
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 500; bp.Q.value = 1.6;
      const gain = ctx.createGain(); gain.gain.value = 0;
      src.connect(bp).connect(gain).connect(audio.groups.ambience);
      this.wind = { gain, bp };
    }
    // Rain: bright hiss.
    {
      const src = audio.noiseSource(false, 1);
      const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 3000;
      this.rain = ctx.createGain(); this.rain.gain.value = 0;
      src.connect(hp).connect(this.rain).connect(audio.groups.ambience);
    }
  }

  update(dt: number, env: EnvSettings, hs: number, cameraHeight: number, paused: boolean) {
    if (!this.audio.running) return;
    const t = this.audio.ctx.currentTime;
    // Louder close to the water; calm water still laps (the 1912 night was famously silent and flat).
    const near = clamp(1 - Math.log10(Math.max(1, cameraHeight)) / 3.2, 0.12, 1);
    const sea = (0.04 + Math.min(1, hs / 4) * 0.5) * near;
    this.sea.gain.gain.setTargetAtTime(sea, t, 0.5);
    this.sea.lp.frequency.setTargetAtTime(300 + Math.min(hs, 8) * 120, t, 0.5);
    this.gustPhase += dt;
    const gust = 0.75 + 0.25 * Math.sin(this.gustPhase * 0.7) * Math.sin(this.gustPhase * 0.23 + 1);
    const w = clamp(env.windSpeed / 25, 0, 1.3) * gust;
    this.wind.gain.gain.setTargetAtTime(w * w * 0.9, t, 0.3);
    this.wind.bp.frequency.setTargetAtTime(250 + env.windSpeed * 30 * gust, t, 0.3);
    this.rain.gain.setTargetAtTime(env.rain * 0.35, t, 0.5);
    void paused;
  }

  /**
   * One-off impact (hammer blow, collision, explosion). energy in joules (log-scaled), material changes
   * the ring: steel plate rings, ice crunches.
   */
  impact(pos: P3, energyJ: number, material: 'steel' | 'ice' | 'wood' = 'steel', listener?: P3) {
    if (!this.audio.running) return;
    const ctx = this.audio.ctx, t = ctx.currentTime;
    const em = new Emitter(this.audio, 'collisions', { refDistance: 20, rolloff: 1, maxDistance: 15000, propagationDelay: true });
    em.setPosition(pos, listener);
    em.setLevel(1, 0.001);
    const loud = clamp(Math.log10(Math.max(energyJ, 10)) / 9, 0.1, 1.2);
    const dur = 0.25 + loud * 1.8;
    const src = this.audio.noiseSource(material !== 'steel');
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = material === 'ice' ? 2500 : 1400;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(loud, t + 0.005); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(lp).connect(g).connect(em.input);
    src.stop(t + dur + 0.1);
    const o = ctx.createOscillator(); o.frequency.setValueAtTime(90, t); o.frequency.exponentialRampToValueAtTime(30, t + dur);
    const og = ctx.createGain(); og.gain.setValueAtTime(loud * 0.8, t); og.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(og).connect(em.input); o.start(t); o.stop(t + dur + 0.1);
    if (material === 'steel') {
      for (const f of [212, 347, 589]) {
        const r = ctx.createOscillator(); r.frequency.value = f * (0.95 + Math.random() * 0.1);
        const rg = ctx.createGain(); rg.gain.setValueAtTime(loud * 0.05, t); rg.gain.exponentialRampToValueAtTime(0.0005, t + dur * 1.5);
        r.connect(rg).connect(em.input); r.start(t); r.stop(t + dur * 1.5 + 0.1);
      }
    }
    this.audio.caption(material === 'ice' ? '[Grinding crash of ice]' : '[Heavy metallic impact]', 2);
    setTimeout(() => em.input.disconnect(), (dur * 1.5 + 30) * 1000);
  }

  /**
   * Explosion: sharp crack + long low rumble; underwater charges are a heavy thud with less crack.
   * Arrives after distance / 343 m/s.
   */
  explosion(pos: P3, kgTNT: number, underwater: boolean, listener?: P3) {
    if (!this.audio.running) return;
    const ctx = this.audio.ctx, t = ctx.currentTime;
    const em = new Emitter(this.audio, 'collisions', { refDistance: 60, rolloff: 1, maxDistance: 30000, propagationDelay: true });
    em.setPosition(pos, listener);
    em.setLevel(1, 0.001);
    const W3 = Math.cbrt(Math.max(kgTNT, 0.1));
    const loud = clamp(0.5 + W3 * 0.12, 0.5, 1.6);
    const dur = 2.5 + W3 * 0.8;
    // Crack
    const crack = this.audio.noiseSource(false);
    const hp = ctx.createBiquadFilter(); hp.type = 'lowpass'; hp.frequency.value = underwater ? 900 : 5000;
    const cg = ctx.createGain();
    cg.gain.setValueAtTime(loud * (underwater ? 0.4 : 1), t); cg.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    crack.connect(hp).connect(cg).connect(em.input); crack.stop(t + 0.5);
    // Rumble
    const rum = this.audio.noiseSource(true, 0.5);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 160;
    const rg = ctx.createGain();
    rg.gain.setValueAtTime(0, t); rg.gain.linearRampToValueAtTime(loud * 2.2, t + 0.05); rg.gain.exponentialRampToValueAtTime(0.001, t + dur);
    rum.connect(lp).connect(rg).connect(em.input); rum.stop(t + dur + 0.1);
    const o = ctx.createOscillator(); o.frequency.setValueAtTime(55, t); o.frequency.exponentialRampToValueAtTime(22, t + dur * 0.6);
    const og = ctx.createGain(); og.gain.setValueAtTime(loud, t); og.gain.exponentialRampToValueAtTime(0.001, t + dur * 0.6);
    o.connect(og).connect(em.input); o.start(t); o.stop(t + dur);
    if (underwater) {
      // Water column falling back.
      const fall = this.audio.noiseSource(false, 0.8);
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1200; bp.Q.value = 0.4;
      const fg = ctx.createGain();
      fg.gain.setValueAtTime(0, t + 1); fg.gain.linearRampToValueAtTime(loud * 0.5, t + 1.6); fg.gain.exponentialRampToValueAtTime(0.001, t + 4 + W3 * 0.5);
      fall.connect(bp).connect(fg).connect(em.input); fall.stop(t + 5 + W3);
    }
    this.audio.caption(underwater ? '[Underwater explosion — deep thud, spray falling]' : '[Explosion]', 3);
    setTimeout(() => em.input.disconnect(), (dur + 35) * 1000);
  }

  /** Short grinding burst (slicer). */
  cutting(pos: P3, listener?: P3) {
    if (!this.audio.running) return;
    const ctx = this.audio.ctx, t = ctx.currentTime;
    const em = new Emitter(this.audio, 'collisions', { refDistance: 10, rolloff: 1.2, maxDistance: 3000, propagationDelay: true });
    em.setPosition(pos, listener); em.setLevel(1, 0.001);
    const src = this.audio.noiseSource(false, 1.3);
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 2600; bp.Q.value = 2;
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.5, t + 0.05); g.gain.linearRampToValueAtTime(0, t + 0.9);
    src.connect(bp).connect(g).connect(em.input); src.stop(t + 1);
    this.audio.caption('[Steel plate shearing]', 1.5);
    setTimeout(() => em.input.disconnect(), 32000);
  }

  /**
   * Ice along the hull, continuous while they touch (call every frame; 0 stops it): the ice grinding and splintering, the
   * plating shrieking and groaning as it is dragged over it in stick-slip, and rivet heads snapping off.
   */
  scrape(id: string, pos: P3, intensity: number) {
    if (!this.audio.running) return;
    const a = this.audio, ctx = a.ctx, t = ctx.currentTime;
    let s = this.scrapes.get(id);
    if (!s) {
      const em = new Emitter(a, 'collisions', { refDistance: 30, rolloff: 1, maxDistance: 8000 });
      const gain = (v = 0) => { const g = ctx.createGain(); g.gain.value = v; g.connect(em.input); return g; };
      // Grinding: the bulk of it, low and rough.
      const grind = gain();
      const gl = ctx.createBiquadFilter(); gl.type = 'lowpass'; gl.frequency.value = 420;
      a.noiseSource(true, 1.6).connect(gl).connect(grind);
      // The plating: a narrow shriek that wanders in pitch and catches and lets go.
      const screech = gain(), squeal = ctx.createBiquadFilter(); squeal.type = 'bandpass'; squeal.frequency.value = 800; squeal.Q.value = 3.5;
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
    if (intensity > 0 && s.grind.gain.value < 0.05) this.audio.caption('[Ice grinding along the hull, plating shrieking, rivets popping]', 3);
    const k = clamp(intensity, 0, 1.5);
    s.em.setPosition(pos);
    s.em.setLevel(k > 0 ? 1 : 0, 0.05);
    s.grind.gain.setTargetAtTime(0.9 * k, t, 0.12);
    s.screech.gain.setTargetAtTime(0.3 * k, t, 0.2);
    s.squeal.frequency.setTargetAtTime(650 + 250 * Math.random() + 150 * k, t, 0.4);
    s.wob.frequency.setTargetAtTime(1.5 + 2.5 * Math.random(), t, 0.6);
    s.crackle.gain.setTargetAtTime(0.4 * k, t, 0.1);
    s.pops.gain.setTargetAtTime(0.15 * Math.min(1, k), t, 0.1);
  }

  /**
   * Ice giving way against steel: a heavy thud, a spray of cracks as it splinters, and the lumps knocked off it falling
   * into the sea, or onto her deck (`deck`), with a dull clatter.
   */
  iceCrunch(pos: P3, energyJ: number, deck: boolean, listener?: P3) {
    if (!this.audio.running) return;
    const a = this.audio, ctx = a.ctx, t = ctx.currentTime;
    const em = new Emitter(a, 'collisions', { refDistance: 30, rolloff: 1, maxDistance: 15000, propagationDelay: true });
    em.setPosition(pos, listener); em.setLevel(1, 0.001);
    const loud = clamp(Math.log10(Math.max(energyJ, 10)) / 9, 0.15, 1.2);
    const env = (src: AudioNode, at: number, peak: number, rise: number, fall: number) => {
      const g = ctx.createGain(); g.gain.setValueAtTime(0, t + at); g.gain.linearRampToValueAtTime(peak, t + at + rise); g.gain.exponentialRampToValueAtTime(0.001, t + at + rise + fall);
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
    setTimeout(() => em.input.disconnect(), 35000);
  }

  /** A berg (or a big piece of one) breaking apart: a deep crack, the roar of it going, then the pieces into the sea. */
  iceBreakup(pos: P3, size: number, listener?: P3) {
    if (!this.audio.running) return;
    const a = this.audio, ctx = a.ctx, t = ctx.currentTime;
    const em = new Emitter(a, 'collisions', { refDistance: 60, rolloff: 1, maxDistance: 20000, propagationDelay: true });
    em.setPosition(pos, listener); em.setLevel(1, 0.001);
    const k = clamp(0.5 + size / 30, 0.5, 1.5);
    const env = (src: AudioNode, at: number, peak: number, rise: number, fall: number) => {
      const g = ctx.createGain(); g.gain.setValueAtTime(0, t + at); g.gain.linearRampToValueAtTime(peak, t + at + rise); g.gain.exponentialRampToValueAtTime(0.001, t + at + rise + fall);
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
    setTimeout(() => em.input.disconnect(), 40000);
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
