import { AudioEngine, Emitter, type P3 } from './AudioEngine';
import type { ShipPhysics } from '../ship/ShipPhysics';
import { machinery, bladeCount } from '../ship/titanic/machinery';
import { clamp, smoothstep } from '../core/math';

type ToWorld = (x: number, y: number, z: number) => P3;

/**
 * Ship-borne sounds, sampled and procedural:
 *  - Reciprocating engines: four-crank triple-expansion beat (cranks at 90°), one "chuff" per stroke,
 *    heard through the engine-room casing; turbine whine and screw thrum at the stern.
 *    They carry along the ship, with an attention boost when the camera looks at the source.
 *  - Screws churning the water: thrum at blade rate, churn and bubbles.
 *  - Bow wave and hull wash ∝ speed: a rush and hiss that swells with the sea.
 *  - Flooding: one roar, gurgle and bubbles for all the breaches together, air forced out as the water rises; one sound for
 *    water spilling over the bulkheads. (One each, not one per hole: a dozen holes do not make a dozen roars.)
 *  - Triple-chime steam whistle; telegraph gongs.
 */
export class ShipSounds {
  private engineEm: Emitter[] = [];
  private beatNext = [0, 0];
  private beatIdx = [0, 0];
  private turbine: { em: Emitter; osc: OscillatorNode[]; roar: AudioBufferSourceNode; filt: BiquadFilterNode };
  private screws: { em: Emitter; lfo: OscillatorNode; lfoGain: GainNode; filt: BiquadFilterNode; churn: BiquadFilterNode };
  private swell = Math.random() * 10;
  private lastAudioTime = 0;
  private bow: Emitter[] = [];
  private wash: Emitter;
  private flood: { em: Emitter; filt: BiquadFilterNode; air: GainNode } | null = null;
  private cascade: Emitter | null = null;
  readonly whistle: Whistle;

