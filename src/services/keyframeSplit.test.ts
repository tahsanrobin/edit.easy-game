import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateClipKeyframes, splitClipKeyframes } from './videoCompositor.ts';
import type { ClipKeyframe, VideoClip } from '../types/editor.ts';
import { DEFAULT_ANIME_FX } from '../data/presets.ts';

function kf(id: string, time: number, over: Partial<ClipKeyframe> = {}): ClipKeyframe {
  return { id, time, positionX: 0, positionY: 0, scale: 100, rotation: 0, opacity: 100, ...over };
}

function clipWith(keyframes: ClipKeyframe[]): VideoClip {
  return {
    id: 'c1',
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
    keyframes,
  } as VideoClip;
}

const makeId = (half: 'first' | 'second', i: number) => `${half}_${i}`;
const near = (a: number, b: number) => Math.abs(a - b) < 0.01;

test('split mid-animation keeps the value continuous at the cut', () => {
  const clip = clipWith([
    kf('a', 0, { scale: 100, positionX: -50, easing: 'linear' }),
    kf('b', 4, { scale: 200, positionX: 50, easing: 'linear' }),
  ]);
  const atCut = evaluateClipKeyframes(clip, 1);
  const { first, second } = splitClipKeyframes(clip, 1, makeId);

  const firstEnd = evaluateClipKeyframes(clipWith(first), 1);
  const secondStart = evaluateClipKeyframes(clipWith(second), 0);
  assert.ok(near(firstEnd.scale, atCut.scale), `first half ends at ${firstEnd.scale}, expected ${atCut.scale}`);
  assert.ok(near(secondStart.scale, atCut.scale), `second half starts at ${secondStart.scale}`);
  assert.ok(near(secondStart.positionX, atCut.positionX));
  assert.ok(near(atCut.scale, 125));
});

test('linear animation is reproduced exactly on both halves', () => {
  const clip = clipWith([
    kf('a', 0, { rotation: 0, easing: 'linear' }),
    kf('b', 4, { rotation: 80, easing: 'linear' }),
  ]);
  const { first, second } = splitClipKeyframes(clip, 1.5, makeId);
  for (const t of [0, 0.5, 1.5]) {
    assert.ok(near(evaluateClipKeyframes(clipWith(first), t).rotation, evaluateClipKeyframes(clip, t).rotation));
  }
  for (const t of [1.5, 2.5, 4]) {
    assert.ok(near(evaluateClipKeyframes(clipWith(second), t - 1.5).rotation, evaluateClipKeyframes(clip, t).rotation));
  }
  assert.equal(second[second.length - 1].time, 2.5);
});

test('keyframe exactly at the cut is not duplicated; ids are unique', () => {
  const clip = clipWith([kf('a', 0), kf('b', 2, { opacity: 40 }), kf('c', 5, { opacity: 0 })]);
  const { first, second } = splitClipKeyframes(clip, 2, makeId);
  assert.deepEqual(first.map((k) => k.time), [0, 2]);
  assert.deepEqual(second.map((k) => k.time), [0, 3]);
  assert.equal(second[0].opacity, 40);
  const ids = [...first, ...second].map((k) => k.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('split before the first or after the last keyframe holds that keyframe', () => {
  const clip = clipWith([kf('a', 2, { scale: 150 }), kf('b', 3, { scale: 180 })]);
  const early = splitClipKeyframes(clip, 1, makeId);
  assert.equal(early.first.length, 1);
  assert.equal(early.first[0].scale, 150);
  assert.deepEqual(early.second.map((k) => k.time), [0, 1, 2]);
  const late = splitClipKeyframes(clip, 5, makeId);
  assert.equal(late.second.length, 1);
  assert.equal(late.second[0].scale, 180);
});

test('clips without keyframes stay without keyframes', () => {
  assert.deepEqual(splitClipKeyframes(clipWith([]), 2, makeId), { first: [], second: [] });
});
