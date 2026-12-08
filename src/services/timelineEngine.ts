import type {
  AudioClip,
  AudioTrackId,
  MotionTrackAttachment,
  MotionTrackData,
  NestedSequence,
  Project,
  SelectedItem,
  StickerOverlay,
  TextOverlay,
  TextTrackId,
  TimelineTrackId,
  VfxLayer,
  VfxTrackId,
  VideoClip,
  VideoTrackId,
} from '../types/editor';
import { getAudioEffectiveDuration, getAudioSpeed, getAudioTrimStart } from './audioWaveform';

export const ALL_VIDEO_TRACKS: VideoTrackId[] = ['V1', 'V2', 'V3', 'V4'];
export const ALL_VFX_TRACKS: VfxTrackId[] = ['FX1', 'FX2'];
export const ALL_TEXT_TRACKS: TextTrackId[] = ['T1', 'T2'];
export const ALL_AUDIO_TRACKS: AudioTrackId[] = ['A1', 'A2', 'A3'];

export const OPTIONAL_EXTRA_TRACKS: TimelineTrackId[] = ['V4', 'FX2', 'T2', 'A3'];

const GROUP_BADGE_COLORS = [
  '#a855f7',
  '#ec4899',
  '#38bdf8',
  '#f59e0b',
  '#10b981',
  '#818cf8',
];

export type TimelineItemRef = Exclude<SelectedItem, null>;

export function itemKey(item: TimelineItemRef): string {
  return `${item.kind}:${item.id}`;
}

export function getGroupColor(groupId?: string): string {
  if (!groupId) return GROUP_BADGE_COLORS[0];
  let hash = 0;
  for (let i = 0; i < groupId.length; i++) {
    hash = (hash * 31 + groupId.charCodeAt(i)) >>> 0;
  }
  return GROUP_BADGE_COLORS[hash % GROUP_BADGE_COLORS.length];
}

export function getClipDurationSafe(clip: VideoClip): number {
  const raw = Math.max(0.2, clip.trimEnd - clip.trimStart);
  return Math.max(0.2, raw / Math.max(0.25, clip.speed));
}

export function computeTrackSpansLocal(
  clips: VideoClip[],
  track: VideoTrackId
): Array<{ clip: VideoClip; start: number; end: number; duration: number; index: number }> {
  const list = clips.filter((c) => (c.track ?? 'V1') === track);
  if (track === 'V1') {
    let cursor = 0;
    return list.map((clip, index) => {
      const duration = getClipDurationSafe(clip);
      const start = cursor;
      const end = cursor + duration;
      cursor = end;
      return { clip, start, end, duration, index };
    });
  }
  return list.map((clip, index) => {
    const start = Math.max(0, clip.startTime ?? 0);
    const duration = getClipDurationSafe(clip);
    return { clip, start, end: start + duration, duration, index };
  });
}

export function isTrackLocked(
  lockedTracks: TimelineTrackId[] | undefined,
  track: TimelineTrackId
): boolean {
  return Array.isArray(lockedTracks) && lockedTracks.includes(track);
}

export function toggleTrackLock(
  lockedTracks: TimelineTrackId[] | undefined,
  track: TimelineTrackId
): TimelineTrackId[] {
  const current = new Set<TimelineTrackId>(lockedTracks ?? []);
  if (current.has(track)) {
    current.delete(track);
  } else {
    current.add(track);
  }
  return Array.from(current);
}

export function getItemTrackId(project: Project, item: TimelineItemRef): TimelineTrackId | null {
  if (item.kind === 'video') {
    const c = project.videoClips.find((v) => v.id === item.id);
    return c ? (c.track ?? 'V1') : null;
  }
  if (item.kind === 'vfx') {
    const v = (project.vfxLayers ?? []).find((f) => f.id === item.id);
    return v ? (v.track ?? 'FX1') : null;
  }
  if (item.kind === 'text') {
    const t = project.textOverlays.find((tx) => tx.id === item.id);
    return t ? (t.track ?? 'T1') : null;
  }
  const a = project.audioClips.find((au) => au.id === item.id);
  return a ? (a.track ?? 'A1') : null;
}

export function getItemGroupId(project: Project, item: TimelineItemRef): string | undefined {
  if (item.kind === 'video') return project.videoClips.find((v) => v.id === item.id)?.groupId;
  if (item.kind === 'vfx') return (project.vfxLayers ?? []).find((v) => v.id === item.id)?.groupId;
  if (item.kind === 'text') return project.textOverlays.find((t) => t.id === item.id)?.groupId;
  return project.audioClips.find((a) => a.id === item.id)?.groupId;
}

export function getVisibleOptionalTracks(project: Project): {
  showV4: boolean;
  showFX2: boolean;
  showT2: boolean;
  showA3: boolean;
} {
  const extras = new Set<TimelineTrackId>(project.extraTracks ?? []);
  return {
    showV4: extras.has('V4') || project.videoClips.some((c) => (c.track ?? 'V1') === 'V4'),
    showFX2: extras.has('FX2') || (project.vfxLayers ?? []).some((v) => (v.track ?? 'FX1') === 'FX2'),
    showT2: extras.has('T2') || project.textOverlays.some((t) => (t.track ?? 'T1') === 'T2'),
    showA3: extras.has('A3') || project.audioClips.some((a) => (a.track ?? 'A1') === 'A3'),
  };
}