  constructor(private audio: AudioEngine, private phys: ShipPhysics) {
    const ctx = audio.ctx;
    // Engine-room casings (port/starboard engines), near the boat deck above the engine room.
    for (let i = 0; i < 2; i++) {
      const em = new Emitter(audio, 'engines', { refDistance: 45, rolloff: 1.25, maxDistance: 1200 });
      this.engineEm.push(em);
      const hum = audio.noiseSource(true, 0.7);
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 180;
      const hg = ctx.createGain(); hg.gain.value = 0.25;
      hum.connect(lp).connect(hg).connect(em.input);
    }
    // Turbine whine + roar
    {
      const em = new Emitter(audio, 'engines', { refDistance: 40, rolloff: 1.25, maxDistance: 1000 });
      const filt = ctx.createBiquadFilter(); filt.type = 'bandpass'; filt.frequency.value = 400; filt.Q.value = 0.8;
      const roar = audio.noiseSource(false, 0.5);
      const rg = ctx.createGain(); rg.gain.value = 0.15;
      roar.connect(filt).connect(rg).connect(em.input);
      const osc: OscillatorNode[] = [];
      for (const [mult, amp] of [[1, 0.05], [2, 0.025], [3.02, 0.012]]) {
        const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = 100 * mult;
        const og = ctx.createGain(); og.gain.value = amp;
        o.connect(og).connect(em.input); o.start();
        osc.push(o);
      }
      this.turbine = { em, osc, roar, filt };
    }
    // Screws: a thrum pulsing at blade rate, the water churned white behind them, and the bubbles in it.
    {
      const em = new Emitter(audio, 'water', { refDistance: 35, rolloff: 1.3, maxDistance: 1500 });
      const src = audio.noiseSource(true, 1);
      const filt = ctx.createBiquadFilter(); filt.type = 'lowpass'; filt.frequency.value = 500;
      const mod = ctx.createGain(); mod.gain.value = 0.6;
      const lfo = ctx.createOscillator(); lfo.frequency.value = 0;
      const lfoGain = ctx.createGain(); lfoGain.gain.value = 0.12;
      lfo.connect(lfoGain).connect(mod.gain); lfo.start();
      const synth = ctx.createGain(); synth.connect(em.input);
      src.connect(filt).connect(mod).connect(synth);
      // Churn: broadband water noise whose loudness wanders as the race tumbles.
      const churn = ctx.createBiquadFilter(); churn.type = 'lowpass'; churn.frequency.value = 450;
      const cg = ctx.createGain(); cg.gain.value = 0.2;
      const wander = ctx.createGain(); wander.gain.value = 0.35;
      audio.noiseSource(true, 0.05).connect(wander).connect(cg.gain);
      audio.noiseSource(false, 1).connect(churn).connect(cg).connect(synth);
      // Continuous aerated water, pulsed by blade passage through the same
      // modulation as the low thrum. No discrete transients in the screw wash.
      audio.recordings.bed('foam', mod, 0.53);
      audio.recordings.bed('wake', em.input, 0.23, 0.64);
      this.screws = { em, lfo, lfoGain, filt, churn };
    }
    // Bow wave (one per side) and hull wash amidships
    // (The stem cutting through: a soft hiss of spray over a low rush.)
    for (let i = 0; i < 2; i++) {
      const em = new Emitter(audio, 'water', { refDistance: 45, rolloff: 1.25, maxDistance: 1500 });
      const src = audio.noiseSource(false, 1);
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 700; bp.Q.value = 0.5;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1600;
      const sg = ctx.createGain(); sg.gain.value = 0.3;
      const synth = ctx.createGain(); synth.connect(em.input);
      src.connect(bp).connect(lp).connect(sg).connect(synth);
      const rush = ctx.createBiquadFilter(); rush.type = 'lowpass'; rush.frequency.value = 320;
      const rg = ctx.createGain(); rg.gain.value = 0.4;
      audio.noiseSource(true, 0.9).connect(rush).connect(rg).connect(synth);

      audio.recordings.bed('wake', em.input, 0.55, i ? 1.13 : 0.93);
      this.bow.push(em);
    }
    {
      this.wash = new Emitter(audio, 'water', { refDistance: 80, rolloff: 1.2, maxDistance: 1500 });
      const src = audio.noiseSource(true, 1.4);
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 600;
      src.connect(lp).connect(this.wash.input);
      audio.recordings.bed('inrush', this.wash.input, 0.26, 0.78);
    }
    this.whistle = new Whistle(audio);
  }

  private lastGong = -Infinity;

