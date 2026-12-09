/**
 * Muxer tests. Each test builds a real MP4/WebM file from synthetic encoded chunks (Node has no
 * WebCodecs encoders), then reads the file back with Mediabunny's demuxer and checks what is
 * actually inside: frame count, timestamps, audio start/end, codecs, size.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ALL_FORMATS, BufferSource, EncodedPacketSink, Input } from 'mediabunny';
import {
  createExportMuxer,
  muxerAudioCodecFor,
  muxerVideoCodecFor,
  MuxValidationError,
  opusPreSkipSamples,
  type EncodedChunkLike,
  type ExportMuxer,
  type ExportMuxerOptions,
} from './muxer.ts';
import { ExportStorageError, openExportStorage, type ExportOutputWriter } from './exportStorage.ts';
import { computeFrameCount, frameDurationUs, frameTimestampUs } from './frameClock.ts';
import { BASE_VIDEO_BITRATES, AUDIO_BITRATE } from './codecLadder.ts';

// ---- Synthetic encoder output -----------------------------------------------------------------

// A real H.264 Baseline SPS/PPS (320x240) wrapped as avcC, as VideoEncoder's decoderConfig.description.
const SPS = [0x67, 0x42, 0xc0, 0x1e, 0xd9, 0x01, 0x41, 0xfb, 0x01, 0x10, 0x00, 0x00, 0x03, 0x00, 0x10, 0x00, 0x00, 0x03, 0x03, 0xc0, 0xf1, 0x62, 0xe4, 0x80];
const PPS = [0x68, 0xcb, 0x83, 0xcb, 0x20];
const AVCC = new Uint8Array([1, 0x42, 0xc0, 0x1e, 0xff, 0xe1, 0, SPS.length, ...SPS, 1, 0, PPS.length, ...PPS]);
const AAC_ASC = new Uint8Array([0x11, 0x90]); // AAC-LC, 48 kHz, stereo

const SR = 48000;
const AAC_FRAME = 1024; // samples per AAC packet
const OPUS_FRAME = 960; // 20 ms

function chunk(type: 'key' | 'delta', timestampUs: number, durationUs: number | null, bytes = 32): EncodedChunkLike {
  const data = new Uint8Array(bytes).fill(type === 'key' ? 0x65 : 0x41);
  return { type, timestamp: timestampUs, duration: durationUs, byteLength: data.byteLength, copyTo: (d) => d.set(data) };
}

const videoMeta = (container: 'mp4' | 'webm', codec: string): EncodedVideoChunkMetadata => ({
  decoderConfig:
    container === 'mp4'
      ? { codec, codedWidth: 320, codedHeight: 240, description: AVCC }
      : { codec, codedWidth: 320, codedHeight: 240 },
});
const audioMeta = (container: 'mp4' | 'webm'): EncodedAudioChunkMetadata => ({
  decoderConfig:
    container === 'mp4'
      ? { codec: 'mp4a.40.2', numberOfChannels: 2, sampleRate: SR, description: AAC_ASC }
      : { codec: 'opus', numberOfChannels: 2, sampleRate: SR },
});

/** Audio packets as an AudioEncoder emits them: integer µs timestamps, contiguous, covering `durationSec`. */
function audioPackets(container: 'mp4' | 'webm', durationSec: number, startUs = 0) {
  const frame = container === 'mp4' ? AAC_FRAME : OPUS_FRAME;
  const total = Math.ceil((durationSec * SR) / frame);
  return Array.from({ length: total }, (_, k) => {
    const ts = startUs + Math.round((k * frame * 1e6) / SR);
    const next = startUs + Math.round(((k + 1) * frame * 1e6) / SR);
    return chunk('key', ts, next - ts, 8);
  });
}

interface Scenario {
  container: 'mp4' | 'webm';
  videoCodec: string;
  fps: 30 | 60;
  durationSec: number;
  withAudio?: boolean;
}

