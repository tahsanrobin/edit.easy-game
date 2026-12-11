import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyEffectDraft,
  buildEffectDraft,
  buildVfxLayer,
  clipPatchWithAmount,
  defaultEffectSettings,
} from './effectPreview.ts';
import { getEffect } from './effectRegistry.ts';
import { DEFAULT_ANIME_FX } from '../data/presets.ts';
import type { VfxLayer, VideoClip } from '../types/editor.ts';

const clip = (patch: Partial<VideoClip> = {}) =>
  ({ id: 'c1', name: 'A', filter: 'none', filterIntensity: 0, animeFx: { ...DEFAULT_ANIME_FX }, ...patch }) as VideoClip;
const ctx = { currentTime: 4.23, totalDuration: 11.7 };

test('default settings: current amount when already on, otherwise the defaults', () => {
  const sp = getEffect('clip:speedlines')!;
  assert.equal(defaultEffectSettings(sp, clip()).amount, 60);
  assert.equal(defaultEffectSettings(sp, clip({ animeFx: { ...DEFAULT_ANIME_FX, speedlines: 35 } })).amount, 35);
  const f = getEffect('filter:anime_cel')!;
  assert.equal(defaultEffectSettings(f, clip()).amount, 80);
  assert.equal(defaultEffectSettings(f, clip({ filter: 'anime_cel', filterIntensity: 45 })).amount, 45);
  const shake = defaultEffectSettings(getEffect('layer:shake')!, null);
  assert.deepEqual([shake.size, shake.speed, shake.intensity, shake.opacity], [80, 2, 75, 90]);
});

test('layers start at the playhead, fit the timeline, and clamp settings', () => {
  const l = buildVfxLayer('glow', ctx, { intensity: 140, size: 5, speed: 9 });
  assert.equal(l.startTime, 4.2);
  assert.equal(l.duration, 3);
  assert.deepEqual([l.intensity, l.size, l.speed], [100, 10, 4]);
  assert.equal(buildVfxLayer('glow', { currentTime: 11.7, totalDuration: 11.7 }).startTime, 11.2);
  assert.equal(buildVfxLayer('glow', { currentTime: 0, totalDuration: 1 }).duration, 1.5);
});

test('exact amounts for clip effects and filters; 0 switches off', () => {
  const sp = getEffect('clip:speedlines')!;
  assert.equal(clipPatchWithAmount(sp, clip(), 42.6)!.animeFx!.speedlines, 43);
  assert.equal(clipPatchWithAmount(sp, clip(), 0)!.animeFx!.speedlines, 0);
  const f = getEffect('filter:frost_aura')!;
  assert.deepEqual(clipPatchWithAmount(f, clip(), 55), { filter: 'frost_aura', filterIntensity: 55 });
  assert.deepEqual(clipPatchWithAmount(f, clip(), 0), { filter: 'none' });
});

test('draft is drawn over the preview only, and only on its own clip', () => {
  const timeline = { videoClips: [clip(), clip({ id: 'c2' })], vfxLayers: [] as VfxLayer[], textOverlays: ['keep'] };
  const sp = getEffect('clip:sakuraPetals')!;
  const draft = buildEffectDraft(sp, timeline.videoClips[0], { ...defaultEffectSettings(sp, null), amount: 70 }, ctx)!;
  const shown = applyEffectDraft(timeline, draft);
  assert.equal(shown.videoClips[0].animeFx.sakuraPetals, 70);
  assert.equal(shown.videoClips[1].animeFx.sakuraPetals, 0);
  assert.deepEqual(shown.textOverlays, ['keep']);
  assert.equal(timeline.videoClips[0].animeFx.sakuraPetals, 0, 'original timeline not changed');

  const layerDraft = buildEffectDraft(getEffect('layer:flash')!, null, defaultEffectSettings(getEffect('layer:flash')!, null), ctx)!;
  assert.equal(applyEffectDraft(timeline, layerDraft).vfxLayers.length, 1);
  assert.equal(applyEffectDraft(timeline, null), timeline);
  assert.equal(buildEffectDraft(sp, null, defaultEffectSettings(sp, null), ctx), null, 'no clip: nothing to preview');
  // A draft for a clip that is no longer there changes nothing.
  assert.equal(applyEffectDraft({ ...timeline, videoClips: [clip({ id: 'other' })] }, draft).videoClips[0].animeFx.sakuraPetals, 0);
});
