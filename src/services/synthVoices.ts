/**
 * Built-in music and sound-effect voices, scheduled at an explicit time on any audio context.
 * Live playback schedules them at "now" on the real-time context; the frame-accurate export
 * schedules every beat at its exact step time on an OfflineAudioContext.
 */
import type { BuiltinTrackId } from '../types/editor';

export function scheduleSfx(
  ctx: BaseAudioContext,
  dest: AudioNode,
  trackId: BuiltinTrackId,
  volumeNorm: number,
  when: number
) {
  if (volumeNorm <= 0.01) return;
  const now = when;
  const vol = Math.min(1, volumeNorm) * 0.5;

  if (trackId === 'sfx_whoosh') {
    const bufferSize = Math.floor(ctx.sampleRate * 0.65);
    const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const out = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) out[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(280, now);
    filter.frequency.exponentialRampToValueAtTime(2400, now + 0.3);
    filter.frequency.exponentialRampToValueAtTime(420, now + 0.6);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.01, now);
    gain.gain.linearRampToValueAtTime(vol, now + 0.25);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.62);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    src.start(now);
    return;
  }

  if (trackId === 'sfx_slash') {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(2600, now);
    osc.frequency.exponentialRampToValueAtTime(440, now + 0.22);
    gain.gain.setValueAtTime(vol * 0.65, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(now);
    osc.stop(now + 0.28);
    return;
  }

  if (trackId === 'sfx_impact') {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(160, now);
    osc.frequency.exponentialRampToValueAtTime(32, now + 0.55);
    gain.gain.setValueAtTime(vol * 1.1, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.6);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(now);
    osc.stop(now + 0.62);
    return;
  }

  if (trackId === 'sfx_glitch') {
    for (let i = 0; i < 4; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(400 + i * 520, now + i * 0.05);
      gain.gain.setValueAtTime(vol * 0.35, now + i * 0.05);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.05 + 0.04);
      osc.connect(gain);
      gain.connect(dest);
      osc.start(now + i * 0.05);
      osc.stop(now + i * 0.05 + 0.045);
    }
  }
}

export function scheduleSynthBeat(
  ctx: BaseAudioContext,
  dest: AudioNode,
  trackId: BuiltinTrackId,
  step: number,
  volumeNorm: number,
  when: number
) {
  if (trackId.startsWith('sfx_')) {
    if (step === 0) {
      scheduleSfx(ctx, dest, trackId, volumeNorm, when);
    }
    return;
  }

  if (volumeNorm <= 0.01) return;

  const now = when;
  const vol = Math.min(1, Math.max(0, volumeNorm)) * 0.35;

  const kickSteps =
    trackId === 'boss_rush'
      ? [0, 3, 6, 10, 12]
      : trackId === 'lofi_sakura'
        ? [0, 6, 10]
        : [0, 4, 8, 12];

  if (kickSteps.includes(step % 16)) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(trackId === 'phonk_drive' ? 145 : 120, now);
    osc.frequency.exponentialRampToValueAtTime(38, now + 0.14);
    gain.gain.setValueAtTime(vol * 1.1, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(now);
    osc.stop(now + 0.2);
  }

  if (step % 16 === 4 || step % 16 === 12) {
    const bufferSize = ctx.sampleRate * 0.1;
    const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const output = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      output[i] = Math.random() * 2 - 1;
    }
    const whiteNoise = ctx.createBufferSource();
    whiteNoise.buffer = noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = trackId === 'lofi_sakura' ? 950 : 1800;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(vol * 0.55, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    whiteNoise.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    whiteNoise.start(now);
  }

  if (step % 2 === 0) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(7200, now);
    gain.gain.setValueAtTime(vol * 0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.03);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(now);
    osc.stop(now + 0.035);
  }

  if (step % 2 === 0) {
    const scaleMap: Record<'phonk_drive' | 'shibuya_synth' | 'boss_rush' | 'lofi_sakura', number[]> = {
      phonk_drive: [110, 130.81, 146.83, 164.81, 196, 164.81, 146.83, 130.81],
      shibuya_synth: [220, 261.63, 329.63, 392, 440, 392, 329.63, 293.66],
      boss_rush: [82.41, 82.41, 98, 110, 123.47, 110, 98, 73.42],
      lofi_sakura: [261.63, 311.13, 392, 466.16, 392, 349.23, 311.13, 293.66],
    };
    const notes = scaleMap[trackId as keyof typeof scaleMap] ?? scaleMap.phonk_drive;
    const freq = notes[(step / 2) % notes.length];
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = trackId === 'lofi_sakura' ? 'triangle' : 'sawtooth';
    osc.frequency.setValueAtTime(freq, now);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(trackId === 'lofi_sakura' ? 900 : 2100, now);

    gain.gain.setValueAtTime(vol * 0.38, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    osc.start(now);
    osc.stop(now + 0.18);
  }
}
