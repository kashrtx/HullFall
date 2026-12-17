const clips = ['alarmCrowd', 'timber', 'return', 'plate', 'strain', 'fracture', 'blast', 'stroke', 'grind', 'gust', 'foam', 'inrush', 'wake', 'breaker'] as const;
type Clip = typeof clips[number];

/** Decode once per mixer. One-shots share the existing propagation, voice budget and spatial bus. */
export class Recordings {
  private buffers = new Map<Clip, AudioBuffer>();
  private ready = new Map<Clip, Promise<void>>();

  constructor(private ctx: AudioContext) {
    for (const key of clips) {
      this.ready.set(key, fetch(import.meta.env.BASE_URL + 'audio/' + key + '.mp3')
        .then(response => response.arrayBuffer())
        .then(data => ctx.decodeAudioData(data))
        .then(buffer => { this.buffers.set(key, buffer); })
        .catch(() => console.warn('Using fallback audio for', key)));
    }
  }

  private source(key: Clip, output: AudioNode, gain: number, rate: number) {
    const buffer = this.buffers.get(key);
    if (!buffer) return;
    const src = this.ctx.createBufferSource(), level = this.ctx.createGain();
    src.buffer = buffer;
    src.playbackRate.value = rate;
    level.gain.value = gain;
    src.connect(level).connect(output);
    src.onended = () => { src.disconnect(); level.disconnect(); };
    return src;
  }

  hit(key: Clip, output: AudioNode, time: number, gain: number, rate = 1) {
    this.source(key, output, gain, rate * (0.93 + Math.random() * 0.14))?.start(time);
  }

  /** Take a different, smoothly enveloped section for each contact. */
  burst(key: Clip, output: AudioNode, time: number, gain: number, rate: number, duration: number) {
    const buffer = this.buffers.get(key);
    if (!buffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    const length = Math.min(duration, buffer.duration / rate);
    const fade = this.ctx.createGain();
    src.connect(fade).connect(output);
    fade.gain.setValueAtTime(0, time);
    fade.gain.linearRampToValueAtTime(gain, time + length * 0.12);
    fade.gain.exponentialRampToValueAtTime(0.0001, time + length);
    src.onended = () => { src.disconnect(); fade.disconnect(); };
    src.playbackRate.value = rate;
    src.start(time, Math.random() * Math.max(0, src.buffer.duration - length * rate));
    src.stop(time + length);
  }

  bed(key: Clip, output: AudioNode, gain: number, rate = 1) {
    void this.ready.get(key)?.then(() => {
      // Decode can finish with the engine already at speed. Fade in from
      // silence even when the random loop offset lands on a pressure peak.
      const fade = this.ctx.createGain();
      fade.gain.value = 0;
      const src = this.source(key, fade, gain, rate);
      if (!src) return;
      fade.connect(output);
      fade.gain.setTargetAtTime(1, this.ctx.currentTime, 0.08);
      src.loop = true;
      src.start(0, Math.random() * src.buffer!.duration);
    });
  }
}
