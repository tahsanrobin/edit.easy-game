import type { AudioClip, BuiltinTrackId } from '../types/editor';

export function getAudioSpeed(clip: AudioClip): number {
  const s = clip.speed ?? 1;
  if (!Number.isFinite(s)) return 1;
  return Math.max(0.25, Math.min(4, s));
}

export function getAudioTrimStart(clip: AudioClip): number {
  const ts = clip.trimStart ?? 0;
  if (!Number.isFinite(ts)) return 0;
  return Math.max(0, ts);
}

export function getAudioOriginalDuration(clip: AudioClip): number {
  const speed = getAudioSpeed(clip);
  const trimStart = getAudioTrimStart(clip);
  const fallback = trimStart + Math.max(0.2, clip.duration) * speed;
  const orig = clip.originalDuration ?? clip.trimEnd ?? fallback;
  if (!Number.isFinite(orig) || orig <= 0.2) return Math.max(0.2, fallback);
  return Math.max(orig, trimStart + 0.2);
}

export function getAudioTrimEnd(clip: AudioClip): number {
  const speed = getAudioSpeed(clip);
  const trimStart = getAudioTrimStart(clip);
  const orig = getAudioOriginalDuration(clip);
  const rawEnd = clip.trimEnd ?? trimStart + Math.max(0.2, clip.duration) * speed;
  return Math.min(orig, Math.max(trimStart + 0.2, rawEnd));
}

export function getAudioEffectiveDuration(clip: AudioClip): number {
  if (
    clip.trimStart === undefined &&
    clip.trimEnd === undefined &&
    (clip.speed === undefined || clip.speed === 1)
  ) {
    return Math.max(0.2, clip.duration);
  }
  const span = Math.max(0.2, getAudioTrimEnd(clip) - getAudioTrimStart(clip));
  return Math.max(0.2, Number((span / getAudioSpeed(clip)).toFixed(2)));
}

export function computeAudioMediaTime(clip: AudioClip, timelineTime: number): number {
  const speed = getAudioSpeed(clip);
  const trimStart = getAudioTrimStart(clip);
  const trimEnd = getAudioTrimEnd(clip);
  const elapsed = Math.max(0, timelineTime - clip.startTime);
  return Math.min(trimEnd, trimStart + elapsed * speed);
}

/**
 * Fade-in / fade-out gain (0..1) of an audio clip at a timeline time. Shared by live playback
 * and the offline export mixer so both apply identical fades.
 */
export function computeAudioFadeMultiplier(
  clip: AudioClip,
  currentTime: number,
  effectiveDuration: number
): number {
  if (clip.muted) return 0;
  const elapsed = Math.max(0, currentTime - clip.startTime);
  const remaining = Math.max(0, clip.startTime + effectiveDuration - currentTime);
  const fadeIn = Math.max(0, clip.fadeIn ?? 0);
  const fadeOut = Math.max(0, clip.fadeOut ?? 0);

  let mult = 1;
  if (fadeIn > 0.05 && elapsed < fadeIn) {
    mult *= elapsed / fadeIn;
  }
  if (fadeOut > 0.05 && remaining < fadeOut) {
    mult *= remaining / fadeOut;
  }
  return Math.min(1, Math.max(0, mult));
}

export function isAudioClipAudible(clip: AudioClip, allClips: AudioClip[]): boolean {
  if (clip.muted) return false;
  const anySolo = allClips.some((c) => Boolean(c.solo));
  if (anySolo && !clip.solo) return false;
  return true;
}

/**
 * Computes gain ducking multiplier (0.3..1.0) when an A1/A2 clip has `duckUnderVoice`
 * enabled and an audible A3 voice/commentary clip is active around `currentTime`.
 */
export function computeAudioDuckingMultiplier(
  clip: AudioClip,
  currentTime: number,
  allClips: AudioClip[]
): number {
  if (!clip.duckUnderVoice) return 1;
  const track = clip.track ?? 'A1';
  if (track === 'A3') return 1;

  const rampSec = 0.15;
  const duckTarget = 0.3;
  let minMult = 1;

  for (const other of allClips) {
    if ((other.track ?? 'A1') !== 'A3') continue;
    if (!isAudioClipAudible(other, allClips)) continue;
    if ((other.volume ?? 100) <= 0) continue;

    const effDur = getAudioEffectiveDuration(other);
    const start = Math.max(0, other.startTime);
    const end = start + effDur;
    if (currentTime < start || currentTime > end) continue;

    const sinceStart = currentTime - start;
    const untilEnd = end - currentTime;
    const edgeProgress = Math.min(1, sinceStart / rampSec, untilEnd / rampSec);
    const mult = 1 - (1 - duckTarget) * Math.max(0, Math.min(1, edgeProgress));
    if (mult < minMult) minMult = mult;
  }

  return Number(minMult.toFixed(3));
}

