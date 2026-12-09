/**
 * Frame-accurate export pipeline. Connects the pieces built in earlier stages:
 *
 *   codecLadder   → picks MP4 (H.264 + AAC) or WebM (VP9/VP8 + Opus) for this device and size
 *   exportStorage → checks space, opens a file in private storage (or capped memory)
 *   muxer         → writes the container
 *   offlineAudioMixer + AudioEncoder → soundtrack, rendered offline in blocks from time 0
 *   videoEncodeLoop + compositor     → frame i drawn for time i/fps, encoded, never dropped
 *
 * Interleaving: Mediabunny writes in time order across tracks, so audio is always encoded and
 * handed to the muxer ahead of the video frame being drawn (one mix block, AUDIO_BLOCK_SEC, at
 * most). Video is never more than the encoder's queue ahead of the muxer.
 *
 * Results are never faked: the muxer refuses incomplete or out-of-sync files, and after writing,
 * the finished file is read back and its frame count checked before success is reported.
 *
 * Not connected to the export screen yet. The old real-time engine is untouched; callers use it
 * when this pipeline returns reason 'no-webcodecs' or 'unsupported-profile'.
 */
import type { AudioClip, VideoClip } from '../../types/editor';
import { isAudioClipAudible } from '../audioWaveform';
import {
  AUDIO_CHANNELS,
  AUDIO_SAMPLE_RATE,
  browserCodecProbe,
  chooseExportPlan,
  type CodecProbe,
  type ExportBitrateQuality,
  type ExportFps,
  type ExportPlan,
  type ExportResolution,
} from './codecLadder';
import { computeFrameCount, exportedDurationSec, frameTimeSec, MICROSECONDS_PER_SECOND } from './frameClock';
import { runVideoEncodeLoop } from './videoEncodeLoop';
import { renderOfflineMixBlocks, type MixBlock, type MixWarning, type OfflineMixInput } from './offlineAudioMixer';
import {
  createExportMuxer,
  type EncodedChunkLike,
  type ExportMuxer,
  type ExportMuxerOptions,
  type MediabunnyModule,
} from './muxer';
import {
  estimateExportBytes,
  ExportStorageError,
  openExportStorage,
  type ExportOutputWriter,
  type ExportStorageEnv,
  type OpenExportStorageOptions,
  type OpenExportStorageResult,
} from './exportStorage';
import type { TimelineSnapshot } from './seekFrameSource';
import type { MediaCache } from '../videoCompositor';

/** Soundtrack is mixed and encoded in blocks of this length, kept ahead of the video. */
export const AUDIO_BLOCK_SEC = 10;
/** Resolutions with approved bitrates. Anything else stays on the old engine. */
export const PRECISE_EXPORT_RESOLUTIONS: readonly ExportResolution[] = ['720p', '1080p'];

export function isPreciseExportResolution(quality: string): quality is ExportResolution {
  return (PRECISE_EXPORT_RESOLUTIONS as readonly string[]).includes(quality);
}

/** Whether anything on the timeline can make sound (decides whether the file gets an audio track). */
export function timelineHasAudio(audioClips: AudioClip[], videoClips: VideoClip[]): boolean {
  const audio = audioClips.some(
    (c) =>
      isAudioClipAudible(c, audioClips) &&
      (c.volume ?? 100) > 0 &&
      ((c.sourceType === 'file' && Boolean(c.srcUrl)) || (c.sourceType === 'builtin' && Boolean(c.builtinTrackId)))
  );
  const video = videoClips.some((c) => c.sourceType === 'video' && Boolean(c.srcUrl) && (c.volume ?? 100) > 0);
  return audio || video;
}

// ---------------------------------------------------------------------------------------------

export type PipelinePhase = 'preparing' | 'rendering' | 'finalizing' | 'verifying' | 'done';

