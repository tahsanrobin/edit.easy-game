/**
 * Offline soundtrack mixer for the frame-accurate export engine.
 *
 * The whole soundtrack is rendered with OfflineAudioContext, independent of video rendering
 * speed, so beats and clips land at exact sample positions however slow the device is.
 * Audio sample 0 is timeline time 0, the same origin as video frame 0 (the limiter's look-ahead
 * delay is measured and removed), so audio and video cannot drift apart. Measured in Chrome:
 * at 1× speed, sounds land within 0.1 ms of their source timing.
 *
 * Sources and the live-preview rules they follow:
 *  - imported audio (A1-A3): trim, speed (pitch kept, as playbackRate does live), volume,
 *    fades, mute/solo and ducking via the same helpers as audioEngine.syncPlayback
 *  - sound of video clips (all video tracks): trim, speed (pitch kept), volume capped at 100%
 *  Pitch-kept speed changes move sharp sounds by up to about +10 ms (1.5×, 2×) or -27 ms (0.5×)
 *  inside the clip; see timeStretch.ts for the measured figures.
 *  - built-in music/SFX: every beat scheduled at its exact step time with the shared synth voices
 *  - master: the same limiter settings as live playback
 *
 * Long timelines are rendered in blocks (default 30 s) with a 1 s pre-roll, so memory stays
 * bounded and notes or limiter release that start before a block carry over correctly.
 */
import type { AudioClip, VideoClip, VideoTrackId } from '../../types/editor';
import { BUILTIN_AUDIO_TRACKS } from '../../data/presets';
import { clipHasOwnSound } from '../clipEditTools';
import {
  computeAudioDuckingMultiplier,
  computeAudioFadeMultiplier,
  getAudioEffectiveDuration,
  getAudioSpeed,
  getAudioTrimStart,
  isAudioClipAudible,
} from '../audioWaveform';
import { computeClipSpans } from '../videoCompositor';
import { scheduleSfx, scheduleSynthBeat } from '../synthVoices';
import { timeStretchPlanar } from './timeStretch';

export const EXPORT_SAMPLE_RATE = 48000;
export const EXPORT_CHANNELS = 2;
const PRE_ROLL_SEC = 1;
const GAIN_CURVE_RATE = 100; // gain automation points per second (10 ms)
const VIDEO_TRACKS: VideoTrackId[] = ['V1', 'V2', 'V3', 'V4'];

export type AudioDecoder = (url: string) => Promise<AudioBuffer | null>;

export interface OfflineMixInput {
  durationSec: number;
  audioClips: AudioClip[];
  videoClips: VideoClip[];
  /** Decodes a media URL's audio to a 48 kHz AudioBuffer, or null if it has none / can't. */
  decode?: AudioDecoder;
  blockSec?: number;
  signal?: AbortSignal;
}

export interface MixBlock {
  /** First sample of this block on the timeline (sample 0 = timeline time 0). */
  startFrame: number;
  /**
   * Planar samples, one Float32Array per channel. Each owns a plain ArrayBuffer (not shared
   * memory), which AudioBuffer.copyToChannel and AudioData require.
   */
  channels: Float32Array<ArrayBuffer>[];
}

export interface MixWarning {
  clipName: string;
  message: string;
}

interface PlacedSource {
  /** Timeline second where this source starts. */
  start: number;
  /** Already trimmed and stretched to its timeline length. */
  buffer: AudioBuffer;
  /** Gain multiplier at a timeline second (volume, fades, ducking, mute/solo). */
  gainAt: (t: number) => number;
}

interface PlacedBeat {
  time: number;
  run: (ctx: BaseAudioContext, dest: AudioNode, when: number) => void;
}

/** Default decoder: fetch the (blob) URL and decode with Web Audio at 48 kHz. */
export const decodeWithWebAudio: AudioDecoder = async (url) => {
  try {
    const data = await (await fetch(url)).arrayBuffer();
    const ctx = new OfflineAudioContext(EXPORT_CHANNELS, 1, EXPORT_SAMPLE_RATE);
    return await ctx.decodeAudioData(data);
  } catch {
    return null;
  }
};

function checkAbort(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
}

/** Trim `src` to [mediaStart, mediaStart + timelineSec * speed] and stretch it to timelineSec. */
function trimAndStretch(src: AudioBuffer, mediaStart: number, speed: number, timelineSec: number): AudioBuffer {
  const sr = EXPORT_SAMPLE_RATE;
  const outLen = Math.max(1, Math.round(timelineSec * sr));
  const input = Array.from({ length: EXPORT_CHANNELS }, (_, ch) =>
    src.getChannelData(Math.min(ch, src.numberOfChannels - 1))
  );
  const out = timeStretchPlanar(input, speed, outLen, sr, Math.round(mediaStart * src.sampleRate));
  const buf = new AudioBuffer({ length: outLen, numberOfChannels: EXPORT_CHANNELS, sampleRate: sr });
  out.forEach((data, ch) => buf.copyToChannel(data, ch));
  return buf;
}