export function collectGroupMembers(project: Project, groupId: string): TimelineItemRef[] {
  const out: TimelineItemRef[] = [];
  for (const c of project.videoClips) {
    if (c.groupId === groupId) out.push({ kind: 'video', id: c.id });
  }
  for (const v of project.vfxLayers ?? []) {
    if (v.groupId === groupId) out.push({ kind: 'vfx', id: v.id });
  }
  for (const t of project.textOverlays) {
    if (t.groupId === groupId) out.push({ kind: 'text', id: t.id });
  }
  for (const a of project.audioClips) {
    if (a.groupId === groupId) out.push({ kind: 'audio', id: a.id });
  }
  return out;
}

export function hasLockedMemberInGroup(project: Project, groupId: string): TimelineTrackId | null {
  for (const member of collectGroupMembers(project, groupId)) {
    const trk = getItemTrackId(project, member);
    if (trk && isTrackLocked(project.lockedTracks, trk)) {
      return trk;
    }
  }
  return null;
}

export function assignGroupToItems(
  project: Project,
  items: TimelineItemRef[],
  groupId = `grp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
): Project {
  const videoSet = new Set(items.filter((i) => i.kind === 'video').map((i) => i.id));
  const vfxSet = new Set(items.filter((i) => i.kind === 'vfx').map((i) => i.id));
  const textSet = new Set(items.filter((i) => i.kind === 'text').map((i) => i.id));
  const audioSet = new Set(items.filter((i) => i.kind === 'audio').map((i) => i.id));

  return {
    ...project,
    videoClips: project.videoClips.map((c) => (videoSet.has(c.id) ? { ...c, groupId } : c)),
    vfxLayers: (project.vfxLayers ?? []).map((v) => (vfxSet.has(v.id) ? { ...v, groupId } : v)),
    textOverlays: project.textOverlays.map((t) => (textSet.has(t.id) ? { ...t, groupId } : t)),
    audioClips: project.audioClips.map((a) => (audioSet.has(a.id) ? { ...a, groupId } : a)),
  };
}

export function ungroupItems(project: Project, groupId: string): Project {
  return {
    ...project,
    videoClips: project.videoClips.map((c) =>
      c.groupId === groupId ? { ...c, groupId: undefined } : c
    ),
    vfxLayers: (project.vfxLayers ?? []).map((v) =>
      v.groupId === groupId ? { ...v, groupId: undefined } : v
    ),
    textOverlays: project.textOverlays.map((t) =>
      t.groupId === groupId ? { ...t, groupId: undefined } : t
    ),
    audioClips: project.audioClips.map((a) =>
      a.groupId === groupId ? { ...a, groupId: undefined } : a
    ),
  };
}

/**
 * Moves all non-V1 members of a group synchronously by `deltaSec`, respecting locked tracks.
 */
export function moveGroupedItemsByDelta(
  project: Project,
  groupId: string,
  deltaSec: number,
  maxTimelineTime: number
): Project {
  if (Math.abs(deltaSec) < 0.001) return project;
  const locked = project.lockedTracks ?? [];
  const members = collectGroupMembers(project, groupId);
  if (members.length === 0) return project;

  // Check unlocked non-V1 members and ensure clamping doesn't break relative sync
  let effectiveDelta = deltaSec;
  for (const m of members) {
    if (m.kind === 'video') {
      const c = project.videoClips.find((v) => v.id === m.id);
      if (c && (c.track ?? 'V1') !== 'V1' && !isTrackLocked(locked, c.track ?? 'V1')) {
        const curStart = Math.max(0, c.startTime ?? 0);
        if (curStart + effectiveDelta < 0) {
          effectiveDelta = -curStart;
        }
      }
    } else if (m.kind === 'vfx') {
      const v = (project.vfxLayers ?? []).find((f) => f.id === m.id);
      if (v && !isTrackLocked(locked, v.track ?? 'FX1')) {
        if (v.startTime + effectiveDelta < 0) effectiveDelta = -v.startTime;
      }
    } else if (m.kind === 'text') {
      const t = project.textOverlays.find((tx) => tx.id === m.id);
      if (t && !isTrackLocked(locked, t.track ?? 'T1')) {
        if (t.startTime + effectiveDelta < 0) effectiveDelta = -t.startTime;
      }
    } else if (m.kind === 'audio') {
      const a = project.audioClips.find((au) => au.id === m.id);
      if (a && !isTrackLocked(locked, a.track ?? 'A1')) {
        if (a.startTime + effectiveDelta < 0) effectiveDelta = -a.startTime;
      }
    }
  }

  const clampStart = (val: number) =>
    Number(Math.max(0, Math.min(Math.max(0, maxTimelineTime), val)).toFixed(2));

  return {
    ...project,
    videoClips: project.videoClips.map((c) => {
      if (c.groupId !== groupId) return c;
      const trk = c.track ?? 'V1';
      if (trk === 'V1' || isTrackLocked(locked, trk)) return c;
      return { ...c, startTime: clampStart((c.startTime ?? 0) + effectiveDelta) };
    }),
    vfxLayers: (project.vfxLayers ?? []).map((v) => {
      if (v.groupId !== groupId || isTrackLocked(locked, v.track ?? 'FX1')) return v;
      return { ...v, startTime: clampStart(v.startTime + effectiveDelta) };
    }),
    textOverlays: project.textOverlays.map((t) => {
      if (t.groupId !== groupId || isTrackLocked(locked, t.track ?? 'T1')) return t;
      return { ...t, startTime: clampStart(t.startTime + effectiveDelta) };
    }),
    audioClips: project.audioClips.map((a) => {
      if (a.groupId !== groupId || isTrackLocked(locked, a.track ?? 'A1')) return a;
      return { ...a, startTime: clampStart(a.startTime + effectiveDelta) };
    }),
  };
}

/**
 * Collects snap anchor seconds across all timeline clips, VFX, text, audio, keyframes, and playhead.
 */
export function collectSnapTargets(
  project: Project,
  options?: {
    excludeIds?: Set<string>;
    playheadTime?: number;
  }
): number[] {
  const excludeIds = options?.excludeIds ?? new Set<string>();
  const targets = new Set<number>([0]);
  if (typeof options?.playheadTime === 'number' && Number.isFinite(options.playheadTime)) {
    targets.add(Number(Math.max(0, options.playheadTime).toFixed(3)));
  }

  for (const track of ALL_VIDEO_TRACKS) {
    const spans = computeTrackSpansLocal(project.videoClips, track);
    for (const s of spans) {
      if (!excludeIds.has(s.clip.id)) {
        targets.add(Number(s.start.toFixed(3)));
        targets.add(Number(s.end.toFixed(3)));
        for (const kf of s.clip.keyframes ?? []) {
          targets.add(Number((s.start + kf.time).toFixed(3)));
        }
      }
    }
  }

  for (const v of project.vfxLayers ?? []) {
    if (excludeIds.has(v.id)) continue;
    targets.add(Number(Math.max(0, v.startTime).toFixed(3)));
    targets.add(Number(Math.max(0, v.startTime + v.duration).toFixed(3)));
  }

  for (const t of project.textOverlays) {
    if (excludeIds.has(t.id)) continue;
    targets.add(Number(Math.max(0, t.startTime).toFixed(3)));
    targets.add(Number(Math.max(0, t.startTime + t.duration).toFixed(3)));
  }

  for (const a of project.audioClips) {
    if (excludeIds.has(a.id)) continue;
    targets.add(Number(Math.max(0, a.startTime).toFixed(3)));
    targets.add(Number(Math.max(0, a.startTime + getAudioEffectiveDuration(a)).toFixed(3)));
  }

  return Array.from(targets).sort((a, b) => a - b);
}

export function computeMagneticSnap(
  rawTime: number,
  targets: number[],
  pxPerSec: number,
  enabled: boolean,
  thresholdPx = 10
): { snappedTime: number; snapGuideTime: number | null } {
  const clamped = Math.max(0, rawTime);
  if (!enabled || targets.length === 0) {
    return { snappedTime: clamped, snapGuideTime: null };
  }
  const thresholdSec = Math.min(0.4, Math.max(0.06, thresholdPx / Math.max(16, pxPerSec)));
  let bestTarget: number | null = null;
  let bestDist = thresholdSec;

  for (const t of targets) {
    const d = Math.abs(clamped - t);
    if (d <= bestDist) {
      bestDist = d;
      bestTarget = t;
    }
  }

  if (bestTarget !== null) {
    return {
      snappedTime: Number(bestTarget.toFixed(2)),
      snapGuideTime: bestTarget,
    };
  }
  return { snappedTime: clamped, snapGuideTime: null };
}

/**
 * Snap either start edge OR end edge of a dragged clip against snap targets.
 */
export function computeMagneticClipDragSnap(
  rawStartTime: number,
  clipDuration: number,
  targets: number[],
  pxPerSec: number,
  enabled: boolean,
  thresholdPx = 10
): { snappedStart: number; snapGuideTime: number | null } {
  const safeStart = Math.max(0, rawStartTime);
  if (!enabled || targets.length === 0) {
    return { snappedStart: safeStart, snapGuideTime: null };
  }
  const thresholdSec = Math.min(0.4, Math.max(0.06, thresholdPx / Math.max(16, pxPerSec)));
  const rawEnd = safeStart + clipDuration;

  let bestStart = safeStart;
  let bestGuide: number | null = null;
  let bestDist = thresholdSec;

  for (const t of targets) {
    const startDist = Math.abs(safeStart - t);
    if (startDist <= bestDist) {
      bestDist = startDist;
      bestStart = Math.max(0, t);
      bestGuide = t;
    }
    const endDist = Math.abs(rawEnd - t);
    if (endDist <= bestDist && t - clipDuration >= 0) {
      bestDist = endDist;
      bestStart = Math.max(0, t - clipDuration);
      bestGuide = t;
    }
  }

  return {
    snappedStart: Number(bestStart.toFixed(2)),
    snapGuideTime: bestGuide,
  };
}

/**
 * Shifts all unlocked non-V1 items starting at or after `anchorTimelineTime` by `deltaSec`.
 * Used when ripple mode is active and a V1 clip changes duration or is removed.
 */
export function shiftDownstreamUnlockedTracks(
  project: Project,
  anchorTimelineTime: number,
  deltaSec: number,
  excludeIds?: Set<string>
): Project {
  if (Math.abs(deltaSec) < 0.005) return project;
  const locked = project.lockedTracks ?? [];
  const threshold = Math.max(0, anchorTimelineTime - 0.02);

  const shiftTime = (start: number) =>
    Number(Math.max(0, start + deltaSec).toFixed(2));

  return {
    ...project,
    videoClips: project.videoClips.map((c) => {
      const trk = c.track ?? 'V1';
      if (trk === 'V1' || excludeIds?.has(c.id) || isTrackLocked(locked, trk)) return c;
      const start = c.startTime ?? 0;
      return start >= threshold ? { ...c, startTime: shiftTime(start) } : c;
    }),
    vfxLayers: (project.vfxLayers ?? []).map((v) => {
      const trk = v.track ?? 'FX1';
      if (excludeIds?.has(v.id) || isTrackLocked(locked, trk)) return v;
      return v.startTime >= threshold ? { ...v, startTime: shiftTime(v.startTime) } : v;
    }),
    textOverlays: project.textOverlays.map((t) => {
      const trk = t.track ?? 'T1';
      if (excludeIds?.has(t.id) || isTrackLocked(locked, trk)) return t;
      return t.startTime >= threshold ? { ...t, startTime: shiftTime(t.startTime) } : t;
    }),
    audioClips: project.audioClips.map((a) => {
      const trk = a.track ?? 'A1';
      if (excludeIds?.has(a.id) || isTrackLocked(locked, trk)) return a;
      return a.startTime >= threshold ? { ...a, startTime: shiftTime(a.startTime) } : a;
    }),
  };
}

/**
 * Deletes a clip (with ripple closing gaps if `rippleEnabled` is true) while respecting locked tracks.
 */
export function deleteVideoClipWithRipple(
  project: Project,
  clipId: string,
  rippleEnabled: boolean
): { nextProject: Project; removedClip: VideoClip | undefined } {
  const target = project.videoClips.find((c) => c.id === clipId);
  if (!target) return { nextProject: project, removedClip: undefined };
  const track = target.track ?? 'V1';

  const v1Span =
    track === 'V1'
      ? computeTrackSpansLocal(project.videoClips, 'V1').find((s) => s.clip.id === clipId)
      : undefined;
  const removedDuration = getClipDurationSafe(target);
  const removedStart = v1Span ? v1Span.start : Math.max(0, target.startTime ?? 0);

  let nextProject: Project = {
    ...project,
    videoClips: project.videoClips.filter((c) => c.id !== clipId),
  };

  if (rippleEnabled) {
    if (track === 'V1') {
      // Shift downstream overlays, VFX, text, and audio back to stay synced with V1 cuts
      nextProject = shiftDownstreamUnlockedTracks(nextProject, removedStart, -removedDuration);
    } else if (!isTrackLocked(project.lockedTracks, track)) {
      // Close gap on the same overlay track for items strictly after removedStart
      nextProject = {
        ...nextProject,
        videoClips: nextProject.videoClips.map((c) => {
          if ((c.track ?? 'V1') !== track) return c;
          const st = c.startTime ?? 0;
          if (st > removedStart) {
            return { ...c, startTime: Number(Math.max(0, st - removedDuration).toFixed(2)) };
          }
          return c;
        }),
      };
    }
  }

  return { nextProject, removedClip: target };
}

/**
 * Deletes an audio clip and optionally ripples downstream clips on the same unlocked audio track.
 */
export function deleteAudioClipWithRipple(
  project: Project,
  audioId: string,
  rippleEnabled: boolean
): { nextProject: Project; removedAudio: AudioClip | undefined } {
  const target = project.audioClips.find((a) => a.id === audioId);
  if (!target) return { nextProject: project, removedAudio: undefined };
  const track = target.track ?? 'A1';
  const removedDur = getAudioEffectiveDuration(target);
  const removedStart = target.startTime;

  const remaining = project.audioClips.filter((a) => a.id !== audioId);
  const updated =
    rippleEnabled && !isTrackLocked(project.lockedTracks, track)
      ? remaining.map((a) => {
          if ((a.track ?? 'A1') !== track || a.startTime <= removedStart) return a;
          return { ...a, startTime: Number(Math.max(0, a.startTime - removedDur).toFixed(2)) };
        })
      : remaining;

  return {
    nextProject: { ...project, audioClips: updated },
    removedAudio: target,
  };
}

export function collectTimelineCutPoints(project: Project): number[] {
  const points = collectSnapTargets(project);
  return points;
}

export function findAdjacentCutPoint(
  cutPoints: number[],
  currentTime: number,
  direction: 'prev' | 'next'
): number {
  if (cutPoints.length === 0) return 0;
  const eps = 0.03;
  if (direction === 'prev') {
    for (let i = cutPoints.length - 1; i >= 0; i--) {
      if (cutPoints[i] < currentTime - eps) return cutPoints[i];
    }
    return 0;
  }
  for (let i = 0; i < cutPoints.length; i++) {
    if (cutPoints[i] > currentTime + eps) return cutPoints[i];
  }
  return cutPoints[cutPoints.length - 1];
}

/**
 * Compiles a Project (including any 1-level NestedSequence clips) into flat timelines for
 * `videoCompositor`, `VideoPreview`, `audioEngine`, and `ExportModal` without creating
 * extra Canvas render targets or duplicating Web Audio contexts (Android-safe).
 */
export function resolveProjectTimeline(project: Pick<
  Project,
  | 'videoClips'
  | 'vfxLayers'
  | 'textOverlays'
  | 'audioClips'
  | 'motionTracks'
  | 'stickerOverlays'
  | 'nestedSequences'
>): {
  videoClips: VideoClip[];
  vfxLayers: VfxLayer[];
  textOverlays: TextOverlay[];
  audioClips: AudioClip[];
  motionTracks: MotionTrackData[];
  stickerOverlays: StickerOverlay[];
} {
  const sequences = project.nestedSequences ?? [];
  const hasSequenceClip = project.videoClips.some(
    (c) => c.sourceType === 'sequence' && c.nestedSequenceId
  );

  if (sequences.length === 0 || !hasSequenceClip) {
    return {
      videoClips: project.videoClips,
      vfxLayers: project.vfxLayers ?? [],
      textOverlays: project.textOverlays,
      audioClips: project.audioClips,
      motionTracks: project.motionTracks ?? [],
      stickerOverlays: project.stickerOverlays ?? [],
    };
  }

  const seqMap = new Map<string, NestedSequence>(sequences.map((s) => [s.id, s]));
  const flatVideo: VideoClip[] = [];
  const flatVfx: VfxLayer[] = [...(project.vfxLayers ?? [])];
  const flatText: TextOverlay[] = [...project.textOverlays];
  const flatAudio: AudioClip[] = [...project.audioClips];
  const flatTracks: MotionTrackData[] = [...(project.motionTracks ?? [])];
  const flatStickers: StickerOverlay[] = [...(project.stickerOverlays ?? [])];

  // Track V1 sequential cursor cleanly while expanding sequence clips
  const v1Spans = computeTrackSpansLocal(project.videoClips, 'V1');
  const v1StartById = new Map(v1Spans.map((s) => [s.clip.id, s.start]));

  for (const clip of project.videoClips) {
    if (clip.sourceType !== 'sequence' || !clip.nestedSequenceId) {
      flatVideo.push(clip);
      continue;
    }

    const seq = seqMap.get(clip.nestedSequenceId);
    if (!seq || seq.videoClips.length === 0) {
      continue;
    }

    const parentTrack = clip.track ?? 'V1';
    const parentStart =
      parentTrack === 'V1' ? (v1StartById.get(clip.id) ?? 0) : Math.max(0, clip.startTime ?? 0);
    const parentSpeed = Math.max(0.25, clip.speed);
    const parentWindowStart = Math.max(0, clip.trimStart);
    const parentWindowEnd = Math.max(parentWindowStart + 0.2, clip.trimEnd);

    // Flatten inner V1 clips sequentially inside the parent sequence window
    const innerV1Spans = computeTrackSpansLocal(seq.videoClips, 'V1');
    const innerOverlayClips = seq.videoClips.filter((c) => (c.track ?? 'V1') !== 'V1');
    const innerTrackIdSet = new Set((seq.motionTracks ?? []).map((t) => t.id));
    const remapInnerAttachment = (
      att: MotionTrackAttachment | undefined
    ): MotionTrackAttachment | undefined => {
      if (!att) return undefined;
      return innerTrackIdSet.has(att.trackId)
        ? { ...att, trackId: `${clip.id}__${att.trackId}` }
        : att;
    };

    const innerClipWindowById = new Map<
      string,
      { innerOffset: number; sliceDur: number }
    >();

    const emitTrimmedVideoSlice = (
      innerClip: VideoClip,
      innerStart: number,
      innerEnd: number,
      targetTrack: VideoTrackId,
      isFirstInSeqV1: boolean
    ) => {
      if (innerClip.sourceType === 'sequence') return; // Block recursive nesting
      const overlapStart = Math.max(innerStart, parentWindowStart);
      const overlapEnd = Math.min(innerEnd, parentWindowEnd);
      if (overlapEnd - overlapStart < 0.05) return;

      const innerOffset = overlapStart - innerStart;
      const innerSliceLen = overlapEnd - overlapStart;
      innerClipWindowById.set(innerClip.id, {
        innerOffset,
        sliceDur: innerSliceLen / parentSpeed,
      });

      const nextTrimStart = innerClip.trimStart + innerOffset * innerClip.speed;
      const nextTrimEnd = nextTrimStart + innerSliceLen * innerClip.speed;
      const outStart = parentStart + (overlapStart - parentWindowStart) / parentSpeed;

      flatVideo.push({
        ...innerClip,
        id: `${clip.id}__${innerClip.id}`,
        track: targetTrack,
        startTime: targetTrack === 'V1' ? undefined : outStart,
        trimStart: Number(nextTrimStart.toFixed(3)),
        trimEnd: Number(Math.max(nextTrimStart + 0.05, nextTrimEnd).toFixed(3)),
        speed: Number((innerClip.speed * parentSpeed).toFixed(3)),
        opacity:
          targetTrack === 'V1'
            ? innerClip.opacity
            : Math.round(((innerClip.opacity ?? 100) * (clip.opacity ?? 100)) / 100),
        scale:
          targetTrack === 'V1'
            ? innerClip.scale
            : Math.round(((innerClip.scale ?? 100) * (clip.scale ?? 100)) / 100),
        volume: Math.round(((innerClip.volume ?? 100) * (clip.volume ?? 100)) / 100),
        transitionIn: isFirstInSeqV1 ? clip.transitionIn : innerClip.transitionIn,
        transitionDuration: isFirstInSeqV1 ? clip.transitionDuration : innerClip.transitionDuration,
        transitionIntensity: isFirstInSeqV1 ? clip.transitionIntensity : innerClip.transitionIntensity,
        transitionDirection: isFirstInSeqV1 ? clip.transitionDirection : innerClip.transitionDirection,
        motionTrackAttachment: remapInnerAttachment(innerClip.motionTrackAttachment),
      });
    };

    let emittedFirst = false;
    for (const sp of innerV1Spans) {
      emitTrimmedVideoSlice(sp.clip, sp.start, sp.end, parentTrack, !emittedFirst);
      emittedFirst = true;
    }

    for (const ov of innerOverlayClips) {
      const ovStart = Math.max(0, ov.startTime ?? 0);
      const ovEnd = ovStart + getClipDurationSafe(ov);
      const targetOvTrack: VideoTrackId = parentTrack === 'V1' ? (ov.track ?? 'V2') : parentTrack;
      emitTrimmedVideoSlice(ov, ovStart, ovEnd, targetOvTrack, false);
    }

    for (const trk of seq.motionTracks ?? []) {
      const win = innerClipWindowById.get(trk.clipId);
      if (!win) continue;
      flatTracks.push({
        ...trk,
        id: `${clip.id}__${trk.id}`,
        clipId: `${clip.id}__${trk.clipId}`,
        anchorTime: Math.max(0, (trk.anchorTime - win.innerOffset) / parentSpeed),
        points: trk.points.map((pt) => ({
          ...pt,
          time: Number(((pt.time - win.innerOffset) / parentSpeed).toFixed(3)),
        })),
      });
    }

    for (const fx of seq.vfxLayers ?? []) {
      const ovStart = Math.max(fx.startTime, parentWindowStart);
      const ovEnd = Math.min(fx.startTime + fx.duration, parentWindowEnd);
      if (ovEnd - ovStart < 0.05) continue;
      flatVfx.push({
        ...fx,
        id: `${clip.id}__${fx.id}`,
        startTime: parentStart + (ovStart - parentWindowStart) / parentSpeed,
        duration: (ovEnd - ovStart) / parentSpeed,
        motionTrackAttachment: remapInnerAttachment(fx.motionTrackAttachment),
      });
    }

    for (const stk of seq.stickerOverlays ?? []) {
      const ovStart = Math.max(stk.startTime, parentWindowStart);
      const ovEnd = Math.min(stk.startTime + stk.duration, parentWindowEnd);
      if (ovEnd - ovStart < 0.05) continue;
      flatStickers.push({
        ...stk,
        id: `${clip.id}__${stk.id}`,
        startTime: parentStart + (ovStart - parentWindowStart) / parentSpeed,
        duration: (ovEnd - ovStart) / parentSpeed,
        motionTrackAttachment: remapInnerAttachment(stk.motionTrackAttachment),
      });
    }

    for (const txt of seq.textOverlays ?? []) {
      const ovStart = Math.max(txt.startTime, parentWindowStart);
      const ovEnd = Math.min(txt.startTime + txt.duration, parentWindowEnd);
      if (ovEnd - ovStart < 0.05) continue;
      flatText.push({
        ...txt,
        id: `${clip.id}__${txt.id}`,
        startTime: parentStart + (ovStart - parentWindowStart) / parentSpeed,
        duration: (ovEnd - ovStart) / parentSpeed,
        motionTrackAttachment: remapInnerAttachment(txt.motionTrackAttachment),
      });
    }

    for (const aud of seq.audioClips ?? []) {
      const effDur = getAudioEffectiveDuration(aud);
      const ovStart = Math.max(aud.startTime, parentWindowStart);
      const ovEnd = Math.min(aud.startTime + effDur, parentWindowEnd);
      if (ovEnd - ovStart < 0.05) continue;
      const audSpd = getAudioSpeed(aud);
      const trimS = getAudioTrimStart(aud) + (ovStart - aud.startTime) * audSpd;
      const trimE = trimS + (ovEnd - ovStart) * audSpd;
      flatAudio.push({
        ...aud,
        id: `${clip.id}__${aud.id}`,
        startTime: parentStart + (ovStart - parentWindowStart) / parentSpeed,
        duration: (ovEnd - ovStart) / parentSpeed,
        trimStart: Number(trimS.toFixed(3)),
        trimEnd: Number(Math.max(trimS + 0.05, trimE).toFixed(3)),
        speed: Number((audSpd * parentSpeed).toFixed(3)),
        volume: Math.round((aud.volume * (clip.volume ?? 100)) / 100),
      });
    }
  }

  return {
    videoClips: flatVideo,
    vfxLayers: flatVfx,
    textOverlays: flatText,
    audioClips: flatAudio,
    motionTracks: flatTracks,
    stickerOverlays: flatStickers,
  };
}

/**
 * Packs a set of selected timeline items into a 1-level NestedSequence + compound clip on the main timeline.
 */
export function createNestedSequenceFromItems(
  project: Project,
  items: TimelineItemRef[],
  sequenceName = 'Nested Sequence'
): { nextProject: Project; sequenceClipId: string } | null {
  if (items.length === 0) return null;

  const videoIds = new Set(items.filter((i) => i.kind === 'video').map((i) => i.id));
  const vfxIds = new Set(items.filter((i) => i.kind === 'vfx').map((i) => i.id));
  const textIds = new Set(items.filter((i) => i.kind === 'text').map((i) => i.id));
  const audioIds = new Set(items.filter((i) => i.kind === 'audio').map((i) => i.id));

  const pickedVideos = project.videoClips.filter((c) => videoIds.has(c.id));
  // Disallow nesting an already-nested sequence clip to keep Android memory flat
  if (pickedVideos.some((c) => c.sourceType === 'sequence')) {
    return null;
  }
  const pickedVfx = (project.vfxLayers ?? []).filter((v) => vfxIds.has(v.id));
  const pickedText = project.textOverlays.filter((t) => textIds.has(t.id));
  const pickedAudio = project.audioClips.filter((a) => audioIds.has(a.id));

  if (
    pickedVideos.length === 0 &&
    pickedVfx.length === 0 &&
    pickedText.length === 0 &&
    pickedAudio.length === 0
  ) {
    return null;
  }

  // Compute earliest start across picked items so inner times start at 0
  const v1Spans = computeTrackSpansLocal(project.videoClips, 'V1');
  const v1StartMap = new Map(v1Spans.map((s) => [s.clip.id, s.start]));

  let minStart = Infinity;
  let maxEnd = 0;

  for (const c of pickedVideos) {
    const trk = c.track ?? 'V1';
    const st = trk === 'V1' ? (v1StartMap.get(c.id) ?? 0) : Math.max(0, c.startTime ?? 0);
    const en = st + getClipDurationSafe(c);
    if (st < minStart) minStart = st;
    if (en > maxEnd) maxEnd = en;
  }
  for (const v of pickedVfx) {
    if (v.startTime < minStart) minStart = v.startTime;
    if (v.startTime + v.duration > maxEnd) maxEnd = v.startTime + v.duration;
  }
  for (const t of pickedText) {
    if (t.startTime < minStart) minStart = t.startTime;
    if (t.startTime + t.duration > maxEnd) maxEnd = t.startTime + t.duration;
  }
  for (const a of pickedAudio) {
    const en = a.startTime + getAudioEffectiveDuration(a);
    if (a.startTime < minStart) minStart = a.startTime;
    if (en > maxEnd) maxEnd = en;
  }

  if (!Number.isFinite(minStart)) minStart = 0;
  const seqDuration = Math.max(0.5, Number((maxEnd - minStart).toFixed(2)));
  const seqId = `seq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const seqClipId = `clip_${seqId}`;
  const hasV1 = pickedVideos.some((c) => (c.track ?? 'V1') === 'V1');
  const targetTrack: VideoTrackId = hasV1 ? 'V1' : (pickedVideos[0]?.track ?? 'V2');

  const firstThumb =
    pickedVideos[0]?.thumbnailUrl ?? project.videoClips[0]?.thumbnailUrl ?? project.coverImage;

  const normalizedVideos = pickedVideos.map((c) => ({
    ...c,
    groupId: undefined,
    startTime:
      (c.track ?? 'V1') === 'V1'
        ? undefined
        : Number(Math.max(0, (c.startTime ?? 0) - minStart).toFixed(2)),
  }));

  const normalizedVfx = pickedVfx.map((v) => ({
    ...v,
    groupId: undefined,
    startTime: Number(Math.max(0, v.startTime - minStart).toFixed(2)),
  }));

  const normalizedText = pickedText.map((t) => ({
    ...t,
    groupId: undefined,
    startTime: Number(Math.max(0, t.startTime - minStart).toFixed(2)),
  }));

  const normalizedAudio = pickedAudio.map((a) => ({
    ...a,
    groupId: undefined,
    startTime: Number(Math.max(0, a.startTime - minStart).toFixed(2)),
  }));

  const pickedMotionTracks = (project.motionTracks ?? []).filter((trk) =>
    videoIds.has(trk.clipId)
  );
  const pickedTrackIdSet = new Set(pickedMotionTracks.map((t) => t.id));
  const remainingMotionTracks = (project.motionTracks ?? []).filter(
    (trk) => !videoIds.has(trk.clipId)
  );

  const seqDef: NestedSequence = {
    id: seqId,
    name: sequenceName,
    duration: seqDuration,
    thumbnailUrl: firstThumb,
    videoClips: normalizedVideos,
    vfxLayers: normalizedVfx,
    textOverlays: normalizedText,
    audioClips: normalizedAudio,
    motionTracks: pickedMotionTracks,
    stickerOverlays: [],
  };

  const baseTemplate = pickedVideos[0];
  const seqClip: VideoClip = {
    id: seqClipId,
    name: sequenceName,
    sourceType: 'sequence',
    nestedSequenceId: seqId,
    track: targetTrack,
    startTime: targetTrack === 'V1' ? undefined : Number(minStart.toFixed(2)),
    opacity: 100,
    scale: targetTrack === 'V1' ? 100 : 100,
    blendMode: 'normal',
    thumbnailUrl: firstThumb,
    originalDuration: seqDuration,
    trimStart: 0,
    trimEnd: seqDuration,
    speed: 1,
    filter: 'none',
    filterIntensity: 100,
    transitionIn: baseTemplate?.transitionIn ?? 'none',
    transitionDuration: baseTemplate?.transitionDuration ?? 0.35,
    transitionIntensity: baseTemplate?.transitionIntensity,
    transitionDirection: baseTemplate?.transitionDirection,
    volume: 100,
    animeFx: baseTemplate?.animeFx
      ? {
          speedlines: 0,
          auraGlow: 0,
          chromaticSplit: 0,
          sakuraPetals: 0,
          impactFlash: 0,
          halftone: 0,
        }
      : {
          speedlines: 0,
          auraGlow: 0,
          chromaticSplit: 0,
          sakuraPetals: 0,
          impactFlash: 0,
          halftone: 0,
        },
  };

  // Insert compound clip at the earliest picked video index on target track
  const remainingVideos = project.videoClips.filter((c) => !videoIds.has(c.id));
  let insertIdx = remainingVideos.length;
  for (let i = 0; i < project.videoClips.length; i++) {
    if (videoIds.has(project.videoClips[i].id)) {
      const beforeCount = project.videoClips
        .slice(0, i)
        .filter((c) => !videoIds.has(c.id)).length;
      insertIdx = beforeCount;
      break;
    }
  }
  const nextVideos = [...remainingVideos];
  nextVideos.splice(insertIdx, 0, seqClip);

  return {
    sequenceClipId: seqClipId,
    nextProject: {
      ...project,
      videoClips: nextVideos,
      vfxLayers: (project.vfxLayers ?? []).filter((v) => !vfxIds.has(v.id)),
      textOverlays: project.textOverlays.filter((t) => !textIds.has(t.id)),
      audioClips: project.audioClips.filter((a) => !audioIds.has(a.id)),
      motionTracks: remainingMotionTracks,
      stickerOverlays: (project.stickerOverlays ?? []).map((stk) =>
        stk.motionTrackAttachment && pickedTrackIdSet.has(stk.motionTrackAttachment.trackId)
          ? { ...stk, motionTrackAttachment: undefined }
          : stk
      ),
      nestedSequences: [...(project.nestedSequences ?? []), seqDef],
    },
  };
}

