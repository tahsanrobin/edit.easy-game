/**
 * Edit tools: Mirror, Flip, Rotate, Crop and Freeze frame.
 *
 * Pure helpers (no DOM) so they can be unit-tested and shared by the
 * preview, both export engines and the editor UI.
 */
import type { ClipCrop, ClipRotation, VideoClip } from '../types/editor';
import { getClipDurationSafe } from './timelineEngine';
import { splitClipKeyframes } from './videoCompositor';

/** Length of a freeze frame added by the Freeze tool, in seconds. */
export const FREEZE_DURATION = 3;

/** Largest crop on one edge (fraction of the frame). Two opposite edges together keep at least 10%. */
export const MAX_CROP_EDGE = 0.45;

/** Keep the playhead this far from a clip edge before Freeze splits the clip. */
const EDGE_SNAP = 0.15;

export const NO_CROP: ClipCrop = { left: 0, right: 0, top: 0, bottom: 0 };

export interface ClipEditState {
  mirror: boolean;
  flipVertical: boolean;
  rotation: ClipRotation;
  crop: ClipCrop;
}

function clampEdge(v: unknown): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : 0;
  return Math.min(MAX_CROP_EDGE, Math.max(0, n));
}

export function normalizeRotation(value: unknown): ClipRotation {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  const q = ((Math.round(n / 90) % 4) + 4) % 4;
  return (q * 90) as ClipRotation;
}

export function normalizeCrop(crop: Partial<ClipCrop> | undefined): ClipCrop {
  if (!crop) return { ...NO_CROP };
  return {
    left: clampEdge(crop.left),
    right: clampEdge(crop.right),
    top: clampEdge(crop.top),
    bottom: clampEdge(crop.bottom),
  };
}

export function hasCrop(crop: ClipCrop | undefined): boolean {
  if (!crop) return false;
  return crop.left > 0.0005 || crop.right > 0.0005 || crop.top > 0.0005 || crop.bottom > 0.0005;
}

export function getClipEditState(clip: VideoClip): ClipEditState {
  return {
    mirror: Boolean(clip.mirror),
    flipVertical: Boolean(clip.flipVertical),
    rotation: normalizeRotation(clip.rotation),
    crop: normalizeCrop(clip.crop),
  };
}

export function hasClipEdits(clip: VideoClip): boolean {
  const s = getClipEditState(clip);
  return s.mirror || s.flipVertical || s.rotation !== 0 || hasCrop(s.crop);
}

/** Patch that turns the clip a quarter turn (clockwise for +1, counter-clockwise for -1). */
export function rotateClipPatch(clip: VideoClip, direction: 1 | -1): Pick<VideoClip, 'rotation'> {
  return { rotation: normalizeRotation(normalizeRotation(clip.rotation) + direction * 90) };
}

/** Patch that changes one crop edge and keeps the crop valid. */
export function cropEdgePatch(
  clip: VideoClip,
  edge: keyof ClipCrop,
  value: number
): Pick<VideoClip, 'crop'> {
  const next = normalizeCrop({ ...normalizeCrop(clip.crop), [edge]: value });
  return { crop: hasCrop(next) ? next : undefined };
}

/** Patch that removes Mirror, Flip, Rotate and Crop from a clip. */
export function resetClipEditsPatch(): Pick<VideoClip, 'mirror' | 'flipVertical' | 'rotation' | 'crop'> {
  return { mirror: undefined, flipVertical: undefined, rotation: undefined, crop: undefined };
}

/** Patch that removes only the crop. */
export function resetCropPatch(): Pick<VideoClip, 'crop'> {
  return { crop: undefined };
}

export function isFreezeFrame(clip: VideoClip): boolean {
  return typeof clip.freezeAt === 'number' && Number.isFinite(clip.freezeAt);
}

/**
 * Media second the clip should show at a clip-local time.
 * Freeze frames always show their frozen second.
 */
export function getClipMediaTime(clip: VideoClip, clipLocalTime: number): number {
  if (isFreezeFrame(clip)) return Math.max(0, clip.freezeAt as number);
  return Math.min(clip.trimEnd, Math.max(clip.trimStart, clip.trimStart + clipLocalTime * clip.speed));
}

/** Does this clip add its own sound to the mix? Freeze frames never do. */
export function clipHasOwnSound(clip: VideoClip): boolean {
  return clip.sourceType === 'video' && Boolean(clip.srcUrl) && (clip.volume ?? 100) > 0 && !isFreezeFrame(clip);
}