  /** Telegraph gong (struck bell, inharmonic partials). Two strokes for an order, one for the reply. */
  gong(strokes = 2, pitch = 1) {
    const ctx = this.audio.ctx;
    if (ctx.currentTime - this.lastGong < 0.18) return;
    this.lastGong = ctx.currentTime;
    for (let s = 0; s < strokes; s++) {
      const t0 = ctx.currentTime + s * 0.22;
      for (const [f, a, d] of [[1, 0.5, 1.4], [2.32, 0.28, 0.9], [4.25, 0.16, 0.5], [6.63, 0.08, 0.3]]) {
        const o = ctx.createOscillator(); o.frequency.value = 980 * pitch * f;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0, t0);
        g.gain.linearRampToValueAtTime(a * 0.35, t0 + 0.004);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
        o.connect(g).connect(this.audio.groups.ui);
        o.start(t0); o.stop(t0 + d + 0.05);
      }
    }
  }

  /** Attention: a source you are looking at, close by, stands out (cocktail-party effect). */
  private attention(listener: P3, fwd: P3, p: P3) {
    const dx = p.x - listener.x, dy = p.y - listener.y, dz = p.z - listener.z;
    const d = Math.hypot(dx, dy, dz) || 1;
    const dot = (dx * fwd.x + dy * fwd.y + dz * fwd.z) / d;
    return 0.3 + 0.7 * smoothstep(0.55, 0.95, dot);
  }

  update(toWorld: ToWorld, listener: P3, fwd: P3, paused: boolean) {
    if (!this.audio.running) return;
    const ctx = this.audio.ctx;
    const ph = this.phys, pr = ph.propulsion;
    const live = paused ? 0 : 1;
    const v = ph.body.linvel();
    const speed = Math.hypot(v.x, v.z);
    const tel = ph.last;
    const sub = tel ? clamp(tel.volume / ph.design.volume, 0, 1.3) : 1;
    // Her stem still at the surface: the bow wave and wash go once she is under.
    const underSea = clamp((1.25 - sub) / 0.2, 0, 1);

    // ---- Engines ----
    const er = ph.compartments.find((c) => c.name === 'Reciprocating engine room')!;
    const erX = (er.xAft + er.xFwd) / 2;
    const sides = [pr.engines.port, pr.engines.starboard];
    for (let i = 0; i < 2; i++) {
      const p = toWorld(erX, 27, i === 0 ? -6 : 6);
      const em = this.engineEm[i];
      em.setPosition(p);
      const rpm = Math.abs(sides[i].rpm);
      const level = (rpm > 0.5 ? 0.45 + 0.55 * rpm / machinery.maxRpm : 0) * live * this.attention(listener, fwd, p);
      em.setLevel(level * 0.6, 0.3);
      // Stroke scheduler: 4 cranks at 90° → 4 exhaust beats per revolution, every 4th accented (HP).
      if (rpm > 0.5 && live) {
        const interval = 60 / (rpm * 4);
        if (this.beatNext[i] < ctx.currentTime) this.beatNext[i] = ctx.currentTime + 0.02 + i * interval * 0.37;
        while (this.beatNext[i] < ctx.currentTime + 0.12) {
          const beat = this.beatIdx[i] % 4;
          const accent = [1, 0.66, 0.86, 0.61][beat];
          this.chuff(em, this.beatNext[i], accent * (0.5 + 0.5 * rpm / machinery.maxRpm), rpm, beat % 2 === 1);
          this.beatNext[i] += interval;
          this.beatIdx[i]++;
        }
      } else this.beatNext[i] = 0;
    }
    // Turbine
    {
      const p = toWorld(erX - 18, 24, 0);
      this.turbine.em.setPosition(p);
      const tr = pr.turbineRpm;
      const f = Math.max(20, (tr / 60) * 52); // blade passing, ~52 blades in the last LP row (estimate)
      for (let k = 0; k < this.turbine.osc.length; k++) this.turbine.osc[k].frequency.setTargetAtTime(f * [1, 2, 3.02][k], ctx.currentTime, 0.3);
      this.turbine.filt.frequency.setTargetAtTime(200 + tr * 3, ctx.currentTime, 0.3);
      this.turbine.em.setLevel((tr > 1 ? 0.3 + 0.7 * tr / 180 : 0) * live * this.attention(listener, fwd, p));
    }
    // Screws at the stern
    {
      const p = toWorld(4, 8, 0);
      this.screws.em.setPosition(p);
      // Only blades make the noise: a bare boss turns silently.
      const port = Math.abs(pr.engines.port.rpm) * Math.sqrt(pr.intact.port), stbd = Math.abs(pr.engines.starboard.rpm) * Math.sqrt(pr.intact.starboard);
      const load = (port + stbd) / (2 * machinery.maxRpm) + (pr.turbineRpm * Math.sqrt(pr.intact.centre)) / 400;
      const centre = Math.abs(pr.turbineRpm) * Math.sqrt(pr.intact.centre);
      const bladeRate = Math.max(port * 3, stbd * 3, centre * bladeCount(ph.p.name, 'centre')) / 60;
      this.screws.lfo.frequency.setTargetAtTime(bladeRate, ctx.currentTime, 0.2);
      this.screws.filt.frequency.setTargetAtTime(180 + 220 * load, ctx.currentTime, 0.3);
      this.screws.churn.frequency.setTargetAtTime(300 + 250 * load, ctx.currentTime, 0.3);
      this.screws.em.setLevel(clamp(load, 0, 1.2) * 0.45 * live * Math.min(1, sub) * this.attention(listener, fwd, p));
    }
    // Bow wave & wash
    const sp = clamp(speed / 11, 0, 1.4);
    // It swells and falls as she meets the sea, one side then the other.
    this.swell += Math.min(0.2, ctx.currentTime - this.lastAudioTime) * (1 + sp) * live;
    this.lastAudioTime = ctx.currentTime;
    const bowLevel = sp * (0.35 + 0.65 * sp) * 0.4 * live * underSea;
    for (let i = 0; i < 2; i++) {
      this.bow[i].setPosition(toWorld(ph.p.lengthBP - 4, 10.5, i ? 9 : -9));
      // A wave peeling off the stem every few seconds, then a lull: a swish, not a roar.
      const w = Math.max(0, Math.sin(this.swell * 0.45 + i * 2.1)) * (0.7 + 0.3 * Math.sin(this.swell * 0.13 + i));
      this.bow[i].setLevel(bowLevel * (0.3 + 0.7 * w * w), 0.4);
    }
    this.wash.setPosition(toWorld(ph.p.lengthBP * 0.5, 10.5, 0));
    this.wash.setLevel(sp * 0.25 * live * underSea, 0.5);

    // ---- Flooding: one sound for all the water coming in, one for all that spills over bulkheads ----
    const fl = ph.flooding;
    let Q = 0, inQ = 0, px = 0, py = 0, pz = 0;
    const counted = new Set<number>();
    for (const o of fl.openings) {
      if (o.kind !== 'breach' || !o.open || counted.has(o.compartment)) continue;
      counted.add(o.compartment);
      const r = fl.state[o.compartment].netRate, q = Math.abs(r);
      Q += q; if (r > 0) inQ += r;
      px += q * o.pos.x; py += q * o.pos.y; pz += q * o.pos.z;
    }
    if (Q > 0.01 && !this.flood) this.flood = this.makeFlood();
    if (this.flood) {
      const f = this.flood;
      if (Q > 0.01) f.em.setPosition(toWorld(px / Q, py / Q, pz / Q));
      // Twice the water is a fuller sound, not twice as loud.
      f.em.setLevel(Q > 0.01 ? Math.min(0.55, Math.sqrt(Q) * 0.07) * live : 0, 0.6);
      f.filt.frequency.setTargetAtTime(400 + Math.min(900, Math.sqrt(Q) * 60), ctx.currentTime, 0.5);
      f.air.gain.setTargetAtTime(inQ > 0 ? Math.min(0.15, 0.03 + Math.sqrt(inQ) / 200) : 0, ctx.currentTime, 0.6);
    }
    let over = 0, ox = 0;
    for (let i = 0; i < fl.state.length; i++) if (fl.state[i].overtopping) { over++; ox += ph.compartments[i].xFwd; }
    if (over && !this.cascade) this.cascade = this.makeCascade();
    if (this.cascade) {
      if (over) { const x = ox / over; this.cascade.setPosition(toWorld(x, ph.hull.top(x) - 4, 0)); }
      this.cascade.setLevel(over ? Math.min(0.4, 0.25 + 0.05 * over) * live : 0, 0.6);
    }

    // Whistle on the forward funnel
    const fx = ph.p.funnels[0].x + 5.5;
    this.whistle.setPosition(toWorld(fx, ph.p.funnelTopHeight - 6, 0), listener);
  }

  private makeFlood() {
    const a = this.audio, ctx = a.ctx, em = new Emitter(a, 'water', { refDistance: 15, rolloff: 1.4, maxDistance: 1500 });
    const filt = ctx.createBiquadFilter(); filt.type = 'lowpass'; filt.frequency.value = 600;
    a.recordings.bed('inrush', em.input, 0.5);
    a.recordings.bed('foam', em.input, 0.16, 0.85);
    const sgn = ctx.createGain(); sgn.gain.value = 0.35;
    a.noiseSource(false, 1).connect(filt).connect(sgn).connect(em.input);
    const bg = ctx.createGain(); bg.gain.value = 0.6;
    a.noiseSource(true, 0.8).connect(bg).connect(em.input);
    // Gurgling and bubbles: water forcing its way in through torn plating, air bursting up through it.
    const gurgle = ctx.createGain(); gurgle.gain.value = 0.6; gurgle.connect(em.input);
    const gb = ctx.createBiquadFilter(); gb.type = 'bandpass'; gb.frequency.value = 280; gb.Q.value = 2.5;
    const wob = ctx.createGain(); wob.gain.value = 0.5;
    a.noiseSource(true, 0.08).connect(wob).connect(gurgle.gain);
    a.noiseSource(true, 1.2).connect(gb).connect(gurgle);
    const bub = ctx.createBiquadFilter(); bub.type = 'lowpass'; bub.frequency.value = 800;
    const bb = ctx.createGain(); bb.gain.value = 0.4;
    a.loop(a.sparse(35, 30, 360)).connect(bub).connect(bb).connect(gurgle);
    // Air driven out of the compartments as the water rises: a hiss through hatches and vents.
    const air = ctx.createGain(); air.gain.value = 0; air.connect(em.input);
    const ah = ctx.createBiquadFilter(); ah.type = 'bandpass'; ah.frequency.value = 1100; ah.Q.value = 0.8;
    a.noiseSource(false, 1).connect(ah).connect(air);
    return { em, filt, air };
  }

  private makeCascade() {
    const a = this.audio, ctx = a.ctx, em = new Emitter(a, 'water', { refDistance: 12, rolloff: 1.4, maxDistance: 1500 });
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 600; bp.Q.value = 0.4;
    a.noiseSource(false, 0.9).connect(bp).connect(em.input);
    a.recordings.bed('inrush', em.input, 0.47, 0.73);
    // The fall landing on the water below: heavy splashing.
    const sl = ctx.createBiquadFilter(); sl.type = 'lowpass'; sl.frequency.value = 900;
    const sg = ctx.createGain(); sg.gain.value = 0.4;
    a.loop(a.sparse(20, 90)).connect(sl).connect(sg).connect(em.input);
    return em;
  }

  /** One exhaust stroke: a soft, low whoosh of steam that rises and falls. A steady rhythm, never a bang. */
  private chuff(em: Emitter, t: number, amp: number, rpm: number, returning: boolean) {
    const ctx = this.audio.ctx;
    const src = ctx.createBufferSource();
    this.audio.recordings.hit(returning ? 'return' : 'stroke', em.input, t, amp * 0.57, 0.76 + rpm * 0.006);
    src.buffer = this.audio.noise;
    const bp = ctx.createBiquadFilter(); bp.type = 'lowpass'; bp.frequency.value = 380 + rpm * 1.5;
    const g = ctx.createGain();
    const dur = Math.min(0.5, (60 / (Math.max(rpm, 1) * 4)) * 1.1);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(amp * 0.31, t + dur * 0.3);
    g.gain.linearRampToValueAtTime(0, t + dur);
    src.connect(bp).connect(g).connect(em.input);
    src.start(t, Math.random() * 3); src.stop(t + dur + 0.02);
  }
}

