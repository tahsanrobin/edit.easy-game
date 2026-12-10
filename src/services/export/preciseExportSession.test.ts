import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chooseExportEngine,
  createFileReleaser,
  FILE_RELEASE_DELAY_MS,
  joinNotes,
  legacyFallbackNote,
  planFormatLabel,
  PRECISE_EXPORT_ENABLED,
  progressEtaSec,
  progressPercent,
  shouldFallBackToLegacy,
} from './preciseExportSession.ts';
import type { PipelineProgress, ExportPipelineResult } from './exportPipeline.ts';
import { chooseExportPlan, type CodecProbe } from './codecLadder.ts';

const p = (over: Partial<PipelineProgress>): PipelineProgress => ({
  phase: 'rendering',
  framesDone: 0,
  frameCount: 100,
  fraction: 0,
  speed: null,
  secondsLeft: null,
  ...over,
});

test('engine choice: 480p/720p/1080p use the new engine when enabled; the off switch uses the old one', () => {
  assert.equal(PRECISE_EXPORT_ENABLED, true, 'on for this branch');
  assert.equal(chooseExportEngine('720p'), 'precise');
  assert.equal(chooseExportEngine('1080p'), 'precise');
  assert.equal(chooseExportEngine('480p'), 'precise');
  assert.equal(chooseExportEngine('480p', false), 'legacy');
  assert.equal(chooseExportEngine('720p', false), 'legacy');
  assert.equal(chooseExportEngine('1080p', false), 'legacy');
});

test('progress never shows 100% before the file is verified', () => {
  assert.equal(progressPercent(p({ fraction: 0 })), 0);
  assert.equal(progressPercent(p({ fraction: 0.456 })), 45);
  assert.equal(progressPercent(p({ fraction: 1 })), 99, 'all frames encoded, file not finished');
  assert.equal(progressPercent(p({ phase: 'finalizing', fraction: 1 })), 99);
  assert.equal(progressPercent(p({ phase: 'verifying', fraction: 1 })), 99);
  assert.equal(progressPercent(p({ phase: 'done', fraction: 1 })), 100);
});

test('time left is shown only while measured', () => {
  assert.equal(progressEtaSec(p({ phase: 'preparing' })), null);
  assert.equal(progressEtaSec(p({ secondsLeft: null })), null);
  assert.equal(progressEtaSec(p({ secondsLeft: 12.2 })), 13);
  assert.equal(progressEtaSec(p({ secondsLeft: Infinity })), null);
  assert.equal(progressEtaSec(p({ phase: 'finalizing', secondsLeft: 0 })), null);
  assert.equal(progressEtaSec(p({ phase: 'done' })), 0);
});

test('only "cannot do it here" results fall back to the old engine; real errors are shown', () => {
  const fail = (reason: string): ExportPipelineResult => ({ ok: false, reason, message: 'x' }) as ExportPipelineResult;
  assert.ok(shouldFallBackToLegacy(fail('no-webcodecs')));
  assert.ok(shouldFallBackToLegacy(fail('unsupported-profile')));
  for (const r of ['failed', 'storage-error', 'insufficient-space', 'too-large-for-memory', 'cancelled']) {
    assert.ok(!shouldFallBackToLegacy(fail(r)), r);
  }
});

test('fallback notes say what happened', () => {
  assert.match(legacyFallbackNote({ ok: false, reason: 'no-webcodecs', message: '' }), /compatibility mode/);
  assert.match(
    legacyFallbackNote({ ok: false, reason: 'unsupported-profile', message: 'This device cannot encode 1080p at 60 fps. Try 1080p at 30 fps instead.' }),
    /cannot encode 1080p at 60 fps/
  );
  assert.equal(joinNotes(null, ' ', undefined), null);
  assert.equal(joinNotes('A.', null, 'B.'), 'A. B.');
});

test('Detected Format label comes from the real plan', async () => {
  const full: CodecProbe = { hasWebCodecs: true, video: async () => true, audio: async () => true };
  const r = await chooseExportPlan({ resolution: '1080p', fps: 60, width: 1920, height: 1080, hasAudio: true }, full);
  assert.ok(r.ok);
  assert.equal(planFormatLabel(r.plan), 'MP4 · H.264 High + AAC');
  const noAac: CodecProbe = { hasWebCodecs: true, video: async () => true, audio: async (c) => c.codec === 'opus' };
  const w = await chooseExportPlan({ resolution: '720p', fps: 30, width: 1280, height: 720, hasAudio: true }, noAac);
  assert.ok(w.ok);
  assert.equal(planFormatLabel(w.plan), 'WEBM · VP9 + Opus');
  const silent = await chooseExportPlan({ resolution: '720p', fps: 30, width: 1280, height: 720, hasAudio: false }, full);
  assert.ok(silent.ok);
  assert.equal(planFormatLabel(silent.plan), 'MP4 · H.264 High');
});

function fakeTimers() {
  const pending = new Map<number, { fn: () => void; ms: number }>();
  let next = 1;
  return {
    timers: {
      set: (fn: () => void, ms: number) => {
        pending.set(next, { fn, ms });
        return next++;
      },
      clear: (id: unknown) => {
        pending.delete(id as number);
      },
    },
    pending,
    fire() {
      for (const [id, t] of [...pending]) {
        pending.delete(id);
        t.fn();
      }
    },
  };
}

test('file release: kept while in use, deleted on next export, after closing, or on re-export', async () => {
  const t = fakeTimers();
  const r = createFileReleaser(t.timers);
  const released: string[] = [];
  const file = (name: string) => async () => {
    released.push(name);
  };

  r.hold(file('a'));
  assert.ok(r.holding);
  r.releaseLater();
  assert.equal(t.pending.size, 1);
  assert.equal([...t.pending.values()][0].ms, FILE_RELEASE_DELAY_MS);
  assert.deepEqual(released, [], 'not deleted immediately on close');
  t.fire();
  await new Promise((res) => setTimeout(res, 0));
  assert.deepEqual(released, ['a'], 'deleted after the delay');

  r.hold(file('b'));
  r.releaseLater();
  r.hold(file('c')); // next export finished: previous file deleted now, its timer cancelled
  await new Promise((res) => setTimeout(res, 0));
  assert.deepEqual(released, ['a', 'b']);
  assert.equal(t.pending.size, 0);

  await r.releaseNow(); // Re-export / new export start
  assert.deepEqual(released, ['a', 'b', 'c']);
  assert.ok(!r.holding);
  await r.releaseNow(); // nothing held: harmless
  r.releaseLater(); // nothing held: no timer
  assert.equal(t.pending.size, 0);
  assert.deepEqual(released, ['a', 'b', 'c']);
});

test('file release: a failing delete is contained', async () => {
  const r = createFileReleaser(fakeTimers().timers);
  r.hold(async () => {
    throw new Error('gone');
  });
  await r.releaseNow();
  assert.ok(!r.holding);
});