/**
 * Computes the latest end timestamp (in seconds) across all audible audio clips
 * (respecting mute, solo, volume > 0, and effective speed/trim duration).
 */
export function calculateAudioTracksEndTime(audioClips: AudioClip[]): number {
  let maxEnd = 0;
  for (const clip of audioClips) {
    if (!isAudioClipAudible(clip, audioClips)) continue;
    if ((clip.volume ?? 100) <= 0) continue;
    const dur = getAudioEffectiveDuration(clip);
    if (!Number.isFinite(dur) || dur <= 0) continue;
    const end = Math.max(0, clip.startTime) + dur;
    if (end > maxEnd) maxEnd = end;
  }
  return Number(maxEnd.toFixed(2));
}

/**
 * Returns the full effective project duration covering both visual tracks and audible audio tracks.
 */
export function calculateEffectiveTimelineEnd(
  visualDuration: number,
  audioClips: AudioClip[]
): number {
  const safeVisual = Number.isFinite(visualDuration) ? Math.max(0, visualDuration) : 0;
  const audioEnd = calculateAudioTracksEndTime(audioClips);
  return Number(Math.max(safeVisual, audioEnd).toFixed(2));
}

export function splitAudioClipAtTime(
  clip: AudioClip,
  timelineTime: number
): [AudioClip, AudioClip] | null {
  const effectiveDuration = getAudioEffectiveDuration(clip);
  const offsetTimeline = timelineTime - clip.startTime;
  if (offsetTimeline <= 0.15 || offsetTimeline >= effectiveDuration - 0.15) {
    return null;
  }

  const speed = getAudioSpeed(clip);
  const trimStart = getAudioTrimStart(clip);
  const trimEnd = getAudioTrimEnd(clip);
  const origDur = getAudioOriginalDuration(clip);
  const splitMediaTime = Number((trimStart + offsetTimeline * speed).toFixed(2));

  if (splitMediaTime <= trimStart + 0.15 || splitMediaTime >= trimEnd - 0.15) {
    return null;
  }

  const dur1 = Number(((splitMediaTime - trimStart) / speed).toFixed(2));
  const dur2 = Number(((trimEnd - splitMediaTime) / speed).toFixed(2));

  const first: AudioClip = {
    ...clip,
    originalDuration: origDur,
    trimStart,
    trimEnd: splitMediaTime,
    duration: dur1,
    speed,
    waveformPeaks: clip.waveformPeaks,
  };

  const second: AudioClip = {
    ...clip,
    id: `aud_${Date.now()}_split_${Math.random().toString(36).slice(2, 5)}`,
    name: `${clip.name} (2)`,
    startTime: Number(timelineTime.toFixed(2)),
    originalDuration: origDur,
    trimStart: splitMediaTime,
    trimEnd,
    duration: dur2,
    speed,
    waveformPeaks: clip.waveformPeaks,
  };

  return [first, second];
}

/**
 * Samples decoded waveform peaks (or synth envelope peaks) for the active [trimStart, trimEnd] window.
 */
export function getActiveAudioWaveformBars(clip: AudioClip, barCount: number): number[] {
  if (barCount <= 0) return [];
  const sourcePeaks =
    clip.sourceType === 'builtin'
      ? clip.waveformPeaks && clip.waveformPeaks.length > 0
        ? clip.waveformPeaks
        : computeBuiltinTrackWaveformPeaks(clip.builtinTrackId, Math.max(32, barCount))
      : clip.waveformPeaks ?? [];

  if (sourcePeaks.length === 0) return [];

  const origDur = getAudioOriginalDuration(clip);
  const trimStart = getAudioTrimStart(clip);
  const trimEnd = getAudioTrimEnd(clip);
  const startRatio = origDur > 0 ? Math.max(0, Math.min(1, trimStart / origDur)) : 0;
  const endRatio = origDur > 0 ? Math.max(startRatio + 0.01, Math.min(1, trimEnd / origDur)) : 1;

  const startIdx = Math.floor(startRatio * sourcePeaks.length);
  const endIdx = Math.max(startIdx + 1, Math.ceil(endRatio * sourcePeaks.length));
  const slice = sourcePeaks.slice(startIdx, endIdx);
  if (slice.length === 0) return [];

  const bars: number[] = [];
  for (let i = 0; i < barCount; i++) {
    const pos = (i / Math.max(1, barCount)) * slice.length;
    const idx = Math.min(slice.length - 1, Math.floor(pos));
    bars.push(slice[idx]);
  }
  return bars;
}

