/**
 * "Try before you apply" for the Effects Library.
 *
 * While the user adjusts an effect, an EffectDraft is laid over the timeline that the PREVIEW
 * draws. The saved project, autosave and Undo are untouched until Apply. Cancel just drops it.
 */
import type { VfxEffectType, VfxLayer, VideoClip } from '../types/editor';
import { VFX_CATALOG } from '../data/presets';
import { CLIP_FX_DEFAULT_AMOUNT, FILTER_DEFAULT_INTENSITY, type EffectEntry } from './effectRegistry';

/** Adjustable values shown in the library's detail panel. */
export interface EffectSettings {
  /** Clip effect amount or filter strength, 0 - 100. */
  amount: number;
  /** Layer only. */
  intensity: number; // 0 - 100
  opacity: number; // 0 - 100
  size: number; // 10 - 200 (%)
  speed: number; // 0.25 - 4
}

export const LAYER_DEFAULTS = { intensity: 75, opacity: 90 } as const;

export type EffectDraft =
  | { entryId: string; kind: 'clip'; clipId: string; patch: Partial<VideoClip> }
  | { entryId: string; kind: 'layer'; layer: VfxLayer };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));

/** Starting values: the clip's current amount when the effect is already on, else defaults. */
export function defaultEffectSettings(entry: EffectEntry, clip: VideoClip | null): EffectSettings {
  const meta = entry.kind === 'layer' ? VFX_CATALOG.find((v) => v.type === entry.vfxType) : undefined;
  let amount = 0;
  if (entry.kind === 'clip') {
    const cur = clip?.animeFx?.[entry.field] ?? 0;
    amount = cur > 0 ? cur : CLIP_FX_DEFAULT_AMOUNT;
  } else if (entry.kind === 'filter') {
    amount = clip?.filter === entry.filterId && clip.filterIntensity ? clip.filterIntensity : FILTER_DEFAULT_INTENSITY;
  }
  return {
    amount,
    intensity: LAYER_DEFAULTS.intensity,
    opacity: LAYER_DEFAULTS.opacity,
    size: meta?.defaultSize ?? 100,
    speed: meta?.defaultSpeed ?? 1,
  };
}

/** The VFX layer that "Add" creates: at the playhead, 1.5 - 3 s long, on FX1. */
export function buildVfxLayer(
  type: VfxEffectType,
  ctx: { currentTime: number; totalDuration: number; id?: string },
  settings?: Partial<Pick<EffectSettings, 'intensity' | 'opacity' | 'size' | 'speed'>>
): VfxLayer {
  const meta = VFX_CATALOG.find((v) => v.type === type);
  return {
    id: ctx.id ?? `vfx_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
    type,
    name: meta?.label ?? type,
    enabled: true,
    startTime: Number(Math.min(Math.max(0, ctx.totalDuration - 0.5), ctx.currentTime).toFixed(1)),
    duration: Math.min(3, Math.max(1.5, ctx.totalDuration || 3)),
    intensity: clamp(settings?.intensity ?? LAYER_DEFAULTS.intensity, 0, 100),
    opacity: clamp(settings?.opacity ?? LAYER_DEFAULTS.opacity, 0, 100),
    size: clamp(settings?.size ?? meta?.defaultSize ?? 100, 10, 200),
    positionX: 50,
    positionY: 50,
    speed: clamp(settings?.speed ?? meta?.defaultSpeed ?? 1, 0.25, 4),
  };
}

/** Clip change for a clip effect or filter at an exact amount (0 switches it off). */
export function clipPatchWithAmount(entry: EffectEntry, clip: VideoClip, amount: number): Partial<VideoClip> | null {
  const a = Math.round(clamp(amount, 0, 100));
  if (entry.kind === 'clip') return { animeFx: { ...clip.animeFx, [entry.field]: a } };
  if (entry.kind === 'filter') return a === 0 ? { filter: 'none' } : { filter: entry.filterId, filterIntensity: a };
  return null;
}

/** Draft for the current settings, or null when there is nothing to show (no clip yet). */
export function buildEffectDraft(
  entry: EffectEntry,
  clip: VideoClip | null,
  settings: EffectSettings,
  ctx: { currentTime: number; totalDuration: number }
): EffectDraft | null {
  if (entry.kind === 'layer') {
    return { entryId: entry.id, kind: 'layer', layer: buildVfxLayer(entry.vfxType, { ...ctx, id: 'vfx_effect_preview' }, settings) };
  }
  if (!clip) return null;
  const patch = clipPatchWithAmount(entry, clip, settings.amount);
  return patch ? { entryId: entry.id, kind: 'clip', clipId: clip.id, patch } : null;
}

/** Lays a draft over what the preview draws. Returns the inputs unchanged when there is none. */
export function applyEffectDraft<T extends { videoClips: VideoClip[]; vfxLayers: VfxLayer[] }>(
  timeline: T,
  draft: EffectDraft | null | undefined
): T {
  if (!draft) return timeline;
  if (draft.kind === 'layer') return { ...timeline, vfxLayers: [...timeline.vfxLayers, draft.layer] };
  if (!timeline.videoClips.some((c) => c.id === draft.clipId)) return timeline;
  return {
    ...timeline,
    videoClips: timeline.videoClips.map((c) => (c.id === draft.clipId ? { ...c, ...draft.patch } : c)),
  };
}