function optionsFor(s: Scenario, writer: ExportOutputWriter, extra: Partial<ExportMuxerOptions> = {}): ExportMuxerOptions {
  const res = s.fps === 60 ? BASE_VIDEO_BITRATES['1080p'][60] : BASE_VIDEO_BITRATES['720p'][30];
  return {
    container: s.container,
    video: { codec: s.videoCodec, width: 320, height: 240, fps: s.fps, bitrate: res },
    audio:
      s.withAudio === false
        ? null
        : { codec: s.container === 'mp4' ? 'mp4a.40.2' : 'opus', sampleRate: SR, numberOfChannels: 2, bitrate: AUDIO_BITRATE },
    writer,
    expectedFrameCount: computeFrameCount(s.durationSec, s.fps),
    ...extra,
  };
}

/** Feed video and audio interleaved, the way the export pipeline must (audio up to t, then video up to t). */
async function feed(muxer: ExportMuxer, s: Scenario, opts: { skipFrame?: number; audio?: EncodedChunkLike[] } = {}) {
  const frames = computeFrameCount(s.durationSec, s.fps);
  const audio = s.withAudio === false ? [] : (opts.audio ?? audioPackets(s.container, s.durationSec));
  let a = 0;
  for (let i = 0; i < frames; i++) {
    const t = frameTimestampUs(i + 1, s.fps);
    while (a < audio.length && audio[a].timestamp < t) {
      await muxer.addAudioChunk(audio[a], a === 0 ? audioMeta(s.container) : undefined);
      a++;
    }
    if (i === opts.skipFrame) continue;
    await muxer.addVideoChunk(
      chunk(i % s.fps === 0 ? 'key' : 'delta', frameTimestampUs(i, s.fps), frameDurationUs(i, s.fps), 256),
      i === 0 ? videoMeta(s.container, s.videoCodec) : undefined
    );
  }
  for (; a < audio.length; a++) await muxer.addAudioChunk(audio[a], a === 0 ? audioMeta(s.container) : undefined);
}

async function memoryWriter(container: 'mp4' | 'webm') {
  const res = await openExportStorage({ container, estimatedBytes: 1024 * 1024, env: {} });
  assert.ok(res.ok);
  return res.writer;
}

/** Wraps a writer to record what happens to it. */
function spyWriter(inner: ExportOutputWriter) {
  const log = { writes: 0, bytes: 0, aborted: false, finished: false };
  const w: ExportOutputWriter = {
    get mode() {
      return inner.mode;
    },
    get fileName() {
      return inner.fileName;
    },
    get size() {
      return inner.size;
    },
    write: async (data, position) => {
      log.writes++;
      log.bytes += data.byteLength;
      return inner.write(data, position);
    },
    finish: async () => {
      const b = await inner.finish();
      log.finished = true;
      return b;
    },
    abort: async () => {
      log.aborted = true;
      return inner.abort();
    },
    release: () => inner.release(),
  };
  return { writer: w, log };
}

async function readBack(file: Blob) {
  const input = new Input({ source: new BufferSource(await file.arrayBuffer()), formats: ALL_FORMATS });
  const video = await input.getPrimaryVideoTrack();
  const audio = await input.getPrimaryAudioTrack();
  assert.ok(video, 'file has a video track');
  const v: number[] = [];
  for await (const p of new EncodedPacketSink(video).packets()) v.push(p.timestamp);
  const a: Array<{ t: number; d: number }> = [];
  if (audio) for await (const p of new EncodedPacketSink(audio).packets()) a.push({ t: p.timestamp, d: p.duration });
  return {
    videoCodec: video.codec,
    audioCodec: audio?.codec ?? null,
    width: video.displayWidth,
    height: video.displayHeight,
    videoTimestamps: v.sort((x, y) => x - y),
    audio: a,
    duration: await input.computeDuration(),
  };
}

// ---- Tests ------------------------------------------------------------------------------------

