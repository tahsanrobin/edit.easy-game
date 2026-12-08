import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyTransitionToAllV1Cuts,
  buildV1TransitionMarkers,
  clampTransitionDuration,
  clampTransitionIntensity,
  evaluateBlurTransitionParams,
  evaluateFlashTransitionParams,
  evaluateGlitchTransitionParams,
  evaluateSmoothZoomParams,
  getEffectiveTransitionWindow,
  getTransitionShortLabel,
  isClipEligibleForTransition,
} from './transitionEngine.ts';
import type { Project, VideoClip } from '../types/editor.ts';
import { TRANSITION_PRESETS } from '../data/presets.ts';

function makeClip(overrides: Partial<VideoClip> = {}): VideoClip {
  return {
    id: overrides.id ?? 'c1',
    name: overrides.name ?? 'Clip 1',
    sourceType: 'procedural',
    proceduralSceneId: 'domain_clash',
    thumbnailUrl: '',
    originalDuration: 6,
    trimStart: 0,
    trimEnd: 4,
    speed: 1,
    filter: 'none',
    filterIntensity: 100,
    transitionIn: 'none',
    transitionDuration: 0.35,
    volume: 100,
    animeFx: {
      speedlines: 0,
      auraGlow: 0,
      chromaticSplit: 0,
      sakuraPetals: 0,
      impactFlash: 0,
      halftone: 0,
    },
    ...overrides,
  };
}

test('preserves all 9 original transition types plus smooth_zoom in TRANSITION_PRESETS', () => {
  const original9 = [
    'none',
    'crossfade',
    'flash_impact',
    'zoom_whip',
    'glitch_cut',
    'slide_left',
    'blur_dissolve',
    'spin',
    'cinematic_wipe',
  ];
  const presetIds = new Set(TRANSITION_PRESETS.map((p) => p.id));
  for (const id of original9) {
    assert.equal(presetIds.has(id as never), true, `Missing original transition: ${id}`);
  }
  assert.equal(presetIds.has('smooth_zoom'), true, 'Missing new smooth_zoom transition');
});

test('clamping helpers safely normalize saved project transition duration and intensity defaults', () => {
  assert.equal(clampTransitionDuration(undefined), 0.35);
  assert.equal(clampTransitionDuration(0.01), 0.15);
  assert.equal(clampTransitionDuration(5.0), 2.0);
  assert.equal(clampTransitionIntensity(undefined), 75);
  assert.equal(clampTransitionIntensity(-20), 0);
  assert.equal(clampTransitionIntensity(140), 100);
  assert.equal(getEffectiveTransitionWindow(1.0, 1.5), 0.65);
  assert.equal(getEffectiveTransitionWindow(4.0, 0.5), 0.5);
});

test('evaluateSmoothZoomParams transitions continuously with intensity scaling', () => {
  const start = evaluateSmoothZoomParams(0, 0.8, 'left');
  const midLow = evaluateSmoothZoomParams(0.5, 0.25, 'left');
  const midHigh = evaluateSmoothZoomParams(0.5, 1.0, 'left');
  const end = evaluateSmoothZoomParams(1, 0.8, 'left');

  assert.equal(start.outScale, 1);
  assert.equal(start.outAlpha, 1);
  assert.equal(start.inAlpha, 0);
  assert.equal(end.inScale, 1);
  assert.equal(end.inAlpha, 1);
  assert.equal(end.outAlpha, 0);

  assert.ok(midHigh.outScale > midLow.outScale, 'Higher intensity should produce stronger smooth zoom');
  assert.ok(midHigh.blurPx > midLow.blurPx, 'Higher intensity should increase midpoint optical blur');

  const pullOut = evaluateSmoothZoomParams(0.5, 0.8, 'right');
  assert.ok(pullOut.outScale < 1 && pullOut.inScale > 1, 'Right/Up direction reverses pull-out curve');
});

test('evaluateGlitchTransitionParams produces deterministic slices scaling with intensity', () => {
  const midLow = evaluateGlitchTransitionParams(0.5, 0.2);
  const midHighA = evaluateGlitchTransitionParams(0.5, 0.95);
  const midHighB = evaluateGlitchTransitionParams(0.5, 0.95);

  assert.deepEqual(midHighA, midHighB, 'Glitch must be identical between preview and export frames');
  assert.ok(midHighA.burst > midLow.burst);
  assert.ok(midHighA.rgbOffsetNorm > midLow.rgbOffsetNorm);
  assert.ok(midHighA.slices.length > 0);
  assert.equal(evaluateGlitchTransitionParams(0, 0.9).baseSource, 'prev');
  assert.equal(evaluateGlitchTransitionParams(1, 0.9).baseSource, 'next');
});

test('evaluateFlashTransitionParams switches cleanly at peak strobe point and scales peak alpha', () => {
  const preCut = evaluateFlashTransitionParams(0.3, 0.8);
  const postCut = evaluateFlashTransitionParams(0.5, 0.8);
  const peakHigh = evaluateFlashTransitionParams(0.42, 1.0);
  const peakLow = evaluateFlashTransitionParams(0.42, 0.2);
  const settled = evaluateFlashTransitionParams(1.0, 1.0);

  assert.equal(preCut.showIncoming, false);
  assert.equal(postCut.showIncoming, true);
  assert.ok(peakHigh.flashAlpha > peakLow.flashAlpha);
  assert.equal(settled.flashAlpha, 0);
});