/**
 * Triple-chime steam whistle (Titanic carried Smith-type three-chime whistles; their exact pitch is
 * not documented — a low, mellow major chord is used, about A2–C♯3–E3).
 * Sound travels at 343 m/s: distant ships see the steam before they hear it.
 */
export class Whistle {
  private em: Emitter;
  private gate: GainNode;
  private breathGate: GainNode;
  private oscs: OscillatorNode[] = [];
  private bells: GainNode[] = [];
  blowing = false;
  /** Fired when the valve opens/closes (drives the visible steam plume). */
  onChange: ((on: boolean) => void) | null = null;

  constructor(private audio: AudioEngine, freqs = [110, 138.6, 164.8], group: 'horns' = 'horns') {
    const ctx = audio.ctx;
    this.em = new Emitter(audio, group, { refDistance: 260, rolloff: 1, maxDistance: 20000, propagationDelay: true });
    this.em.setLevel(1, 0.01);
    this.gate = ctx.createGain(); this.gate.gain.value = 0;
    this.breathGate = ctx.createGain(); this.breathGate.gain.value = 0;
    // A whistle bell is a pipe: a round tone with a few overtones (they carry it on small speakers), not a buzz.
    const n = 8, re = new Float32Array(n), im = new Float32Array(n);
    [0, 1, 0.42, 0.2, 0.11, 0.06, 0.03, 0.015].forEach((v, k) => { im[k] = v; });
    const wave = ctx.createPeriodicWave(re, im, { disableNormalization: false });
    const mix = ctx.createGain(); mix.gain.value = 0.85;
    // Air over each whistle bell excites a slightly different resonance.
    audio.recordings.bed('gust', this.breathGate, 0.35, 1.7);
    // Steam is never quite steady: the pitch wanders a little, slowly, and flutters as the jet churns.
    const wander = audio.noiseSource(true, 0.02);
    freqs.forEach((f, i) => {
      const o = ctx.createOscillator(); o.setPeriodicWave(wave); o.frequency.value = f;
      const wg = ctx.createGain(); wg.gain.value = f * 0.004;
      wander.connect(wg).connect(o.frequency);
      const vib = ctx.createOscillator(); vib.frequency.value = 0.25 + 0.2 * i;
      const vg = ctx.createGain(); vg.gain.value = f * 0.0015;
      vib.connect(vg).connect(o.frequency); vib.start();
      // The biggest bell speaks loudest.
      const g = ctx.createGain(); g.gain.value = [0.34, 0.27, 0.22][i] ?? 0.2;
      const pressure = ctx.createBiquadFilter();
      pressure.type = 'bandpass'; pressure.frequency.value = f * 3; pressure.Q.value = 11;
      audio.recordings.bed('gust', pressure, 0.9, 1.1 + i * 0.32);
      pressure.connect(g);
      o.connect(g); o.start();
      this.oscs.push(o);
      // Each bell also rings with the steam rushing over its lip: noise focused on its note.
      const ring = ctx.createBiquadFilter(); ring.type = 'bandpass'; ring.frequency.value = f * 2; ring.Q.value = 18;
      const rg = ctx.createGain(); rg.gain.value = 0.5;
      audio.noiseSource(false, 1).connect(ring).connect(rg);
      // The smaller bells catch first. Each has its own pressure envelope.
      const bell = ctx.createGain();
      bell.gain.value = 0;
      g.connect(bell).connect(mix);
      rg.connect(bell);
      this.bells.push(bell);
    });
    const soft = ctx.createBiquadFilter(); soft.type = 'lowpass'; soft.frequency.value = 3200; soft.Q.value = 0.4;
    mix.connect(soft).connect(this.gate);
    // The steam itself: a soft rush as the valve opens, which carries on quietly under the note.
    const steam = ctx.createBiquadFilter(); steam.type = 'bandpass'; steam.frequency.value = 1800; steam.Q.value = 0.5;
    audio.noiseSource(false, 1).connect(steam).connect(this.breathGate);
    // At sea the note rolls away over the water: a long, soft echo.
    const room = ctx.createConvolver(), len = Math.round(ctx.sampleRate * 3.2), ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      let lp = 0;
      for (let i = 0; i < len; i++) { lp += 0.15 * (Math.random() * 2 - 1 - lp); d[i] = lp * Math.exp((-3.2 * i) / len) * Math.min(1, i / (ctx.sampleRate * 0.04)); }
    }
    room.buffer = ir;
    const wet = ctx.createGain(); wet.gain.value = 0.4;
    const out = this.out = ctx.createGain(); out.gain.value = 0.6;
    this.gate.connect(out); this.breathGate.connect(out);
    out.connect(this.em.input);
    out.connect(room).connect(wet).connect(this.em.input);
  }

  setPosition(p: P3, listener: P3) {
    // From the valve opening until the last of the echo is out, the distance it was blown from stands.
    const sounding = this.blowing || this.audio.ctx.currentTime < this.quietAt;
    this.em.holdDelay = sounding;
    // (Not rendered while it is silent: a whistle is a score of oscillators, a noise bed and a three-second echo, and every ship has one.)
    this.em.setLevel(sounding ? 1 : 0, sounding ? 0.01 : 0.05);
    this.em.setPosition(p, listener);
  }
  private quietAt = 0;
  private out: GainNode;
  private steam = 1;

  /**
   * Steam at the whistle, 0…1: none with the boilers cold, the funnel that carries it down, or the sea over it.
   * It blows weaker as the pressure falls, and stops when there is none.
   */
  setSteam(p: number) {
    if (Math.abs(p - this.steam) < 0.01 && (p > 0) === (this.steam > 0)) return;
    this.steam = p;
    this.out.gain.setTargetAtTime(0.6 * (0.3 + 0.7 * p), this.audio.ctx.currentTime, 0.4);
    if (p <= 0 && this.blowing) this.set(false);
  }

  /** Opens or closes the valve. False if there is no steam to open it on. */
  set(on: boolean): boolean {
    if (on && this.steam <= 0) return false;
    if (on === this.blowing) return true;
    this.blowing = on;
    this.em.holdDelay = true;
    // (The note's dying away and 3.2 s of echo, and all that is still on its way over the water.)
    if (!on) this.quietAt = this.audio.ctx.currentTime + 4.8 + this.em.travel;
    const ctx = this.audio.ctx, t = ctx.currentTime;
    const g = this.gate.gain, b = this.breathGate.gain;
    // Hold each where it is now, mid-ramp or not (reading .value and setting it can jump, and a jump clicks).
    const hold = (p: AudioParam) => { if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(t); else { p.cancelScheduledValues(t); p.setValueAtTime(p.value, t); } };
    hold(g); hold(b);
    this.bells.forEach((bell, i) => {
      hold(bell.gain);
      const size = 1 / (i + 1);
      bell.gain.setTargetAtTime(on ? 1 : 0, t + (on ? size * 0.085 : 0), 0.045 + size * 0.09);
    });
    for (const o of this.oscs) hold(o.detune);
    if (on) {
      // The valve opens: a rush of steam first, then the bells catch, a shade flat and settling to pitch as pressure builds.
      // (Only a shade, and while the note is still coming up: a big bend through the echo sounds like a pitch-shifter.)
      b.linearRampToValueAtTime(0.35, t + 0.06); b.linearRampToValueAtTime(0.08, t + 0.5);
      g.setTargetAtTime(1, t + 0.025, 0.075);
      for (const o of this.oscs) { o.detune.linearRampToValueAtTime(-25, t + 0.01); o.detune.setTargetAtTime(0, t + 0.05, 0.08); }
      this.audio.caption('[Ship\'s whistle — deep triple chime]', 2.5);
    } else {
      // It closes: the note dies away at its own pitch (bending it while it fades, its echo warbles), a breath of steam after.
      g.setTargetAtTime(0, t, 0.38);
      b.linearRampToValueAtTime(0.15, t + 0.05); b.setTargetAtTime(0, t + 0.1, 0.25);
      for (const o of this.oscs) o.detune.setTargetAtTime(0, t, 0.05);
    }
    this.onChange?.(on);
    return true;
  }
}
