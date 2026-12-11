/**
 * Keyframes for VFX layers: the layer's intensity and opacity can change over its length.
 *
 * Times are seconds from the layer's start, so moving the layer on the timeline keeps the
 * animation with it. A layer without keyframes behaves exactly as before.
 */
import type { KeyframeEasing, VfxKeyframe, VfxLayer } from '../types/editor';
import { applyKeyframeEasing } from './keyframeEasing';

/** Two keyframes closer than this (seconds) are treated as the same one. */
export const VFX_KEYFRAME_SNAP = 0.05;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));
const round2 = (v: number) => Math.round(v * 100) / 100;

export function sortedVfxKeyframes(layer: Pick<VfxLayer, 'keyframes'>): VfxKeyframe[] {
  return [...(layer.keyframes ?? [])].sort((a, b) => a.time - b.time);
}

export function hasVfxKeyframes(layer: Pick<VfxLayer, 'keyframes'>): boolean {
  return (layer.keyframes?.length ?? 0) > 0;
}

/** Intensity and opacity at a time measured from the layer's start. */
export function vfxValuesAt(
  layer: Pick<VfxLayer, 'intensity' | 'opacity' | 'keyframes'>,
  localTime: number
): { intensity: number; opacity: number } {
  const kfs = sortedVfxKeyframes(layer);
  if (kfs.length === 0) return { intensity: layer.intensity, opacity: layer.opacity };
  if (localTime <= kfs[0].time) return { intensity: kfs[0].intensity, opacity: kfs[0].opacity };
  const last = kfs[kfs.length - 1];
  if (localTime >= last.time) return { intensity: last.intensity, opacity: last.opacity };
  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i];
    const b = kfs[i + 1];
    if (localTime >= a.time && localTime <= b.time) {
      const span = b.time - a.time;
      const t = span <= 0 ? 1 : applyKeyframeEasing((localTime - a.time) / span, b.easing ?? 'linear');
      return {
        intensity: a.intensity + (b.intensity - a.intensity) * t,
        opacity: a.opacity + (b.opacity - a.opacity) * t,
      };
    }
  }
  return { intensity: last.intensity, opacity: last.opacity };
}

/** The layer as it should be drawn at a timeline time (keyframes folded into the plain fields). */
export function resolveVfxLayerAt<T extends VfxLayer>(layer: T, timelineTime: number): T {
  if (!hasVfxKeyframes(layer)) return layer;
  const v = vfxValuesAt(layer, timelineTime - layer.startTime);
  return { ...layer, intensity: v.intensity, opacity: v.opacity };
}

/** Adds a keyframe at `localTime`, or updates the one already there. Returns the new list. */
export function upsertVfxKeyframe(
  layer: Pick<VfxLayer, 'duration' | 'keyframes'>,
  localTime: number,
  values: Partial<Pick<VfxKeyframe, 'intensity' | 'opacity' | 'easing'>> & { intensity: number; opacity: number },
  makeId: () => string = () => `vkf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
): VfxKeyframe[] {
  const time = round2(clamp(localTime, 0, Math.max(0, layer.duration)));
  const list = sortedVfxKeyframes(layer);
  const idx = list.findIndex((k) => Math.abs(k.time - time) < VFX_KEYFRAME_SNAP);
  const next: VfxKeyframe = {
    id: idx >= 0 ? list[idx].id : makeId(),
    time: idx >= 0 ? list[idx].time : time,
    intensity: Math.round(clamp(values.intensity, 0, 100)),
    opacity: Math.round(clamp(values.opacity, 0, 100)),
    easing: values.easing ?? (idx >= 0 ? list[idx].easing : undefined) ?? 'linear',
  };
  if (idx >= 0) list[idx] = next;
  else list.push(next);
  return list.sort((a, b) => a.time - b.time);
}

export function removeVfxKeyframe(layer: Pick<VfxLayer, 'keyframes'>, id: string): VfxKeyframe[] {
  return sortedVfxKeyframes(layer).filter((k) => k.id !== id);
}

export function setVfxKeyframeEasing(layer: Pick<VfxLayer, 'keyframes'>, id: string, easing: KeyframeEasing): VfxKeyframe[] {
  return sortedVfxKeyframes(layer).map((k) => (k.id === id ? { ...k, easing } : k));
}

/** The keyframe sitting at this time, if any (for highlighting it in the panel). */
export function vfxKeyframeAt(layer: Pick<VfxLayer, 'keyframes'>, localTime: number): VfxKeyframe | undefined {
  return sortedVfxKeyframes(layer).find((k) => Math.abs(k.time - localTime) < VFX_KEYFRAME_SNAP);
}