test('evaluateBlurTransitionParams peaks blur at midpoint and ends completely sharp', () => {
  const start = evaluateBlurTransitionParams(0, 0.8);
  const midLow = evaluateBlurTransitionParams(0.5, 0.2);
  const midHigh = evaluateBlurTransitionParams(0.5, 1.0);
  const end = evaluateBlurTransitionParams(1, 0.8);

  assert.equal(start.blurPx, 0);
  assert.equal(end.blurPx, 0);
  assert.equal(end.nextAlpha, 1);
  assert.ok(midHigh.blurPx > midLow.blurPx);
  assert.ok(midHigh.overscanScale > 1);
});

test('buildV1TransitionMarkers creates timeline markers for V1 cuts with clamped durations', () => {
  const c1 = makeClip({ id: 'c1', name: 'Intro', transitionIn: 'none' });
  const c2 = makeClip({
    id: 'c2',
    name: 'Clash',
    transitionIn: 'smooth_zoom',
    transitionDuration: 0.6,
    transitionIntensity: 90,
  });
  const c3 = makeClip({ id: 'c3', name: 'Outro', transitionIn: 'none' });

  const markers = buildV1TransitionMarkers([
    { clip: c1, start: 0, duration: 4, index: 0 },
    { clip: c2, start: 4, duration: 4, index: 1 },
    { clip: c3, start: 8, duration: 4, index: 2 },
  ]);

  assert.equal(markers.length, 2);
  assert.equal(markers[0].clipId, 'c2');
  assert.equal(markers[0].cutTime, 4);
  assert.equal(markers[0].effectiveDuration, 0.6);
  assert.equal(markers[0].transitionIntensity, 90);
  assert.equal(markers[0].isActive, true);
  assert.equal(markers[1].isActive, false);
  assert.equal(getTransitionShortLabel('smooth_zoom'), 'ZOOM+');
});

test('isClipEligibleForTransition and applyTransitionToAllV1Cuts affect only unlocked V1 cuts', () => {
  const v1First = makeClip({ id: 'v1_0', track: 'V1', transitionIn: 'none' });
  const v1Cut1 = makeClip({ id: 'v1_1', track: 'V1', transitionIn: 'none' });
  const v1Cut2 = makeClip({ id: 'v1_2', track: 'V1', transitionIn: 'none' });
  const v2Overlay = makeClip({ id: 'v2_0', track: 'V2', startTime: 1, transitionIn: 'none' });
  const v3Overlay = makeClip({ id: 'v3_0', track: 'V3', startTime: 2, transitionIn: 'none' });

  const allClips = [v1First, v1Cut1, v2Overlay, v1Cut2, v3Overlay];

  assert.equal(isClipEligibleForTransition(allClips, null), false);
  assert.equal(isClipEligibleForTransition(allClips, v1First), false);
  assert.equal(isClipEligibleForTransition(allClips, v2Overlay), false);
  assert.equal(isClipEligibleForTransition(allClips, v3Overlay), false);
  assert.equal(isClipEligibleForTransition(allClips, v1Cut1), true);
  assert.equal(isClipEligibleForTransition(allClips, v1Cut2), true);

  const baseProject: Project = {
    id: 'proj_tr',
    title: 'Transitions Test',
    updatedAt: 1,
    aspectRatio: '9:16',
    coverImage: '',
    category: 'custom',
    videoClips: allClips,
    vfxLayers: [],
    textOverlays: [],
    audioClips: [],
  };

  // Locked V1 prevents bulk transition changes
  const lockedRes = applyTransitionToAllV1Cuts(
    { ...baseProject, lockedTracks: ['V1'] },
    { transitionIn: 'flash_impact', transitionDuration: 0.45, transitionIntensity: 90 }
  );
  assert.equal(lockedRes.appliedCount, 0);
  assert.equal(lockedRes.nextProject.videoClips[1].transitionIn, 'none');

  // Unlocked V1 applies only to v1_1 and v1_2 (leaving v1_0 and V2/V3 overlays untouched)
  const unlockedRes = applyTransitionToAllV1Cuts(baseProject, {
    transitionIn: 'glitch_cut',
    transitionDuration: 0.5,
    transitionDirection: 'left',
    transitionIntensity: 85,
  });
  assert.equal(unlockedRes.appliedCount, 2);
  assert.equal(unlockedRes.nextProject.videoClips.find((c) => c.id === 'v1_0')!.transitionIn, 'none');
  assert.equal(unlockedRes.nextProject.videoClips.find((c) => c.id === 'v1_1')!.transitionIn, 'glitch_cut');
  assert.equal(unlockedRes.nextProject.videoClips.find((c) => c.id === 'v1_2')!.transitionIn, 'glitch_cut');
  assert.equal(unlockedRes.nextProject.videoClips.find((c) => c.id === 'v2_0')!.transitionIn, 'none');
  assert.equal(unlockedRes.nextProject.videoClips.find((c) => c.id === 'v3_0')!.transitionIn, 'none');
});