/**
 * Expands a compound NestedSequence clip back into editable individual clips/layers on the main timeline.
 */
export function unnestSequenceClip(
  project: Project,
  sequenceClipId: string
): { nextProject: Project; firstRestoredItem: TimelineItemRef | null } | null {
  const seqClipIdx = project.videoClips.findIndex((c) => c.id === sequenceClipId);
  if (seqClipIdx === -1) return null;
  const seqClip = project.videoClips[seqClipIdx];
  if (seqClip.sourceType !== 'sequence' || !seqClip.nestedSequenceId) return null;

  const seqDef = (project.nestedSequences ?? []).find((s) => s.id === seqClip.nestedSequenceId);
  if (!seqDef) return null;

  const v1Spans = computeTrackSpansLocal(project.videoClips, 'V1');
  const seqStart =
    (seqClip.track ?? 'V1') === 'V1'
      ? (v1Spans.find((s) => s.clip.id === seqClip.id)?.start ?? 0)
      : Math.max(0, seqClip.startTime ?? 0);

  const restoredVideos = seqDef.videoClips.map((c) => ({
    ...c,
    startTime:
      (c.track ?? 'V1') === 'V1'
        ? undefined
        : Number(Math.max(0, seqStart + (c.startTime ?? 0)).toFixed(2)),
  }));
  const restoredVfx = (seqDef.vfxLayers ?? []).map((v) => ({
    ...v,
    startTime: Number(Math.max(0, seqStart + v.startTime).toFixed(2)),
  }));
  const restoredText = (seqDef.textOverlays ?? []).map((t) => ({
    ...t,
    startTime: Number(Math.max(0, seqStart + t.startTime).toFixed(2)),
  }));
  const restoredAudio = (seqDef.audioClips ?? []).map((a) => ({
    ...a,
    startTime: Number(Math.max(0, seqStart + a.startTime).toFixed(2)),
  }));

  const nextVideos = [...project.videoClips];
  nextVideos.splice(seqClipIdx, 1, ...restoredVideos);

  const isStillReferenced = nextVideos.some(
    (c) => c.sourceType === 'sequence' && c.nestedSequenceId === seqDef.id
  );

  const firstRestoredItem: TimelineItemRef | null = restoredVideos[0]
    ? { kind: 'video', id: restoredVideos[0].id }
    : restoredAudio[0]
      ? { kind: 'audio', id: restoredAudio[0].id }
      : restoredVfx[0]
        ? { kind: 'vfx', id: restoredVfx[0].id }
        : restoredText[0]
          ? { kind: 'text', id: restoredText[0].id }
          : null;

  const restoredTracks = (seqDef.motionTracks ?? []).map((trk) => ({
    ...trk,
    region: { ...trk.region },
    points: trk.points.map((p) => ({ ...p })),
  }));
  const restoredStickers = (seqDef.stickerOverlays ?? []).map((stk) => ({
    ...stk,
    startTime: Number(Math.max(0, seqStart + stk.startTime).toFixed(2)),
  }));

  return {
    firstRestoredItem,
    nextProject: {
      ...project,
      videoClips: nextVideos,
      vfxLayers: [...(project.vfxLayers ?? []), ...restoredVfx],
      textOverlays: [...project.textOverlays, ...restoredText],
      audioClips: [...project.audioClips, ...restoredAudio],
      motionTracks: [...(project.motionTracks ?? []), ...restoredTracks],
      stickerOverlays: [...(project.stickerOverlays ?? []), ...restoredStickers],
      nestedSequences: isStillReferenced
        ? project.nestedSequences
        : (project.nestedSequences ?? []).filter((s) => s.id !== seqDef.id),
    },
  };
}

