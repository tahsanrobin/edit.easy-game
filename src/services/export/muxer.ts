/**
 * Muxer for the frame-accurate export engine: puts already-encoded video and audio into an MP4
 * or WebM file, using Mediabunny (MPL-2.0), and streams the file into exportStorage.
 *
 * Responsibilities are split on purpose:
 *  - codecLadder decides codecs and bitrates; our own VideoEncoder/AudioEncoder encode.
 *  - this module only packs encoded chunks into the container and writes the bytes out.
 *  - exportStorage decides where bytes go (private disk storage, or capped memory).
 *
 * Nothing is faked. finalize() refuses to produce a file unless:
 *  - every expected video frame arrived exactly once, stamped on the frame clock (frame i at i/fps),
 *  - video starts at 0, and audio (if any) starts at 0 (encoder priming may sit slightly before 0),
 *  - audio ends within one video frame (+50 ms) of the video end.
 *
 * Memory: MP4 uses fastStart: false (index written at the end) so media streams to storage instead
 * of being held in RAM. Mediabunny writes packets in time order across tracks, so the caller must
 * interleave tracks (e.g. a few seconds of audio, then the video up to that time). Feeding all
 * video before any audio would make Mediabunny hold the whole video in memory.
 *
 * Mediabunny is loaded only when an export starts, so it does not enlarge the app's main bundle.
 */
import type * as Mediabunny from 'mediabunny';
import type { ExportContainer } from './codecLadder';
import type { ExportOutputWriter } from './exportStorage';
import { frameTimestampUs, MICROSECONDS_PER_SECOND } from './frameClock';

export type MediabunnyModule = typeof Mediabunny;
export type MuxerVideoCodec = 'avc' | 'vp9' | 'vp8';
export type MuxerAudioCodec = 'aac' | 'opus';

/** Writes are grouped into blocks of this size before going to storage (fewer, larger writes). */
export const DEFAULT_WRITE_CHUNK_BYTES = 2 * 1024 * 1024;
/** Audio may start this early (encoder priming), but never later than AUDIO_START_LATE_TOLERANCE_SEC. */
export const AUDIO_START_EARLY_TOLERANCE_SEC = 0.1;
export const AUDIO_START_LATE_TOLERANCE_SEC = 0.001;
/** Extra allowance beyond one video frame for audio/video end mismatch (one AAC/Opus packet). */
export const AV_END_TOLERANCE_SEC = 0.05;

/** WebCodecs codec string → Mediabunny codec name. Unknown codecs are refused, not guessed. */
export function muxerVideoCodecFor(codec: string): MuxerVideoCodec {
  if (/^(avc1|avc3)\./.test(codec)) return 'avc';
  if (/^vp09\./.test(codec) || codec === 'vp9') return 'vp9';
  if (codec === 'vp8') return 'vp8';
  throw new Error(`Unsupported video codec for export: ${codec}`);
}

export function muxerAudioCodecFor(codec: string): MuxerAudioCodec {
  if (/^mp4a\.40\./.test(codec) || codec === 'aac') return 'aac';
  if (codec === 'opus') return 'opus';
  throw new Error(`Unsupported audio codec for export: ${codec}`);
}

const ALLOWED: Record<ExportContainer, { video: MuxerVideoCodec[]; audio: MuxerAudioCodec[] }> = {
  mp4: { video: ['avc'], audio: ['aac'] },
  webm: { video: ['vp9', 'vp8'], audio: ['opus'] },
};

/**
 * Opus priming length from an OpusHead header (the AudioEncoder's decoderConfig.description):
 * bytes 0–7 "OpusHead", 8 version, 9 channels, 10–11 pre-skip (little-endian, at 48 kHz).
 * Returns 0 when there is no valid header.
 */
