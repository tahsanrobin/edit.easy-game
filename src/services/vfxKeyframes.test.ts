import test from 'node:test';
import assert from 'node:assert/strict';
import {
  removeVfxKeyframe,
  resolveVfxLayerAt,
  setVfxKeyframeEasing,
  upsertVfxKeyframe,
  vfxKeyframeAt,
  vfxValuesAt,
} from './vfxKeyframes.ts';
import type { VfxLayer } from '../types/editor.ts';

const layer = (patch: Partial<VfxLayer> = {}): VfxLayer => ({
  id: 'v1',
  type: 'glow',
  name: 'Glow',
  enabled: true,
  startTime: 2,
  duration: 3,
  intensity: 75,
  opacity: 90,
  size: 100,
  positionX: 50,
  positionY: 50,
  speed: 1,
  ...patch,
});

let n = 0;
const id = () => `k${++n}`;

test('no keyframes: the layer is drawn exactly as before (same object)', () => {
  const l = layer();
  assert.equal(resolveVfxLayerAt(l, 3), l);
  assert.deepEqual(vfxValuesAt(l, 1), { intensity: 75, opacity: 90 });
});

test('linear fade between two keyframes, held before the first and after the last', () => {
  let l = layer();
  l = { ...l, keyframes: upsertVfxKeyframe(l, 0, { intensity: 0, opacity: 100 }, id) };
  l = { ...l, keyframes: upsertVfxKeyframe(l, 2, { intensity: 100, opacity: 50 }, id) };
  assert.deepEqual(vfxValuesAt(l, -1), { intensity: 0, opacity: 100 });
  assert.deepEqual(vfxValuesAt(l, 1), { intensity: 50, opacity: 75 });
  assert.deepEqual(vfxValuesAt(l, 2.5), { intensity: 100, opacity: 50 });
  // Timeline time 3 = 1 s into a layer that starts at 2 s.
  const drawn = resolveVfxLayerAt(l, 3);
  assert.equal(drawn.intensity, 50);
  assert.equal(drawn.opacity, 75);
  assert.equal(l.intensity, 75, 'saved base value untouched');
});

test('easing applies when moving into a keyframe', () => {
  let l = layer();
  l = { ...l, keyframes: upsertVfxKeyframe(l, 0, { intensity: 0, opacity: 100 }, id) };
  l = { ...l, keyframes: upsertVfxKeyframe(l, 2, { intensity: 100, opacity: 100, easing: 'ease_in' }, id) };
  assert.equal(vfxValuesAt(l, 1).intensity, 25); // 0.5^2
  const kf2 = l.keyframes!.find((k) => k.time === 2)!;
  l = { ...l, keyframes: setVfxKeyframeEasing(l, kf2.id, 'linear') };
  assert.equal(vfxValuesAt(l, 1).intensity, 50);
});

test('upsert updates the keyframe at the same time, clamps time and values, keeps order', () => {
  let l = layer();
  l = { ...l, keyframes: upsertVfxKeyframe(l, 2, { intensity: 10, opacity: 10 }, id) };
  l = { ...l, keyframes: upsertVfxKeyframe(l, 0.5, { intensity: 20, opacity: 20 }, id) };
  l = { ...l, keyframes: upsertVfxKeyframe(l, 2.02, { intensity: 140, opacity: -5 }, id) };
  assert.deepEqual(l.keyframes!.map((k) => [k.time, k.intensity, k.opacity]), [[0.5, 20, 20], [2, 100, 0]]);
  l = { ...l, keyframes: upsertVfxKeyframe(l, 99, { intensity: 5, opacity: 5 }, id) };
  assert.equal(l.keyframes!.at(-1)!.time, 3, 'clamped to the layer length');
  assert.ok(vfxKeyframeAt(l, 0.53));
  assert.equal(vfxKeyframeAt(l, 1), undefined);
  const first = l.keyframes![0];
  l = { ...l, keyframes: removeVfxKeyframe(l, first.id) };
  assert.equal(l.keyframes!.length, 2);
});