export function pushUndoSnapshot(
  undoStack: Project[],
  snapshot: Project,
  maxHistory = 20
): Project[] {
  return [...undoStack.slice(-maxHistory), snapshot];
}

export function finishGestureUndoSnapshot(
  beforeSnapshot: Project | null,
  currentProject: Project,
  undoStack: Project[],
  redoStack: Project[],
  maxHistory = 20
): { undoStack: Project[]; redoStack: Project[]; recorded: boolean } {
  if (!beforeSnapshot || beforeSnapshot === currentProject) {
    return { undoStack, redoStack, recorded: false };
  }
  return {
    undoStack: pushUndoSnapshot(undoStack, beforeSnapshot, maxHistory),
    redoStack: [],
    recorded: true,
  };
}

export function stepUndoHistory(
  currentProject: Project,
  undoStack: Project[],
  redoStack: Project[],
  maxHistory = 20
): {
  nextProject: Project | null;
  undoStack: Project[];
  redoStack: Project[];
} {
  if (undoStack.length === 0) {
    return { nextProject: null, undoStack, redoStack };
  }
  const previous = undoStack[undoStack.length - 1];
  return {
    nextProject: previous,
    undoStack: undoStack.slice(0, -1),
    redoStack: [...redoStack.slice(-maxHistory), currentProject],
  };
}

