import { AudioEngine, Emitter, type P3 } from './AudioEngine';
import type { ShipPhysics } from '../ship/ShipPhysics';
import { machinery } from '../ship/titanic/machinery';
import { clamp, smoothstep } from '../core/math';

type ToWorld = (x: number, y: number, z: number) => P3;

/**
 * Ship-borne sounds, all procedural:
 *  - Reciprocating engines: four-crank triple-expansion beat (cranks at 90°), one "chuff" per stroke,
 *    heard through the engine-room casing; turbine whine and screw thrum at the stern.
 *    Steep fall-off and an attention boost when the camera looks at the source — you hear them near
 *    the stern, looking down at the water, as on a real liner.
 *  - Bow wave and hull wash ∝ speed; breach inflow roar ∝ flow; cascades over bulkheads.
 *  - Triple-chime steam whistle; telegraph gongs.
 */
export class ShipSounds {
  private engineEm: Emitter[] = [];
  private beatNext = [0, 0];
  private beatIdx = [0, 0];
  private turbine: { em: Emitter; osc: OscillatorNode[]; roar: AudioBufferSourceNode; filt: BiquadFilterNode };
  private screws: { em: Emitter; lfo: OscillatorNode; lfoGain: GainNode; filt: BiquadFilterNode };
  private bow: Emitter[] = [];
  private wash: Emitter;
  private floods = new Map<number, { em: Emitter; filt: BiquadFilterNode }>();
  private cascades = new Map<number, Emitter>();
  readonly whistle: Whistle;