export function extractWaveformPeaksFromChannelData(
  channels: Float32Array[],
  sampleBuckets = 72
): number[] {
  if (channels.length === 0 || sampleBuckets <= 0) return [];
  const length = channels[0].length;
  if (length === 0) return [];

  const buckets = Math.min(sampleBuckets, length);
  const blockSize = Math.max(1, Math.floor(length / buckets));
  const rawPeaks: number[] = [];
  let maxPeak = 0;

  for (let i = 0; i < buckets; i++) {
    const start = i * blockSize;
    const end = i === buckets - 1 ? length : Math.min(length, start + blockSize);
    const stride = Math.max(1, Math.floor((end - start) / 64));
    let peak = 0;

    for (let ch = 0; ch < channels.length; ch++) {
      const data = channels[ch];
      for (let j = start; j < end; j += stride) {
        const abs = Math.abs(data[j]);
        if (abs > peak) peak = abs;
      }
    }

    rawPeaks.push(peak);
    if (peak > maxPeak) maxPeak = peak;
  }

  if (maxPeak <= 0.0001) {
    return rawPeaks.map(() => 0.08);
  }

  return rawPeaks.map((p) => Number(Math.max(0.06, Math.min(1, p / maxPeak)).toFixed(3)));
}

export function extractWaveformPeaksFromAudioBuffer(
  audioBuffer: AudioBuffer,
  sampleBuckets = 72
): number[] {
  const channels: Float32Array[] = [];
  for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
    channels.push(audioBuffer.getChannelData(c));
  }
  return extractWaveformPeaksFromChannelData(channels, sampleBuckets);
}

/**
 * Deterministic synth envelope peaks matching each built-in track's actual beat/SFX shape.
 */
export function computeBuiltinTrackWaveformPeaks(
  trackId?: BuiltinTrackId,
  buckets = 56
): number[] {
  if (!trackId) return [];
  const peaks: number[] = [];
  for (let i = 0; i < buckets; i++) {
    const p = i / Math.max(1, buckets - 1);
    if (trackId === 'sfx_whoosh') {
      peaks.push(Number((0.15 + Math.sin(p * Math.PI) * 0.85).toFixed(3)));
    } else if (trackId === 'sfx_slash') {
      peaks.push(Number(Math.max(0.08, Math.pow(1 - p, 1.8)).toFixed(3)));
    } else if (trackId === 'sfx_impact') {
      peaks.push(Number(Math.max(0.08, Math.exp(-p * 3.5)).toFixed(3)));
    } else if (trackId === 'sfx_glitch') {
      const burst = i % 4 === 0 || i % 7 === 0 ? 0.92 : 0.25;
      peaks.push(Number((burst * (1 - p * 0.4)).toFixed(3)));
    } else {
      const step = i % 16;
      const isKick =
        trackId === 'boss_rush'
          ? [0, 3, 6, 10, 12].includes(step)
          : trackId === 'lofi_sakura'
            ? [0, 6, 10].includes(step)
            : [0, 4, 8, 12].includes(step);
      const isSnare = step === 4 || step === 12;
      const val = isKick ? 0.94 : isSnare ? 0.78 : step % 2 === 0 ? 0.5 : 0.26;
      peaks.push(val);
    }
  }
  return peaks;
}

async function decodeArrayBufferWithAudioContext(
  arrayBuffer: ArrayBuffer,
  sampleBuckets = 72
): Promise<{ peaks: number[]; duration?: number }> {
  if (typeof window === 'undefined') return { peaks: [] };
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return { peaks: [] };

  let ctx: AudioContext | null = null;
  try {
    ctx = new AudioCtx();
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    const peaks = extractWaveformPeaksFromAudioBuffer(decoded, sampleBuckets);
    return {
      peaks,
      duration: Number.isFinite(decoded.duration) && decoded.duration > 0 ? decoded.duration : undefined,
    };
  } catch {
    return { peaks: [] };
  } finally {
    if (ctx) {
      ctx.close().catch(() => {});
    }
  }
}

export async function decodeAudioPeaksFromFile(
  file: File,
  sampleBuckets = 72
): Promise<{ peaks: number[]; duration?: number }> {
  try {
    const buffer = await file.arrayBuffer();
    return await decodeArrayBufferWithAudioContext(buffer, sampleBuckets);
  } catch {
    return { peaks: [] };
  }
}

export async function decodeAudioPeaksFromUrl(
  url: string,
  sampleBuckets = 72
): Promise<{ peaks: number[]; duration?: number }> {
  try {
    const res = await fetch(url);
    if (!res.ok) return { peaks: [] };
    const buffer = await res.arrayBuffer();
    return await decodeArrayBufferWithAudioContext(buffer, sampleBuckets);
  } catch {
    return { peaks: [] };
  }
}