export function stepRedoHistory(
  currentProject: Project,
  undoStack: Project[],
  redoStack: Project[],
  maxHistory = 20
): {
  nextProject: Project | null;
  undoStack: Project[];
  redoStack: Project[];
} {
  if (redoStack.length === 0) {
    return { nextProject: null, undoStack, redoStack };
  }
  const restored = redoStack[redoStack.length - 1];
  return {
    nextProject: restored,
    undoStack: [...undoStack.slice(-maxHistory), currentProject],
    redoStack: redoStack.slice(0, -1),
  };
}

export function isBlobUrlReferencedInProjects(
  url: string | undefined,
  projectsList: Project[]
): boolean {
  if (!url || !url.startsWith('blob:')) return false;
  for (const p of projectsList) {
    if (p.coverImage === url) return true;
    if (p.videoClips.some((c) => c.srcUrl === url || c.thumbnailUrl === url)) return true;
    if (p.audioClips.some((a) => a.srcUrl === url)) return true;
    if (
      p.nestedSequences?.some(
        (seq) =>
          seq.thumbnailUrl === url ||
          seq.videoClips.some((c) => c.srcUrl === url || c.thumbnailUrl === url) ||
          seq.audioClips.some((a) => a.srcUrl === url)
      )
    ) {
      return true;
    }
  }
  return false;
}