test('codec strings map to container codecs; unknown codecs are refused', () => {
  assert.equal(muxerVideoCodecFor('avc1.640028'), 'avc');
  assert.equal(muxerVideoCodecFor('avc1.42E01F'), 'avc');
  assert.equal(muxerVideoCodecFor('vp09.00.40.08'), 'vp9');
  assert.equal(muxerVideoCodecFor('vp8'), 'vp8');
  assert.equal(muxerAudioCodecFor('mp4a.40.2'), 'aac');
  assert.equal(muxerAudioCodecFor('opus'), 'opus');
  assert.throws(() => muxerVideoCodecFor('hvc1.1.6.L93'));
  assert.throws(() => muxerAudioCodecFor('mp3'));
});

test('refuses mismatched container/codec pairs instead of guessing', async () => {
  const w = await memoryWriter('mp4');
  const s: Scenario = { container: 'mp4', videoCodec: 'vp8', fps: 30, durationSec: 1 };
  await assert.rejects(createExportMuxer(optionsFor(s, w)), /MP4 cannot hold vp8/);
  const s2: Scenario = { container: 'webm', videoCodec: 'avc1.42E01E', fps: 30, durationSec: 1 };
  await assert.rejects(createExportMuxer(optionsFor(s2, w)), /WEBM cannot hold avc/);
});

test('MP4 H.264 + AAC, 60 fps: every frame on the frame clock, audio and video start at 0', async () => {
  const s: Scenario = { container: 'mp4', videoCodec: 'avc1.42C01E', fps: 60, durationSec: 2.5 };
  const muxer = await createExportMuxer(optionsFor(s, await memoryWriter('mp4')));
  await feed(muxer, s);
  const result = await muxer.finalize();

  assert.equal(result.videoFrames, 150);
  assert.equal(result.videoStartSec, 0);
  assert.equal(result.audioStartSec, 0);
  assert.match(result.mimeType, /^video\/mp4; codecs="avc1\.42C01E, mp4a\.40\.2"$/);
  assert.equal(result.file.type, 'video/mp4');
  assert.equal(result.bytes, result.file.size);

  const back = await readBack(result.file);
  assert.equal(back.videoCodec, 'avc');
  assert.equal(back.audioCodec, 'aac');
  assert.equal(back.width, 320);
  assert.equal(back.height, 240);
  assert.equal(back.videoTimestamps.length, 150, 'exactly 150 frames in the file');
  back.videoTimestamps.forEach((t, i) => assert.ok(Math.abs(t - i / 60) < 1e-6, `frame ${i} at ${t}, expected ${i / 60}`));
  assert.equal(back.audio[0].t, 0, 'audio starts at 0, same as video');
  const audioEnd = back.audio[back.audio.length - 1].t + back.audio[back.audio.length - 1].d;
  assert.ok(Math.abs(audioEnd - 2.5) < 1024 / SR + 1e-6, `audio ends at ${audioEnd}`);
  assert.ok(Math.abs(back.duration - 2.5) < 0.03, `file duration ${back.duration}`);
});

test('MP4 at 30 fps keeps non-integer frame times exact (33,333 / 33,334 µs steps)', async () => {
  const s: Scenario = { container: 'mp4', videoCodec: 'avc1.42C01E', fps: 30, durationSec: 3 };
  const muxer = await createExportMuxer(optionsFor(s, await memoryWriter('mp4')));
  await feed(muxer, s);
  const back = await readBack((await muxer.finalize()).file);
  assert.equal(back.videoTimestamps.length, 90);
  back.videoTimestamps.forEach((t, i) => assert.ok(Math.abs(t - i / 30) < 1e-6, `frame ${i}`));
});

for (const videoCodec of ['vp09.00.40.08', 'vp8']) {
  test(`WebM ${videoCodec} + Opus fallback: frame count and sync preserved`, async () => {
    const s: Scenario = { container: 'webm', videoCodec, fps: 30, durationSec: 2 };
    const muxer = await createExportMuxer(optionsFor(s, await memoryWriter('webm')));
    await feed(muxer, s);
    const result = await muxer.finalize();
    assert.equal(result.file.type, 'video/webm');
    assert.match(result.mimeType, /^video\/webm; codecs="(vp09\.00\.40\.08|vp8), opus"$/);
    const back = await readBack(result.file);
    assert.equal(back.videoCodec, videoCodec === 'vp8' ? 'vp8' : 'vp9');
    assert.equal(back.audioCodec, 'opus');
    assert.equal(back.videoTimestamps.length, 60);
    // WebM stores times in whole milliseconds.
    back.videoTimestamps.forEach((t, i) => assert.ok(Math.abs(t - i / 30) <= 0.0005, `frame ${i} at ${t}`));
    assert.equal(back.audio[0].t, 0);
  });
}

