/**
 * Small live previews for the Effects Library tiles.
 *
 * Each tile is drawn by the same renderTimelineFrame the preview and exports use, on one sample
 * scene, with the effect at the strength it gets when first applied. So the tile shows how the
 * effect really looks, not an illustration of it.
 */
import type { VfxLayer, VideoClip } from '../types/editor';
import { DEFAULT_ANIME_FX, ASSET_IMAGES } from '../data/presets';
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

/** The sample clip and layers a tile draws for this effect. */
export function buildEffectSample(entry: EffectEntry): { clips: VideoClip[]; vfxLayers: VfxLayer[] } {
  const base: VideoClip = {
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
export function thumbLoopTime(nowMs: number): number {
  const frame = Math.floor((nowMs / 1000) * THUMB_FPS);
  return (frame / THUMB_FPS) % THUMB_LOOP_SEC;
}
