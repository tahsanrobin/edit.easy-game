/**
 * Small live previews for the Effects Library tiles.
 *
 * Each tile is drawn by the same renderTimelineFrame the preview and exports use, on one sample
 * scene, with the effect at the strength it gets when first applied. So the tile shows how the
 * effect really looks, not an illustration of it.
 */
import type { TransitionType, VfxLayer, VideoClip } from '../types/editor';
import { DEFAULT_ANIME_FX, ASSET_IMAGES, TRANSITION_PRESETS } from '../data/presets';
import { getEffectiveTransitionWindow } from './transitionEngine';
import { CLIP_FX_DEFAULT_AMOUNT, FILTER_DEFAULT_INTENSITY, type EffectEntry } from './effectRegistry';
import { buildVfxLayer } from './effectPreview';

/** Seconds before a tile's animation repeats. */
export const THUMB_LOOP_SEC = 2.4;
/** Frames per second for tile animation (low, to stay light on phones). */
export const THUMB_FPS = 8;
/** Sharpness cap for tile canvases (pixels per CSS pixel). */
export const THUMB_MAX_DPR = 1.5;
/** Time shown when animation is off (reduced motion): mid-loop, where every effect is visible. */
export const THUMB_STILL_TIME = 0.9;

/** Image the sample scene uses (loaded before drawing still previews). */
export const THUMB_SCENE_IMAGE = ASSET_IMAGES.cyberClutch;

/** What a preview tile draws: clips and layers, and which stretch of time it loops over. */
export interface ThumbSample {
  clips: VideoClip[];
  vfxLayers: VfxLayer[];
}

function sampleClip(): VideoClip {
  return {
    id: 'effect_thumb_clip',
    name: 'Sample',
    sourceType: 'procedural',
    proceduralSceneId: 'cyber_clutch',
    thumbnailUrl: THUMB_SCENE_IMAGE,
    originalDuration: 600,
    trimStart: 0,
    trimEnd: 600,
    speed: 1,
    filter: 'none',
    filterIntensity: 0,
    transitionIn: 'none',
    transitionDuration: 0.4,
    volume: 0,
    animeFx: { ...DEFAULT_ANIME_FX },
  };
}

/** The sample clip and layers a tile draws for this effect. */
export function buildEffectSample(entry: EffectEntry): ThumbSample {
  const base = sampleClip();
  if (entry.kind === 'layer') {
    const layer = buildVfxLayer(entry.vfxType, { currentTime: 0, totalDuration: 600, id: 'effect_thumb_layer' });
    return { clips: [base], vfxLayers: [{ ...layer, startTime: 0, duration: 600 }] };
  }
  if (entry.kind === 'clip') {
    return { clips: [{ ...base, animeFx: { ...base.animeFx, [entry.field]: CLIP_FX_DEFAULT_AMOUNT } }], vfxLayers: [] };
  }
  return { clips: [{ ...base, filter: entry.filterId, filterIntensity: FILTER_DEFAULT_INTENSITY }], vfxLayers: [] };
}

/**
 * Whether a tile animates. Colour filters only change colours, so a still picture shows them
 * fully, and they are the slowest to draw; layers and clip effects move, so they animate.
 */
export function isAnimatedPreview(entry: EffectEntry): boolean {
  return entry.kind !== 'filter';
}

/** Time inside the loop for a clock in ms, stepped to THUMB_FPS. */
export function thumbLoopTime(nowMs: number, loopSec: number = THUMB_LOOP_SEC): number {
  const frame = Math.floor((nowMs / 1000) * THUMB_FPS);
  return (frame / THUMB_FPS) % loopSec;
}

/** Length of the first sample clip in a transition preview (the cut is at this time). */
export const TRANSITION_THUMB_CUT_SEC = 1;

/**
 * Transition preview: the arena scene cuts to a second scene with this transition, at the length
 * and strength it gets when first picked. The tile loops from a moment before the cut to a
 * moment after the transition ends.
 */
export function buildTransitionSample(id: TransitionType): ThumbSample & {
  startSec: number;
  loopSec: number;
  stillSec: number;
} {
  const preset = TRANSITION_PRESETS.find((p) => p.id === id);
  const a: VideoClip = { ...sampleClip(), id: 'transition_thumb_a', trimEnd: TRANSITION_THUMB_CUT_SEC, originalDuration: 600 };
  const b: VideoClip = {
    ...sampleClip(),
    id: 'transition_thumb_b',
    name: 'Sample B',
    proceduralSceneId: 'domain_clash',
    thumbnailUrl: ASSET_IMAGES.domainClash,
    transitionIn: id,
    transitionDuration: preset?.defaultDuration ?? 0.4,
    transitionIntensity: preset?.defaultIntensity ?? 75,
  };
  const window = id === 'none' ? 0 : getEffectiveTransitionWindow(600, b.transitionDuration);
  const before = 0.5;
  const after = 0.6;
  return {
    clips: [a, b],
    vfxLayers: [],
    startSec: TRANSITION_THUMB_CUT_SEC - before,
    loopSec: before + window + after,
    stillSec: TRANSITION_THUMB_CUT_SEC + window * 0.5,
  };
}
