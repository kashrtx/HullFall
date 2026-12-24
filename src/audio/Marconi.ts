import type { AudioEngine } from './AudioEngine';

/** SOS is one continuous distress prosign with a one-unit gap between elements. */
export function marconi(audio: AudioEngine) {
  let busy = false;
  let key: AudioBuffer | undefined;
  return async () => {
    if (busy || !audio.running) return;
    busy = true;
    const ctx = audio.ctx;
    try {
      key ??= await ctx.decodeAudioData(await (await fetch(import.meta.env.BASE_URL + 'audio/marconi.wav')).arrayBuffer());
      let at = ctx.currentTime + 0.04;
      for (const units of [1,1,1,3,3,3,1,1,1]) {
        const length = units * 0.105;
        const tap = ctx.createBufferSource(), level = ctx.createGain();
        tap.buffer = key;
        level.gain.setValueAtTime(0, at).linearRampToValueAtTime(0.35, at + 0.006)
          .setValueAtTime(0.35, at + length - 0.01).linearRampToValueAtTime(0, at + length);
        tap.connect(level).connect(audio.groups.ui);
        // Skip the recording’s quiet attack so short dots last a full unit.
        tap.start(at, 0.06, length);
        at += length + 0.105;
      }
      audio.caption('[Marconi wireless · SOS · · · — — — · · ·]', 3);
    } catch (error) { console.warn('Wireless audio unavailable', error); }
    finally { setTimeout(() => { busy = false; }, 2700); }
  };
}