test('video-only export (silent timeline) has no audio track', async () => {
  const s: Scenario = { container: 'mp4', videoCodec: 'avc1.42C01E', fps: 30, durationSec: 1, withAudio: false };
  const muxer = await createExportMuxer(optionsFor(s, await memoryWriter('mp4')));
  await feed(muxer, s);
  const result = await muxer.finalize();
  assert.equal(result.audioPackets, 0);
  assert.equal(result.audioStartSec, null);
  const back = await readBack(result.file);
  assert.equal(back.audioCodec, null);
  assert.equal(back.videoTimestamps.length, 30);
});

test('AAC encoder priming slightly before 0 is accepted', async () => {
  const s: Scenario = { container: 'mp4', videoCodec: 'avc1.42C01E', fps: 30, durationSec: 1 };
  const muxer = await createExportMuxer(optionsFor(s, await memoryWriter('mp4')));
  await feed(muxer, s, { audio: audioPackets('mp4', 1 + 1024 / SR, -Math.round((1024 * 1e6) / SR)) });
  const result = await muxer.finalize();
  assert.ok(result.audioStartSec! < 0 && result.audioStartSec! > -0.03);
});

test('a missing frame stops the export and deletes the partial file (no fake success)', async () => {
  const s: Scenario = { container: 'mp4', videoCodec: 'avc1.42C01E', fps: 30, durationSec: 1 };
  const spy = spyWriter(await memoryWriter('mp4'));
  const muxer = await createExportMuxer(optionsFor(s, spy.writer));
  await feed(muxer, s, { skipFrame: 17 });
  await assert.rejects(muxer.finalize(), (err: unknown) => {
    assert.ok(err instanceof MuxValidationError);
    assert.match(err.message, /Only 29 of 30 video frames/);
    return true;
  });
  assert.ok(spy.log.aborted, 'partial file deleted');
  assert.ok(!spy.log.finished, 'no file produced');
});

test('duplicate or off-clock video timestamps are refused', async () => {
  const s: Scenario = { container: 'mp4', videoCodec: 'avc1.42C01E', fps: 30, durationSec: 1, withAudio: false };
  for (const bad of [
    [0, 0], // frame 0 twice
    [0, 20_000], // 20 ms is not a 30 fps frame time
    [0, frameTimestampUs(30, 30)], // frame 30 is past the expected 30 frames (0–29)
  ]) {
    const spy = spyWriter(await memoryWriter('mp4'));
    const muxer = await createExportMuxer(optionsFor(s, spy.writer));
    await muxer.addVideoChunk(chunk('key', bad[0], 33_333), videoMeta('mp4', 'avc1.42C01E'));
    await assert.rejects(muxer.addVideoChunk(chunk('delta', bad[1], 33_333)), MuxValidationError);
    assert.ok(spy.log.aborted);
    await assert.rejects(muxer.finalize(), { name: 'AbortError' });
  }
});

test('audio starting late (would be out of sync) is refused', async () => {
  const s: Scenario = { container: 'mp4', videoCodec: 'avc1.42C01E', fps: 30, durationSec: 1 };
  const spy = spyWriter(await memoryWriter('mp4'));
  const muxer = await createExportMuxer(optionsFor(s, spy.writer));
  await assert.rejects(feed(muxer, s, { audio: audioPackets('mp4', 1, 50_000) }), /Audio starts at 50\.0 ms/);
  assert.ok(spy.log.aborted);
});