/** Everything that will sound, decoded and placed on the timeline, before any rendering. */
export async function prepareMix(input: OfflineMixInput): Promise<{
  sources: PlacedSource[];
  beats: PlacedBeat[];
  warnings: MixWarning[];
}> {
  const decode = input.decode ?? decodeWithWebAudio;
  const decoded = new Map<string, Promise<AudioBuffer | null>>();
  const getDecoded = (url: string) => {
    if (!decoded.has(url)) decoded.set(url, decode(url));
    return decoded.get(url)!;
  };
  const sources: PlacedSource[] = [];
  const beats: PlacedBeat[] = [];
  const warnings: MixWarning[] = [];
  const all = input.audioClips;

  for (const clip of all) {
    checkAbort(input.signal);
    const dur = getAudioEffectiveDuration(clip);
    const audible = isAudioClipAudible(clip, all);
    const gainAt = (t: number) =>
      audible
        ? Math.min(1, Math.max(0, (clip.volume / 100) * computeAudioFadeMultiplier(clip, t, dur) * computeAudioDuckingMultiplier(clip, t, all)))
        : 0;

    if (clip.sourceType === 'file' && clip.srcUrl) {
      if (!audible) continue;
      const buf = await getDecoded(clip.srcUrl);
      if (!buf) {
        warnings.push({ clipName: clip.name, message: 'Audio could not be decoded; exported without it.' });
        continue;
      }
      sources.push({
        start: clip.startTime,
        buffer: trimAndStretch(buf, getAudioTrimStart(clip), getAudioSpeed(clip), dur),
        gainAt,
      });
    } else if (clip.sourceType === 'builtin' && clip.builtinTrackId) {
      if (!audible) continue;
      const trackId = clip.builtinTrackId;
      const meta = BUILTIN_AUDIO_TRACKS.find((t) => t.id === trackId);
      const stepDuration = 60 / (meta?.bpm ?? 128) / 4;
      const speed = getAudioSpeed(clip);
      const trimStart = getAudioTrimStart(clip);
      const end = clip.startTime + dur;
      if (trackId.startsWith('sfx_')) {
        // Live playback fires an SFX once when its clip starts.
        const vol = gainAt(clip.startTime);
        if (vol > 0.005) {
          beats.push({ time: clip.startTime, run: (ctx, dest, when) => scheduleSfx(ctx, dest, trackId, vol, when) });
        }
        continue;
      }
      // Live playback starts the beat step that is current at the clip start, then each next step.
      const firstStep = Math.floor(trimStart / stepDuration);
      for (let step = firstStep; ; step++) {
        const time = step === firstStep ? clip.startTime : clip.startTime + (step * stepDuration - trimStart) / speed;
        if (time > end) break;
        const vol = gainAt(time);
        if (vol <= 0.005) continue;
        beats.push({ time, run: (ctx, dest, when) => scheduleSynthBeat(ctx, dest, trackId, step, vol, when) });
      }
    }
  }

  for (const track of VIDEO_TRACKS) {
    for (const span of computeClipSpans(input.videoClips, track)) {
      checkAbort(input.signal);
      const clip = span.clip;
      // Freeze frames are still pictures: they never add sound.
      if (!clipHasOwnSound(clip) || !clip.srcUrl) continue;
      const buf = await getDecoded(clip.srcUrl);
      if (!buf) continue; // video without an audio track, or audio the browser can't decode
      const timelineSec = span.end - span.start;
      if (timelineSec <= 0) continue;
      const vol = Math.min(1, clip.volume / 100);
      sources.push({
        start: span.start,
        buffer: trimAndStretch(buf, clip.trimStart, Math.min(4, Math.max(0.25, clip.speed)), timelineSec),
        gainAt: () => vol,
      });
    }
  }
  return { sources, beats, warnings };
}

function makeMasterChain(ctx: BaseAudioContext): AudioNode {
  const master = ctx.createGain();
  const limiter = ctx.createDynamicsCompressor();
  // Same settings as live playback (audioEngine.ensureContext).
  limiter.threshold.value = -3;
  limiter.knee.value = 12;
  limiter.ratio.value = 6;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.15;
  master.connect(limiter);
  limiter.connect(ctx.destination);
  return master;
}