export interface PipelineProgress {
  phase: PipelinePhase;
  framesDone: number;
  frameCount: number;
  /** framesDone / frameCount: real encoded frames, never time-based guesses. */
  fraction: number;
  /** Export speed relative to playback (1 = real time); null until measured. */
  speed: number | null;
  secondsLeft: number | null;
}

export interface ExportPipelineInput {
  snapshot: TimelineSnapshot;
  audioClips: AudioClip[];
  /** Total export length (the export screen's totalDuration). */
  durationSec: number;
  resolution: ExportResolution;
  fps: ExportFps;
  bitrateQuality?: ExportBitrateQuality;
  width: number;
  height: number;
  mediaCache: MediaCache;
  signal?: AbortSignal;
  onProgress?: (p: PipelineProgress) => void;
}

export interface FrameRenderer {
  /** Draws timeline time `timeSec` and returns the canvas holding it. */
  render(index: number, timeSec: number, signal?: AbortSignal): Promise<CanvasImageSource>;
  dispose(): void;
}

/** Minimal AudioEncoder surface used here (lets tests supply a fake). */
export interface AudioEncoderLike {
  readonly state: string;
  configure(config: AudioEncoderConfig): void;
  encode(data: AudioData): void;
  flush(): Promise<void>;
  close(): void;
}

/** Everything that touches browser APIs is injectable for tests. */
export interface ExportPipelineDeps {
  probe?: CodecProbe;
  storageEnv?: ExportStorageEnv;
  openStorage?: (o: OpenExportStorageOptions) => Promise<OpenExportStorageResult>;
  createMuxer?: (o: ExportMuxerOptions) => Promise<ExportMuxer>;
  loadMediabunny?: () => Promise<MediabunnyModule>;
  renderAudioBlocks?: (input: OfflineMixInput) => AsyncIterable<MixBlock & { warnings: MixWarning[] }>;
  createAudioEncoder?: (init: AudioEncoderInit) => AudioEncoderLike;
  createVideoEncoder?: (init: VideoEncoderInit) => VideoEncoder;
  createAudioData?: (init: AudioDataInit) => AudioData;
  createFrameRenderer?: (input: ExportPipelineInput) => Promise<FrameRenderer>;
}

export interface ExportPipelineSuccess {
  ok: true;
  file: Blob;
  mimeType: string;
  fileExtension: 'mp4' | 'webm';
  plan: ExportPlan;
  /** Messages to show the user (codec fallback, storage mode, audio that could not be read). */
  notices: string[];
  stats: {
    frameCount: number;
    fps: number;
    width: number;
    height: number;
    durationSec: number;
    bytes: number;
    storageMode: 'opfs' | 'memory';
    audioStartSec: number | null;
    audioEndSec: number | null;
    videoEndSec: number;
  };
  /** Delete the stored file once the download is done or the screen closes. */
  release(): Promise<void>;
}

export type ExportPipelineFailureReason =
  | 'no-webcodecs' // use the old engine
  | 'unsupported-profile' // use the old engine or a lower setting
  | 'insufficient-space'
  | 'too-large-for-memory'
  | 'storage-error'
  | 'cancelled'
  | 'failed';

export interface ExportPipelineFailure {
  ok: false;
  reason: ExportPipelineFailureReason;
  message: string;
  error?: unknown;
}

export type ExportPipelineResult = ExportPipelineSuccess | ExportPipelineFailure;

function isAbort(err: unknown) {
  return (err as { name?: unknown } | null)?.name === 'AbortError';
}

// ---------------------------------------------------------------------------------------------