export function opusPreSkipSamples(description: AllowSharedBufferSource | undefined | null): number {
  if (!description) return 0;
  const bytes = ArrayBuffer.isView(description)
    ? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
    : new Uint8Array(description);
  if (bytes.length < 12) return 0;
  const magic = String.fromCharCode(...bytes.subarray(0, 8));
  if (magic !== 'OpusHead') return 0;
  return bytes[10] | (bytes[11] << 8);
}

/** The parts of EncodedVideoChunk / EncodedAudioChunk the muxer uses (lets tests supply plain objects). */
export interface EncodedChunkLike {
  readonly type: 'key' | 'delta';
  /** Microseconds. */
  readonly timestamp: number;
  /** Microseconds. */
  readonly duration: number | null;
  readonly byteLength: number;
  copyTo(destination: Uint8Array): void;
}

export interface ExportMuxerOptions {
  container: ExportContainer;
  video: { codec: string; width: number; height: number; fps: number; bitrate: number };
  audio: { codec: string; sampleRate: number; numberOfChannels: number; bitrate: number } | null;
  writer: ExportOutputWriter;
  /** Exact number of video frames the frame clock will produce. */
  expectedFrameCount: number;
  signal?: AbortSignal;
  writeChunkBytes?: number;
  /** Override for tests; defaults to a dynamic import of 'mediabunny'. */
  loadMediabunny?: () => Promise<MediabunnyModule>;
}

export interface MuxResult {
  file: Blob;
  /** Full MIME type including codecs, e.g. video/mp4; codecs="avc1.640028, mp4a.40.2". */
  mimeType: string;
  container: ExportContainer;
  bytes: number;
  videoFrames: number;
  videoStartSec: number;
  videoEndSec: number;
  audioPackets: number;
  audioStartSec: number | null;
  audioEndSec: number | null;
}

export class MuxValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MuxValidationError';
  }
}

export interface ExportMuxer {
  /** Add the next encoded video chunk, in the order the encoder produced it. */
  addVideoChunk(chunk: EncodedChunkLike, meta?: EncodedVideoChunkMetadata): Promise<void>;
  /** Add the next encoded audio chunk, in the order the encoder produced it. */
  addAudioChunk(chunk: EncodedChunkLike, meta?: EncodedAudioChunkMetadata): Promise<void>;
  /** Seconds of video added so far / audio added so far, so the caller can interleave. */
  readonly videoEndSec: number;
  readonly audioEndSec: number;
  /** Check everything, write the index, close the file and return it. */
  finalize(): Promise<MuxResult>;
  /** Stop and delete the partial file. Safe to call more than once. */
  cancel(): Promise<void>;
}

function abortError() {
  return new DOMException('Export cancelled', 'AbortError');
}

function isAbort(err: unknown) {
  return (err as { name?: unknown } | null)?.name === 'AbortError';
}

