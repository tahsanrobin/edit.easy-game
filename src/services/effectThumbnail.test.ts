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

test('transition previews cut from scene A to scene B with that transition, looping around the cut', async () => {
  const { buildTransitionSample, TRANSITION_THUMB_CUT_SEC } = await import('./effectThumbnail.ts');
  const { TRANSITION_PRESETS } = await import('../data/presets.ts');
  for (const p of TRANSITION_PRESETS) {
    const s = buildTransitionSample(p.id);
    assert.equal(s.clips.length, 2, p.id);
    const [a, b] = s.clips;
    assert.equal(a.transitionIn, 'none');
    assert.equal(b.transitionIn, p.id);
    assert.notEqual(a.proceduralSceneId, b.proceduralSceneId, 'two different scenes');
    assert.equal(a.trimEnd - a.trimStart, TRANSITION_THUMB_CUT_SEC);
    assert.ok(s.startSec < TRANSITION_THUMB_CUT_SEC, 'starts before the cut');
    const window = p.id === 'none' ? 0 : (p.defaultDuration ?? 0.4);
    assert.ok(Math.abs(s.startSec + s.loopSec - (TRANSITION_THUMB_CUT_SEC + window + 0.6)) < 1e-9, `${p.id} ends after the transition`);
    assert.ok(s.stillSec >= TRANSITION_THUMB_CUT_SEC && s.stillSec <= TRANSITION_THUMB_CUT_SEC + window, 'still frame mid-transition');
  }
});
