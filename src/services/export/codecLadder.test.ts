import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseExportPlan, videoBitrateFor, type CodecProbe, type ExportProfile } from './codecLadder.ts';

const p1080: ExportProfile = { resolution: '1080p', fps: 60, width: 1080, height: 1920, hasAudio: true };

function probe(opts: { video?: (c: VideoEncoderConfig) => boolean; audio?: (c: AudioEncoderConfig) => boolean; webcodecs?: boolean }): CodecProbe & { seen: string[] } {
  const seen: string[] = [];
  return {
    seen,
    hasWebCodecs: opts.webcodecs ?? true,
    async video(c) { seen.push(`${c.codec}/${c.hardwareAcceleration}`); return opts.video ? opts.video(c) : true; },
    async audio(c) { return opts.audio ? opts.audio(c) : true; },
  };
}

test('approved bitrates, scaled by quality', () => {
  assert.equal(videoBitrateFor('720p', 30), 5_000_000);
  assert.equal(videoBitrateFor('720p', 60), 7_500_000);
  assert.equal(videoBitrateFor('1080p', 30), 8_000_000);
  assert.equal(videoBitrateFor('1080p', 60), 12_000_000);
  assert.equal(videoBitrateFor('1080p', 60, 'data_saver'), 7_200_000);
  assert.equal(videoBitrateFor('1080p', 60, 'high'), 18_000_000);
});

test('480p (Stage 1): bitrates and a valid H.264 level for 480x854', async () => {
  assert.equal(videoBitrateFor('480p', 30), 2_500_000);
  assert.equal(videoBitrateFor('480p', 60), 3_800_000);
  assert.equal(videoBitrateFor('480p', 30, 'data_saver'), 1_500_000);
  const r = await chooseExportPlan({ resolution: '480p', fps: 30, width: 480, height: 854, hasAudio: true }, probe({}));
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.plan.container, 'mp4');
  assert.equal(r.plan.video.codec, 'avc1.64001F');
  assert.equal(r.plan.video.width, 480);
  assert.equal(r.plan.video.height, 854);
  assert.equal(r.plan.description, 'MP4 · H.264 High + AAC · 480×854 · 30 fps');
});

test('everything supported: MP4, H.264 High level 4.2, AAC, exact size and fps', async () => {
  const r = await chooseExportPlan(p1080, probe({}));
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.plan.container, 'mp4');
  assert.equal(r.plan.video.codec, 'avc1.64002A');
  assert.equal(r.plan.video.width, 1080);
  assert.equal(r.plan.video.height, 1920);
  assert.equal(r.plan.video.framerate, 60);
  assert.equal(r.plan.video.bitrate, 12_000_000);
  assert.equal(r.plan.video.hardwareAcceleration, 'prefer-hardware');
  assert.equal(r.plan.audio?.codec, 'mp4a.40.2');
  assert.equal(r.plan.description, 'MP4 · H.264 High + AAC · 1080×1920 · 60 fps');
  assert.deepEqual(r.plan.notes, []);
});

test('no AAC: WebM with VP9 + Opus, never MP4 with Opus', async () => {
  const r = await chooseExportPlan(p1080, probe({ audio: (c) => c.codec !== 'mp4a.40.2' }));
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.plan.container, 'webm');
  assert.match(r.plan.video.codec, /^vp09/);
  assert.equal(r.plan.audio?.codec, 'opus');
  assert.match(r.plan.notes.join(' '), /AAC audio encoding is not available/);
});

test('High profile missing: Main is used and the reason is noted', async () => {
  const r = await chooseExportPlan(p1080, probe({ video: (c) => !c.codec.startsWith('avc1.64') }));
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.plan.video.codec, 'avc1.4D002A');
  assert.match(r.plan.notes[0], /H\.264 Main is used/);
});

test('software encoder accepted when no hardware encoder', async () => {
  const r = await chooseExportPlan(p1080, probe({ video: (c) => c.hardwareAcceleration === 'no-preference' }));
  assert.ok(r.ok);
  if (r.ok) assert.equal(r.plan.video.hardwareAcceleration, 'no-preference');
});

test('no H.264 at all: WebM', async () => {
  const r = await chooseExportPlan(p1080, probe({ video: (c) => !c.codec.startsWith('avc1') }));
  assert.ok(r.ok && r.plan.container === 'webm');
});

test('nothing can encode 1080p60: refused honestly with a real alternative', async () => {
  const r = await chooseExportPlan(p1080, probe({ video: () => false }));
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.reason, 'unsupported-profile');
    assert.match(r.message, /1080p at 60 fps/);
    assert.match(r.message, /1080p at 30 fps/);
  }
});

test('no WebCodecs: compatibility mode', async () => {
  const r = await chooseExportPlan(p1080, probe({ webcodecs: false }));
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, 'no-webcodecs');
});

test('silent timeline needs no audio encoder', async () => {
  const r = await chooseExportPlan({ ...p1080, hasAudio: false }, probe({ audio: () => false }));
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.plan.container, 'mp4');
    assert.equal(r.plan.audio, null);
  }
});
