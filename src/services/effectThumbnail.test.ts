import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EFFECT_REGISTRY, CLIP_FX_DEFAULT_AMOUNT, FILTER_DEFAULT_INTENSITY } from './effectRegistry.ts';
import { buildEffectSample, thumbLoopTime, THUMB_FPS, THUMB_LOOP_SEC } from './effectThumbnail.ts';
import { LAYER_DEFAULTS } from './effectPreview.ts';

test('every effect gets a sample showing only that effect, at its first-apply strength', () => {
  for (const entry of EFFECT_REGISTRY) {
    const { clips, vfxLayers } = buildEffectSample(entry);
    assert.equal(clips.length, 1, entry.id);
    const clip = clips[0];
    const fxOn = Object.entries(clip.animeFx).filter(([, v]) => v > 0);
    if (entry.kind === 'layer') {
      assert.equal(vfxLayers.length, 1, entry.id);
      assert.equal(vfxLayers[0].type, entry.vfxType);
      assert.equal(vfxLayers[0].intensity, LAYER_DEFAULTS.intensity);
      assert.equal(vfxLayers[0].startTime, 0);
      assert.ok(vfxLayers[0].duration > THUMB_LOOP_SEC);
      assert.equal(clip.filter, 'none');
      assert.equal(fxOn.length, 0);
    } else if (entry.kind === 'clip') {
      assert.equal(vfxLayers.length, 0);
      assert.deepEqual(fxOn, [[entry.field, CLIP_FX_DEFAULT_AMOUNT]], entry.id);
      assert.equal(clip.filter, 'none');
    } else {
      assert.equal(vfxLayers.length, 0);
      assert.equal(clip.filter, entry.filterId);
      assert.equal(clip.filterIntensity, FILTER_DEFAULT_INTENSITY);
      assert.equal(fxOn.length, 0);
    }
  }
});

test('loop time steps at the tile frame rate and repeats', () => {
  assert.equal(thumbLoopTime(0), 0);
  assert.equal(thumbLoopTime(1000 / THUMB_FPS - 1), 0, 'same frame');
  assert.equal(thumbLoopTime(1000 / THUMB_FPS), 1 / THUMB_FPS);
  assert.ok(Math.abs(thumbLoopTime(THUMB_LOOP_SEC * 1000 + 100) - 0.1) < 1e-9, 'wraps');
  for (let ms = 0; ms < 10000; ms += 37) {
    const t = thumbLoopTime(ms);
    assert.ok(t >= 0 && t < THUMB_LOOP_SEC);
  }
});

test('only colour filters are still', async () => {
  const { isAnimatedPreview } = await import('./effectThumbnail.ts');
  for (const e of EFFECT_REGISTRY) assert.equal(isAnimatedPreview(e), e.kind !== 'filter', e.id);
});