/** Default renderer: the real compositor, with exact video frames from SeekFrameSource. */
async function createCompositorRenderer(input: ExportPipelineInput): Promise<FrameRenderer> {
  const [{ renderTimelineFrame, preloadProjectMedia }, { SeekFrameSource, collectFrameRequests }] = await Promise.all([
    import('../videoCompositor'),
    import('./seekFrameSource'),
  ]);
  await preloadProjectMedia(input.snapshot.clips, input.mediaCache);
  const canvas = document.createElement('canvas');
  canvas.width = input.width;
  canvas.height = input.height;
  const ctx = canvas.getContext('2d');
  const probeCanvas = document.createElement('canvas');
  probeCanvas.width = 16;
  probeCanvas.height = 16;
  const probeCtx = probeCanvas.getContext('2d');
  if (!ctx || !probeCtx) throw new Error('Canvas 2D context unavailable.');
  const source = new SeekFrameSource();
  const s = input.snapshot;
  return {
    async render(_index, timeSec, signal) {
      const requests = collectFrameRequests(timeSec, s, input.mediaCache, probeCtx);
      await source.prepare(requests, signal);
      renderTimelineFrame(ctx, input.width, input.height, timeSec, s.clips, s.textOverlays, input.mediaCache, true, true, s.vfxLayers, {
        motionTracks: s.motionTracks,
        stickerOverlays: s.stickerOverlays,
        frameSource: source,
      });
      return canvas;
    },
    dispose() {
      source.dispose();
      canvas.width = 0;
      canvas.height = 0;
    },
  };
}

// ---------------------------------------------------------------------------------------------