export async function createExportMuxer(options: ExportMuxerOptions): Promise<ExportMuxer> {
  const { container, writer, signal } = options;
  const fps = options.video.fps;
  const expectedFrames = options.expectedFrameCount;
  if (!Number.isInteger(expectedFrames) || expectedFrames <= 0) {
    throw new Error(`Invalid expected frame count: ${expectedFrames}`);
  }
  if (!(fps > 0)) throw new Error(`Invalid frame rate: ${fps}`);
  const videoCodec = muxerVideoCodecFor(options.video.codec);
  const audioCodec = options.audio ? muxerAudioCodecFor(options.audio.codec) : null;
  if (!ALLOWED[container].video.includes(videoCodec) || (audioCodec && !ALLOWED[container].audio.includes(audioCodec))) {
    throw new Error(`${container.toUpperCase()} cannot hold ${videoCodec}${audioCodec ? ` + ${audioCodec}` : ''}.`);
  }
  if (signal?.aborted) throw abortError();

  const mb = await (options.loadMediabunny ?? (() => import('mediabunny')))();
  if (signal?.aborted) throw abortError();

  const target = new mb.StreamTarget(
    new WritableStream<Mediabunny.StreamTargetChunk>({
      write: (chunk) => writer.write(chunk.data, chunk.position),
    }),
    { chunked: true, chunkSize: options.writeChunkBytes ?? DEFAULT_WRITE_CHUNK_BYTES }
  );
  const format =
    container === 'mp4'
      ? new mb.Mp4OutputFormat({ fastStart: false })
      : new mb.WebMOutputFormat();
  const output = new mb.Output({ format, target });
  const videoSource = new mb.EncodedVideoPacketSource(videoCodec);
  output.addVideoTrack(videoSource, { frameRate: fps, bitrate: options.video.bitrate });
  const audioSource = audioCodec ? new mb.EncodedAudioPacketSource(audioCodec) : null;
  if (audioSource && options.audio) output.addAudioTrack(audioSource, { bitrate: options.audio.bitrate });

  let state: 'open' | 'finalizing' | 'done' | 'cancelled' = 'open';
  // Re-reads the state after an await (cancel() may have run meanwhile).
  const isCancelled = () => state === 'cancelled';
  const onAbort = () => {
    void cancel();
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  async function cancel() {
    if (state === 'cancelled' || state === 'done') return;
    state = 'cancelled';
    signal?.removeEventListener('abort', onAbort);
    try {
      await output.cancel();
    } catch {
      // Output already failed or closed
    }
    await writer.abort();
  }

  try {
    await output.start();
  } catch (err) {
    await cancel();
    throw err;
  }

  // Bookkeeping for validation.
  const seenFrames = new Set<number>();
  let videoMinUs = Infinity;
  let videoEndUs = 0;
  let audioPackets = 0;
  let audioStartUs: number | null = null;
  let audioEndUs = 0;

  /** Added to every audio timestamp (negative for Opus pre-skip; see addAudioChunk). */
  let audioOffsetUs = 0;

  const toPacket = (chunk: EncodedChunkLike, durationUs: number, timestampUs = chunk.timestamp) => {
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    return new mb.EncodedPacket(
      data,
      chunk.type,
      timestampUs / MICROSECONDS_PER_SECOND,
      durationUs / MICROSECONDS_PER_SECOND
    );
  };

  /** Runs one add; any failure cancels the export and deletes the partial file. */
  async function guarded(fn: () => Promise<void>) {
    if (signal?.aborted || state === 'cancelled') throw abortError();
    if (state !== 'open') throw new Error('Muxer is already finalizing');
    try {
      await fn();
    } catch (err) {
      const cancelled = isCancelled() || signal?.aborted;
      await cancel();
      throw cancelled && !isAbort(err) ? abortError() : err;
    }
  }

  const muxer: ExportMuxer = {
    get videoEndSec() {
      return videoEndUs / MICROSECONDS_PER_SECOND;
    },
    get audioEndSec() {
      return audioEndUs / MICROSECONDS_PER_SECOND;
    },

    addVideoChunk(chunk, meta) {
      return guarded(async () => {
        const index = Math.round((chunk.timestamp * fps) / MICROSECONDS_PER_SECOND);
        if (index < 0 || index >= expectedFrames || frameTimestampUs(index, fps) !== chunk.timestamp) {
          throw new MuxValidationError(
            `Video frame timestamp ${chunk.timestamp} µs is not on the ${fps} fps frame clock (expected frames 0–${expectedFrames - 1}).`
          );
        }
        if (seenFrames.has(index)) throw new MuxValidationError(`Video frame ${index} was added twice.`);
        seenFrames.add(index);
        const durationUs = frameTimestampUs(index + 1, fps) - chunk.timestamp;
        videoMinUs = Math.min(videoMinUs, chunk.timestamp);
        videoEndUs = Math.max(videoEndUs, chunk.timestamp + durationUs);
        await videoSource.add(toPacket(chunk, durationUs), meta);
      });
    },

    addAudioChunk(chunk, meta) {
      if (!audioSource) return Promise.reject(new Error('This export has no audio track'));
      return guarded(async () => {
        const durationUs = chunk.duration ?? 0;
        if (!(durationUs > 0)) throw new MuxValidationError('Audio chunk has no duration.');
        if (audioStartUs === null) {
          // Opus encoders begin with `pre-skip` priming samples. When the encoder stamps its first
          // packet at 0 (Chrome does), the real sound starts pre-skip later, so shift the track
          // back; the container then records the delay (WebM CodecDelay) and players trim it.
          // Skipped if the encoder already put priming before 0, so it is never applied twice.
          if (audioCodec === 'opus' && chunk.timestamp >= 0) {
            const preSkip = opusPreSkipSamples(meta?.decoderConfig?.description);
            if (preSkip > 0) audioOffsetUs = -Math.round((preSkip * MICROSECONDS_PER_SECOND) / 48000);
          }
          const start = chunk.timestamp + audioOffsetUs;
          audioStartUs = start;
          if (
            start > AUDIO_START_LATE_TOLERANCE_SEC * MICROSECONDS_PER_SECOND ||
            start < -AUDIO_START_EARLY_TOLERANCE_SEC * MICROSECONDS_PER_SECOND
          ) {
            throw new MuxValidationError(
              `Audio starts at ${(start / 1000).toFixed(1)} ms instead of 0, so it would be out of sync with the video.`
            );
          }
        } else if (chunk.timestamp + audioOffsetUs < audioEndUs - 1) {
          throw new MuxValidationError('Audio chunks arrived out of order.');
        }
        const timestampUs = chunk.timestamp + audioOffsetUs;
        audioPackets++;
        audioEndUs = Math.max(audioEndUs, timestampUs + durationUs);
        await audioSource.add(toPacket(chunk, durationUs, timestampUs), meta);
      });
    },

    async finalize() {
      if (signal?.aborted || state === 'cancelled') throw abortError();
      if (state !== 'open') throw new Error('Muxer is already finalizing');
      state = 'finalizing';
      try {
        if (seenFrames.size !== expectedFrames) {
          throw new MuxValidationError(
            `Only ${seenFrames.size} of ${expectedFrames} video frames were encoded. The export was stopped rather than saving an incomplete video.`
          );
        }
        if (videoMinUs !== 0) throw new MuxValidationError('Video does not start at 0.');
        if (audioSource) {
          if (audioPackets === 0) throw new MuxValidationError('The audio track is empty.');
          const toleranceUs = Math.round((1 / fps + AV_END_TOLERANCE_SEC) * MICROSECONDS_PER_SECOND);
          if (Math.abs(audioEndUs - videoEndUs) > toleranceUs) {
            throw new MuxValidationError(
              `Audio ends at ${(audioEndUs / 1e6).toFixed(3)} s but video ends at ${(videoEndUs / 1e6).toFixed(3)} s, so they would be out of sync.`
            );
          }
        }
        videoSource.close();
        audioSource?.close();
        await output.finalize();
        const mimeType = await output.getMimeType();
        const file = await writer.finish();
        state = 'done';
        signal?.removeEventListener('abort', onAbort);
        return {
          file,
          mimeType,
          container,
          bytes: file.size,
          videoFrames: seenFrames.size,
          videoStartSec: videoMinUs / MICROSECONDS_PER_SECOND,
          videoEndSec: videoEndUs / MICROSECONDS_PER_SECOND,
          audioPackets,
          audioStartSec: audioStartUs === null ? null : audioStartUs / MICROSECONDS_PER_SECOND,
          audioEndSec: audioSource ? audioEndUs / MICROSECONDS_PER_SECOND : null,
        };
      } catch (err) {
        const cancelled = signal?.aborted;
        state = 'open';
        await cancel();
        throw cancelled && !isAbort(err) ? abortError() : err;
      }
    },

    cancel,
  };
  return muxer;
}
