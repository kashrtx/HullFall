import { AudioEngine, Emitter, type P3 } from './AudioEngine';
import type { ShipPhysics } from '../ship/ShipPhysics';
import { clamp } from '../core/math';

type ToWorld = (x: number, y: number, z: number) => P3;

/** Stations along her waterline where the sea is listened for, and the load waterline (m over the keel). */
const STATIONS = 12, WATERLINE = 10.5;

/**
 * A loop of separate soft events cut from `src`: each rises, falls away and leaves a gap before the next.
 * (Noise that only runs on, however it is filtered, is heard as wind: never use it for water or smoke.)
 */
function eventLoop(ctx: BaseAudioContext, src: AudioBuffer, secs: number, gap: readonly [number, number], dur: readonly [number, number]) {
  const rate = src.sampleRate, len = Math.round(rate * secs), out = ctx.createBuffer(1, len, rate), d = out.getChannelData(0), s = src.getChannelData(0);
  for (let t = 0; t < secs - gap[0] / 2; t += gap[0] + Math.random() * (gap[1] - gap[0])) {
    const n = Math.min(s.length, Math.round(rate * (dur[0] + Math.random() * (dur[1] - dur[0])))), rise = n * 0.3;
    const from = Math.floor(Math.random() * (s.length - n)), at = Math.round(t * rate), amp = 0.4 + 0.6 * Math.random();
    for (let i = 0; i < n; i++) {
      const e = i < rise ? 0.5 - 0.5 * Math.cos((Math.PI * i) / rise) : (0.5 + 0.5 * Math.cos((Math.PI * (i - rise)) / (n - rise))) ** 2;
      d[(at + i) % len] += s[from + i] * e * amp;
    }
  }
  return out;
}

/**
 * The small sounds of a ship lying on the sea: the water washing along her side (the recording of waves, a wash
 * at a time) and, only close by a funnel, the soft breath of its smoke. From the orbit camera the washes sit a
 * little over the open sea and the smoke is inaudible. Both are put away on the menus, which have their own sound.
 */
export class ShipAmbience {
  private readonly surf: Emitter;
  private nextShore = 0;
  private nextCreak = 0;
  private readonly laps: Emitter[] = [];
  private readonly funnels: { em: Emitter; index: number; x: number }[] = [];

  /**
   * @param waves the recording of waves, once it has loaded
   * @param funnelDown which funnels have fallen
   */
  constructor(private readonly audio: AudioEngine, private readonly phys: ShipPhysics, waves: Promise<AudioBuffer | null>, private readonly funnelDown: readonly boolean[]) {
    const a = audio, ctx = a.ctx;
    this.surf = new Emitter(a, 'ambience', { refDistance: 85, rolloff: 1, maxDistance: 800 });
    a.recordings.bed('wake', this.surf.input, 0.32, 0.79);
    const play = (em: Emitter, buf: AudioBuffer, rate: number, low: number, high: number) => {
      const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = low;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = high;
      a.loop(buf, rate).connect(hp).connect(lp).connect(em.input);
    };
    for (let side = 0; side < 2; side++) this.laps.push(new Emitter(a, 'water', { refDistance: 35, rolloff: 0.8, maxDistance: 1500 }));
    void waves.then((w) => {
      if (!w) return;
      play(this.laps[0], eventLoop(ctx, w, 23, [1.7, 3.4], [1.5, 2.5]), 0.82, 180, 1500);
      play(this.laps[1], eventLoop(ctx, w, 19, [2.2, 4.2], [1.3, 2.3]), 0.7, 180, 1300);
    });

    const breath = eventLoop(ctx, a.brown, 17, [1.6, 3.2], [0.8, 1.4]);
    phys.p.funnels.forEach((f, index) => {
      if (!f.smoke) return;
      const em = new Emitter(a, 'engines', { refDistance: 14, rolloff: 1.6, maxDistance: 400 });
      play(em, breath, 0.9 + index * 0.07, 70, 260);
      this.funnels.push({ em, index, x: f.x });
    });
  }