export interface FreezeFrameResult {
  ok: true;
  /** The clips that replace the source clip, in timeline order. */
  clips: VideoClip[];
  freezeClipId: string;
  /** Set when the source clip was split around the freeze. */
  secondHalfId?: string;
  /** Clip-local seconds where the source was split (for motion tracks). */
  splitOffset?: number;
}

export interface FreezeFrameError {
  ok: false;
  reason: string;
}

function cloneOptional<T>(value: T): T {
  return value === undefined || value === null ? value : (JSON.parse(JSON.stringify(value)) as T);
}

function cloneClip(clip: VideoClip): VideoClip {
  return {
    ...clip,
    animeFx: { ...clip.animeFx },
    colorGrade: cloneOptional(clip.colorGrade),
    chromaKey: cloneOptional(clip.chromaKey),
    mask: cloneOptional(clip.mask),
    crop: clip.crop ? { ...clip.crop } : undefined,
    motionTrackAttachment: cloneOptional(clip.motionTrackAttachment),
  };
}

/**
 * Build a 3 s freeze frame at `clipOffset` seconds into `clip` (timeline seconds).
 * Near the start/end it goes before/after the clip; otherwise the clip is split
 * and the freeze is placed between the two halves. The freeze is silent.
 */
export function buildFreezeFrame(
  clip: VideoClip,
  clipOffset: number,
  ts: number = Date.now()
): FreezeFrameResult | FreezeFrameError {
  if ((clip.track ?? 'V1') !== 'V1') {
    return { ok: false, reason: 'Freeze works on clips in the main track (V1)' };
  }
  if (clip.sourceType === 'image') {
    return { ok: false, reason: 'Photos are already still pictures' };
  }
  if (clip.sourceType === 'sequence') {
    return { ok: false, reason: 'Freeze does not work on nested sequences' };
  }
  if (isFreezeFrame(clip)) {
    return { ok: false, reason: 'This clip is already a freeze frame' };
  }

  const duration = getClipDurationSafe(clip);
  const offset = Math.min(duration, Math.max(0, clipOffset));
  const lastFrame = Math.max(clip.trimStart, clip.trimEnd - 0.04);
  const mediaTime = Number(
    Math.min(lastFrame, Math.max(clip.trimStart, clip.trimStart + offset * clip.speed)).toFixed(3)
  );

  const freezeClipId = `clip_${ts}_freeze`;
  const freeze: VideoClip = {
    ...cloneClip(clip),
    id: freezeClipId,
    name: `${clip.name} (freeze)`,
    groupId: undefined,
    trimStart: 0,
    trimEnd: FREEZE_DURATION,
    originalDuration: Math.max(clip.originalDuration, FREEZE_DURATION),
    speed: 1,
    volume: 0,
    freezeAt: mediaTime,
    transitionIn: 'none',
    transitionIntensity: 75,
    keyframes: undefined,
    motionTrackAttachment: undefined,
  };

  // Near an edge: freeze that edge's frame and don't split.
  if (offset <= EDGE_SNAP) {
    return { ok: true, clips: [{ ...freeze, freezeAt: clip.trimStart }, clip], freezeClipId };
  }
  if (offset >= duration - EDGE_SNAP) {
    return { ok: true, clips: [clip, { ...freeze, freezeAt: Number(lastFrame.toFixed(3)) }], freezeClipId };
  }

  const secondHalfId = `clip_${ts}_split`;
  const hasKeyframes = (clip.keyframes ?? []).length > 0;
  const split = hasKeyframes
    ? splitClipKeyframes(clip, offset, (half, i) =>
        half === 'first' ? `kf_${ts}_a_${i}` : `kf_${ts}_split_${i}`
      )
    : null;
  const firstHalf: VideoClip = {
    ...cloneClip(clip),
    trimEnd: mediaTime,
    keyframes: split ? split.first : clip.keyframes,
  };
  const secondHalf: VideoClip = {
    ...cloneClip(clip),
    id: secondHalfId,
    name: `${clip.name} (2)`,
    groupId: undefined,
    trimStart: mediaTime,
    transitionIn: 'none',
    transitionIntensity: 75,
    keyframes: split ? split.second : clip.keyframes,
  };
  return {
    ok: true,
    clips: [firstHalf, freeze, secondHalf],
    freezeClipId,
    secondHalfId,
    splitOffset: offset,
  };
}
