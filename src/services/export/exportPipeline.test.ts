/**
 * Export pipeline tests. Node has no WebCodecs encoders, no Web Audio and no canvas, so those are
 * replaced by small fakes that behave like the browser ones (encoders emit chunks with the
 * timestamps they were given, AAC in 1024-sample packets, Opus in 960). Everything else is real:
 * codec ladder, frame clock, encode loop, muxer (Mediabunny), storage, and the read-back check.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ALL_FORMATS, BufferSource, EncodedPacketSink, Input } from 'mediabunny';
import {
  AUDIO_BLOCK_SEC,
  isPreciseExportResolution,
  runExportPipeline,
  timelineHasAudio,
  type ExportPipelineDeps,
  type ExportPipelineInput,
  type PipelineProgress,
} from './exportPipeline.ts';
import { AUDIO_BITRATE, videoBitrateFor, type CodecProbe } from './codecLadder.ts';
import { computeFrameCount } from './frameClock.ts';
import { MAX_ENCODE_QUEUE } from './videoEncodeLoop.ts';
import { createExportMuxer, type ExportMuxer } from './muxer.ts';
import { ExportStorageError, openExportStorage, type ExportOutputWriter } from './exportStorage.ts';
import type { MixBlock, MixWarning, OfflineMixInput } from './offlineAudioMixer.ts';
import type { AudioClip, VideoClip } from '../../types/editor.ts';
import { DEFAULT_ANIME_FX } from '../../data/presets.ts';

// ---- Browser stand-ins ------------------------------------------------------------------------

class FakeVideoFrame {
  timestamp: number;
  duration: number | null;
  constructor(_src: unknown, init: { timestamp: number; duration?: number }) {
    this.timestamp = init.timestamp;
    this.duration = init.duration ?? null;
  }
  close() {}
}
(globalThis as unknown as { VideoFrame: unknown }).VideoFrame = FakeVideoFrame;

const SPS = [0x67, 0x42, 0xc0, 0x1e, 0xd9, 0x01, 0x41, 0xfb, 0x01, 0x10, 0x00, 0x00, 0x03, 0x00, 0x10, 0x00, 0x00, 0x03, 0x03, 0xc0, 0xf1, 0x62, 0xe4, 0x80];
const PPS = [0x68, 0xcb, 0x83, 0xcb, 0x20];
const AVCC = new Uint8Array([1, 0x42, 0xc0, 0x1e, 0xff, 0xe1, 0, SPS.length, ...SPS, 1, 0, PPS.length, ...PPS]);

function encodedChunk(type: 'key' | 'delta', timestamp: number, duration: number, bytes: number) {
  const data = new Uint8Array(bytes).fill(type === 'key' ? 0x65 : 0x41);
  return { type, timestamp, duration, byteLength: bytes, copyTo: (d: Uint8Array) => d.set(data) };
}

interface VideoEncoderLog {
  config?: VideoEncoderConfig;
  encoded: number;
  closed: boolean;
}

function fakeVideoEncoderFactory(log: VideoEncoderLog, opts: { dropIndex?: number; failAtIndex?: number } = {}) {
  return (init: VideoEncoderInit) => {
    let pending = 0;
    let index = 0;
    let state = 'unconfigured';
    let tail = Promise.resolve();
    const enc = {
      get state() {
        return state;
      },
      get encodeQueueSize() {
        return pending;
      },
      configure(config: VideoEncoderConfig) {
        log.config = config;
        state = 'configured';
      },
      encode(frame: FakeVideoFrame, o?: { keyFrame?: boolean }) {
        const i = index++;
        log.encoded++;
        const ts = frame.timestamp;
        const dur = frame.duration ?? 0;
        pending++;
        tail = tail.then(async () => {
          await new Promise((r) => setTimeout(r, 0));
          pending--;
          if (i === opts.failAtIndex) {
            init.error(new DOMException('Encoder crashed', 'EncodingError'));
            return;
          }
          if (i === opts.dropIndex) return;
          const meta: EncodedVideoChunkMetadata | undefined =
            i === 0
              ? {
                  decoderConfig: {
                    codec: log.config!.codec,
                    codedWidth: log.config!.width,
                    codedHeight: log.config!.height,
                    ...(log.config!.codec.startsWith('avc1') ? { description: AVCC } : {}),
                  },
                }
              : undefined;
          init.output(encodedChunk(o?.keyFrame ? 'key' : 'delta', ts, dur, 200) as unknown as EncodedVideoChunk, meta);
        });
      },
      flush: () => tail,
      close() {
        state = 'closed';
        log.closed = true;
      },
      addEventListener() {},
    };
    return enc as unknown as VideoEncoder;
  };
}

interface AudioEncoderLog {
  config?: AudioEncoderConfig;
  dataTimestamps: number[];
  closed: boolean;
}

function fakeAudioEncoderFactory(log: AudioEncoderLog) {
  return (init: AudioEncoderInit) => {
    let state = 'unconfigured';
    let samples = 0; // samples received
    let emitted = 0; // packets emitted
    let frame = 1024;
    let sr = 48000;
    const emitUpTo = (limit: number) => {
      while ((emitted + 1) * frame <= limit) {
        const ts = Math.round((emitted * frame * 1e6) / sr);
        const next = Math.round(((emitted + 1) * frame * 1e6) / sr);
        const meta: EncodedAudioChunkMetadata | undefined =
          emitted === 0
            ? {
                decoderConfig: {
                  codec: log.config!.codec,
                  sampleRate: sr,
                  numberOfChannels: 2,
                  ...(log.config!.codec === 'opus' ? {} : { description: new Uint8Array([0x11, 0x90]) }),
                },
              }
            : undefined;
        init.output(encodedChunk('key', ts, next - ts, 8) as unknown as EncodedAudioChunk, meta);
        emitted++;
      }
    };
    return {
      get state() {
        return state;
      },
      configure(config: AudioEncoderConfig) {
        log.config = config;
        frame = config.codec === 'opus' ? 960 : 1024;
        sr = config.sampleRate;
        state = 'configured';
      },
      encode(data: { timestamp: number; numberOfFrames: number }) {
        log.dataTimestamps.push(data.timestamp);
        samples += data.numberOfFrames;
        emitUpTo(samples);
      },
      async flush() {
        emitUpTo(Math.ceil(samples / frame) * frame); // last partial packet, padded
      },
      close() {
        state = 'closed';
        log.closed = true;
      },
    };
  };
}

/** Mix blocks exactly as renderOfflineMixBlocks yields them (sample 0 = time 0). */
function fakeAudioBlocks(requested: { blockSec?: number }, warnings: MixWarning[] = []) {
  return async function* (input: OfflineMixInput): AsyncGenerator<MixBlock & { warnings: MixWarning[] }> {
    requested.blockSec = input.blockSec;
    const total = Math.round(input.durationSec * 48000);
    const block = Math.round((input.blockSec ?? 30) * 48000);
    for (let start = 0; start < total; start += block) {
      if (input.signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
      const n = Math.min(block, total - start);
      yield { startFrame: start, channels: [new Float32Array(n), new Float32Array(n)], warnings };
    }
  };
}

const fullProbe: CodecProbe = { hasWebCodecs: true, video: async () => true, audio: async () => true };
const noAacProbe: CodecProbe = { hasWebCodecs: true, video: async () => true, audio: async (c) => c.codec === 'opus' };

// ---- Timeline fixtures -------------------------------------------------------------------------

function videoClip(over: Partial<VideoClip> = {}): VideoClip {
  return {
    id: 'v1',
    name: 'Clip',
    sourceType: 'procedural',
    proceduralSceneId: 'domain_clash',
    thumbnailUrl: '',
    originalDuration: 10,
    trimStart: 0,
    trimEnd: 10,
    speed: 1,
    filter: 'none',
    filterIntensity: 100,
    transitionIn: 'none',
    transitionDuration: 0.3,
    volume: 100,
    animeFx: { ...DEFAULT_ANIME_FX },
    ...over,
  } as VideoClip;
}

function audioClip(over: Partial<AudioClip> = {}): AudioClip {
  return { id: 'a1', name: 'Beat', sourceType: 'builtin', builtinTrackId: 'beat_hype', startTime: 0, volume: 80, ...over } as AudioClip;
}

interface Harness {
  input: ExportPipelineInput;
  deps: ExportPipelineDeps;
  video: VideoEncoderLog;
  audio: AudioEncoderLog;
  rendered: Array<{ index: number; t: number }>;
  disposed: { value: boolean };
  progress: PipelineProgress[];
  blocks: { blockSec?: number };
  events: Array<{ kind: 'v' | 'a'; t: number; end: number }>;
  writers: ExportOutputWriter[];
}

function harness(over: Partial<ExportPipelineInput> = {}, depOver: Partial<ExportPipelineDeps> = {}, encOpts = {}): Harness {
  const video: VideoEncoderLog = { encoded: 0, closed: false };
  const audio: AudioEncoderLog = { dataTimestamps: [], closed: false };
  const rendered: Harness['rendered'] = [];
  const disposed = { value: false };
  const progress: PipelineProgress[] = [];
  const blocks: Harness['blocks'] = {};
  const events: Harness['events'] = [];
  const writers: ExportOutputWriter[] = [];
  const input: ExportPipelineInput = {
    snapshot: { clips: [videoClip()], textOverlays: [], vfxLayers: [] },
    audioClips: [audioClip()],
    durationSec: 3,
    resolution: '720p',
    fps: 30,
    width: 1280,
    height: 720,
    mediaCache: { videos: new Map(), images: new Map() },
    onProgress: (p) => progress.push(p),
    ...over,
  };
  const deps: ExportPipelineDeps = {
    probe: fullProbe,
    storageEnv: {}, // no private file system in Node: capped memory storage
    openStorage: async (o) => {
      const r = await openExportStorage(o);
      if (r.ok) writers.push(r.writer);
      return r;
    },
    createMuxer: async (o) => {
      const m = await createExportMuxer(o);
      const wrapped: ExportMuxer = {
        get videoEndSec() {
          return m.videoEndSec;
        },
        get audioEndSec() {
          return m.audioEndSec;
        },
        addVideoChunk: (c, meta) => {
          events.push({ kind: 'v', t: c.timestamp / 1e6, end: (c.timestamp + (c.duration ?? 0)) / 1e6 });
          return m.addVideoChunk(c, meta);
        },
        addAudioChunk: (c, meta) => {
          events.push({ kind: 'a', t: c.timestamp / 1e6, end: (c.timestamp + (c.duration ?? 0)) / 1e6 });
          return m.addAudioChunk(c, meta);
        },
        finalize: () => m.finalize(),
        cancel: () => m.cancel(),
      };
      return wrapped;
    },
    renderAudioBlocks: fakeAudioBlocks(blocks),
    createAudioEncoder: fakeAudioEncoderFactory(audio) as unknown as ExportPipelineDeps['createAudioEncoder'],
    createVideoEncoder: fakeVideoEncoderFactory(video, encOpts),
    createAudioData: (init) => ({ timestamp: init.timestamp, numberOfFrames: init.numberOfFrames, close() {} }) as unknown as AudioData,
    createFrameRenderer: async () => ({
      async render(index, t) {
        rendered.push({ index, t });
        return {} as CanvasImageSource;
      },
      dispose() {
        disposed.value = true;
      },
    }),
    ...depOver,
  };
  return { input, deps, video, audio, rendered, disposed, progress, blocks, events, writers };
}

async function readBack(file: Blob) {
  const input = new Input({ source: new BufferSource(await file.arrayBuffer()), formats: ALL_FORMATS });
  const v = await input.getPrimaryVideoTrack();
  const a = await input.getPrimaryAudioTrack();
  const vts: number[] = [];
  for await (const p of new EncodedPacketSink(v!).packets()) vts.push(p.timestamp);
  let aFirst: number | null = null;
  let aEnd = 0;
  if (a) {
    for await (const p of new EncodedPacketSink(a).packets()) {
      if (aFirst === null) aFirst = p.timestamp;
      aEnd = p.timestamp + p.duration;
    }
  }
  return { videoCodec: v!.codec, audioCodec: a?.codec ?? null, w: v!.displayWidth, h: v!.displayHeight, vts: vts.sort((x, y) => x - y), aFirst, aEnd };
}

// ---- Tests -------------------------------------------------------------------------------------

test('480p, 720p and 1080p all use the new engine (Stage 1: 480p moved off the real-time engine)', () => {
  assert.ok(isPreciseExportResolution('480p'));
  assert.ok(isPreciseExportResolution('720p'));
  assert.ok(isPreciseExportResolution('1080p'));
  assert.ok(!isPreciseExportResolution('preview'));
});

test('timelineHasAudio: audible audio clips or video clips with sound', () => {
  assert.equal(timelineHasAudio([], [videoClip()]), false, 'procedural clip makes no sound');
  assert.equal(timelineHasAudio([audioClip()], []), true);
  assert.equal(timelineHasAudio([audioClip({ muted: true })], []), false);
  assert.equal(timelineHasAudio([audioClip({ volume: 0 })], []), false);
  assert.equal(timelineHasAudio([audioClip({ solo: false }), audioClip({ id: 'a2', solo: true, muted: true })], []), false, 'solo elsewhere silences the rest');
  assert.equal(timelineHasAudio([], [videoClip({ sourceType: 'video', srcUrl: 'blob:x' })]), true);
  assert.equal(timelineHasAudio([], [videoClip({ sourceType: 'video', srcUrl: 'blob:x', volume: 0 })]), false);
});

test('MP4 H.264 + AAC: exact frame count, frame-clock timestamps, audio and video start at 0', async () => {
  const h = harness({ durationSec: 3.5, fps: 60, resolution: '1080p', width: 1920, height: 1080 });
  const r = await runExportPipeline(h.input, h.deps);
  assert.ok(r.ok, !r.ok ? r.message : '');
  assert.equal(r.fileExtension, 'mp4');
  assert.match(r.mimeType, /^video\/mp4; codecs="avc1\.6400\w+, mp4a\.40\.2"$/);
  assert.equal(r.stats.frameCount, 210);
  assert.equal(r.stats.audioStartSec, 0);

  // Every frame drawn once, for exactly time i/fps.
  assert.equal(h.rendered.length, 210);
  h.rendered.forEach((f, i) => {
    assert.equal(f.index, i);
    assert.equal(f.t, i / 60);
  });

  const back = await readBack(r.file);
  assert.equal(back.videoCodec, 'avc');
  assert.equal(back.audioCodec, 'aac');
  assert.equal(back.vts.length, 210);
  back.vts.forEach((t, i) => assert.ok(Math.abs(t - i / 60) < 1e-6, `frame ${i} at ${t}`));
  assert.equal(back.aFirst, 0);
  assert.ok(Math.abs(back.aEnd - 3.5) < 1024 / 48000 + 1e-6, `audio ends at ${back.aEnd}`);
  await r.release();
});

test('approved bitrates reach the encoders for all four profiles', async () => {
  const cases = [
    ['720p', 30, 5_000_000],
    ['720p', 60, 7_500_000],
    ['1080p', 30, 8_000_000],
    ['1080p', 60, 12_000_000],
  ] as const;
  for (const [resolution, fps, expected] of cases) {
    const [width, height] = resolution === '720p' ? [1280, 720] : [1920, 1080];
    const h = harness({ resolution, fps, width, height, durationSec: 0.5 });
    const r = await runExportPipeline(h.input, h.deps);
    assert.ok(r.ok, !r.ok ? r.message : '');
    assert.equal(h.video.config!.bitrate, expected, `${resolution}${fps}`);
    assert.equal(h.video.config!.framerate, fps);
    assert.equal(h.video.config!.width, width);
    assert.equal(h.video.config!.height, height);
    assert.equal(h.audio.config!.bitrate, AUDIO_BITRATE);
    assert.equal(h.audio.config!.sampleRate, 48000);
    await r.release();
  }
  // Quality presets still scale the approved base.
  const h = harness({ bitrateQuality: 'high', durationSec: 0.5 });
  const r = await runExportPipeline(h.input, h.deps);
  assert.ok(r.ok);
  assert.equal(h.video.config!.bitrate, videoBitrateFor('720p', 30, 'high'));
});

test('vertical (9:16) and square projects keep their exact size', async () => {
  for (const [width, height] of [
    [1080, 1920],
    [720, 720],
  ]) {
    const h = harness({ resolution: width === 1080 ? '1080p' : '720p', width, height, durationSec: 0.5 });
    const r = await runExportPipeline(h.input, h.deps);
    assert.ok(r.ok);
    assert.equal(r.stats.width, width);
    assert.equal(r.stats.height, height);
    assert.equal(h.video.config!.width, width);
    assert.equal(h.video.config!.height, height);
  }
});

test('no AAC on the device: WebM VP9 + Opus with a notice, still exact and in sync', async () => {
  const h = harness({ durationSec: 2.2 }, { probe: noAacProbe });
  const r = await runExportPipeline(h.input, h.deps);
  assert.ok(r.ok, !r.ok ? r.message : '');
  assert.equal(r.fileExtension, 'webm');
  assert.ok(r.notices.some((n) => /AAC audio encoding is not available/.test(n)));
  const back = await readBack(r.file);
  assert.equal(back.videoCodec, 'vp9');
  assert.equal(back.audioCodec, 'opus');
  assert.equal(back.vts.length, computeFrameCount(2.2, 30));
  assert.equal(back.aFirst, 0);
});

test('no WebCodecs: reports no-webcodecs so the old engine is used; nothing is created', async () => {
  const h = harness({}, { probe: { hasWebCodecs: false, video: async () => false, audio: async () => false } });
  const r = await runExportPipeline(h.input, h.deps);
  assert.ok(!r.ok && r.reason === 'no-webcodecs');
  assert.equal(h.writers.length, 0);
  assert.equal(h.rendered.length, 0);
});

test('profile the device cannot encode: unsupported-profile with a real suggestion, nothing created', async () => {
  const probe: CodecProbe = { hasWebCodecs: true, video: async (c) => c.framerate !== 60, audio: async () => true };
  const h = harness({ resolution: '1080p', fps: 60, width: 1920, height: 1080 }, { probe });
  const r = await runExportPipeline(h.input, h.deps);
  assert.ok(!r.ok && r.reason === 'unsupported-profile');
  assert.match(r.message, /1080p at 30 fps/);
  assert.equal(h.writers.length, 0);
});

test('audio is always handed to the muxer ahead of the video (interleaved, bounded)', async () => {
  const h = harness({ durationSec: 25, fps: 30 });
  const r = await runExportPipeline(h.input, h.deps);
  assert.ok(r.ok, !r.ok ? r.message : '');
  assert.equal(h.blocks.blockSec, AUDIO_BLOCK_SEC);
  let audioEnd = 0;
  for (const e of h.events) {
    if (e.kind === 'a') {
      audioEnd = Math.max(audioEnd, e.end);
      continue;
    }
    // When a video frame reaches the muxer, audio already covers it (allowing for the one AAC
    // packet the encoder holds back) …
    assert.ok(audioEnd >= Math.min(e.end, 25) - 1024 / 48000 - 1e-6, `video at ${e.t}s but audio only to ${audioEnd}s`);
    // … and is never more than one mix block ahead (plus the few frames waiting in the video
    // encoder's queue), so nothing large piles up.
    const encoderLagSec = (MAX_ENCODE_QUEUE + 2) / 30;
    assert.ok(audioEnd <= e.t + AUDIO_BLOCK_SEC + encoderLagSec, `audio ${audioEnd}s far ahead of video ${e.t}s`);
  }
  // Audio was given to the encoder in order, from sample 0, with no gaps.
  assert.deepEqual(h.audio.dataTimestamps, [0, 10_000_000, 20_000_000]);
});

test('progress is real: phases in order, frames only count up, 100% only at the end', async () => {
  const h = harness({ durationSec: 2 });
  const r = await runExportPipeline(h.input, h.deps);
  assert.ok(r.ok);
  const phases = h.progress.map((p) => p.phase).filter((p, i, a) => p !== a[i - 1]);
  assert.deepEqual(phases, ['preparing', 'rendering', 'finalizing', 'verifying', 'done']);
  let last = 0;
  for (const p of h.progress) {
    assert.ok(p.framesDone >= last);
    last = p.framesDone;
    assert.equal(p.frameCount, 60);
    assert.equal(p.fraction, p.framesDone / 60);
    if (p.phase === 'preparing' || p.phase === 'rendering') assert.ok(p.fraction < 1 || p.framesDone === 60);
  }
  assert.equal(h.progress.at(-1)!.fraction, 1);
  assert.equal(h.progress.filter((p) => p.phase === 'rendering' && p.framesDone > 0).length, 60, 'one update per encoded frame');
});

test('silent timeline: video-only file, no audio encoder created', async () => {
  const h = harness({ audioClips: [] });
  const r = await runExportPipeline(h.input, h.deps);
  assert.ok(r.ok);
  assert.equal(r.plan.audio, null);
  assert.equal(h.audio.config, undefined);
  const back = await readBack(r.file);
  assert.equal(back.audioCodec, null);
  assert.equal(back.vts.length, 90);
});

test('cancelling mid-render: reason cancelled, partial file deleted, encoders closed, renderer disposed', async () => {
  const controller = new AbortController();
  const h = harness({ durationSec: 5, signal: controller.signal });
  h.input.onProgress = (p) => {
    if (p.framesDone === 40) controller.abort();
  };
  const r = await runExportPipeline(h.input, h.deps);
  assert.ok(!r.ok && r.reason === 'cancelled');
  assert.ok(h.rendered.length < 150, 'stopped early');
  assert.ok(h.video.closed && h.audio.closed);
  assert.ok(h.disposed.value);
  await assert.rejects(h.writers[0].finish(), { name: 'AbortError' }); // file is gone
});

test('cancelled before start: nothing opened', async () => {
  const controller = new AbortController();
  controller.abort();
  const h = harness({ signal: controller.signal });
  const r = await runExportPipeline(h.input, h.deps);
  assert.ok(!r.ok && r.reason === 'cancelled');
  assert.equal(h.writers.length, 0);
});

test('not enough space: refused before any rendering', async () => {
  const h = harness(
    {},
    { openStorage: async () => ({ ok: false, reason: 'insufficient-space', message: 'Not enough free storage for this export.' }) }
  );
  const r = await runExportPipeline(h.input, h.deps);
  assert.ok(!r.ok && r.reason === 'insufficient-space');
  assert.equal(h.rendered.length, 0);
  assert.equal(h.video.encoded, 0);
});

test('device runs out of space mid-export: storage-error, everything cleaned up', async () => {
  let writer: ExportOutputWriter | null = null;
  let fail = false;
  const h = harness(
    { durationSec: 4 },
    {
      openStorage: async (o) => {
        const r = await openExportStorage(o);
        if (!r.ok) return r;
        const inner = r.writer;
        writer = {
          get mode() {
            return inner.mode;
          },
          get fileName() {
            return inner.fileName;
          },
          get size() {
            return inner.size;
          },
          write: async (d, p) => {
            if (fail) {
              await inner.abort();
              throw new ExportStorageError('quota-exceeded', 'The device ran out of storage space during export. The partial file was deleted.');
            }
            return inner.write(d, p);
          },
          finish: () => inner.finish(),
          abort: () => inner.abort(),
          release: () => inner.release(),
        };
        return { ok: true, writer, notice: null };
      },
    }
  );
  h.input.onProgress = (p) => {
    if (p.framesDone === 30) fail = true;
  };
  const r = await runExportPipeline(h.input, h.deps);
  assert.ok(!r.ok && r.reason === 'storage-error', !r.ok ? r.reason : '');
  assert.match(r.message, /ran out of storage space/);
  assert.ok(h.video.closed && h.audio.closed && h.disposed.value);
  await assert.rejects(writer!.finish(), { name: 'AbortError' });
});

test('encoder drops a frame: export fails instead of saving a shorter video', async () => {
  const h = harness({ durationSec: 2 }, {}, { dropIndex: 33 });
  const r = await runExportPipeline(h.input, h.deps);
  assert.ok(!r.ok && r.reason === 'failed');
  assert.match(r.message, /59 of 60 video frames/);
  await assert.rejects(h.writers[0].finish(), { name: 'AbortError' });
});

test('encoder error: export fails with the error, cleaned up', async () => {
  const h = harness({ durationSec: 2 }, {}, { failAtIndex: 10 });
  const r = await runExportPipeline(h.input, h.deps);
  assert.ok(!r.ok && r.reason === 'failed');
  assert.match(r.message, /Encoder crashed/);
  assert.ok(h.disposed.value && h.audio.closed);
});

test('audio that could not be read is reported to the user, not hidden', async () => {
  const blocks = {};
  const h = harness(
    { durationSec: 1 },
    { renderAudioBlocks: fakeAudioBlocks(blocks, [{ clipName: 'song.mp3', message: 'Audio could not be decoded; exported without it.' }]) }
  );
  const r = await runExportPipeline(h.input, h.deps);
  assert.ok(r.ok);
  assert.ok(r.notices.includes('song.mp3: Audio could not be decoded; exported without it.'));
});

test('release() deletes the finished file', async () => {
  const h = harness({ durationSec: 1 });
  const r = await runExportPipeline(h.input, h.deps);
  assert.ok(r.ok);
  assert.equal(r.stats.storageMode, 'memory');
  await r.release();
  await assert.rejects(h.writers[0].write(new Uint8Array(1)));
});
