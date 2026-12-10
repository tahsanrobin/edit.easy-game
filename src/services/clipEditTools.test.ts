import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFreezeFrame,
  clipHasOwnSound,
  cropEdgePatch,
  FREEZE_DURATION,
  getClipEditState,
  getClipMediaTime,
  hasClipEdits,
  MAX_CROP_EDGE,
  normalizeRotation,
  resetClipEditsPatch,
  rotateClipPatch,
} from './clipEditTools.ts';
import { computeClipSpans, getTotalTimelineDuration } from './videoCompositor.ts';
import { timelineHasAudio } from './export/exportPipeline.ts';
import type { VideoClip } from '../types/editor.ts';
import { DEFAULT_ANIME_FX } from '../data/presets.ts';

function videoClip(over: Partial<VideoClip> = {}): VideoClip {
  return {
    id: 'c1',
    name: 'Walkout',
    sourceType: 'video',
    srcUrl: 'blob:walkout',
    thumbnailUrl: '',
    originalDuration: 10,
    trimStart: 1,
    trimEnd: 5,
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

const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

test('old clips have no edits and keep their normal timing', () => {
  const clip = videoClip();
  assert.equal(hasClipEdits(clip), false);
  assert.deepEqual(getClipEditState(clip), {
    mirror: false,
    flipVertical: false,
    rotation: 0,
    crop: { left: 0, right: 0, top: 0, bottom: 0 },
  });
  assert.equal(getClipMediaTime(clip, 2), 3);
  assert.equal(clipHasOwnSound(clip), true);
});

test('rotate steps through quarter turns in both directions', () => {
  let clip = videoClip();
  const seen: number[] = [];
  for (let i = 0; i < 4; i++) {
    clip = { ...clip, ...rotateClipPatch(clip, 1) };
    seen.push(clip.rotation ?? 0);
  }
  assert.deepEqual(seen, [90, 180, 270, 0]);
  assert.equal(rotateClipPatch(videoClip(), -1).rotation, 270);
  assert.equal(normalizeRotation(-90), 270);
  assert.equal(normalizeRotation(450), 90);
  assert.equal(normalizeRotation(Number.NaN), 0);
});

test('crop is clamped, and cropping back to zero removes it', () => {
  const clip = videoClip();
  const big = cropEdgePatch(clip, 'left', 0.9);
  assert.equal(big.crop?.left, MAX_CROP_EDGE);
  const some = cropEdgePatch(clip, 'top', 0.2);
  assert.deepEqual(some.crop, { left: 0, right: 0, top: 0.2, bottom: 0 });
  const cropped = { ...clip, ...some };
  assert.equal(hasClipEdits(cropped), true);
  assert.equal(cropEdgePatch(cropped, 'top', 0).crop, undefined);
  assert.equal(cropEdgePatch(clip, 'right', -1).crop, undefined);
});

test('reset all clears mirror, flip, rotate and crop', () => {
  const edited = videoClip({ mirror: true, flipVertical: true, rotation: 90, crop: { left: 0.1, right: 0, top: 0, bottom: 0 } });
  assert.equal(hasClipEdits(edited), true);
  const reset = { ...edited, ...resetClipEditsPatch() };
  assert.equal(hasClipEdits(reset), false);
  // Undefined fields disappear when the project is saved as JSON.
  const saved = JSON.parse(JSON.stringify(reset));
  for (const k of ['mirror', 'flipVertical', 'rotation', 'crop']) assert.equal(k in saved, false);
});

test('freeze in the middle splits the clip and adds exactly 3 s', () => {
  const clip = videoClip({ trimStart: 1, trimEnd: 5 }); // 4 s long
  const before = getTotalTimelineDuration([clip]);
  const plan = buildFreezeFrame(clip, 1.5, 42);
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.equal(plan.clips.length, 3);
  const [first, freeze, second] = plan.clips;
  assert.equal(first.id, 'c1');
  assert.equal(first.trimEnd, 2.5);
  assert.equal(second.trimStart, 2.5);
  assert.equal(second.trimEnd, 5);
  assert.equal(second.name, 'Walkout (2)');
  assert.equal(freeze.name, 'Walkout (freeze)');
  assert.equal(freeze.id, plan.freezeClipId);
  assert.equal(freeze.freezeAt, 2.5);
  assert.equal(freeze.volume, 0);
  assert.equal(clipHasOwnSound(freeze), false);
  // The freeze shows the same frame for its whole length.
  assert.equal(getClipMediaTime(freeze, 0), 2.5);
  assert.equal(getClipMediaTime(freeze, 2.99), 2.5);
  const spans = computeClipSpans(plan.clips, 'V1');
  assert.ok(near(spans[1].end - spans[1].start, FREEZE_DURATION));
  assert.ok(near(getTotalTimelineDuration(plan.clips), before + FREEZE_DURATION));
});

test('freeze respects clip speed when picking the frozen frame', () => {
  const clip = videoClip({ trimStart: 0, trimEnd: 4, speed: 1.25 }); // 3.2 s on the timeline
  const plan = buildFreezeFrame(clip, 1.6, 1);
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.equal(plan.clips[1].freezeAt, 2);
  assert.equal(plan.clips[1].speed, 1);
  assert.ok(near(getTotalTimelineDuration(plan.clips), 3.2 + FREEZE_DURATION));
});

test('freeze at the start or end inserts without splitting', () => {
  const clip = videoClip();
  const atStart = buildFreezeFrame(clip, 0.05, 1);
  assert.equal(atStart.ok && atStart.clips.map((c) => c.id).join(','), 'clip_1_freeze,c1');
  assert.equal(atStart.ok && atStart.clips[0].freezeAt, 1);
  const atEnd = buildFreezeFrame(clip, 3.95, 2);
  assert.equal(atEnd.ok && atEnd.clips.map((c) => c.id).join(','), 'c1,clip_2_freeze');
  assert.equal(atEnd.ok && atEnd.secondHalfId, undefined);
  // Last real frame, not past the end of the trim.
  assert.equal(atEnd.ok && atEnd.clips[1].freezeAt, 4.96);
});

test('freeze is refused where it makes no sense', () => {
  assert.equal(buildFreezeFrame(videoClip({ sourceType: 'image' }), 1).ok, false);
  assert.equal(buildFreezeFrame(videoClip({ track: 'V2', startTime: 0 }), 1).ok, false);
  assert.equal(buildFreezeFrame(videoClip({ freezeAt: 2 }), 1).ok, false);
});

test('a freeze frame alone gives the export no audio track', () => {
  const plan = buildFreezeFrame(videoClip(), 2, 3);
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  const freezeOnly = plan.clips.filter((c) => c.id === plan.freezeClipId);
  assert.equal(timelineHasAudio([], freezeOnly), false);
  // Even if someone turns the volume back up, a freeze stays silent.
  assert.equal(timelineHasAudio([], [{ ...freezeOnly[0], volume: 100 }]), false);
  assert.equal(timelineHasAudio([], plan.clips), true);
});

test('freeze keeps keyframes continuous on both halves', () => {
  const clip = videoClip({
    trimStart: 0,
    trimEnd: 4,
    keyframes: [
      { id: 'a', time: 0, positionX: 0, positionY: 0, scale: 100, rotation: 0, opacity: 100 },
      { id: 'b', time: 4, positionX: 0, positionY: 0, scale: 200, rotation: 0, opacity: 100 },
    ],
  });
  const plan = buildFreezeFrame(clip, 2, 9);
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.ok((plan.clips[0].keyframes ?? []).length >= 2);
  assert.ok((plan.clips[2].keyframes ?? []).length >= 1);
  assert.equal(plan.clips[1].keyframes, undefined);
});