  /**
   * @param paused time stands still (no smoke; the sea still laps)
   * @param onMenu the main menu or loading screen is up
   */
  update(toWorld: ToWorld, ear: P3, paused: boolean, onMenu: boolean) {
    if (!this.audio.running) return;
    const ph = this.phys, pr = ph.propulsion;
    // (Both are sounds of the air: left behind within a few metres on the way down.)
    const heard = onMenu ? 0 : Math.exp(Math.min(0, ear.y) / 4);

    // Probe the shoreline twice a second, independent of frame rate.
    const t = this.audio.ctx.currentTime;
    if (t >= this.nextShore) {
      this.nextShore = t + 0.5;
      let shore: P3 | undefined;
      for (const r of [30, 95, 210]) {
        for (let j = 0; j < 12; j++) {
          const x = ear.x + r * Math.cos(j * Math.PI / 6), z = ear.z + r * Math.sin(j * Math.PI / 6);
          if (ph.groundY(x, z) > -2) { shore = { x, y: 0, z }; break; }
        }
        if (shore) break;
      }
      if (shore) this.surf.setPosition(shore);
      this.surf.setLevel(shore ? heard * 0.65 : 0, 0.65);
    }
    if (!paused && !onMenu && t >= this.nextCreak) {
      this.nextCreak = t + 8 + Math.random() * 17;
      const em = new Emitter(this.audio, 'ambience', { refDistance: 33, maxDistance: 700, rolloff: 1 });
      em.setPosition(toWorld(50 + Math.random() * 140, 22, 0));
      em.setLevel(0.095 * heard);
      this.audio.recordings.hit('strain', em.input, t, 1, 1.2 + Math.random() * 0.65);
      setTimeout(() => em.dispose(), 5000);
    }

    // Where she is at the surface, as near the ear as that gets (a piece gone under has no waterline).
    const v = ph.body.linvel(), making = clamp(Math.hypot(v.x, v.z) / 6, 0, 1);
    for (let i = 0; i < 2; i++) {
      let best: P3 | null = null, previous: P3 | null = null, near = Infinity;
      for (let k = 0; k <= STATIONS; k++) {
        const x = 4 + ((ph.p.lengthBP - 8) * k) / STATIONS, y = Math.min(WATERLINE, ph.hull.top(x));
        const p = toWorld(x, y, (i ? 1 : -1) * ph.hull.halfBreadth(x, y));
        if (Math.abs(p.y) > 14) { previous = null; continue; }
        // Project onto the waterline between stations. Picking the nearest
        // station alone made the sound jump 21 metres as the ear moved.
        const a: P3 = previous ?? p;
        const dx = p.x - a.x, dz = p.z - a.z;
        const u = clamp(((ear.x - a.x) * dx + (ear.z - a.z) * dz) / Math.max(1e-6, dx * dx + dz * dz), 0, 1);
        const px = a.x + dx * u, pz = a.z + dz * u;
        const d = (px - ear.x) ** 2 + (pz - ear.z) ** 2;
        if (d < near) { near = d; best = { x: px, y: 0, z: pz }; }
        previous = p;
      }
      if (best) this.laps[i].setPosition(best);
      // (Under way the bow wave and the wash take over.)
      this.laps[i].setLevel(best ? 1.05 * (1 - 0.5 * making) * heard : 0, 0.4);
    }

    for (const f of this.funnels) {
      const p = toWorld(f.x, ph.p.funnelTopHeight - 2, 0), drawing = pr.steamAvailable * (pr.fires[f.index] ?? 1);
      f.em.setPosition(p);
      f.em.setLevel(paused || this.funnelDown[f.index] || p.y < 0.5 ? 0 : drawing * (0.16 + 0.06 * pr.firing) * heard, 0.5);
    }
  }
}