test('audio much shorter than video is refused at finalize', async () => {
  const s: Scenario = { container: 'mp4', videoCodec: 'avc1.42C01E', fps: 30, durationSec: 2 };
  const spy = spyWriter(await memoryWriter('mp4'));
  const muxer = await createExportMuxer(optionsFor(s, spy.writer));
  await feed(muxer, s, { audio: audioPackets('mp4', 1.5) });
  await assert.rejects(muxer.finalize(), /out of sync/);
  assert.ok(spy.log.aborted);
});

test('out-of-order audio chunks are refused', async () => {
  const s: Scenario = { container: 'mp4', videoCodec: 'avc1.42C01E', fps: 30, durationSec: 1 };
  const muxer = await createExportMuxer(optionsFor(s, await memoryWriter('mp4')));
  const pk = audioPackets('mp4', 1);
  await muxer.addAudioChunk(pk[0], audioMeta('mp4'));
  await muxer.addAudioChunk(pk[2]);
  await assert.rejects(muxer.addAudioChunk(pk[1]), /out of order/);
});

test('bytes stream to storage during export, not only at the end', async () => {
  const s: Scenario = { container: 'mp4', videoCodec: 'avc1.42C01E', fps: 30, durationSec: 4 };
  const spy = spyWriter(await memoryWriter('mp4'));
  const muxer = await createExportMuxer(optionsFor(s, spy.writer, { writeChunkBytes: 4096 }));
  // Add the first 3 s (interleaved), then check storage before finalizing.
  const first: Scenario = { ...s, durationSec: 3 };
  await feed(muxer, first);
  assert.ok(spy.log.bytes >= 3 * 30 * 256 * 0.5, `only ${spy.log.bytes} bytes reached storage before finalize`);
  assert.ok(!spy.log.finished);
  await muxer.cancel();
});

test('cancelling with the AbortSignal stops adds, deletes the partial file, and blocks finalize', async () => {
  const s: Scenario = { container: 'mp4', videoCodec: 'avc1.42C01E', fps: 30, durationSec: 2 };
  const controller = new AbortController();
  const spy = spyWriter(await memoryWriter('mp4'));
  const muxer = await createExportMuxer(optionsFor(s, spy.writer, { signal: controller.signal }));
  await muxer.addVideoChunk(chunk('key', 0, 33_333), videoMeta('mp4', 'avc1.42C01E'));
  controller.abort();
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(spy.log.aborted, 'partial file deleted');
  await assert.rejects(muxer.addVideoChunk(chunk('delta', 33_333, 33_334)), { name: 'AbortError' });
  await assert.rejects(muxer.finalize(), { name: 'AbortError' });
  await muxer.cancel(); // second cancel is harmless
});

test('an already-cancelled signal never loads the muxer library', async () => {
  const controller = new AbortController();
  controller.abort();
  let loaded = false;
  const s: Scenario = { container: 'mp4', videoCodec: 'avc1.42C01E', fps: 30, durationSec: 1 };
  await assert.rejects(
    createExportMuxer(
      optionsFor(s, await memoryWriter('mp4'), {
        signal: controller.signal,
        loadMediabunny: async () => {
          loaded = true;
          return import('mediabunny');
        },
      })
    ),
    { name: 'AbortError' }
  );
  assert.equal(loaded, false);
});

test('a storage failure (device full) stops the export with the storage error', async () => {
  const s: Scenario = { container: 'mp4', videoCodec: 'avc1.42C01E', fps: 30, durationSec: 2 };
  const inner = await memoryWriter('mp4');
  let fail = false;
  const failing: ExportOutputWriter = {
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
      if (fail) throw new ExportStorageError('quota-exceeded', 'The device ran out of storage space during export.');
      return inner.write(d, p);
    },
    finish: () => inner.finish(),
    abort: () => inner.abort(),
    release: () => inner.release(),
  };
  const muxer = await createExportMuxer(optionsFor(s, failing, { writeChunkBytes: 1024 }));
  fail = true;
  await assert.rejects(feed(muxer, s), /ran out of storage space/);
  await assert.rejects(muxer.finalize(), { name: 'AbortError' });
});

const OPUS_HEAD_312 = new Uint8Array([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, 1, 2, 0x38, 0x01, 0x80, 0xbb, 0, 0, 0, 0, 0]);