  constructor(private audio: AudioEngine, private phys: ShipPhysics) {
    const ctx = audio.ctx;
    // Engine-room casings (port/starboard engines), near the boat deck above the engine room.
    for (let i = 0; i < 2; i++) {
      const em = new Emitter(audio, 'engines', { model: 'exponential', refDistance: 14, rolloff: 2.4, maxDistance: 400 });
      this.engineEm.push(em);
      const hum = audio.noiseSource(true, 0.7);
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 180;
      const hg = ctx.createGain(); hg.gain.value = 0.25;
      hum.connect(lp).connect(hg).connect(em.input);
    }
    // Turbine whine + roar
    {
      const em = new Emitter(audio, 'engines', { model: 'exponential', refDistance: 12, rolloff: 2.6, maxDistance: 300 });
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
    // Screw thrum (heard over the stern rail: churning water, blade-rate pulsing)
    {
      const em = new Emitter(audio, 'water', { model: 'exponential', refDistance: 16, rolloff: 2.0, maxDistance: 600 });
      const src = audio.noiseSource(true, 1);
      const filt = ctx.createBiquadFilter(); filt.type = 'lowpass'; filt.frequency.value = 500;
      const mod = ctx.createGain(); mod.gain.value = 0.6;
      const lfo = ctx.createOscillator(); lfo.frequency.value = 0;
      const lfoGain = ctx.createGain(); lfoGain.gain.value = 0.4;
      lfo.connect(lfoGain).connect(mod.gain); lfo.start();
      src.connect(filt).connect(mod).connect(em.input);
      this.screws = { em, lfo, lfoGain, filt };
    }
    // Bow wave (one per side) and hull wash amidships
    for (let i = 0; i < 2; i++) {
      const em = new Emitter(audio, 'water', { refDistance: 25, rolloff: 1.3, maxDistance: 3000 });
      const src = audio.noiseSource(false, 1);
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 900; bp.Q.value = 0.5;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3500;
      src.connect(bp).connect(lp).connect(em.input);
      this.bow.push(em);
    }
    {
      this.wash = new Emitter(audio, 'water', { refDistance: 30, rolloff: 1.2, maxDistance: 3000 });
      const src = audio.noiseSource(true, 1.4);
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1200;
      src.connect(lp).connect(this.wash.input);
    }
    this.whistle = new Whistle(audio);
  }

  /** Telegraph gong (struck bell, inharmonic partials). Two strokes for an order, one for the reply. */
  gong(strokes = 2, pitch = 1) {
    const ctx = this.audio.ctx;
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
      em.setLevel(level * 1.2);
      // Stroke scheduler: 4 cranks at 90° → 4 exhaust beats per revolution, every 4th accented (HP).
      if (rpm > 0.5 && live) {
        const interval = 60 / (rpm * 4);
        if (this.beatNext[i] < ctx.currentTime) this.beatNext[i] = ctx.currentTime + 0.02 + i * interval * 0.37;
        while (this.beatNext[i] < ctx.currentTime + 0.12) {
          const accent = this.beatIdx[i] % 4 === 0 ? 1 : 0.62 + 0.1 * (this.beatIdx[i] % 2);
          this.chuff(em, this.beatNext[i], accent * (0.5 + 0.5 * rpm / machinery.maxRpm), rpm);
          this.beatNext[i] += interval * (0.97 + 0.06 * Math.random());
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
      const load = (Math.abs(pr.engines.port.rpm) + Math.abs(pr.engines.starboard.rpm)) / (2 * machinery.maxRpm) + pr.turbineRpm / 400;
      const bladeRate = (Math.max(Math.abs(pr.engines.port.rpm), Math.abs(pr.engines.starboard.rpm)) / 60) * 3;
      this.screws.lfo.frequency.setTargetAtTime(bladeRate, ctx.currentTime, 0.2);
      this.screws.filt.frequency.setTargetAtTime(250 + 600 * load, ctx.currentTime, 0.3);
      this.screws.em.setLevel(clamp(load, 0, 1.4) * 1.4 * live * Math.min(1, sub) * this.attention(listener, fwd, p));
    }
    // Bow wave & wash
    const sp = clamp(speed / 11, 0, 1.4);
    const bowLevel = sp * sp * 1.6 * live;
    for (let i = 0; i < 2; i++) {
      this.bow[i].setPosition(toWorld(ph.p.lengthBP - 4, 10.5, i ? 9 : -9));
      this.bow[i].setLevel(bowLevel);
    }
    this.wash.setPosition(toWorld(ph.p.lengthBP * 0.5, 10.5, 0));
    this.wash.setLevel(sp * 0.7 * live);

    // ---- Flooding: roar at each open breach ∝ √flow, cascades over bulkhead tops ----
    const fl = ph.flooding;
    const seen = new Set<number>();
    for (const o of fl.openings) {
      if (o.kind !== 'breach' || !o.open) continue;
      seen.add(o.compartment);
      let f = this.floods.get(o.compartment);
      if (!f) {
        const em = new Emitter(this.audio, 'water', { refDistance: 12, rolloff: 1.4, maxDistance: 2000 });
        const src = this.audio.noiseSource(false, 1);
        const filt = ctx.createBiquadFilter(); filt.type = 'lowpass'; filt.frequency.value = 900;
        const body = this.audio.noiseSource(true, 0.8);
        const bg = ctx.createGain(); bg.gain.value = 0.8;
        body.connect(bg).connect(em.input);
        src.connect(filt).connect(em.input);
        f = { em, filt };
        this.floods.set(o.compartment, f);
      }
      f.em.setPosition(toWorld(o.pos.x, o.pos.y, o.pos.z));
      const q = Math.abs(fl.state[o.compartment].netRate);
      f.em.setLevel(Math.min(2.2, Math.sqrt(q) * 0.35) * live);
      f.filt.frequency.setTargetAtTime(500 + Math.min(2500, q * 60), ctx.currentTime, 0.3);
    }
    for (const [k, f] of this.floods) if (!seen.has(k)) f.em.setLevel(0);
    for (let i = 0; i < fl.state.length; i++) {
      const ov = fl.state[i].overtopping;
      let em = this.cascades.get(i);
      if (!ov && !em) continue;
      if (!em) {
        em = new Emitter(this.audio, 'water', { refDistance: 10, rolloff: 1.5, maxDistance: 1500 });
        const src = this.audio.noiseSource(false, 0.9);
        const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 700; bp.Q.value = 0.4;
        src.connect(bp).connect(em.input);
        this.cascades.set(i, em);
      }
      const c = ph.compartments[i];
      em.setPosition(toWorld(c.xFwd, ph.hull.top(c.xFwd) - 4, 0));
      em.setLevel(ov ? 0.9 * live : 0);
    }

    // Whistle on the forward funnel
    const fx = ph.p.funnels[0].x + 5.5;
    this.whistle.setPosition(toWorld(fx, ph.p.funnelTopHeight - 6, 0), listener);
  }

  private chuff(em: Emitter, t: number, amp: number, rpm: number) {
    const ctx = this.audio.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.audio.noise;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 260 + rpm * 2 + Math.random() * 60; bp.Q.value = 1.2;
    const g = ctx.createGain();
    const dur = Math.min(0.16, 60 / (Math.max(rpm, 1) * 4) * 0.8);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(amp * 0.9, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(bp).connect(g).connect(em.input);
    src.start(t, Math.random() * 3); src.stop(t + dur + 0.02);
    // Mechanical knock (crosshead/valve gear)
    const o = ctx.createOscillator(); o.frequency.setValueAtTime(70, t); o.frequency.exponentialRampToValueAtTime(38, t + 0.08);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0, t); og.gain.linearRampToValueAtTime(amp * 0.6, t + 0.004); og.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
    o.connect(og).connect(em.input); o.start(t); o.stop(t + 0.12);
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
  private oscs: OscillatorNode[] = [];
  blowing = false;
  /** Fired when the valve opens/closes (drives the visible steam plume). */
  onChange: ((on: boolean) => void) | null = null;

  constructor(private audio: AudioEngine, freqs = [110, 138.6, 164.8], group: 'horns' = 'horns') {
    const ctx = audio.ctx;
    this.em = new Emitter(audio, group, { refDistance: 260, rolloff: 1, maxDistance: 20000, propagationDelay: true });
    this.em.setLevel(1, 0.01);
    this.gate = ctx.createGain();
    this.gate.gain.value = 0;
    // Three bells blown hard: the overtones that steam at full pressure gives, which is also what small speakers can
    // reproduce of so deep a chord; and the note an octave down, felt more than heard.
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2600; lp.Q.value = 0.5;
    const drive = ctx.createWaveShaper(), curve = new Float32Array(1025);
    for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh(2.6 * (i / 512 - 1) + 0.25) - Math.tanh(0.25);
    drive.curve = curve; drive.oversample = '2x';
    const body = ctx.createBiquadFilter(); body.type = 'peaking'; body.frequency.value = 520; body.Q.value = 0.8; body.gain.value = 6;
    const dc = ctx.createBiquadFilter(); dc.type = 'highpass'; dc.frequency.value = 35;
    drive.connect(body).connect(dc).connect(lp);
    const sub = ctx.createOscillator(), subG = ctx.createGain(); sub.frequency.value = freqs[0] / 2; subG.gain.value = 0.22; sub.connect(subG).connect(drive); sub.start();
    this.oscs.push(sub);
    for (const f of freqs) {
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f;
      const vib = ctx.createOscillator(); vib.frequency.value = 4.5 + Math.random();
      const vg = ctx.createGain(); vg.gain.value = f * 0.003;
      vib.connect(vg).connect(o.frequency); vib.start();
      const g = ctx.createGain(); g.gain.value = 0.26;
      o.connect(g).connect(drive); o.start();
      this.oscs.push(o);
    }
    const breath = audio.noiseSource(false, 1);
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1400; bp.Q.value = 0.6;
    const bg = ctx.createGain(); bg.gain.value = 0.16;
    breath.connect(bp).connect(bg).connect(this.gate);
    lp.connect(this.gate);
    this.gate.connect(this.em.input);
  }

  setPosition(p: P3, listener: P3) { this.em.setPosition(p, listener); }

  set(on: boolean) {
    if (on === this.blowing) return;
    this.blowing = on;
    const ctx = this.audio.ctx, t = ctx.currentTime;
    const g = this.gate.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    if (on) {
      // Steam builds pressure: a short rise in level and pitch.
      g.linearRampToValueAtTime(1.3, t + 0.3);
      for (const o of this.oscs) { o.detune.setValueAtTime(-60, t); o.detune.linearRampToValueAtTime(0, t + 0.4); }
      this.audio.caption('[Ship\'s whistle — deep triple chime]', 2.5);
    } else {
      g.linearRampToValueAtTime(0, t + 0.6);
      for (const o of this.oscs) o.detune.linearRampToValueAtTime(-40, t + 0.6);
    }
    this.onChange?.(on);
  }
}