export async function runExportPipeline(input: ExportPipelineInput, deps: ExportPipelineDeps = {}): Promise<ExportPipelineResult> {
  const { signal, fps } = input;
  const cancelled = (): ExportPipelineFailure => ({ ok: false, reason: 'cancelled', message: 'Export cancelled.' });
  if (signal?.aborted) return cancelled();
  if (!(input.durationSec > 0)) return { ok: false, reason: 'failed', message: 'Add at least one clip before exporting.' };

  const frameCount = computeFrameCount(input.durationSec, fps);
  let phase: PipelinePhase = 'preparing';
  let framesDone = 0;
  const report = (extra: Partial<PipelineProgress> = {}) =>
    input.onProgress?.({
      phase,
      framesDone,
      frameCount,
      fraction: frameCount > 0 ? framesDone / frameCount : 0,
      speed: null,
      secondsLeft: null,
      ...extra,
    });
  report();

  // 1. Codec plan (the approved bitrates and fallback order live in codecLadder).
  const hasAudio = timelineHasAudio(input.audioClips, input.snapshot.clips);
  const planResult = await chooseExportPlan(
    {
      resolution: input.resolution,
      fps,
      width: input.width,
      height: input.height,
      bitrateQuality: input.bitrateQuality,
      hasAudio,
    },
    deps.probe ?? browserCodecProbe
  );
  if (!planResult.ok) return { ok: false, reason: planResult.reason, message: planResult.message };
  const plan = planResult.plan;
  if (signal?.aborted) return cancelled();

  // 2. Storage, with a space check sized from the real bitrates.
  const estimatedBytes = estimateExportBytes({
    durationSec: exportedDurationSec(frameCount, fps),
    videoBitrate: plan.video.bitrate ?? 0,
    audioBitrate: plan.audio?.bitrate ?? 0,
  });
  const storage = await (deps.openStorage ?? openExportStorage)({
    container: plan.container,
    estimatedBytes,
    signal,
    env: deps.storageEnv,
  });
  if (!storage.ok) return { ok: false, reason: storage.reason, message: storage.message };
  const writer: ExportOutputWriter = storage.writer;
  const notices = [...plan.notes];
  if (storage.notice) notices.push(storage.notice);

  let muxer: ExportMuxer | null = null;
  let audioEncoder: AudioEncoderLike | null = null;
  let renderer: FrameRenderer | null = null;
  let succeeded = false;

  try {
    const { label: _videoLabel, ...videoConfig } = plan.video;
    muxer = await (deps.createMuxer ?? createExportMuxer)({
      container: plan.container,
      video: { codec: videoConfig.codec, width: input.width, height: input.height, fps, bitrate: videoConfig.bitrate ?? 0 },
      audio: plan.audio
        ? { codec: plan.audio.codec, sampleRate: AUDIO_SAMPLE_RATE, numberOfChannels: AUDIO_CHANNELS, bitrate: plan.audio.bitrate ?? 0 }
        : null,
      writer,
      expectedFrameCount: frameCount,
      signal,
      loadMediabunny: deps.loadMediabunny,
    });
    const mux = muxer;

    // 3. Audio: offline mix blocks → AudioEncoder → muxer, always ahead of the video.
    const audioQueue: Array<{ chunk: EncodedChunkLike; meta?: EncodedAudioChunkMetadata }> = [];
    let audioError: Error | null = null;
    let audioBlocks: AsyncIterator<MixBlock & { warnings: MixWarning[] }> | null = null;
    let audioCoveredSec = plan.audio ? 0 : Infinity;
    let audioDone = !plan.audio;
    const mixWarnings: MixWarning[] = [];

    if (plan.audio) {
      const { label: _audioLabel, ...audioConfig } = plan.audio;
      audioEncoder = (deps.createAudioEncoder ?? ((init) => new AudioEncoder(init)))({
        output: (chunk, meta) => audioQueue.push({ chunk, meta }),
        error: (e) => {
          audioError = e instanceof Error ? e : new Error(String(e));
        },
      });
      audioEncoder.configure(audioConfig);
      audioBlocks = (deps.renderAudioBlocks ?? renderOfflineMixBlocks)({
        durationSec: input.durationSec,
        audioClips: input.audioClips,
        videoClips: input.snapshot.clips,
        blockSec: AUDIO_BLOCK_SEC,
        signal,
      })[Symbol.asyncIterator]();
    }
    const makeAudioData = deps.createAudioData ?? ((init: AudioDataInit) => new AudioData(init));

    const drainAudio = async () => {
      if (audioError) throw audioError;
      while (audioQueue.length) {
        const { chunk, meta } = audioQueue.shift()!;
        await mux.addAudioChunk(chunk, meta);
      }
    };

    /** Make sure audio up to `sec` is encoded and given to the muxer. */
    const ensureAudioUntil = async (sec: number) => {
      while (!audioDone && audioCoveredSec < sec) {
        if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
        const next = await audioBlocks!.next();
        if (next.done) {
          await audioEncoder!.flush();
          audioDone = true;
          break;
        }
        const block = next.value;
        for (const w of block.warnings) if (!mixWarnings.some((m) => m.clipName === w.clipName && m.message === w.message)) mixWarnings.push(w);
        const frames = block.channels[0]?.length ?? 0;
        if (frames > 0) {
          const planar = new Float32Array(frames * block.channels.length);
          block.channels.forEach((ch, i) => planar.set(ch, i * frames));
          const data = makeAudioData({
            format: 'f32-planar',
            sampleRate: AUDIO_SAMPLE_RATE,
            numberOfFrames: frames,
            numberOfChannels: block.channels.length,
            timestamp: Math.round((block.startFrame * MICROSECONDS_PER_SECOND) / AUDIO_SAMPLE_RATE),
            data: planar,
          });
          try {
            audioEncoder!.encode(data);
          } finally {
            data.close();
          }
        }
        audioCoveredSec = (block.startFrame + frames) / AUDIO_SAMPLE_RATE;
        await drainAudio();
      }
      await drainAudio();
    };

    // First audio block (this is where audio files are decoded) before any video.
    if (plan.audio) await ensureAudioUntil(Math.min(AUDIO_BLOCK_SEC, input.durationSec) / 2);

    renderer = await (deps.createFrameRenderer ?? createCompositorRenderer)(input);
    if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
    const frames = renderer;

    // 4. Video: frame clock loop. Video adds are chained so the muxer sees them in order and the
    //    loop waits for the muxer (and storage) before drawing more frames.
    phase = 'rendering';
    report();
    let videoTail: Promise<void> = Promise.resolve();
    let lastProgress: { speed: number; secondsLeft: number | null } = { speed: 0, secondsLeft: null };
    await runVideoEncodeLoop({
      config: videoConfig,
      fps,
      frameCount,
      signal,
      createEncoder: deps.createVideoEncoder,
      renderFrame: async (i) => {
        const t = frameTimeSec(i, fps);
        await ensureAudioUntil(t + 1 / fps);
        await videoTail;
        return frames.render(i, t, signal);
      },
      onChunk: (chunk, meta) => {
        videoTail = videoTail.then(() => mux.addVideoChunk(chunk, meta));
        // Errors surface where videoTail is awaited (next frame, or after the loop); this only
        // stops an early failure from also being reported as an unhandled rejection.
        videoTail.catch(() => {});
      },
      onProgress: (p) => {
        framesDone = p.framesDone;
        lastProgress = { speed: p.speed, secondsLeft: p.secondsLeft };
        report(lastProgress);
      },
    });
    await videoTail;

    // 5. Rest of the audio, then the container index.
    await ensureAudioUntil(Infinity);
    if (audioEncoder && audioEncoder.state !== 'closed') audioEncoder.close();
    phase = 'finalizing';
    report(lastProgress);
    const result = await mux.finalize();

    // 6. Read the written file back and count its frames before calling it a success.
    phase = 'verifying';
    report(lastProgress);
    await verifyExportedFile(result.file, frameCount, plan.audio !== null, deps.loadMediabunny);

    for (const w of mixWarnings) notices.push(`${w.clipName}: ${w.message}`);
    phase = 'done';
    report({ speed: lastProgress.speed, secondsLeft: 0 });
    succeeded = true;
    return {
      ok: true,
      file: result.file,
      mimeType: result.mimeType,
      fileExtension: plan.container,
      plan,
      notices,
      stats: {
        frameCount,
        fps,
        width: input.width,
        height: input.height,
        durationSec: exportedDurationSec(frameCount, fps),
        bytes: result.bytes,
        storageMode: writer.mode,
        audioStartSec: result.audioStartSec,
        audioEndSec: result.audioEndSec,
        videoEndSec: result.videoEndSec,
      },
      release: () => writer.release(),
    };
  } catch (err) {
    if (signal?.aborted || isAbort(err)) return cancelled();
    if (err instanceof ExportStorageError) return { ok: false, reason: 'storage-error', message: err.message, error: err };
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: 'failed', message: `Export failed: ${message}`, error: err };
  } finally {
    if (audioEncoder && audioEncoder.state !== 'closed') {
      try {
        audioEncoder.close();
      } catch {
        // Already closed
      }
    }
    renderer?.dispose();
    if (!succeeded) {
      // Deletes the partial file (both are safe to call more than once).
      await muxer?.cancel().catch(() => {});
      await writer.abort().catch(() => {});
    }
  }
}

/**
 * Reads the finished file's index and counts its video frames. Throws if the file does not
 * contain exactly `frameCount` frames, or lacks the expected audio track.
 */
export async function verifyExportedFile(
  file: Blob,
  frameCount: number,
  expectAudio: boolean,
  loadMediabunny?: () => Promise<MediabunnyModule>
): Promise<void> {
  const mb = await (loadMediabunny ?? (() => import('mediabunny')))();
  const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video) throw new Error('The written file has no video track.');
    let count = 0;
    let first: number | null = null;
    for await (const packet of new mb.EncodedPacketSink(video).packets(undefined, undefined, { metadataOnly: true })) {
      if (first === null) first = packet.timestamp;
      count++;
    }
    if (count !== frameCount) {
      throw new Error(`The written file has ${count} video frames instead of ${frameCount}.`);
    }
    if (first !== 0) throw new Error('The written file does not start at 0.');
    if (expectAudio && !(await input.getPrimaryAudioTrack())) throw new Error('The written file is missing its audio track.');
  } finally {
    input.dispose?.();
  }
}