test('reads the Opus pre-skip from the encoder header', () => {
  assert.equal(opusPreSkipSamples(OPUS_HEAD_312), 312);
  assert.equal(opusPreSkipSamples(OPUS_HEAD_312.buffer), 312);
  assert.equal(opusPreSkipSamples(undefined), 0);
  assert.equal(opusPreSkipSamples(new Uint8Array([0x11, 0x90])), 0, 'AAC config is not OpusHead');
});

test('Opus priming: track shifted back by pre-skip and recorded as WebM CodecDelay', async () => {
  const s: Scenario = { container: 'webm', videoCodec: 'vp09.00.40.08', fps: 30, durationSec: 1 };
  const muxer = await createExportMuxer(optionsFor(s, await memoryWriter('webm')));
  const audio = audioPackets('webm', 1 + 312 / SR);
  const frames = computeFrameCount(1, 30);
  let a = 0;
  for (let i = 0; i < frames; i++) {
    while (a < audio.length && audio[a].timestamp < frameTimestampUs(i + 1, 30)) {
      await muxer.addAudioChunk(audio[a], a === 0 ? { decoderConfig: { codec: 'opus', numberOfChannels: 2, sampleRate: SR, description: OPUS_HEAD_312 } } : undefined);
      a++;
    }
    await muxer.addVideoChunk(chunk(i === 0 ? 'key' : 'delta', frameTimestampUs(i, 30), frameDurationUs(i, 30)), i === 0 ? videoMeta('webm', 'vp09.00.40.08') : undefined);
  }
  for (; a < audio.length; a++) await muxer.addAudioChunk(audio[a]);
  const result = await muxer.finalize();
  assert.equal(Math.round(result.audioStartSec! * 1e6), -6500, 'first packet 6.5 ms before 0');
  const bytes = new Uint8Array(await result.file.arrayBuffer());
  const header = Buffer.from(bytes.subarray(0, 4096));
  const at = header.indexOf(Buffer.from([0x56, 0xaa])); // Matroska CodecDelay element
  assert.ok(at >= 0, 'CodecDelay written');
  // Element: id (2 bytes), size (1 byte: 0x80 | n), value (n bytes, big-endian, nanoseconds)
  const n = header[at + 2] & 0x7f;
  assert.ok(header[at + 2] & 0x80 && n >= 1 && n <= 8);
  assert.equal(header.readUIntBE(at + 3, n), 6_500_000);
});

test('Opus encoder that already starts before 0 is not shifted twice', async () => {
  const s: Scenario = { container: 'webm', videoCodec: 'vp09.00.40.08', fps: 30, durationSec: 1 };
  const muxer = await createExportMuxer(optionsFor(s, await memoryWriter('webm')));
  const audio = audioPackets('webm', 1 + 312 / SR, -6500);
  await muxer.addAudioChunk(audio[0], { decoderConfig: { codec: 'opus', numberOfChannels: 2, sampleRate: SR, description: OPUS_HEAD_312 } });
  for (const pk of audio.slice(1)) await muxer.addAudioChunk(pk);
  for (let i = 0; i < 30; i++) await muxer.addVideoChunk(chunk(i === 0 ? 'key' : 'delta', frameTimestampUs(i, 30), 33_333), i === 0 ? videoMeta('webm', 'vp09.00.40.08') : undefined);
  const result = await muxer.finalize();
  assert.equal(Math.round(result.audioStartSec! * 1e6), -6500);
});

test('end-to-end with capped memory storage: finished file is complete and the right size', async () => {
  const s: Scenario = { container: 'webm', videoCodec: 'vp8', fps: 60, durationSec: 1.25 };
  const writer = await memoryWriter('webm');
  const muxer = await createExportMuxer(optionsFor(s, writer));
  await feed(muxer, s);
  const result = await muxer.finalize();
  assert.equal(result.videoFrames, 75);
  assert.equal(writer.size, result.bytes);
  const back = await readBack(result.file);
  assert.equal(back.videoTimestamps.length, 75);
  await writer.release();
});