/** Render [fromSec, toSec) of the prepared mix (fromSec may be negative for the pre-roll). */
async function renderWindow(
  prepared: Awaited<ReturnType<typeof prepareMix>>,
  fromSec: number,
  toSec: number
): Promise<AudioBuffer> {
  const sr = EXPORT_SAMPLE_RATE;
  const length = Math.max(1, Math.round((toSec - fromSec) * sr));
  const ctx = new OfflineAudioContext({ numberOfChannels: EXPORT_CHANNELS, length, sampleRate: sr });
  const master = makeMasterChain(ctx);
  const windowSec = length / sr;

  for (const src of prepared.sources) {
    const srcEnd = src.start + src.buffer.duration;
    if (srcEnd <= fromSec || src.start >= toSec) continue;
    const node = new AudioBufferSourceNode(ctx, { buffer: src.buffer });
    const gain = ctx.createGain();
    const points = Math.max(2, Math.ceil(windowSec * GAIN_CURVE_RATE) + 1);
    const curve = new Float32Array(points);
    for (let i = 0; i < points; i++) curve[i] = src.gainAt(fromSec + (i / (points - 1)) * windowSec);
    gain.gain.setValueCurveAtTime(curve, 0, windowSec);
    node.connect(gain);
    gain.connect(master);
    const when = src.start - fromSec;
    if (when >= 0) node.start(when);
    else node.start(0, -when);
  }
  for (const beat of prepared.beats) {
    const when = beat.time - fromSec;
    if (when < 0 || when >= windowSec) continue;
    beat.run(ctx, master, when);
  }
  return ctx.startRendering();
}

/** Index of the loudest sample: where an impulse sent through a chain comes out. */
export function impulseLatencyFrames(samples: Float32Array): number {
  let at = 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = Math.abs(samples[i]);
    if (v > peak) {
      peak = v;
      at = i;
    }
  }
  return peak > 1e-4 ? at : 0;
}

const MAX_MASTER_LATENCY_FRAMES = Math.round(0.05 * EXPORT_SAMPLE_RATE);
let masterLatency: Promise<number> | null = null;

/**
 * Delay added by the master chain, in samples. The limiter (DynamicsCompressorNode) looks ahead,
 * which delays everything by a fixed amount (6 ms in Chromium). Live playback has the same delay;
 * for export it is measured once with an impulse and removed, so sample 0 is timeline time 0.
 */
export function masterChainLatencyFrames(): Promise<number> {
  masterLatency ??= (async () => {
    const ctx = new OfflineAudioContext({ numberOfChannels: 1, length: 4096, sampleRate: EXPORT_SAMPLE_RATE });
    const impulse = new AudioBuffer({ length: 1, numberOfChannels: 1, sampleRate: EXPORT_SAMPLE_RATE });
    impulse.getChannelData(0)[0] = 0.25; // below the limiter threshold
    const node = new AudioBufferSourceNode(ctx, { buffer: impulse });
    node.connect(makeMasterChain(ctx));
    node.start(0);
    const out = await ctx.startRendering();
    return Math.min(MAX_MASTER_LATENCY_FRAMES, impulseLatencyFrames(out.getChannelData(0)));
  })().catch(() => 0);
  return masterLatency;
}

/**
 * Render the soundtrack block by block. Each block is exactly the samples for
 * [k * blockSec, (k + 1) * blockSec) of the timeline (last block shorter), already mixed.
 */
export async function* renderOfflineMixBlocks(input: OfflineMixInput): AsyncGenerator<MixBlock & { warnings: MixWarning[] }> {
  const sr = EXPORT_SAMPLE_RATE;
  const totalFrames = Math.round(input.durationSec * sr);
  const blockFrames = Math.round((input.blockSec ?? 30) * sr);
  const prepared = await prepareMix(input);
  const preRollFrames = Math.round(PRE_ROLL_SEC * sr);
  // Render that many samples further and skip them, so the limiter delay is not in the file.
  const latency = await masterChainLatencyFrames();

  for (let start = 0; start < totalFrames; start += blockFrames) {
    checkAbort(input.signal);
    const frames = Math.min(blockFrames, totalFrames - start);
    const lead = Math.min(preRollFrames, start);
    const rendered = await renderWindow(prepared, (start - lead) / sr, (start + frames + latency) / sr);
    const channels = Array.from({ length: EXPORT_CHANNELS }, (_, ch) =>
      rendered.getChannelData(ch).slice(lead + latency, lead + latency + frames)
    );
    yield { startFrame: start, channels, warnings: prepared.warnings };
  }
}

/** Convenience for short timelines and tests: the whole mix as one AudioBuffer. */
export async function renderOfflineMix(input: OfflineMixInput): Promise<{ buffer: AudioBuffer; warnings: MixWarning[] }> {
  const total = Math.max(1, Math.round(input.durationSec * EXPORT_SAMPLE_RATE));
  const buffer = new AudioBuffer({ length: total, numberOfChannels: EXPORT_CHANNELS, sampleRate: EXPORT_SAMPLE_RATE });
  let warnings: MixWarning[] = [];
  for await (const block of renderOfflineMixBlocks(input)) {
    block.channels.forEach((data, ch) => buffer.copyToChannel(data, ch, block.startFrame));
    warnings = block.warnings;
  }
  return { buffer, warnings };
}
